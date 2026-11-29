import type { SelectedCard } from '../../list-view/useCardSelection'
import type { PrintingTuple } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import { pickedPrintingLanguage, promptForPrinting } from '../../list-view/printing-prompt'
import type { PromptHost } from '../../ui/prompt-host'
import type { RemoveCommitItem, SelectedMoveItem } from '../api/move'

/** Destination + resolved printing shared by every per-copy {@link SelectedMoveItem} of one card. */
type MoveDestination = Pick<
  SelectedMoveItem,
  'toListType' | 'toSlug' | 'set' | 'collectorNumber' | 'finish' | 'condition' | 'language'
>

/** A selection expanded into remove items, and the selected cards they came from. */
export type SelectionRemovePlan = {
  /** The per-copy items for `POST /api/remove/commit`. */
  readonly removes: readonly RemoveCommitItem[]
  /** The selected cards that produced at least one item: what a landed removal deselects. */
  readonly sent: readonly SelectedCard[]
}

/** A selection expanded into move items, and the selected cards they came from. */
export type SelectionMovePlan = {
  /** The per-copy items for `POST /api/move/selected`. */
  readonly moves: readonly SelectedMoveItem[]
  /** The selected cards that produced at least one item: what a landed move deselects. */
  readonly sent: readonly SelectedCard[]
  /** How many cards were dropped because their printing prompt was dismissed. */
  readonly declined: number
}

/**
 * Expand a multi-select into per-copy remove items for the cross-list endpoint.
 * Deck copies are keyed by `copyIndex` (0..groupSize-1) sharing one cardId, while
 * collection/wanted entries are one item per cardId. Cards lacking a `sourceSlug`
 * cannot be targeted and are dropped: they produce no item and are not in `sent`.
 */
export function selectionToRemoveItems(cards: readonly SelectedCard[]): SelectionRemovePlan {
  const items: RemoveCommitItem[] = []
  const sent: SelectedCard[] = []
  for (const c of cards) {
    if (!c.sourceSlug) continue
    const before = items.length
    if (c.sourceKind === 'deck') {
      const cardId = c.cardIds[0]
      for (let copyIndex = 0; copyIndex < c.groupSize; copyIndex++) {
        items.push({ listType: 'deck', listSlug: c.sourceSlug, name: c.name, cardId, copyIndex })
      }
    } else {
      for (const cardId of c.cardIds) {
        items.push({
          listType: c.sourceKind,
          listSlug: c.sourceSlug,
          name: c.name,
          cardId,
          copyIndex: 0,
        })
      }
    }
    if (items.length > before) sent.push(c)
  }
  return { removes: items, sent }
}

/**
 * Expand a multi-select into per-copy move items targeting `dest`, prompting for a
 * printing on each name-only card bound for a collection (which requires one). A
 * card already on the destination list, lacking a `sourceSlug`, or whose required
 * printing prompt is skipped is dropped: it produces no item and is not in `sent`
 * (a skipped prompt counts in `declined`). When every card is dropped, both
 * arrays are empty.
 */
export async function selectionToMoveItems(
  prompts: PromptHost,
  cards: readonly SelectedCard[],
  dest: NamedListRef,
): Promise<SelectionMovePlan> {
  const moves: SelectedMoveItem[] = []
  const sent: SelectedCard[] = []
  let declined = 0
  for (const c of cards) {
    if (!c.sourceSlug) continue
    if (c.sourceKind === dest.type && c.sourceSlug === dest.slug) continue

    let printing: PrintingTuple = {}
    if (dest.type === 'collection' && !(c.set && c.collectorNumber)) {
      const picked = await promptForPrinting(prompts, c.name, c.printings ?? [])
      if (!picked) {
        declined++
        continue
      }
      printing = {
        set: picked.printing.set.toLowerCase(),
        collectorNumber: picked.printing.collector_number,
        finish: picked.finish,
        condition: c.condition,
        language: pickedPrintingLanguage(picked.printing),
      }
    }

    const base: MoveDestination = { toListType: dest.type, toSlug: dest.slug, ...printing }
    const before = moves.length
    if (c.sourceKind === 'deck') {
      const cardId = c.cardIds[0]
      for (let copyIndex = 0; copyIndex < c.groupSize; copyIndex++) {
        moves.push({
          listType: 'deck',
          listSlug: c.sourceSlug,
          name: c.name,
          cardId,
          copyIndex,
          ...base,
        })
      }
    } else {
      for (const cardId of c.cardIds) {
        moves.push({
          listType: c.sourceKind,
          listSlug: c.sourceSlug,
          name: c.name,
          cardId,
          copyIndex: 0,
          ...base,
        })
      }
    }
    if (moves.length > before) sent.push(c)
  }
  return { moves, sent, declined }
}
