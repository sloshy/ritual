/**
 * The printing a move to another list records for one line. Plain: both
 * gesture modules use it.
 */

import type { PrintingTuple } from '../changes/change-event'
import { storedLanguage } from '../card/card-language'
import type { BulkMoveStep, MovePrinting } from '../list-view/printing-prompt'
import type { TransactResult } from './editor-config'

/** A move that takes the line's own printing. */
export const OWN_PRINTING: MovePrinting = Object.freeze({ kind: 'own' })

/**
 * What a move of `line` records, read from the line as the transaction holds
 * it: its own printing (set, collector number, finish, condition, language)
 * for `own`, so a name-only line stays name-only and a snapshot taken before
 * the line changed never rides along; for `picked`, the pick with the line's
 * condition, and the pick's language when it has one (a printing that exists
 * only in that language), else the line's own. English is recorded as no
 * language, as the line is written: an entry resolves `en` on load.
 */
export function movePrintingOf(line: PrintingTuple, printing: MovePrinting): PrintingTuple {
  if (printing.kind === 'own') {
    return {
      set: line.set,
      collectorNumber: line.collectorNumber,
      finish: line.finish,
      condition: line.condition,
      language: storedLanguage(line.language),
    }
  }
  const { tuple } = printing
  return {
    ...tuple,
    condition: line.condition,
    language: storedLanguage(tuple.language ?? line.language),
  }
}

/**
 * What one card's move to another list came to, from the transaction that ran
 * it (its result is the number of copies moved): not run means the list
 * changed since the move began (`stale`, the run stops); no copy moved means
 * the line is gone, renamed, has no id or was refused (`skipped`, the run goes
 * on); any copy moved is `moved`, so a flat tile of which only some copies
 * moved counts as moved.
 */
export function moveStepOf(result: TransactResult<number>): BulkMoveStep {
  if (result.kind === 'not-run') return 'stale'
  return result.result > 0 ? 'moved' : 'skipped'
}
