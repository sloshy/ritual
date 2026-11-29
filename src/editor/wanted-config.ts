import type { WantedListCardEntry } from '../list/site-data'
import { printingRetarget } from './printing-retarget'
import type { ChangePrintingRequest, ListModelOps } from './editor-config'
import type { EditTransaction } from './edit-transaction'
import type { FlatPrinting } from './flat-list-controller'
import { flatModelOps } from './flat-model-ops'

/** Printing fields logged when a wanted entry is added/removed (wanted lists carry no condition). */
export function wantedPrintingOf(entry: WantedListCardEntry): FlatPrinting {
  return {
    set: entry.set,
    collectorNumber: entry.collectorNumber,
    finish: entry.finish,
    language: entry.language,
  }
}

/**
 * Apply a "change printing" action to a wanted list. Each row is a single entry,
 * so this simply retargets that entry with one set-printing change. Wanted-list
 * entries carry no condition, so none is set here.
 */
export function applyWantedChangePrinting<TCardEntry>(
  tx: EditTransaction<WantedListCardEntry[], TCardEntry>,
  request: ChangePrintingRequest,
): void {
  const { target, options } = request
  const cardId = target.cardIds[0]
  if (cardId === undefined) return
  // Wanted lines carry no condition, so the comparison names none.
  const retarget = printingRetarget(target, options, 'ignore-condition')
  if (retarget === null) return
  tx.setPrinting(target.cardName, retarget.newPrinting, cardId)
}

/** A wanted list's half of the model ops. */
export const WANTED_MODEL_OPS: ListModelOps<WantedListCardEntry[]> =
  flatModelOps<WantedListCardEntry>()
