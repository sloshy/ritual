/**
 * Combining identical deck lines: the rule that a deck never holds two lines of
 * the same card in one section. Same card means {@link isSameDeckCard} (name,
 * printing, effective labels, tags, note) and the same custom art, or none.
 *
 * Every path that writes a deck runs its result through
 * {@link combineIdenticalDeckLines} (most through `combineDeckFile`, once the
 * file is written) and records what it combined: the changelog events
 * ({@link deckCombineEvents}) and the id moves its custom art and cover follow
 * ({@link deckCombineRenumbers}). A pure module, so each writer decides how it
 * logs and reconciles.
 */

import { assignMissingDeckCardIds, collectDeckCardIds } from '../card/card-id'
import { syncList, syncMessage, type SyncMessage } from '../sync/message'
import type { Card } from '../card/card'
import type { DeckData, DeckSection } from '../list/deck'
import { normalizeBoard } from '../list/deck-format'
import {
  createAddChange,
  createRemoveChange,
  printingTupleOf,
  type AddRemoveOptions,
  type ChangeEvent,
} from './change-event'
import { isSameDeckCard, sameWornArt, type DeckLandingOptions, type WornArt } from './deck-changes'

/** One line folded into an earlier identical line of its section. */
export type DeckLineCombine = {
  /** The section both lines sit in, as the deck names it. */
  section: string
  /** The `&N` of the line that stays: the first of the identical lines. */
  survivorId: number
  /** The `&N` of the line folded away, released by the combine. */
  foldedId: number
  /** The folded line as it was, before its copies joined the survivor. */
  folded: Card
}

/** One combined line as every surface reports it (`linesCombined`). */
export type LineCombine = {
  cardName: string
  section: string
  /** The `&N` of the line that stayed. */
  survivorId: number
  /** The `&N` of the line folded into it, now released. */
  foldedId: number
  /** How many copies moved onto the survivor. */
  quantity: number
}

/** `combines` as {@link LineCombine} reports. */
export function lineCombines(combines: readonly DeckLineCombine[]): LineCombine[] {
  return combines.map(({ section, survivorId, foldedId, folded }) => ({
    cardName: folded.name,
    section,
    survivorId,
    foldedId,
    quantity: folded.quantity,
  }))
}

/** What was combined, as one sentence naming each card once. */
export function linesCombinedMessage(combines: readonly LineCombine[]): SyncMessage {
  return syncMessage('domain.list.linesCombined', {
    count: combines.length,
    names: syncList([...new Set(combines.map((combine) => combine.cardName))], 'unit'),
  })
}

/** A deck with its identical lines combined, and what was combined. */
export type DeckCombineResult = {
  deck: DeckData
  /** In file order; empty when the deck held no identical lines. */
  combines: DeckLineCombine[]
}

/** What {@link combineIdenticalDeckLines} needs beyond the deck. */
export type DeckCombineOptions = Pick<DeckLandingOptions, 'listLabels'> & {
  /**
   * The list's custom art by `&N`. Custom art is part of what makes two lines
   * identical: they combine only when both carry none or both carry the same
   * image. A line with art and one without are different lines.
   *
   * Required-but-nullable, like the deck's default labels: a writer that forgot
   * the art would combine lines whose art differs. `undefined` only for a list
   * known to have no art sidecar.
   */
  art: ReadonlyMap<number, WornArt> | undefined
}

/** A deck line carrying its `&N`, the only kind a combine can record. */
type IdentifiedCard = Card & { cardId: number }

function hasId(card: Card): card is IdentifiedCard {
  return card.cardId !== undefined
}

/**
 * Fold every deck line into the first earlier line of its section it is
 * identical to, summing their quantities. The note and custom art count toward
 * identical, so a combine never loses or moves either.
 *
 * Only lines carrying an `&N` combine: a combine is recorded under both ids, so
 * callers assign missing ids first. Returns the input deck itself when nothing
 * combines.
 */
export function combineIdenticalDeckLines(
  deck: DeckData,
  options: DeckCombineOptions,
): DeckCombineResult {
  const combines: DeckLineCombine[] = []
  const artOf = (card: Card): WornArt =>
    card.cardId === undefined ? undefined : options.art?.get(card.cardId)

  const sections: DeckSection[] = deck.sections.map((section) => {
    const kept: Card[] = []
    for (const line of section.cards) {
      const index = hasId(line)
        ? kept.findIndex(
            (candidate) =>
              hasId(candidate) &&
              isSameDeckCard(candidate, line.name, line, options.listLabels) &&
              sameWornArt(artOf(candidate), artOf(line)),
          )
        : -1
      const survivor = kept[index]
      if (!hasId(line) || survivor === undefined || !hasId(survivor)) {
        kept.push(line)
        continue
      }
      // Copied, so the input deck is never mutated.
      kept[index] = { ...survivor, quantity: survivor.quantity + line.quantity }
      combines.push({
        section: section.name,
        survivorId: survivor.cardId,
        foldedId: line.cardId,
        folded: line,
      })
    }
    return kept.length === section.cards.length ? section : { ...section, cards: kept }
  })

  return combines.length === 0 ? { deck, combines } : { deck: { ...deck, sections }, combines }
}

/**
 * {@link combineIdenticalDeckLines} for a deck about to be written for the first
 * time (an import): nothing is recorded, so its lines need no ids, and no line
 * wears art yet. Lines that came without an id are left without one.
 */
export function combineNewDeck(
  deck: DeckData,
  listLabels: DeckCombineOptions['listLabels'],
): DeckCombineResult {
  const own = new Set(collectDeckCardIds(deck))
  const result = combineIdenticalDeckLines(assignMissingDeckCardIds(deck), {
    listLabels,
    art: undefined,
  })
  if (result.combines.length === 0) return { deck, combines: [] }
  const sections = result.deck.sections.map((section) => ({
    ...section,
    cards: section.cards.map((card) =>
      card.cardId !== undefined && own.has(card.cardId) ? card : { ...card, cardId: undefined },
    ),
  }))
  return { ...result, deck: { ...result.deck, sections } }
}

/**
 * The changelog events that record `combines`: per folded line, one `remove`
 * per copy from its `&N` and one `add` per copy onto the survivor's. Replaying them over the deck as it was gives the combined deck.
 */
export function deckCombineEvents(combines: readonly DeckLineCombine[]): ChangeEvent[] {
  return combines.flatMap(({ section, survivorId, foldedId, folded }) => {
    const copy: AddRemoveOptions = {
      ...printingTupleOf(folded),
      labels: folded.labels,
      tags: folded.tags,
      board: normalizeBoard(section),
    }
    const events: ChangeEvent[] = []
    for (let i = 0; i < folded.quantity; i++) {
      events.push(createRemoveChange(folded.name, { ...copy, cardId: foldedId }))
    }
    for (let i = 0; i < folded.quantity; i++) {
      events.push(createAddChange(folded.name, { ...copy, cardId: survivorId, section }))
    }
    return events
  })
}

/**
 * Folded id → survivor id, for re-filing what a list keys by `&N`
 * (`reconcileListRefs`): the list's cover follows a folded line onto the
 * survivor, and the folded line's art entry (the survivor's own art, since only
 * lines with the same art combine) is retired rather than left on a freed id.
 */
export function deckCombineRenumbers(
  combines: readonly DeckLineCombine[],
): ReadonlyMap<number, number> {
  return new Map(combines.map((combine) => [combine.foldedId, combine.survivorId]))
}
