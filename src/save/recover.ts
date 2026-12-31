/**
 * Finishing a save that was committed but not completely put in place: the
 * second half of `commit.ts`, which a crash, a full disk or a locked file can
 * leave to a later process.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { workspaceRelative } from '../config/base-dir'
import { t } from '../i18n/t'
import { syncMessage, SyncMessageError } from '../sync/message'
import { renameWithRetry } from '../util/atomic-write'
import { hasErrorCode } from '../util/errno'
import { getLogger } from '../util/logger'
import { backUpFiles } from '../util/safekeeping'
import { syncDirectory, writeDurably } from './durable'
import { diskFiles } from './files'
import {
  contentDigest,
  readJournal,
  removeJournal,
  writeJournal,
  type JournalEntry,
} from './journal'
import { withSaveLock } from './lock'

/** Which version of a file to keep when it was edited after the save that would replace it. */
export type ConflictChoice = 'edited' | 'saved'

/** Ask which version of `file` (workspace-relative) to keep; `undefined` decides nothing. */
export type ResolveConflict = (file: string) => Promise<ConflictChoice | undefined>

/** Whether a committed save is still waiting to be finished. */
export async function hasUnfinishedSave(): Promise<boolean> {
  return (await readJournal()) !== null
}

type EntryState = 'done' | 'waiting' | 'edited' | 'lost'

/** Where one file of an unfinished save stands. */
async function entryState(entry: JournalEntry): Promise<EntryState> {
  const current = contentDigest(await diskFiles.read(entry.target))
  if (entry.temp === null) {
    if (current === null) return 'done'
    return current === entry.before ? 'waiting' : 'edited'
  }
  const staged = (await diskFiles.read(entry.temp)) !== null
  if (!staged) {
    // The staged file is used up by the rename, so whatever the target holds now
    // came later, unless it still holds the old content: then the staged file
    // was deleted by someone else, and the new content with it.
    return current === entry.before && entry.before !== entry.after ? 'lost' : 'done'
  }
  if (current === entry.after) return 'waiting'
  return current === entry.before || entry.inPlace === true ? 'waiting' : 'edited'
}

/** Copy the staged content into a target that cannot be renamed over, marked so a cut-off copy is redone. */
async function copyInPlace(entry: JournalEntry, temp: string, all: JournalEntry[]): Promise<void> {
  entry.inPlace = true
  await writeJournal(all)
  await writeDurably(entry.target, await fs.readFile(temp, 'utf-8'))
  await fs.unlink(temp)
}

async function putInPlace(entry: JournalEntry, all: JournalEntry[]): Promise<void> {
  if (entry.temp === null) {
    await fs.rm(entry.target, { force: true })
    return
  }
  try {
    await renameWithRetry(entry.temp, entry.target)
  } catch (error) {
    // A mount point (a single-file Docker bind mount) cannot be renamed over.
    if (process.platform === 'win32' || !hasErrorCode(error, 'EBUSY')) throw error
    await copyInPlace(entry, entry.temp, all)
  }
}

/** Settle a file edited since the save, keeping the version not chosen in `.backups/`. */
async function settleEdited(entry: JournalEntry, choice: ConflictChoice): Promise<boolean> {
  const label = 'save-conflict'
  if (choice === 'saved') {
    await backUpFiles([entry.target], label)
    return true
  }
  if (entry.temp !== null) {
    await backUpFiles([entry.temp], label)
    await fs.rm(entry.temp, { force: true })
  }
  return false
}

/**
 * Put every file of a committed save in place, then drop the journal. The caller
 * holds the save lock. Safe to run again after stopping anywhere.
 *
 * A file edited since the save is never overwritten unasked: without an answer
 * from `resolve` this throws, naming the files, and leaves the save unfinished.
 */
export async function finishEntries(
  entries: JournalEntry[],
  resolve?: ResolveConflict,
): Promise<void> {
  const states = await Promise.all(entries.map(entryState))
  const undecided: string[] = []
  const pending: JournalEntry[] = []
  for (const [index, entry] of entries.entries()) {
    const state = states[index]
    if (state === 'waiting') pending.push(entry)
    if (state === 'lost') {
      getLogger().warn(t('cli.save.contentLost', { file: workspaceRelative(entry.target) }))
    }
    if (state !== 'edited') continue
    const choice = await resolve?.(workspaceRelative(entry.target))
    if (choice === undefined) undecided.push(workspaceRelative(entry.target))
    else if (await settleEdited(entry, choice)) pending.push(entry)
  }
  if (undecided.length > 0) {
    throw new SyncMessageError(
      syncMessage('domain.list.save.recoveryConflict', { files: undecided.join(', ') }),
    )
  }
  for (const entry of pending) await putInPlace(entry, entries)
  await Promise.all(
    [...new Set(entries.map(({ target }) => path.dirname(target)))].map(syncDirectory),
  )
  await removeJournal()
}

/**
 * Finish the workspace's unfinished save, if there is one, and say so. Runs
 * before anything reads the lists: they hold part of a save until it has.
 */
export async function recoverSave(resolve?: ResolveConflict): Promise<void> {
  if (!(await hasUnfinishedSave())) return
  await withSaveLock(() => recoverHoldingLock(resolve))
}

/** {@link recoverSave} for a caller that holds the save lock. */
export async function recoverHoldingLock(resolve?: ResolveConflict): Promise<void> {
  // Read again: the process that was saving may have finished meanwhile.
  const entries = await readJournal()
  if (entries === null) return
  await finishEntries(entries, resolve)
  getLogger().warn(t('cli.save.recovered', { count: entries.length }))
}
