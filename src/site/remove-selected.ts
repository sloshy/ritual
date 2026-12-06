import {
  type ChangeEvent,
  type ListRef,
  type PrintingTuple,
  createMoveFromChange,
  createRemoveChange,
} from '../changes/change-event'
import type { ActiveEditSession } from './site-session'
import { appendEditSession } from './editor/edit-session-memory'
import { printingForMove } from '../list-view/printing-prompt'
import { movePrintingOf } from '../editor/move-printing'
import type { PromptHost } from '../ui/prompt-host'
import {
  groupSelectionsBySource,
  moveCarryFor,
  type SelectedCard,
} from '../list-view/useCardSelection'

/**
 * Build the `remove` change events for the copies of a card the selection
 * holds: one event per selected copy. A deck line loses its copies one at a
 * time, so emit `quantity` events sharing the line's cardId; flat lists have
 * one entry per copy, so emit one per cardId (the row's ids are its selected
 * copies). Off the editor there is no live line, so a deck row takes the copies
 * it held when it was ticked, even one that held the whole line then. A deck
 * line with no id is never addressed by name: it records nothing. Set codes
 * stay lowercase (already normalized on the SelectedCard).
 */
function removeEventsFor(card: SelectedCard): ChangeEvent[] {
  const printing: PrintingTuple = {
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish,
    condition: card.condition,
    language: card.language,
  }
  if (card.sourceKind === 'deck') {
    const cardId = card.cardIds[0]
    if (cardId === undefined) return []
    return Array.from({ length: card.quantity }, () =>
      createRemoveChange(card.name, { ...printing, cardId }),
    )
  }
  return card.cardIds.map((cardId) => createRemoveChange(card.name, { ...printing, cardId }))
}

/**
 * Remove every selected card from its list on the public site. `active`, the
 * list open in the editor (if any), is updated live (its pending changes show
 * the removals); every other list's removals are appended to its in-memory
 * edit session, so they apply when that list is next opened in edit mode this
 * page session. Cards lacking a `sourceSlug` cannot be targeted off-editor and
 * are skipped there. Returns the cards removed: what the caller deselects. For
 * the list open in the editor those are the cards its bulk removal took at
 * least one copy of.
 */
export function removeAllSelectedPublic(
  active: ActiveEditSession | null,
  cards: readonly SelectedCard[],
): readonly SelectedCard[] {
  const removed: SelectedCard[] = []
  for (const group of groupSelectionsBySource(cards)) {
    if (active && active.kind === group.kind && active.slug === group.slug) {
      removed.push(...active.bulkEdit.removeAll(group.cards))
      continue
    }
    if (!group.slug) continue
    const events: ChangeEvent[] = []
    for (const card of group.cards) {
      const own = removeEventsFor(card)
      if (own.length === 0) continue
      events.push(...own)
      removed.push(card)
    }
    appendEditSession(group.kind, group.slug, group.name, events)
  }
  return removed
}

/**
 * Build the `move-from` events that move the selected copies of one card out to
 * `dest` (one event per selected copy), prompting for a printing when a
 * name-only card is bound for a collection. Mirrors
 * {@link removeEventsFor}'s per-copy decomposition. Returns null if the required
 * printing prompt is skipped.
 *
 * Off the editor there is no live line to read, so the printing is decided
 * from the selection's snapshot of the card, and a deck row moves the copies
 * it held when it was ticked. A picked printing's language wins, else the
 * card's own (`movePrintingOf`). A deck line with no id is never addressed by
 * name: it records nothing and asks for no printing.
 */
async function moveEventsFor(
  prompts: PromptHost,
  card: SelectedCard,
  dest: ListRef,
): Promise<ChangeEvent[] | null> {
  const deckCardId = card.sourceKind === 'deck' ? card.cardIds[0] : undefined
  if (card.sourceKind === 'deck' && deckCardId === undefined) return []
  const current: PrintingTuple = {
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish,
    condition: card.condition,
    language: card.language,
  }
  const decided = await printingForMove(prompts, card.name, dest, current, card.printings ?? [])
  if (!decided) return null
  const printing = movePrintingOf(current, decided)
  // Each copy takes its own line's payload — tags, carried labels, note —
  // and the destination lands them with `arrivalLabels`.
  if (deckCardId !== undefined) {
    const carry = moveCarryFor(card, deckCardId)
    return Array.from({ length: card.quantity }, () =>
      createMoveFromChange(card.name, { ...printing, ...carry, cardId: deckCardId, to: dest }),
    )
  }
  return card.cardIds.map((cardId) =>
    createMoveFromChange(card.name, {
      ...printing,
      ...moveCarryFor(card, cardId),
      cardId,
      to: dest,
    }),
  )
}

/**
 * Move every selected card from its list into `dest` on the public site. The list
 * open in the editor (`activeSession`, read when each group's turn comes, so an
 * editor that unmounted during earlier prompts is not used) is updated live (via
 * its bulk move, which prompts for any needed printing); every other list's moves
 * are appended to its in-memory edit session so they apply when that list is next
 * opened this page session. Resolves with the cards whose move was recorded: what
 * the caller deselects. A card already on `dest`, one lacking a `sourceSlug` off
 * the editor, one whose printing prompt was skipped, and one the editor moved
 * nothing for are not in it.
 */
export async function moveAllSelectedPublic(
  prompts: PromptHost,
  activeSession: () => ActiveEditSession | null,
  cards: readonly SelectedCard[],
  dest: ListRef,
): Promise<readonly SelectedCard[]> {
  const moved: SelectedCard[] = []
  for (const group of groupSelectionsBySource(cards)) {
    if (group.kind === dest.type && group.name === dest.name) continue
    const active = activeSession()
    if (active && active.kind === group.kind && active.slug === group.slug) {
      moved.push(...(await active.bulkEdit.moveToList(group.cards, dest)))
      continue
    }
    if (!group.slug) continue
    for (const card of group.cards) {
      const events = await moveEventsFor(prompts, card, dest)
      if (!events || events.length === 0) continue
      appendEditSession(group.kind, group.slug, group.name, events)
      moved.push(card)
    }
  }
  return moved
}
