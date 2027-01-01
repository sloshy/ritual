import type { Card } from '../card/card'
import type { DeckData } from '../list/deck'
import type { Finish } from '../card/finish-condition'
import type { LabelOverride } from '../card/card-labels'
import type { CardTag } from '../card/card-tags'
import type { CardLanguage } from '../card/card-language'
import { printingRetarget } from './printing-retarget'
import type { CardContextInfo } from '../list-view/card-context'
import type { ChangePrintingRequest, ListEditorKind, ListModelOps } from './editor-config'
import type { EditTransaction } from './edit-transaction'
import { sameDeckLines } from './same-lines'
import { printingTupleOf } from '../changes/change-event'
import { deckLineOf } from './deck-gestures'
import { isSameDeckCard } from '../changes/deck-changes'
import { retargetLines, type RetargetLine } from './import-changes'

/**
 * Deck-specific helpers wiring a deck into the shared {@link useEditor} engine.
 * Pure functions over {@link DeckData}, shared by the admin deck editor and the
 * public deck editor so the two stay behaviorally identical.
 */

/**
 * Find one deck card by card ID, falling back to its name. The id match wins
 * outright for the reason {@link findDeckCardLanguage} spells out: a combined
 * `(id || name)` predicate answers for the first same-name card, so a deck
 * holding the card twice resolves the wrong copy — a `[ja]` line behind an
 * English line of the same card would resolve `en`, and a ja→en change would
 * consolidate into a no-op. The id must also *agree* with the name, for the
 * reason `findEntryByIdOrName` (entry-targeting.ts) spells out: `&N` is released
 * to a reuse pool on removal, so the same id can name a different card in the
 * on-disk baseline than it does in the edited data — and every one of these
 * lookups resolves against both.
 */
export function findDeckCard(deck: DeckData, cardName: string, cardId?: number): Card | undefined {
  const allCards = deck.sections.flatMap((s) => s.cards)
  if (cardId !== undefined) {
    const byId = allCards.find((c) => c.cardId === cardId && c.name === cardName)
    if (byId) return byId
  }
  return allCards.find((c) => c.name === cardName)
}

/** Find a targeted card's finish, falling back to 'nonfoil' for a bare line. */
export function findDeckFinish(deck: DeckData, cardName: string, cardId?: number): Finish {
  return findDeckCard(deck, cardName, cardId)?.finish ?? 'nonfoil'
}

/**
 * Find a card's language by card ID (falling back to name), for set-language
 * consolidation and the language picker's current-value mark. Returns the
 * written value: undefined means a bare line, which reads as `en`.
 */
export function findDeckCardLanguage(
  deck: DeckData,
  cardName: string,
  cardId?: number,
): CardLanguage | undefined {
  return findDeckCard(deck, cardName, cardId)?.language
}

/**
 * Find a card's label override by card ID (falling back to name), for
 * set-label consolidation — restoring a line's on-disk override cancels the
 * pending change outright. `undefined` means the line carries no override and
 * inherits the deck's front-matter default. Resolves by id first for the same
 * reason {@link findDeckCardLanguage} does.
 */
export function findDeckCardLabels(
  deck: DeckData | null,
  cardName: string,
  cardId?: number,
): LabelOverride | undefined {
  return deck ? findDeckCard(deck, cardName, cardId)?.labels : undefined
}

/** The tags of a deck card, for the events that must carry the line's identity. */
export function findDeckCardTags(
  deck: DeckData | null,
  cardName: string,
  cardId?: number,
): CardTag[] | undefined {
  return deck ? findDeckCard(deck, cardName, cardId)?.tags : undefined
}

/**
 * Apply a "change printing" action to a deck. When every copy changes, the entry
 * is retargeted in place (a single set-printing change). When only some copies
 * change, the entry's quantity is decreased and that many copies of the new
 * printing are added as a line of their own — logged as a quantity decrease plus
 * a new add, per the deck's quantity semantics. A refused step ends the run and
 * answers false; nothing to change answers true.
 */
export function applyDeckChangePrinting<TCardEntry>(
  tx: EditTransaction<DeckData, TCardEntry>,
  request: ChangePrintingRequest,
): boolean {
  const { target, count, options } = request
  const cardId = tx.currentId(target.cardIds[0])
  if (cardId === undefined) return false

  const retarget = printingRetarget(target, options, 'compare-condition')
  if (retarget === null) return true
  const { newPrinting } = retarget

  // The line as the transaction holds it: the target's count is the tile's (or
  // the selection's), which can be fewer copies than the line, or stale.
  const line = deckLineOf(tx.data, target.cardName, cardId)
  if (line === undefined) return false
  const total = line.quantity
  const n = Math.min(Math.max(count, 1), total)

  if (n >= total) return tx.setPrinting(target.cardName, newPrinting, cardId).kind !== 'refused'

  // Decrement the original entry by n, then add n copies of the new printing
  // as a line of their own. The split-off copies are the same cards in a new
  // printing: they keep the line's label override and tags (labels and tags
  // are deck merge identity, so a proxy split never lands as a real card, nor
  // folds into one), and the line's own section: a Sideboard split stays in
  // the Sideboard.
  const { labels, tags } = line
  const section = tx.data.sections.find((s) => s.cards.includes(line))?.name
  for (let i = 0; i < n; i++) {
    const removed = tx.removeCard(target.cardName, { cardId, labels, tags })
    if (removed.kind === 'refused') return false
  }
  const newId = tx.allocateId()
  let splitId = newId
  for (let i = 0; i < n; i++) {
    const copy = { ...options, labels, tags, section, cardId: splitId }
    const added = tx.addCard(target.cardName, copy)
    if (added.kind === 'refused') return false
    // The split is a line removed earlier again: the other copies join it.
    if (added.kind === 'cancelled' && 'cardId' in added.cancelled) {
      splitId = added.cancelled.cardId ?? splitId
    }
  }
  return true
}

/** Find a card's ID from deck sections by name. */
export function findDeckCardId(deck: DeckData, cardName: string): number | undefined {
  for (const section of deck.sections) {
    const card = section.cards.find((c) => c.name === cardName)
    if (card?.cardId !== undefined) return card.cardId
  }
  return undefined
}

/** Find a card's ID with an optional section filter (commander vs non-commander). */
export function findDeckCardIdInSection(
  deck: DeckData,
  cardName: string,
  inCommanderSection: boolean,
): number | undefined {
  for (const section of deck.sections) {
    const isCmd = section.name.toLowerCase().includes('commander')
    if (inCommanderSection !== isCmd) continue
    const card = section.cards.find((c) => c.name === cardName)
    if (card?.cardId !== undefined) return card.cardId
  }
  return undefined
}

/** Number of distinct card lines per section, for the section manager. */
export function deckCountsBySection(deck: DeckData): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const section of deck.sections) counts[section.name] = section.cards.length
  return counts
}

/**
 * Find the section a targeted card currently lives in: the line its card ID names first, then
 * the first line of its name ({@link findDeckCard}), so an earlier line of the same name never
 * answers for the exact one.
 */
export function findDeckCardSection(deck: DeckData, target: CardContextInfo): string | undefined {
  return findDeckCardSectionOf(deck, target.cardName, target.cardIds[0])
}

/** The section of the line {@link findDeckCard} finds; undefined when no line matches. */
export function findDeckCardSectionOf(
  deck: DeckData,
  cardName: string,
  cardId?: number,
): string | undefined {
  const card = findDeckCard(deck, cardName, cardId)
  if (card === undefined) return undefined
  return deck.sections.find((section) => section.cards.includes(card))?.name
}

/** Every line of the deck, section by section. */
function deckLines(deck: DeckData): Card[] {
  return deck.sections.flatMap((section) => section.cards)
}

/**
 * The {@link RetargetLine}s of a deck: every section's lines, in file order,
 * each with what it holds (its copies, label override and tags).
 */
export function deckRetargetLines(deck: DeckData): RetargetLine[] {
  return deckLines(deck).flatMap((card) =>
    retargetLines([card]).map((line) => ({
      ...line,
      quantity: card.quantity,
      ...(card.labels === undefined ? {} : { labels: card.labels }),
      ...(card.tags === undefined ? {} : { tags: card.tags }),
    })),
  )
}

/**
 * The deck's half of the editor model's list-type ops: every reader the model
 * needs off a deck; the deck controller supplies the reducer, the copy model,
 * the id map and the merge probe.
 */
export const DECK_MODEL_OPS: ListModelOps<DeckData> = {
  cardNames: (deck) => deckLines(deck).map((card) => card.name),
  retargetLines: deckRetargetLines,
  namesWithId: (deck, cardId) =>
    deckLines(deck)
      .filter((card) => card.cardId === cardId)
      .map((card) => card.name),
  sameLines: sameDeckLines,
  findCardId: findDeckCardId,
  findFinish: findDeckFinish,
  findLanguage: findDeckCardLanguage,
  findPrinting: (deck, cardName, cardId) => printingTupleOf(findDeckCard(deck, cardName, cardId)),
  findSection: findDeckCardSectionOf,
  findLabels: findDeckCardLabels,
  findTags: findDeckCardTags,
  sectionsOf: (deck) => deck.sections.map((section) => section.name),
  cardCountsBySection: deckCountsBySection,
  isLineAgain: (before, removedId, after, addedId, { listLabels, wornArt }) => {
    const sectionWith = (deck: DeckData, cardId: number) =>
      deck.sections.find((section) => section.cards.some((card) => card.cardId === cardId))
    const from = sectionWith(before, removedId)
    const to = sectionWith(after, addedId)
    const removed = from?.cards.find((card) => card.cardId === removedId)
    const added = to?.cards.find((card) => card.cardId === addedId)
    return (
      removed !== undefined &&
      added !== undefined &&
      wornArt === undefined &&
      from?.name === to?.name &&
      isSameDeckCard(removed, added.name, added, listLabels)
    )
  },
  foldLine: (deck, { cardName, survivorId, foldedId }) => {
    const folded = deckLineOf(deck, cardName, foldedId)
    if (folded === undefined || deckLineOf(deck, cardName, survivorId) === undefined) return null
    const sections = deck.sections.map((section) => ({
      ...section,
      cards: section.cards
        .filter((card) => card !== folded)
        .map((card) =>
          card.cardId === survivorId
            ? { ...card, quantity: card.quantity + folded.quantity }
            : card,
        ),
    }))
    return { ...deck, sections }
  },
  renumberLine: (deck, from, to, cardName) => {
    // The last line carrying `from` under `cardName`: the later claimant of a
    // duplicated number is the one the save renumbered.
    const sectionIndex = deck.sections.findLastIndex((section) =>
      section.cards.some((card) => card.cardId === from && card.name === cardName),
    )
    const section = deck.sections[sectionIndex]
    if (section === undefined) return deck
    const cardIndex = section.cards.findLastIndex(
      (card) => card.cardId === from && card.name === cardName,
    )
    const card = section.cards[cardIndex]
    if (card === undefined) return deck
    return {
      ...deck,
      sections: deck.sections.with(sectionIndex, {
        ...section,
        cards: section.cards.with(cardIndex, { ...card, cardId: to }),
      }),
    }
  },
}

/** What a deck contributes to its editor, in every host. */
export const DECK_EDITOR_KIND: ListEditorKind<DeckData> = {
  listType: 'deck',
  model: DECK_MODEL_OPS,
  applyChangePrinting: applyDeckChangePrinting,
}
