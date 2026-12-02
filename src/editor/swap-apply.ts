/**
 * The "Swap Printings" wizard's planned moves, recorded over one edit
 * transaction. Plain: the controller runs it inside its transaction and
 * publishes only when every op took effect.
 */

import type { EntryWithCardId } from '../card/card-id'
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
  ) => EntryWithCardId | null
  /** See `SwapApplyContext.pinConvertsInPlace`. A flat host answers true. */
  pinConvertsInPlace: (
    tx: EditTransaction<TData, TCardEntry>,
    move: SwapMove,
    copyIndex: number,
    lineId: number,
  ) => boolean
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
  const ops = swapMovesToChanges(moves, {
    kind: deps.kind,
    allocateId: () => tx.allocateId(),
    quantityOf: (cardId) => deps.quantityOf(tx, cardId),
    mergeLine: (move, copyIndex) => deps.mergeLine(tx, move, copyIndex),
    pinConvertsInPlace: (move, copyIndex, lineId) =>
      deps.pinConvertsInPlace(tx, move, copyIndex, lineId),
  })
  for (const change of ops) {
    if (tx.addChange(change).kind === 'refused') return false
  }
  return true
}
