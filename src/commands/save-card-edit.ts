import type { LineCombine } from '../changes/deck-combine'
import { emitWarnings, type ScriptingOptions } from '../cli/output'
import {
  combineDeckFile,
  type DeckFileCombine,
  type DeckFileCombineOptions,
} from '../list/deck-combine-file'
import type { ListType } from '../list/list-type'
import { renderSyncMessage } from '../sync/message'
import { saveDraft } from '../save/draft'
import type { ListFiles } from '../save/files'

/** A one-shot command's combine step, as its result and its text line show it. */
export type CommandCombine = {
  /** Spread into the payload: `linesCombined`, or nothing. */
  fields: { linesCombined?: LineCombine[] }
  writtenFiles: string[]
  /** The command's text line with what was combined under it. */
  withNotice: (line: string) => string
}

/** A saved one-shot edit: what the edit answered, and what the save combined after it. */
export type SavedCardEdit<T> = { edited: T; combine: CommandCombine }

/**
 * Save a one-shot card command's edit in one commit with everything that follows
 * from it, combining the identical lines it leaves in a deck
 * ({@link combineDeckFile}) included. Lines left apart because the art could not
 * be read are warned about here.
 */
export async function saveCardEdit<T>(
  type: ListType,
  filePath: string,
  options: DeckFileCombineOptions,
  scripting: ScriptingOptions,
  edit: (files: ListFiles) => Promise<T>,
): Promise<SavedCardEdit<T>> {
  const { edited, combined } = await saveDraft(async (files): Promise<StagedCardEdit<T>> => ({
    edited: await edit(files),
    combined: type === 'deck' ? await combineDeckFile(files, filePath, options) : null,
  }))
  return { edited, combine: reportCombine(combined, scripting) }
}

type StagedCardEdit<T> = { edited: T; combined: DeckFileCombine | null }

function reportCombine(
  combined: DeckFileCombine | null,
  scripting: ScriptingOptions,
): CommandCombine {
  if (combined?.notice === undefined) return NO_COMMAND_COMBINE
  const { linesCombined, writtenFiles } = combined
  const sentence = renderSyncMessage(combined.notice)
  if (linesCombined.length === 0) {
    emitWarnings([sentence], scripting)
    return NO_COMMAND_COMBINE
  }
  return {
    fields: { linesCombined },
    writtenFiles,
    withNotice: (line) => `${line}\n${sentence}`,
  }
}

/** The step of a run that combined nothing: a dry run, a flat list, a deck without duplicates. */
export const NO_COMMAND_COMBINE: CommandCombine = Object.freeze({
  fields: {},
  writtenFiles: [],
  withNotice: (line: string) => line,
})
