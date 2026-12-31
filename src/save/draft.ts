/**
 * A save as one unit: its steps read and write a draft, and the disk sees all of
 * it or none.
 *
 * A draft answers a read with what an earlier step wrote, so steps that read back
 * a file they just changed work as they do on the disk. Committing it stages every
 * file beside its target, records the commit in the journal (`journal.ts`), and
 * only then puts the files in place. A failure before the journal leaves nothing
 * changed; one after it is finished by `recover.ts`.
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { workspaceRelative } from '../config/base-dir'
import { t } from '../i18n/t'
import { hasErrorCode } from '../util/errno'
import { getErrorMessage } from '../util/errors'
import { getLogger } from '../util/logger'
import { SaveConflictError } from './conflict'
import { writeDurably } from './durable'
import { diskFiles, type ListFiles } from './files'
import { contentDigest, writeJournal, type JournalEntry } from './journal'
import { withSaveLock } from './lock'
import { finishEntries, recoverHoldingLock, recoverSave } from './recover'

/** The staged files' name, which the managed `.gitignore` excludes. */
const STAGED_MARK = '.ritual-save-'
export const STAGED_FILES_PATTERN = `*${STAGED_MARK}*`

/** `null` content is a file that is not there, or is to be deleted. */
type FileContents = Map<string, string | null>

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

/** Delete staged files a run that died before its commit point left in `directory`. */
async function removeOrphans(directory: string): Promise<void> {
  const names = await fs.readdir(directory)
  for (const name of names) {
    if (name.includes(STAGED_MARK)) await fs.rm(path.join(directory, name), { force: true })
  }
}

/** One file a save changes; `null` is no file, before or after. */
type FileEdit = { filePath: string; before: string | null; after: string | null }

/** Write one file's new content beside its target, ready to be renamed over it. */
async function stageFile({
  filePath,
  before: old,
  after: content,
}: FileEdit): Promise<JournalEntry> {
  const before = contentDigest(old)
  // A deletion takes the link itself, as `unlink` does.
  if (content === null) return { target: filePath, temp: null, before, after: null }
  const target = await resolveTarget(filePath)
  const mode = await existingMode(target)
  const temp = `${target}${STAGED_MARK}${randomUUID().slice(0, 8)}`
  await writeDurably(temp, content, mode)
  return { target, temp, before, after: contentDigest(content) }
}

/** Stage every file, or leave none behind. */
async function stageFiles(edits: readonly FileEdit[]): Promise<JournalEntry[]> {
  const directories = new Set(edits.map(({ filePath }) => path.dirname(filePath)))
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

/** The save stands but is not all in place: finish it now, or say who will. */
async function finishOrDefer(entries: JournalEntry[]): Promise<void> {
  try {
    await finishEntries(entries)
  } catch {
    try {
      await finishEntries(entries)
    } catch (error) {
      getLogger().warn(t('cli.save.deferred', { error: getErrorMessage(error) }))
    }
  }
}

/** Commit what a draft read and wrote. */
async function commit(reads: FileContents, writes: FileContents): Promise<void> {
  if (writes.size === 0) return
  await withSaveLock(async () => {
    await recoverHoldingLock()
    const edits: FileEdit[] = []
    for (const filePath of new Set([...reads.keys(), ...writes.keys()])) {
      const before = await diskFiles.read(filePath)
      const seen = reads.get(filePath)
      if (seen !== undefined && before !== seen)
        throw new SaveConflictError(workspaceRelative(filePath))
      const after = writes.get(filePath)
      if (after !== undefined && after !== before) edits.push({ filePath, before, after })
    }
    if (edits.length === 0) return
    const entries = await stageFiles(edits)
    try {
      await writeJournal(entries)
    } catch (error) {
      await discardStaged(entries)
      throw error
    }
    await finishOrDefer(entries)
  })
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
  const reads: FileContents = new Map()
  const writes: FileContents = new Map()
  const files: ListFiles = {
    read: async (filePath) => {
      const file = path.resolve(filePath)
      const written = writes.get(file)
      if (written !== undefined) return written
      // Read from disk once: every step works from the same state, which is the
      // one the commit then checks is still there.
      const known = reads.get(file)
      if (known !== undefined) return known
      const content = await diskFiles.read(file)
      reads.set(file, content)
      return content
    },
    write: async (filePath, content) => {
      writes.set(path.resolve(filePath), content)
    },
    remove: async (filePath) => {
      writes.set(path.resolve(filePath), null)
    },
  }
  const result = await steps(files)
  await commit(reads, writes)
  return result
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
