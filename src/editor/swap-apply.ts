/**
 * The "Swap Printings" wizard's planned moves, recorded over one edit
 * transaction. Plain: the controller runs it inside its transaction and
 * publishes only when every op took effect.
 */

import type { EntryWithCardId } from '../card/card-id'
import type { ChangeAction } from '../changes/change-event'
import { isPlaceholderId } from '../changes/change-event-decode'
import type { EditTransaction } from './edit-transaction'
import type { SwapMove } from './swap-printings'
import { swapMovesToChanges, type SwapListKind } from './swap-targets'

/** What a list type contributes to recording a swap: each probe reads the transaction as the ops before it left it. */
export type SwapOpDeps<TData, TCardEntry> = {
  kind: SwapListKind
  /** Copies the line with this id holds (a deck line's quantity). Consulted for a deck only; a flat list's answer is unused. */
  quantityOf: (tx: EditTransaction<TData, TCardEntry>, cardId: number) => number
  /**
   * The standing line an arriving copy of `move`'s printing would merge onto
   * (see `SwapApplyContext.mergeLine`). A flat-list host answers null.
   */
  mergeLine: (
    tx: EditTransaction<TData, TCardEntry>,
    move: SwapMove,
    copyIndex: number,
    keptApart: ReadonlySet<number>,
  ) => EntryWithCardId | null
  /** See `SwapApplyContext.pinConvertsInPlace`. A flat host answers true. */
  pinConvertsInPlace: (
    tx: EditTransaction<TData, TCardEntry>,
    move: SwapMove,
    copyIndex: number,
    lineId: number,
  ) => boolean
}

/** The actions that bring a copy to a line or take one off it, and leave what the line is alone. */
const COPY_ACTIONS = new Set<ChangeAction>(['add', 'remove', 'move-from', 'move-to'])

/**
 * The lines no copy moved in may join. An unsaved one that a pending move started
 * may hold a copy wearing art. One with a pending edit looks like the copy only
 * while that edit stands: changed or undone later, it would leave the move naming
 * a line it does not match when the save replays the two.
 */
function linesKeptApart<TData, TCardEntry>(tx: EditTransaction<TData, TCardEntry>): Set<number> {
  return new Set(
    tx.changes.flatMap((change) => {
      if (!('cardId' in change) || change.cardId === undefined) return []
      const startedByMove = change.action === 'move-to' && isPlaceholderId(change.cardId)
      return startedByMove || !COPY_ACTIONS.has(change.action) ? [change.cardId] : []
    }),
  )
}

/** `move` naming this list's lines by what they are called now: a save may have landed while the wizard was open. */
function withCurrentIds<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  move: SwapMove,
): SwapMove {
  const current = (ids: readonly (number | undefined)[]): (number | undefined)[] =>
    ids.map((id) => tx.currentId(id))
  // An `in` move's sources are another list's lines; its pins are this one's.
  return move.direction === 'out'
    ? { ...move, sourceCardIds: current(move.sourceCardIds) }
    : move.pinsCardIds === undefined
      ? move
      : { ...move, pinsCardIds: current(move.pinsCardIds) }
}

/**
 * Record the planned moves' ops one at a time, each before the next is
 * produced (the probes see what the ops before it did). Answers false at the
 * first op the engine refuses: the swap is applied whole or not at all, so
 * the caller does not keep the transaction then.
 */
export function applySwapOps<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  moves: readonly SwapMove[],
  deps: SwapOpDeps<TData, TCardEntry>,
): boolean {
  const ops = swapMovesToChanges(
    moves.map((move) => withCurrentIds(tx, move)),
    {
      kind: deps.kind,
      allocateId: () => tx.allocateId(),
      quantityOf: (cardId) => deps.quantityOf(tx, cardId),
      mergeLine: (move, copyIndex, keptApart) => deps.mergeLine(tx, move, copyIndex, keptApart),
      keptApart: linesKeptApart(tx),
      pinConvertsInPlace: (move, copyIndex, lineId) =>
        deps.pinConvertsInPlace(tx, move, copyIndex, lineId),
    },
  )
  for (const change of ops) {
    if (tx.addChange(change).kind === 'refused') return false
  }
  return true
}
