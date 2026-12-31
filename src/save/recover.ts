/**
 * Finishing a save that was committed but not completely put in place: the
 * second half of `draft.ts`, which a crash, a full disk or a locked file can
 * leave to a later process.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { t } from '../i18n/t'
import { errorParam, syncMessage, SyncMessageError } from '../sync/message'
import { renameWithRetry } from '../util/atomic-write'
import { COMMAND, commandLine } from '../util/cli-tokens'
import { hasErrorCode } from '../util/errno'
import { getErrorMessage } from '../util/errors'
import { getLogger } from '../util/logger'
import { backUpFiles } from '../util/safekeeping'
import { syncDirectory, writeDurably } from './durable'
import { diskFiles } from './files'
import {
  contentDigest,
  readJournal,
  removeJournal,
  shownPath,
  writeJournal,
  type JournalEntry,
} from './journal'
import { withSaveLock } from './lock'

/**
 * Which version was chosen for files edited since the save, by target. Each
 * answer holds only for the content that was asked about.
 */
type Answers = Map<string, { choice: ConflictChoice; digest: string | null }>

/** A file edited since the save, with the version chosen for it. */
type AnsweredEdit = { entry: JournalEntry; choice: ConflictChoice }

/** Which version of a file to keep when it was edited after the save that would replace it. */
export type ConflictChoice = 'edited' | 'saved'

/** Ask which version of `file` (workspace-relative) to keep; `undefined` decides nothing. */
export type ResolveConflict = (file: string) => Promise<ConflictChoice | undefined>

/** Whether a committed save is still waiting to be finished. */
export async function hasUnfinishedSave(): Promise<boolean> {
  return (await readJournal()) !== null
}

type EntryState = 'done' | 'waiting' | 'edited' | 'lost'

/** Where one file of an unfinished save stands, holding `current` now. */
async function entryState(entry: JournalEntry, current: string | null): Promise<EntryState> {
  if (entry.temp === null) {
    if (current === null) return 'done'
    return current === entry.before ? 'waiting' : 'edited'
  }
  const staged = (await diskFiles.read(entry.temp)) !== null
  if (!staged) {
    // The staged file is used up by the rename, so whatever the target holds now
    // came later. But when it holds the old content, or nothing, the staged file
    // was deleted by someone else (or the journal's paths lead nowhere), and the
    // new content is gone with it.
    const unwritten = current === null || current === entry.before
    return unwritten && entry.before !== entry.after ? 'lost' : 'done'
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

/** A file of a save that could not be put in place, and why. */
export class PlacementError extends Error {
  readonly file: string

  constructor(entry: JournalEntry, cause: unknown) {
    super(getErrorMessage(cause), { cause })
    this.name = 'PlacementError'
    this.file = shownPath(entry.target)
  }
}

/** Files of an unfinished save that were edited since, with no answer on which version to keep. */
export class UndecidedEdits extends SyncMessageError {
  readonly edited: ReadonlyMap<string, string | null>

  constructor(edited: ReadonlyMap<string, string | null>) {
    const files = [...edited.keys()].map(shownPath).join(', ')
    super(
      syncMessage('domain.list.save.recoveryConflict', {
        files,
        command: commandLine(COMMAND.lists),
      }),
    )
    this.name = 'UndecidedEdits'
    this.edited = edited
  }
}

/** Files of an unfinished save whose new content is gone, so the save cannot be finished. */
export class LostContentError extends Error {
  readonly files: readonly string[]

  constructor(entries: readonly JournalEntry[]) {
    const files = entries.map(({ target }) => shownPath(target))
    super(t('cli.save.contentGone', { files: files.join(', ') }))
    this.name = 'LostContentError'
    this.files = files
  }
}

/**
 * Put every file of a committed save in place, then drop the journal. The caller
 * holds the save lock. Safe to run again after stopping anywhere.
 *
 * Nothing is put in place unless all of it can be: a file edited since the save
 * and not answered for throws {@link UndecidedEdits}, and one whose new content
 * is gone throws {@link LostContentError}.
 */
export async function finishEntries(
  entries: JournalEntry[],
  answers: Answers = new Map(),
): Promise<void> {
  const lost: JournalEntry[] = []
  const undecided = new Map<string, string | null>()
  const pending: JournalEntry[] = []
  const answered: AnsweredEdit[] = []
  const torn: string[] = []
  for (const entry of entries) {
    const current = contentDigest(await diskFiles.read(entry.target))
    const state = await entryState(entry, current)
    if (state === 'waiting') pending.push(entry)
    if (state === 'lost') lost.push(entry)
    // A copy that was cut off and an edit made since look the same.
    const known = current === null || current === entry.before || current === entry.after
    if (state === 'waiting' && !known) torn.push(entry.target)
    if (state !== 'edited') continue
    const answer = answers.get(entry.target)
    if (answer?.digest === current) answered.push({ entry, choice: answer.choice })
    else undecided.set(entry.target, current)
  }
  if (lost.length > 0) throw new LostContentError(lost)
  if (undecided.size > 0) throw new UndecidedEdits(undecided)
  if (torn.length > 0) await backUpFiles(torn, 'save-conflict')
  for (const { entry, choice } of answered) {
    if (await settleEdited(entry, choice)) pending.push(entry)
  }
  for (const entry of pending) {
    try {
      await putInPlace(entry, entries)
    } catch (error) {
      throw new PlacementError(entry, error)
    }
  }
  await Promise.all(
    [...new Set(entries.map(({ target }) => path.dirname(target)))].map(syncDirectory),
  )
  await removeJournal()
}

/**
 * Finish the workspace's unfinished save, if there is one, and say so. Runs
 * before anything reads the lists: they hold part of a save until it has.
 *
 * The save lock is not held while `resolve` waits for the user, and the files are
 * looked at again once it has answered.
 */
export async function recoverSave(resolve?: ResolveConflict): Promise<void> {
  const answers: Answers = new Map()
  while (await hasUnfinishedSave()) {
    try {
      await withSaveLock(() => recoverHoldingLock(answers))
      return
    } catch (error) {
      if (!(error instanceof UndecidedEdits) || resolve === undefined) throw error
      for (const [target, digest] of error.edited) {
        const choice = await resolve(shownPath(target))
        if (choice === undefined) throw error
        answers.set(target, { choice, digest })
      }
    }
  }
}

/** {@link recoverSave} for a caller that holds the save lock. */
export async function recoverHoldingLock(answers?: Answers): Promise<void> {
  // Read again: the process that was saving may have finished meanwhile.
  const entries = await readJournal()
  if (entries === null) return
  try {
    await finishEntries(entries, answers)
  } catch (error) {
    if (error instanceof LostContentError) return abandonSave(entries, error)
    if (!(error instanceof PlacementError)) throw error
    throw new SyncMessageError(
      syncMessage('domain.list.save.recoveryFailed', {
        file: error.file,
        error: errorParam(error.cause),
        command: commandLine(COMMAND.lists),
      }),
      { cause: error },
    )
  }
  getLogger().warn(t('cli.save.recovered', { count: entries.length }))
}

/**
 * Give up a save that can no longer be finished, leaving every file as it is:
 * installing what is left of it would set, say, a new changelog beside an old
 * list. What was left goes to `.backups/`.
 */
async function abandonSave(entries: JournalEntry[], { files }: LostContentError): Promise<void> {
  const staged = entries.flatMap(({ temp }) => (temp === null ? [] : [temp]))
  const folder = await backUpFiles(staged, 'save-unfinished')
  await removeJournal()
  for (const temp of staged) await fs.rm(temp, { force: true })
  getLogger().warn(
    t('cli.save.abandoned', {
      lost: files.join(', '),
      files: entries.map(({ target }) => shownPath(target)).join(', '),
      kept: folder === null ? 'no' : 'yes',
      folder: folder === null ? '' : shownPath(folder),
    }),
  )
}
