import type { SelectedCard } from '../../list-view/useCardSelection'
import type { NamedListRef } from '../../list-view/combined-list'
import { printingForMove } from '../../list-view/printing-prompt'
import { printingOf } from '../../list-view/printing-of'
import type { PromptHost } from '../../ui/prompt-host'
import { listIdentityKey, type ListIdentityKey } from '../../list/list-identity'
import type { RemoveCommitItem, SelectedMoveItem } from '../api/move'

/**
 * A picked printing as a move item sends it. No condition: the server keeps
 * the line's own, which a selection snapshot may no longer match.
 */
type PickedOverride = Pick<SelectedMoveItem, 'set' | 'collectorNumber' | 'finish' | 'language'>

/** Destination + resolved printing shared by every per-copy {@link SelectedMoveItem} of one card. */
type MoveDestination = Pick<
  SelectedMoveItem,
  'toListType' | 'toSlug' | 'set' | 'collectorNumber' | 'finish' | 'language'
>

/** A selection expanded into remove items, and the selected cards they came from. */
export type SelectionRemovePlan = {
  /** The per-copy items for `POST /api/remove/commit`. */
  readonly removes: readonly RemoveCommitItem[]
  /** The selected cards that produced at least one item: what a landed removal deselects. */
  readonly sent: readonly SelectedCard[]
  /** Selected copies with no id, which no item can address: left as they are. */
  readonly unaddressed: number
}

/** A selection expanded into move items, and the selected cards they came from. */
export type SelectionMovePlan = {
  /** The per-copy items for `POST /api/move/selected`. */
  readonly moves: readonly SelectedMoveItem[]
  /** The selected cards that produced at least one item: what a landed move deselects. */
  readonly sent: readonly SelectedCard[]
  /** How many cards were dropped because their printing prompt was dismissed. */
  readonly declined: number
  /** Selected copies with no id, which no item can address: left as they are. */
  readonly unaddressed: number
}

/**
 * The lists a bulk action over `cards` writes: the distinct lists of the cards
 * that name one, then `dest` when given.
 */
export function selectionLists(
  cards: readonly SelectedCard[],
  dest?: NamedListRef,
): ListIdentityKey[] {
  const lists = new Set<ListIdentityKey>()
  for (const c of cards) {
    if (c.sourceSlug) lists.add(listIdentityKey({ listType: c.sourceKind, slug: c.sourceSlug }))
  }
  if (dest !== undefined) lists.add(listIdentityKey({ listType: dest.type, slug: dest.slug }))
  return [...lists]
}

/** One copy of a selected card as the cross-list routes address it. */
type CopyAddress = Pick<
  RemoveCommitItem,
  'listType' | 'listSlug' | 'name' | 'cardId' | 'copyIndex' | 'contentHash'
>

/** A selected card's copies split into what an item can address and what it cannot. */
type CardCopies = { readonly addressed: readonly CopyAddress[]; readonly unaddressed: number }

/**
 * The selected copies of `c`, in `listSlug`, that an item can address. A deck
 * line is its id with one copy per `copyIndex`, as many as the selection holds;
 * a deck tile with no id is not acted on (a line with no id is never addressed
 * by name). A flat tile is one copy per id (its ids are its selected copies);
 * the selected copies beyond its ids have none. The endpoint sees no live line,
 * so a deck tile takes the copies it held when it was ticked, even one that
 * held the whole line then.
 */
function copiesOf(c: SelectedCard, listSlug: string): CardCopies {
  /** The version a line's number belongs to, when the file did not hold it. */
  const versionOf = (cardId: number): Pick<CopyAddress, 'contentHash'> =>
    c.unnumbered?.cardIds.includes(cardId) === true ? { contentHash: c.unnumbered.contentHash } : {}
  if (c.sourceKind === 'deck') {
    const cardId = c.cardIds[0]
    if (cardId === undefined) return { addressed: [], unaddressed: c.quantity }
    const addressed: CopyAddress[] = []
    for (let copyIndex = 0; copyIndex < c.quantity; copyIndex++) {
      addressed.push({
        listType: 'deck',
        listSlug,
        name: c.name,
        cardId,
        copyIndex,
        ...versionOf(cardId),
      })
    }
    return { addressed, unaddressed: 0 }
  }
  return {
    addressed: c.cardIds.map((cardId) => ({
      listType: c.sourceKind,
      listSlug,
      name: c.name,
      cardId,
      copyIndex: 0,
      ...versionOf(cardId),
    })),
    unaddressed: Math.max(0, c.quantity - c.cardIds.length),
  }
}

/**
 * Expand a multi-select into per-copy remove items for the cross-list endpoint.
 * Deck copies are keyed by `copyIndex` (one per selected copy) sharing one cardId, while
 * collection/wanted entries are one item per cardId. Cards lacking a `sourceSlug`
 * cannot be targeted and are dropped: they produce no item and are not in `sent`.
 * Copies with no id produce no item either, and are counted in `unaddressed`.
 */
export function selectionToRemoveItems(cards: readonly SelectedCard[]): SelectionRemovePlan {
  const removes: RemoveCommitItem[] = []
  const sent: SelectedCard[] = []
  let unaddressed = 0
  for (const c of cards) {
    if (!c.sourceSlug) continue
    const copies = copiesOf(c, c.sourceSlug)
    unaddressed += copies.unaddressed
    if (copies.addressed.length === 0) continue
    removes.push(...copies.addressed)
    sent.push(c)
  }
  return { removes, sent, unaddressed }
}

/**
 * Expand a multi-select into per-copy move items targeting `dest`, prompting for a
 * printing on each name-only card bound for a collection (which requires one). A
 * card already on the destination list, lacking a `sourceSlug`, or whose required
 * printing prompt is skipped is dropped: it produces no item and is not in `sent`
 * (a skipped prompt counts in `declined`). Copies with no id produce no item and
 * are counted in `unaddressed`; a card with no addressable copy is never
 * prompted for. When every card is dropped, both arrays are empty.
 */
export async function selectionToMoveItems(
  prompts: PromptHost,
  cards: readonly SelectedCard[],
  dest: NamedListRef,
): Promise<SelectionMovePlan> {
  const moves: SelectedMoveItem[] = []
  const sent: SelectedCard[] = []
  let declined = 0
  let unaddressed = 0
  for (const c of cards) {
    if (!c.sourceSlug) continue
    if (c.sourceKind === dest.type && c.sourceSlug === dest.slug) continue
    const copies = copiesOf(c, c.sourceSlug)
    if (copies.addressed.length === 0) {
      unaddressed += copies.unaddressed
      continue
    }

    const decided = await printingForMove(prompts, c.name, dest, printingOf(c), c.printings ?? [])
    if (decided === null) {
      declined++
      continue
    }
    unaddressed += copies.unaddressed
    const printing: PickedOverride =
      decided.kind === 'picked'
        ? {
            set: decided.tuple.set,
            collectorNumber: decided.tuple.collectorNumber,
            finish: decided.tuple.finish,
            language: decided.tuple.language,
          }
        : {}

    const base: MoveDestination = { toListType: dest.type, toSlug: dest.slug, ...printing }
    for (const copy of copies.addressed) moves.push({ ...copy, ...base })
    sent.push(c)
  }
  return { moves, sent, declined, unaddressed }
}
