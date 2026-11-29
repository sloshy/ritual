/**
 * Apply a picked label state across targeted collection-editor cards — the
 * shared body behind the card context menu's "Set Label…" and the multi-select
 * bulk action. A collection holds one entry per copy, so each copy gets its own
 * set-label; the deck editor's one-line-per-tile counterpart is
 * `setDeckLabel` in `deck-gestures.ts`.
 */

import type { CollectionCardEntry } from '../list/site-data'
import { overrideForChoice, type CardLabelTarget } from '../card/card-labels'
import type { EditTransaction } from './edit-transaction'

/** The card identity a label edit targets: the tile's name and every copy's id. */
export type LabelTarget = { cardName: string; cardIds: readonly number[] }

/**
 * Give every copy of every target the picked label state: the minimal override
 * for `state` under the list's default labels, or the clear for "Use list
 * default". Each copy consolidates against its own original, so restoring a
 * card's original override cancels the pending change outright; a card added
 * this session baselines to the override it was added with.
 */
export function setLabelsForCards(
  tx: EditTransaction<CollectionCardEntry[], CollectionCardEntry>,
  targets: readonly LabelTarget[],
  state: CardLabelTarget,
): void {
  const labels = overrideForChoice(state, tx.listLabels)
  for (const target of targets) {
    for (const cardId of target.cardIds) tx.setLabel(target.cardName, labels, cardId)
  }
}
