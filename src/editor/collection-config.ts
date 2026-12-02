import type { CollectionCardEntry } from '../list/site-data'
import { printingRetarget } from './printing-retarget'
import type { ChangePrintingRequest, ListModelOps } from './editor-config'
import type { EditTransaction } from './edit-transaction'
import type { FlatEditorKind, FlatPrinting } from './flat-entry'
import { applyChangeToCollection } from '../changes/collection-changes'
import { storedLanguage } from '../card/card-language'
import { flatModelOps } from './flat-model-ops'

/** Printing fields logged when a collection entry is added/removed (includes condition). */
export function collectionPrintingOf(entry: CollectionCardEntry): FlatPrinting {
  return {
    set: entry.set,
    collectorNumber: entry.collectorNumber,
    finish: entry.finish,
    condition: entry.condition,
    // Entries resolve language on load, so `en` is stored explicitly; fold it
    // back to the written-value shape (omitted means English) for the change log.
    language: storedLanguage(entry.language),
  }
}

/**
 * Apply a "change printing" action to a collection. Each grouped copy is its own
 * single-card entry, so this retargets the first `count` entries of the tile's
 * group, recording one set-printing change per entry. Untouched copies keep the
 * old printing and re-group into a separate tile. Answers false at the first
 * refused copy, and for a target without ids; nothing to change answers true.
 */
export function applyCollectionChangePrinting<TCardEntry>(
  tx: EditTransaction<CollectionCardEntry[], TCardEntry>,
  request: ChangePrintingRequest,
): boolean {
  const { target, count, options } = request
  // A tile without an id is not edited.
  if (target.cardIds.length === 0) return false
  const retarget = printingRetarget(target, options, 'compare-condition')
  if (retarget === null) return true
  const n = Math.min(Math.max(count, 1), target.cardIds.length)
  for (const cardId of target.cardIds.slice(0, n)) {
    const set = tx.setPrinting(target.cardName, retarget.newPrinting, cardId)
    if (set.kind === 'refused') return false
  }
  return true
}

/** A collection's half of the model ops. */
export const COLLECTION_MODEL_OPS: ListModelOps<CollectionCardEntry[]> =
  flatModelOps<CollectionCardEntry>()

/** What a collection contributes to its editor, in every host. */
export const COLLECTION_EDITOR_KIND: FlatEditorKind<CollectionCardEntry> = {
  listType: 'collection',
  model: COLLECTION_MODEL_OPS,
  applyChangePrinting: applyCollectionChangePrinting,
  applyChange: applyChangeToCollection,
  printingOf: collectionPrintingOf,
}
