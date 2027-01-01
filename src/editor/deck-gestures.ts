/**
 * The deck editor's per-card gestures, each run over an edit transaction
 * (`edit-transaction.ts`): the quantity steppers, the commander toggles, a
 * label pick and a move to another list. Pure: every line is read from the
 * transaction's own data by the tile's `&N` ({@link deckLineOf}), never from a
 * render or selection snapshot, so a gesture of several steps sees what the
 * steps before it did.
 *
 * A deck holds every copy of a line under one `&N`, so a tile is one line and
 * its id names it; two lines of the same card are two tiles with two ids. A
 * line can reach the editor without an id (the load route reads the file as
 * it is, and a line added by hand since the ids were last assigned has none);
 * the editor does not edit it (`lineOfTile`): every gesture aimed at its tile
 * is refused.
 */

import type { Card } from '../card/card'
import { overrideForChoice, type CardLabel, type CardLabelTarget } from '../card/card-labels'
import type { DeckData } from '../list/deck'
import { movedCopyFromLine, type ChangeInput, type ListRef } from '../changes/change-event'
import type { MovePrinting } from '../list-view/printing-prompt'
import type { EditTransaction } from './edit-transaction'
import { NO_LINE, type EditorModelOps, type EventOutcome, type LatestOutcome } from './editor-model'
import { lineOfTile } from './edit-gestures'
import { movePrintingOf } from './move-printing'

/** A deck transaction. */
export type DeckTx = EditTransaction<DeckData, Card>

/** A gesture that found nothing to change: nothing recorded. */
export type Unchanged = { kind: 'unchanged' }

const UNCHANGED: Unchanged = Object.freeze({ kind: 'unchanged' })

/**
 * The line a tile names now: the line carrying the tile's `&N` and its name
 * (`lineOfTile`). A line removed since the tile or selection was read names
 * nothing, rather than another line of the same card, and a tile without an
 * id names nothing.
 */
export function deckLineOf(
  deck: DeckData,
  cardName: string,
  cardId: number | undefined,
): Card | undefined {
  return lineOfTile(
    deck.sections.flatMap((section) => section.cards),
    cardName,
    cardId,
  )
}

/**
 * Add one copy to the tile's line. The copy carries the line's override and
 * tags: both are part of a card's identity, and an add that claimed none would
 * not be the opposite of the matching decrement.
 */
export function incrementDeckCard(
  tx: DeckTx,
  cardName: string,
  cardId: number | undefined,
): EventOutcome {
  const line = deckLineOf(tx.data, cardName, tx.currentId(cardId))
  if (line === undefined) return NO_LINE
  return tx.addCard(cardName, { cardId: line.cardId, labels: line.labels, tags: line.tags })
}

/**
 * Take one copy off the tile's line. The removal carries the line's override
 * and tags (a re-add under different ones is not this removal undone), and
 * the line itself when this is its last copy, for the undo entry.
 */
export function decrementDeckCard(
  tx: DeckTx,
  cardName: string,
  cardId: number | undefined,
): EventOutcome {
  const line = deckLineOf(tx.data, cardName, tx.currentId(cardId))
  if (line === undefined) return NO_LINE
  return tx.removeCard(
    cardName,
    { cardId: line.cardId, labels: line.labels, tags: line.tags },
    { removedCardData: line.quantity <= 1 ? { ...line } : undefined },
  )
}

/**
 * Take `copies` off the tile's line, at most as many as the line holds now:
 * the whole line by default; a selection passes the copies it holds. Stops at
 * the first refused copy; returns how many were removed.
 */
export function removeDeckLine(
  tx: DeckTx,
  cardName: string,
  cardId: number | undefined,
  copies: number = Number.POSITIVE_INFINITY,
): number {
  const line = deckLineOf(tx.data, cardName, tx.currentId(cardId))
  if (line === undefined) return 0
  const take = Math.min(copies, line.quantity)
  let removed = 0
  for (let i = 0; i < take; i++) {
    if (decrementDeckCard(tx, cardName, line.cardId).kind === 'refused') break
    removed++
  }
  return removed
}

/** The event that makes a line a commander, or takes it out of the commander section. */
function commanderEvent(cardName: string, cardId: number, commander: boolean): ChangeInput {
  return { action: commander ? 'set-commander' : 'unset-commander', cardName, cardId }
}

/**
 * Whether `event` leaves the tile's line in the section it is in, read off the
 * reducer itself (`set-commander` moves a line into the commander section
 * unless it is there already, `unset-commander` out of it): the section the
 * line is in before and after the event is applied. Null when the reducer
 * refuses the event.
 */
function leavesSection<TData>(
  data: TData,
  ops: EditorModelOps<TData>,
  listLabels: readonly CardLabel[] | undefined,
  event: ChangeInput,
  cardName: string,
  cardId: number | undefined,
): boolean | null {
  let missed = false
  const after = ops.applyChange(data, event, { listLabels, onMiss: () => (missed = true) })
  if (missed) return null
  return ops.findSection(after, cardName, cardId) === ops.findSection(data, cardName, cardId)
}

/**
 * Whether the tile's line ({@link deckLineOf}) is a commander as the reducer
 * reads the deck's sections: a `set-commander` would leave it where it is.
 */
export function isInCommanderSection(
  deck: DeckData,
  ops: EditorModelOps<DeckData>,
  listLabels: readonly CardLabel[] | undefined,
  cardName: string,
  cardId: number | undefined,
): boolean {
  if (cardId === undefined || deckLineOf(deck, cardName, cardId) === undefined) return false
  const event = commanderEvent(cardName, cardId, true)
  return leavesSection(deck, ops, listLabels, event, cardName, cardId) === true
}

/**
 * Make the tile's line a commander (`commander: true`) or take it out of the
 * commander section. The tile's id names the line, and a line already where
 * it is asked to go (the reducer would leave it in its section) records
 * nothing. Refused (`NO_LINE`) for a tile whose line is gone or has no id.
 */
export function setDeckCommander(
  tx: DeckTx,
  cardName: string,
  tileId: number | undefined,
  commander: boolean,
): EventOutcome | Unchanged {
  const cardId = tx.currentId(tileId)
  if (cardId === undefined || deckLineOf(tx.data, cardName, cardId) === undefined) return NO_LINE
  const event = commanderEvent(cardName, cardId, commander)
  if (leavesSection(tx.data, tx.ops, tx.listLabels, event, cardName, cardId) === true) {
    return UNCHANGED
  }
  return tx.addChange(event)
}

/**
 * Give the tile's line the picked label state: the minimal override for it
 * under the deck's default labels, or the clear for "Use list default". It
 * consolidates against the line's own original, so restoring a card's
 * original label cancels the pending change.
 */
export function setDeckLabel(
  tx: DeckTx,
  cardName: string,
  cardId: number | undefined,
  target: CardLabelTarget,
): LatestOutcome {
  if (deckLineOf(tx.data, cardName, tx.currentId(cardId)) === undefined) return NO_LINE
  return tx.setLabel(cardName, overrideForChoice(target, tx.listLabels), cardId)
}

/**
 * Move `copies` of the tile's line into another list, at most as many as the
 * line holds now: the whole line by default; a selection passes the copies it
 * holds. One `move-from` per copy, all under the line's id, each with the
 * printing `decided` makes of the line ({@link movePrintingOf}), its tags,
 * carried labels (its override applied to the deck's default) and note. Stops
 * at the first refused copy; returns how many moved.
 */
export function moveDeckLineToList(
  tx: DeckTx,
  cardName: string,
  cardId: number | undefined,
  dest: ListRef,
  decided: MovePrinting,
  copies: number = Number.POSITIVE_INFINITY,
): number {
  const line = deckLineOf(tx.data, cardName, tx.currentId(cardId))
  if (line === undefined) return 0
  const printing = movePrintingOf(line, decided)
  const copy = movedCopyFromLine(line, tx.listLabels)
  const take = Math.min(copies, line.quantity)
  let moved = 0
  for (let i = 0; i < take; i++) {
    const outcome = tx.moveCardToList(cardName, dest, { ...printing, ...copy, cardId: line.cardId })
    if (outcome.kind === 'refused') break
    moved++
  }
  return moved
}
