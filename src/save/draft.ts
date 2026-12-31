/**
 * A save as one unit: its steps read and write a draft, and the disk sees all of
 * it or none.
 *
 * A draft answers a read with what an earlier step wrote, so steps that read back
 * a file they just changed work as they do on the disk. Committing it stages every
 * file beside its target, records the commit in the journal (`journal.ts`), and
 * only then puts the files in place. A failure before the journal leaves nothing
 * changed; one after it is undone here, or finished by `recover.ts` when the
 * process died or the undoing fails too.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { workspaceRelative } from '../config/base-dir'
import { t } from '../i18n/t'
import { hasErrorCode } from '../util/errno'
import { getErrorMessage } from '../util/errors'
import { isSameFile } from '../util/same-file'
import { getLogger } from '../util/logger'
import { errorParam, syncMessage, SyncMessageError } from '../sync/message'
import { SaveConflictError } from './conflict'
import { writeDurably } from './durable'
import { decodeText, readBytes, withoutBom, type ListFiles, type ReadFiles } from './files'
import {
  contentDigest,
  journalDir,
  removeJournal,
  shownPath,
  writeJournal,
  type JournalEntry,
} from './journal'
import { withSaveLock } from './lock'
import {
  finishEntries,
  PlacementError,
  recoverHoldingLock,
  recoverSave,
  UndecidedEdits,
} from './recover'

/** The staged files' name, which the managed `.gitignore` excludes. */
const STAGED_MARK = '.ritual-save-'
export const STAGED_FILES_PATTERN = `*${STAGED_MARK}*`

/** `null` content is a file that is not there, or is to be deleted. */
type FileContents = Map<string, Buffer | null>

/** The file a write to `filePath` lands in: a symlink's target, or `filePath` itself. */
async function resolveTarget(filePath: string): Promise<string> {
  try {
    return await fs.realpath(filePath)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return filePath
    throw error
  }
}

/** The replaced file's permission bits, or undefined when the save creates the file. */
async function existingMode(target: string): Promise<number | undefined> {
  try {
    return (await fs.stat(target)).mode & 0o7777
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return undefined
    throw error
  }
}

/**
 * The staged files' mark for this workspace on this machine. A list folder can be
 * shared with processes that have a journal of their own (another container,
 * another workspace), whose saves this one's lock says nothing about.
 */
function ownMark(): string {
  const owner = `${os.hostname()}\n${journalDir()}`
  return `${STAGED_MARK}${contentDigest(owner)?.slice(0, 8)}-`
}

/** Age past which a staged file that is not this workspace's own belongs to no save any more. */
const FOREIGN_ORPHAN_MS = 24 * 60 * 60_000

/** Delete staged files a run that died before its commit point left in `directory`. */
async function removeOrphans(directory: string): Promise<void> {
  for (const name of await fs.readdir(directory)) {
    if (!name.includes(STAGED_MARK)) continue
    const file = path.join(directory, name)
    // The save lock is held, so no save of this workspace's is using its own.
    if (name.includes(ownMark()) || (await isOlderThan(file, FOREIGN_ORPHAN_MS))) {
      await fs.rm(file, { force: true })
    }
  }
}

async function isOlderThan(file: string, age: number): Promise<boolean> {
  try {
    return Date.now() - (await fs.stat(file)).mtimeMs > age
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return false
    throw error
  }
}

/** One file a save changes; `null` is no file, before or after. */
type FileEdit = {
  filePath: string
  before: Buffer | null
  after: Buffer | null
  /** The permissions of the file `before` was in, or a move took the content from. */
  mode: number | undefined
}

/** Write one file's new content beside its target, ready to be renamed over it. */
async function stageFile({
  filePath,
  before: old,
  after: content,
  mode: oldMode,
}: FileEdit): Promise<JournalEntry> {
  const before = contentDigest(old)
  // A deletion takes the link itself, as `unlink` does.
  if (content === null) return { target: filePath, temp: null, before, after: null }
  const target = await resolveTarget(filePath)
  const mode = (await existingMode(target)) ?? oldMode
  const temp = `${target}${ownMark()}${randomUUID().slice(0, 8)}`
  await writeDurably(temp, content, mode)
  return { target, temp, before, after: contentDigest(content) }
}

/** Stage every file, or leave none behind. */
async function stageFiles(edits: readonly FileEdit[]): Promise<JournalEntry[]> {
  const targets = await Promise.all(edits.map(({ filePath }) => resolveTarget(filePath)))
  const directories = new Set(targets.map((target) => path.dirname(target)))
  for (const directory of directories) {
    await fs.mkdir(directory, { recursive: true })
    await removeOrphans(directory)
  }
  const staged = await Promise.allSettled(edits.map(stageFile))
  const entries = staged.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  const failure = staged.find((result) => result.status === 'rejected')
  if (failure === undefined) return entries
  await discardStaged(entries)
  throw failure.reason
}

async function discardStaged(entries: readonly JournalEntry[]): Promise<void> {
  for (const { temp } of entries) {
    if (temp !== null) await fs.rm(temp, { force: true }).catch(() => undefined)
  }
}

/**
 * Put a committed save's files in place, or undo it when one cannot be: a locked
 * or read-only file stays that way, and a save left half in place would stop
 * every later command. When undoing fails too, the save stands for the next run
 * to finish.
 */
async function finishOrUndo(entries: JournalEntry[], edits: readonly FileEdit[]): Promise<void> {
  let failure: unknown
  try {
    await finishEntries(entries)
    return
  } catch {
    try {
      await finishEntries(entries)
      return
    } catch (error) {
      failure = error
    }
  }
  try {
    await undo(entries, edits)
  } catch {
    getLogger().warn(t('cli.save.deferred', { error: getErrorMessage(failure) }))
    return
  }
  if (failure instanceof UndecidedEdits) {
    throw new SaveConflictError([...failure.edited.keys()].map(shownPath).join(', '))
  }
  if (!(failure instanceof PlacementError)) throw failure
  throw new SyncMessageError(
    syncMessage('domain.list.save.notReplaceable', {
      file: failure.file,
      error: errorParam(failure.cause),
    }),
    { cause: failure },
  )
}

/**
 * Take a committed save back: the files already in place are given their old
 * content by a save of its own, which replaces the journal's record of the first
 * in one step, so a crash leaves one or the other to finish.
 */
async function undo(entries: readonly JournalEntry[], edits: readonly FileEdit[]): Promise<void> {
  const back: FileEdit[] = []
  for (const [index, entry] of entries.entries()) {
    const { before, mode } = edits[index]!
    const current = await readBytes(entry.target)
    // Anything else in the file is someone's edit, or a file the save never reached.
    const written = contentDigest(current) === entry.after || entry.inPlace === true
    if (written && !sameBytes(current, before)) {
      // What is there now, which a copy that was cut off leaves unlike either version.
      back.push({ filePath: entry.target, before: current, after: before, mode })
    }
  }
  if (back.length === 0) await removeJournal()
  else {
    const reversed = await Promise.all(back.map(stageFile))
    try {
      await writeJournal(reversed)
    } catch (error) {
      await discardStaged(reversed)
      throw error
    }
    // From here on the save is undone, whoever finishes that.
    await finishEntries(reversed).catch(() => undefined)
  }
  await discardStaged(entries)
}

function sameBytes(a: Buffer | null, b: Buffer | null): boolean {
  return a === null || b === null ? a === b : a.equals(b)
}

type Respelling = { from: string; to: string }

/** The files a save removes under one spelling and writes under another that names the same file. */
async function findRespelled(writes: FileContents): Promise<Respelling[]> {
  const written = new Map<string, string>()
  for (const [file, content] of writes) if (content !== null) written.set(foldPath(file), file)
  const respelled: Respelling[] = []
  for (const [from, content] of writes) {
    const to = written.get(foldPath(from))
    if (content !== null || to === undefined) continue
    if (await isSameFile(from, to)) respelled.push({ from, to })
  }
  return respelled
}

function foldPath(file: string): string {
  return file.normalize('NFC').toLowerCase()
}

/**
 * Fail as a changed file does when `filePath` no longer holds `expected`, which
 * is what the content about to be written was made from outside this save;
 * `null` is no file.
 */
export async function expectUnchanged(
  files: ReadFiles,
  filePath: string,
  expected: string | null,
): Promise<void> {
  const known = expected === null ? null : withoutBom(expected)
  if ((await files.read(filePath)) !== known) {
    throw new SaveConflictError(workspaceRelative(filePath))
  }
}

/** Commit what a draft read and wrote. */
async function commit({ reads, writes, movedFrom }: Draft): Promise<void> {
  if (writes.size === 0) return
  await withSaveLock(async () => {
    await recoverHoldingLock()
    let edits: FileEdit[] = []
    for (const filePath of new Set([...reads.keys(), ...writes.keys()])) {
      const before = await readBytes(filePath)
      const seen = reads.get(filePath)
      if (seen !== undefined && !sameBytes(before, seen))
        throw new SaveConflictError(workspaceRelative(filePath))
      const after = writes.get(filePath)
      if (after !== undefined && !sameBytes(after, before)) {
        const mode = await existingMode(movedFrom.get(filePath) ?? filePath)
        edits.push({ filePath, before, after, mode })
      }
    }
    // On a file system that ignores case, removing the old spelling of a file the
    // save also writes would remove the file.
    const respelled = await findRespelled(writes)
    const gone = new Set(respelled.map(({ from }) => from))
    edits = edits.filter(({ filePath }) => !gone.has(filePath))
    if (edits.length > 0) {
      const entries = await stageFiles(edits)
      try {
        await writeJournal(entries)
      } catch (error) {
        await discardStaged(entries)
        throw error
      }
      await finishOrUndo(entries, edits)
    }
    // The content is in place under either spelling, so this is only cosmetic.
    for (const { from, to } of respelled) await fs.rename(from, to).catch(() => undefined)
  })
}

/** A save being prepared: the files its steps work on, and what they did. */
type Draft = {
  files: ListFiles
  reads: FileContents
  writes: FileContents
  /** Where a moved file came from, by its new path. */
  movedFrom: Map<string, string>
}

function openDraft(): Draft {
  const reads: FileContents = new Map()
  const writes: FileContents = new Map()
  const movedFrom = new Map<string, string>()
  const contentOf = async (filePath: string): Promise<Buffer | null> => {
    const file = path.resolve(filePath)
    const written = writes.get(file)
    if (written !== undefined) return written
    // Read from disk once: every step works from the same state, which is the
    // one the commit then checks is still there.
    const known = reads.get(file)
    if (known !== undefined) return known
    const content = await readBytes(file)
    reads.set(file, content)
    return content
  }
  const files: ListFiles = {
    read: async (filePath) => decodeText(await contentOf(filePath)),
    write: async (filePath, content) => {
      writes.set(path.resolve(filePath), Buffer.from(content))
    },
    remove: async (filePath) => {
      writes.set(path.resolve(filePath), null)
    },
    move: async (from, to) => {
      const content = await contentOf(from)
      if (content === null) return false
      writes.set(path.resolve(from), null)
      writes.set(path.resolve(to), content)
      movedFrom.set(path.resolve(to), path.resolve(from))
      return true
    },
  }
  return { files, reads, writes, movedFrom }
}

/**
 * Run the steps of a save over a draft and commit what they wrote. A step that
 * throws abandons the save, and so does a file that changed since a step read it
 * ({@link SaveConflictError}): either way nothing on disk has changed. Once this
 * returns the save stands, even if some file could not be put in place yet.
 *
 * The steps must read and write list files only through the draft they are given:
 * what they read from the disk directly is the state from before the save.
 */
export async function saveDraft<T>(steps: (files: ListFiles) => Promise<T>): Promise<T> {
  await recoverSave()
  const draft = openDraft()
  const result = await steps(draft.files)
  await commit(draft)
  return result
}

/** Run the steps of a save and drop what they wrote: what a dry run answers with. */
export async function previewDraft<T>(steps: (files: ListFiles) => Promise<T>): Promise<T> {
  return steps(openDraft().files)
}

/**
 * {@link saveDraft}, prepared once more from the files as they are now when
 * something else wrote one of them meanwhile. For steps that judge what they read
 * and refuse what no longer applies: they run twice then, so they may change
 * nothing but the draft.
 */
export async function saveDraftRetrying<T>(steps: (files: ListFiles) => Promise<T>): Promise<T> {
  try {
    return await saveDraft(steps)
  } catch (error) {
    if (error instanceof SaveConflictError) return saveDraft(steps)
    throw error
  }
}
