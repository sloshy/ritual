import type { LineCombine } from '../changes/deck-combine'
import { emitWarnings, type ScriptingOptions } from '../cli/output'
import { combineDeckFile, type DeckFileCombineOptions } from '../list/deck-combine-file'
import type { ListType } from '../list/list-type'
import { renderSyncMessage } from '../sync/message'
import { directFiles } from '../save/files'

/** A one-shot command's combine step, as its result and its text line show it. */
export type CommandCombine = {
  /** Spread into the payload: `linesCombined`, or nothing. */
  fields: { linesCombined?: LineCombine[] }
  writtenFiles: string[]
  /** The command's text line with what was combined under it. */
  withNotice: (line: string) => string
}

/**
 * Combine the identical lines a one-shot card command left in the deck it just
 * wrote ({@link combineDeckFile}); any other list has none. Lines left apart
 * because the art could not be read are warned about here.
 */
export async function combineAfterEdit(
  type: ListType,
  filePath: string,
  options: DeckFileCombineOptions,
  scripting: ScriptingOptions,
): Promise<CommandCombine> {
  if (type !== 'deck') return NO_COMMAND_COMBINE
  const { linesCombined, writtenFiles, notice } = await combineDeckFile(
    directFiles,
    filePath,
    options,
  )
  if (notice === undefined) return NO_COMMAND_COMBINE
  const sentence = renderSyncMessage(notice)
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
