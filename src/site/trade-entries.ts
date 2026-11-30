import type { ScryfallCard } from '../scryfall/types'
import type { Finish, Condition } from '../card/finish-condition'
import type { CollectionDetail, DeckDetail, WantedListDetail } from '../list/site-data'
import type { ListDetailsLoad } from '../list-view/list-detail'
import type { LoadedListDetail } from '../list-view/combined-list'
import {
  matchesNameTerms,
  normalizeCardName,
  promoteFullNameMatches,
  splitNameTerms,
} from '../card/term-match'
import type { SelectionSourceKind } from '../list-view/useCardSelection'
import { effectiveLabels, type CardLabel } from '../card/card-labels'
import type { CardTag } from '../card/card-tags'
import { cardPricelessReason, pricelessFacts } from '../list-view/priceless'
import { displayLanguage, storedLanguage, type CardLanguage } from '../card/card-language'
import { lookupPrintingCard } from '../card/printing-key'

/** A single searchable card entry derived from a collection, deck, or wanted list. */
export interface TradeSearchEntry {
  name: string
  /**
   * `name` run through {@link normalizeCardName}, cached so a keystroke doesn't
   * re-normalize every entry. This is what trade search matches against, which is
   * why `Jotun` finds `Jötun Grunt` and `jaces archivist` finds `Jace's Archivist`.
   */
  nameKey: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The source entry's language token, when present. Absent means `en`. */
  language?: CardLanguage
  /**
   * Effective card labels — collection and deck entries. When note-less
   * duplicates aggregate into one searchable group, keep dominates: a stack
   * holding one keep-marked copy is guarded as a whole.
   */
  labels?: CardLabel[]
  /** The source entry's `#tag` tokens, when it carries any. */
  tags?: CardTag[]
  /**
   * The entry's baked custom art, when it has any. The trade board shows the
   * real printing either way — it is the card you would hand over — but a copy
   * wearing art of its own carries no price, so the rule has to travel with it.
   */
  customArt?: string
  /**
   * Whether the source list gives the entry custom art at all — the fact the
   * price rule reads, since a reference whose file the build could not deploy
   * bakes no display URL.
   */
  hasCustomArt?: boolean
  note?: string
  price?: number
  scryfallCard: ScryfallCard | null
  sourceName: string
  sourceKind: SelectionSourceKind
  /** Maximum quantity available from this source for this exact variant. */
  maxQty: number
  /** All card IDs in this aggregated group, in order. Used for URL encoding. */
  cardIds: number[]
  /** If true, the resulting TradeCardEntry will be marked editable (printing can be changed via picker). */
  editable?: boolean
}

/** One load of a side's entries. `loaded` is false only for the placeholder shown before the first answer. */
export type TradeEntrySet = {
  readonly entries: readonly TradeSearchEntry[]
  readonly loaded: boolean
}

/** A side whose entries have not answered yet. */
export const TRADE_ENTRIES_NOT_LOADED: TradeEntrySet = Object.freeze({
  entries: Object.freeze([]),
  loaded: false,
})

/** A side with nothing to search: no lists of its type, not asked for, or a failed load. */
export const TRADE_ENTRIES_NONE: TradeEntrySet = Object.freeze({
  entries: Object.freeze([]),
  loaded: true,
})

/** How many suggestions the trade search box shows. */
const MAX_SEARCH_RESULTS = 20

/** A query shorter than this matches too much of any list to be worth searching. */
const MIN_QUERY_LENGTH = 2

/**
 * Search the cards you own (or want) by name, across one or more of the loaded
 * lists. Every space-separated term must appear in the name, ignoring case,
 * accents, and punctuation — the same matching the rest of the site's card search
 * uses. A card whose whole name the query spells out is offered first, so it
 * can't be cut by the result cap in favour of longer names that merely contain
 * what was typed.
 */
export function searchTradeEntries(
  query: string,
  entryLists: readonly (readonly TradeSearchEntry[])[],
): TradeSearchEntry[] {
  if (query.length < MIN_QUERY_LENGTH) return []
  const terms = splitNameTerms(query)
  if (terms.length === 0) return []

  const results: TradeSearchEntry[] = []
  for (const entries of entryLists) {
    for (const entry of entries) {
      if (matchesNameTerms(entry.nameKey, terms)) results.push(entry)
    }
  }
  return promoteFullNameMatches(results, query, (entry) => entry.name).slice(0, MAX_SEARCH_RESULTS)
}

/**
 * A collection's searchable entries. Note-less duplicates aggregate into one
 * group, so `maxQty` reflects the number of identical physical cards available
 * to trade; a noted line stays its own entry.
 */
export function collectionTradeEntries(detail: CollectionDetail): TradeSearchEntry[] {
  const out: TradeSearchEntry[] = []
  const groups = new Map<string, TradeSearchEntry>()
  for (const entry of detail.entries) {
    const setLower = entry.set.toLowerCase()
    const scryfallCard = lookupPrintingCard(detail.cards, entry)
    const labels = effectiveLabels(entry.labels, detail.labels)
    const mapped: TradeSearchEntry = {
      name: entry.name,
      nameKey: normalizeCardName(entry.name),
      set: setLower,
      collectorNumber: entry.collectorNumber,
      finish: entry.finish,
      condition: entry.condition,
      language: storedLanguage(entry.language),
      labels: labels.length > 0 ? labels : undefined,
      tags: entry.tags,
      customArt: entry.customArt,
      hasCustomArt: entry.hasCustomArt,
      note: entry.note,
      price: entry.price,
      scryfallCard,
      sourceName: detail.name,
      sourceKind: 'collection',
      maxQty: 1,
      cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
    }
    if (entry.note) {
      out.push(mapped)
      continue
    }
    // A copy that carries no price by rule never merges into a stack of
    // priced ones (and vice versa): the group is one tradable unit with
    // one price, so `PROXY`/`CUSTOM` has to be part of its identity.
    const groupKey = `${entry.name}|${setLower}|${entry.collectorNumber}|${entry.finish}|${entry.condition}|${displayLanguage(entry.language)}|${cardPricelessReason(mapped) ?? ''}`
    const existing = groups.get(groupKey)
    if (existing) {
      existing.maxQty += 1
      if (entry.cardId !== undefined) existing.cardIds.push(entry.cardId)
      // Keep dominates on merge: one keep-marked copy in a stack of
      // otherwise-identical cards guards the whole stack's add. Safety
      // over precision — the alternative silently trades the keepsake.
      if (labels.includes('keep')) existing.labels = ['keep']
    } else {
      groups.set(groupKey, mapped)
    }
  }
  for (const grouped of groups.values()) out.push(grouped)
  return out
}

/** A wanted list's searchable entries, note-less duplicates aggregated as for a collection. */
export function wantedTradeEntries(detail: WantedListDetail): TradeSearchEntry[] {
  const out: TradeSearchEntry[] = []
  const groups = new Map<string, TradeSearchEntry>()
  for (const entry of detail.entries) {
    const setLower = entry.set?.toLowerCase()
    const scryfallCard = lookupPrintingCard(detail.cards, entry)
    const mapped: TradeSearchEntry = {
      name: entry.name,
      nameKey: normalizeCardName(entry.name),
      set: setLower,
      collectorNumber: entry.collectorNumber,
      finish: entry.finish,
      language: storedLanguage(entry.language),
      customArt: entry.customArt,
      hasCustomArt: entry.hasCustomArt,
      note: entry.note,
      price: entry.price,
      scryfallCard,
      sourceName: detail.name,
      sourceKind: 'wanted',
      maxQty: 1,
      cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
    }
    if (entry.note) {
      out.push(mapped)
      continue
    }
    // Pricelessness joins the key for the same reason it does for a
    // collection: a wanted line wearing custom art is one tradable unit with
    // no price, and must not merge into a stack of priced copies.
    const groupKey = `${entry.name}|${setLower ?? ''}|${entry.collectorNumber ?? ''}|${entry.finish ?? ''}|${displayLanguage(entry.language)}|${cardPricelessReason(mapped) ?? ''}`
    const existing = groups.get(groupKey)
    if (existing) {
      existing.maxQty += 1
      if (entry.cardId !== undefined) existing.cardIds.push(entry.cardId)
    } else {
      groups.set(groupKey, mapped)
    }
  }
  for (const grouped of groups.values()) out.push(grouped)
  return out
}

/**
 * A deck's searchable entries. Quantities of one printing variant sum across
 * every section (mainboard, sideboard, …).
 */
export function deckTradeEntries(detail: DeckDetail): TradeSearchEntry[] {
  const deckName = detail.deck.name
  const groups = new Map<string, TradeSearchEntry>()
  for (const section of detail.deck.sections) {
    for (const card of section.cards) {
      const setLower = card.set?.toLowerCase()
      const scryfallCard = detail.cards[card.name] ?? null
      // A deck line's labels are `proxy` or nothing, resolved against the
      // deck's front-matter default like the deck page resolves them.
      const labels = effectiveLabels(card.labels, detail.labels)
      const priceless = cardPricelessReason(pricelessFacts(card, labels))
      const groupKey = `${card.name}|${setLower ?? ''}|${card.collectorNumber ?? ''}|${card.finish ?? ''}|${displayLanguage(card.language)}|${priceless ?? ''}`
      const existing = groups.get(groupKey)
      if (existing) {
        existing.maxQty += card.quantity
        if (card.cardId !== undefined) existing.cardIds.push(card.cardId)
      } else {
        groups.set(groupKey, {
          name: card.name,
          nameKey: normalizeCardName(card.name),
          set: setLower,
          collectorNumber: card.collectorNumber,
          finish: card.finish,
          language: storedLanguage(card.language),
          labels: labels.length > 0 ? labels : undefined,
          tags: card.tags,
          customArt: card.customArt,
          hasCustomArt: card.hasCustomArt,
          scryfallCard,
          sourceName: deckName,
          sourceKind: 'deck',
          maxQty: card.quantity,
          cardIds: card.cardId !== undefined ? [card.cardId] : [],
        })
      }
    }
  }
  return [...groups.values()]
}

/** One loaded list's entries, through the builder for its kind. */
function listTradeEntries(list: LoadedListDetail): TradeSearchEntry[] {
  switch (list.kind) {
    case 'collection':
      return collectionTradeEntries(list.detail)
    case 'wanted':
      return wantedTradeEntries(list.detail)
    case 'deck':
      return deckTradeEntries(list.detail)
  }
}

/** Every loaded list's entries, in list order. A list that failed to load contributes none. */
export function tradeEntriesOf(load: ListDetailsLoad): TradeSearchEntry[] {
  return load.lists.flatMap(listTradeEntries)
}
