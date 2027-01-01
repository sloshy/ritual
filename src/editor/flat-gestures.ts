/**
 * The flat-list editors' per-card gestures (collections and wanted lists),
 * each run over an edit transaction (`edit-transaction.ts`): the quantity
 * steppers, their bulk forms over a selection, and a move to another list.
 * Pure: every entry is read from the transaction's own data by its `&N`,
 * never from a render or selection snapshot, so a gesture of several steps
 * sees what the steps before it did.
 *
 * A flat list holds one entry per copy, each under its own `&N`. A gesture
 * aimed at a tile without one names no line ({@link lineOfTile}) and is refused.
 */

import { movedCopyFromLine, type ListRef } from '../changes/change-event'
import type { MovePrinting } from '../list-view/printing-prompt'
import type { EditTransaction } from './edit-transaction'
import { NO_LINE, type EventOutcome, type Refused } from './editor-model'
import { addCopies, lineOfTile, type AddCopiesOutcome } from './edit-gestures'
import type { FlatEntry, FlatPrintingOf } from './flat-entry'
import { OWN_PRINTING, movePrintingOf } from './move-printing'
import { hasSpecificPrinting } from '../card/card-printing'

/** A flat list's transaction. */
export type FlatTx<E extends FlatEntry> = EditTransaction<E[], E>

/** Which entry a stepper names: its card and its `&N` (none for an entry without one). */
export type FlatEntryRef = {
  readonly cardName: string
  readonly cardId: number | undefined
}

/** A selected tile as the bulk gestures take it: its card and every copy's `&N`. */
export type FlatTileRef = { readonly name: string; readonly cardIds: readonly number[] }

/**
 * The entry `ref` names now: the one carrying its `&N` while it is still a
 * copy of the card ({@link lineOfTile}). An id whose entry is gone, or names
 * another card now, names none, and so does a ref without an id.
 */
export function flatEntryOf<E extends FlatEntry>(
  entries: readonly E[],
  ref: FlatEntryRef,
): E | undefined {
  return lineOfTile(entries, ref.cardName, ref.cardId)
}

/** The entry a tile's or a dialog's ref names now, whatever it was called when the ref was taken. */
function heldEntry<E extends FlatEntry>(tx: FlatTx<E>, ref: FlatEntryRef): E | undefined {
  return flatEntryOf(tx.data, { cardName: ref.cardName, cardId: tx.currentId(ref.cardId) })
}

/**
 * Add another copy of an entry: a new entry with its own `&N`, the entry's
 * printing, override and tags (a copy of a `[proxy]` card is a proxy, which is
 * also what keeps increment and decrement opposites) and no custom art (the
 * entry's own art is its line's). Refused (`NO_LINE`) when the entry
 * is gone.
 */
export function incrementFlatCard<E extends FlatEntry>(
  tx: FlatTx<E>,
  ref: FlatEntryRef,
  printingOf: FlatPrintingOf<E>,
): AddCopiesOutcome | Refused {
  const entry = heldEntry(tx, ref)
  if (entry === undefined) return NO_LINE
  return addCopies(tx, {
    cardName: ref.cardName,
    printing: printingOf(entry),
    labels: entry.labels,
    tags: entry.tags,
    art: null,
    copies: 1,
  })
}

/**
 * Remove one entry. The removal carries the entry's id, printing, override
 * and tags (a re-add under different ones is not this removal undone), and
 * the entry itself for the undo entry.
 */
export function decrementFlatCard<E extends FlatEntry>(
  tx: FlatTx<E>,
  ref: FlatEntryRef,
  printingOf: FlatPrintingOf<E>,
): EventOutcome {
  const entry = heldEntry(tx, ref)
  if (entry === undefined) return NO_LINE
  return tx.removeCard(
    ref.cardName,
    { ...printingOf(entry), cardId: entry.cardId, labels: entry.labels, tags: entry.tags },
    { removedCardData: { ...entry } },
  )
}

/** The first of a tile's copies the list still holds. */
export function firstHeldId<E extends FlatEntry>(
  tx: FlatTx<E>,
  tile: FlatTileRef,
): number | undefined {
  return tile.cardIds.find((cardId) => heldEntry(tx, { cardName: tile.name, cardId }) !== undefined)
}

/** One more copy of each tile: of the first of its copies the list still holds. */
export function addCopyOfEach<E extends FlatEntry>(
  tx: FlatTx<E>,
  tiles: readonly FlatTileRef[],
  printingOf: FlatPrintingOf<E>,
): void {
  for (const tile of tiles) {
    const cardId = firstHeldId(tx, tile)
    if (cardId !== undefined) incrementFlatCard(tx, { cardName: tile.name, cardId }, printingOf)
  }
}

/** One copy fewer of each tile: the first of its copies the list still holds. */
export function removeCopyOfEach<E extends FlatEntry>(
  tx: FlatTx<E>,
  tiles: readonly FlatTileRef[],
  printingOf: FlatPrintingOf<E>,
): void {
  for (const tile of tiles) {
    const cardId = firstHeldId(tx, tile)
    if (cardId !== undefined) decrementFlatCard(tx, { cardName: tile.name, cardId }, printingOf)
  }
}

/**
 * Every copy of each tile the list still holds. Returns the copies removed per
 * tile, in the tiles' order.
 */
export function removeAllOf<E extends FlatEntry>(
  tx: FlatTx<E>,
  tiles: readonly FlatTileRef[],
  printingOf: FlatPrintingOf<E>,
): readonly number[] {
  return tiles.map((tile) => {
    let removed = 0
    for (const cardId of tile.cardIds) {
      const outcome = decrementFlatCard(tx, { cardName: tile.name, cardId }, printingOf)
      if (outcome.kind !== 'refused') removed++
    }
    return removed
  })
}

/**
 * Move copies into another list: one `move-from` per id, each for the entry
 * that id names now, with its tags, carried labels (its override applied to
 * the list's default) and note. The printing is decided per copy
 * ({@link movePrintingOf}): a copy that pins one always sends its own; a copy
 * without one takes the pick, and with no pick (`own`) it is skipped when the
 * destination is a collection, which needs a printing. An id whose entry is
 * gone or names another card is skipped, as is a copy the engine refuses:
 * each copy is its own entry. Returns how many moved.
 */
export function moveFlatCopiesToList<E extends FlatEntry>(
  tx: FlatTx<E>,
  cardName: string,
  cardIds: readonly number[],
  dest: ListRef,
  decided: MovePrinting,
): number {
  let moved = 0
  for (const cardId of cardIds) {
    const entry = heldEntry(tx, { cardName, cardId })
    if (entry === undefined) continue
    const pins = hasSpecificPrinting(entry)
    if (!pins && decided.kind === 'own' && dest.type === 'collection') continue
    const outcome = tx.moveCardToList(cardName, dest, {
      ...movePrintingOf(entry, pins ? OWN_PRINTING : decided),
      ...movedCopyFromLine(entry, tx.listLabels),
      cardId: entry.cardId,
    })
    if (outcome.kind !== 'refused') moved++
  }
  return moved
}
