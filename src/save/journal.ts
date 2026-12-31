/**
 * The record that a save is done but its files are not all in place yet
 * (`.journal/commit.json` in the workspace). Its existence is the commit point:
 * before it, nothing the user can see has changed; from it on, the save stands
 * and `draft.ts` or the next Ritual process finishes it.
 */

import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getBaseDir, workspaceRelative } from '../config/base-dir'
import { diskFiles } from './files'
import { writeDurably, syncDirectory } from './durable'
import { renameWithRetry } from '../util/atomic-write'
import { isPathWithinDir } from '../util/path-validation'
import { syncMessage, SyncMessageError } from '../sync/message'

/** The workspace folder holding the journal and the save lock. */
export const JOURNAL_DIR = '.journal'
const JOURNAL_FILE = 'commit.json'
const JOURNAL_VERSION = 1

/** One file a committed save still has to put in place. */
export type JournalEntry = {
  target: string
  /** The file holding the new content, or `null` for a deletion. */
  temp: string | null
  /** {@link contentDigest} of the file the save replaces; `null` when there was none. */
  before: string | null
  /** {@link contentDigest} of the new content; `null` for a deletion. */
  after: string | null
  /** The target cannot be renamed over, so its content is being copied in. */
  inPlace?: true
}

export function contentDigest(content: string | Uint8Array | null): string | null {
  if (content === null) return null
  return new Bun.CryptoHasher('sha256').update(content).digest('hex')
}

export function journalDir(): string {
  return path.join(getBaseDir(), JOURNAL_DIR)
}

export function journalPath(): string {
  return path.join(journalDir(), JOURNAL_FILE)
}

/**
 * Paths inside the workspace are stored relative to it, so a save begun in a
 * container is finished as well from the host, where the workspace is elsewhere.
 */
function storedPath(file: string): string {
  // A target is a real path, and the workspace may be reached through a symlink.
  const root = [getBaseDir(), realBaseDir()].find((dir) => isPathWithinDir(file, dir))
  return root === undefined ? file : path.relative(root, file).replaceAll(path.sep, '/')
}

function realBaseDir(): string {
  try {
    return realpathSync(getBaseDir())
  } catch {
    return getBaseDir()
  }
}

/** A save's file as a message names it. */
export const shownPath = storedPath

function isDigest(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function parseEntry(value: unknown): JournalEntry | null {
  if (typeof value !== 'object' || value === null) return null
  const { target, temp, before, after, inPlace } = value as Record<string, unknown>
  if (typeof target !== 'string' || !isDigest(temp) || !isDigest(before) || !isDigest(after)) {
    return null
  }
  return {
    target: path.resolve(getBaseDir(), target),
    temp: temp === null ? null : path.resolve(getBaseDir(), temp),
    before,
    after,
    ...(inPlace === true ? { inPlace } : {}),
  }
}

/** Parse a journal, or `null` when it is not one this version can finish. */
export function parseJournal(content: string): JournalEntry[] | null {
  let json: unknown
  try {
    json = JSON.parse(content)
  } catch {
    return null
  }
  if (typeof json !== 'object' || json === null) return null
  const { version, entries } = json as Record<string, unknown>
  if (version !== JOURNAL_VERSION || !Array.isArray(entries)) return null
  const parsed = entries.map(parseEntry)
  return parsed.every((entry) => entry !== null) ? parsed : null
}

/** The unfinished save's entries, or `null` when there is none. */
export async function readJournal(): Promise<JournalEntry[] | null> {
  const content = await diskFiles.read(journalPath())
  if (content === null) return null
  const entries = parseJournal(content)
  if (entries === null) {
    throw new SyncMessageError(
      syncMessage('domain.list.save.journalUnreadable', { file: workspaceRelative(journalPath()) }),
    )
  }
  return entries
}

/** Write the journal so that it is on the disk, whole, once this returns. */
export async function writeJournal(entries: readonly JournalEntry[]): Promise<void> {
  const stored = entries.map((entry) => ({
    ...entry,
    target: storedPath(entry.target),
    temp: entry.temp === null ? null : storedPath(entry.temp),
  }))
  const target = journalPath()
  const temp = `${target}.tmp`
  await fs.mkdir(path.dirname(target), { recursive: true })
  await writeDurably(temp, JSON.stringify({ version: JOURNAL_VERSION, entries: stored }, null, 2))
  await renameWithRetry(temp, target)
  await syncDirectory(path.dirname(target))
}

export async function removeJournal(): Promise<void> {
  await fs.rm(journalPath(), { force: true })
}
