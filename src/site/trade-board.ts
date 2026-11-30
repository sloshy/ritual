import type { TradeCardEntry } from '../list/site-data'
import type { ScryfallCard } from '../scryfall/types'
import type { Finish } from '../card/finish-condition'
import type { PriceCurrency } from '../pricing/price-currency'
import type { TradeSearchEntry } from './trade-entries'
import { getCardPriceForFinish } from '../pricing/price-currency'
import { resolveTradeFinish } from './trade-finish'
import { displayLanguage } from '../card/card-language'
import { cardPricelessReason, isPricelessCard, type PricelessCard } from '../list-view/priceless'
import { sameCardLabels } from '../card/card-labels'

/**
 * The trade board's rules as plain functions over plain arrays: how a search
 * entry becomes a row, when two are the same row, how many copies fit, and
 * what a row is worth. The board's state lives in `trade-store.ts`.
 */

/**
 * What one copy is worth in `currency`: nothing for a copy that carries no
 * price by rule (a proxy, or one wearing custom art), the card's price at its
 * resolved finish when it has a card, else the price it carries.
 */
function copyPrice(
  facts: PricelessCard,
  card: ScryfallCard | null,
  finish: Finish | undefined,
  carried: number | undefined,
  currency: PriceCurrency,
): number {
  if (isPricelessCard(facts)) return 0
  if (!card) return carried ?? 0
  return getCardPriceForFinish(card, resolveTradeFinish(card, finish), currency)
}

/**
 * What one copy on a trade row is worth in `currency`. Computed where the
 * row is shown, so a currency switch reprices every row without rewriting
 * the board; only a row with no card carries a price of its own.
 */
export function tradeRowPrice(row: TradeCardEntry, currency: PriceCurrency): number {
  return copyPrice(row, row.scryfallCard, row.finish, row.price, currency)
}

/** What one copy of a search entry is worth in `currency`, by the same rule as a row. */
export function tradeEntryPrice(entry: TradeSearchEntry, currency: PriceCurrency): number {
  return copyPrice(entry, entry.scryfallCard, entry.finish, entry.price, currency)
}

/** The value of every copy in `cards` in `currency`. */
export function tradeTotal(cards: readonly TradeCardEntry[], currency: PriceCurrency): number {
  return cards.reduce((sum, card) => sum + tradeRowPrice(card, currency) * card.qty, 0)
}

/** How many copies `cards` holds. */
export function tradeCount(cards: readonly TradeCardEntry[]): number {
  return cards.reduce((sum, card) => sum + card.qty, 0)
}

/** Whether `card` holds at least one of `entry`'s source card IDs, from the same list. */
function sharesSourceCardId(card: TradeCardEntry, entry: TradeSearchEntry): boolean {
  return (
    card.source === entry.sourceKind &&
    card.sourceName === entry.sourceName &&
    card.sourceCardIds !== undefined &&
    card.sourceCardIds.some((id) => entry.cardIds.includes(id))
  )
}

/**
 * Returns the total qty already in `cards` that share at least one source card ID with `entry`.
 * Returns -1 when the entry has no card IDs (no reliable identity to compare).
 */
function totalQtyByCardIds(cards: readonly TradeCardEntry[], entry: TradeSearchEntry): number {
  if (entry.cardIds.length === 0) return -1
  return cards.filter((c) => sharesSourceCardId(c, entry)).reduce((sum, c) => sum + c.qty, 0)
}

/** Whether `c` is the row `entry` would add to (rather than a new row). */
function matchesTradeEntry(c: TradeCardEntry, entry: TradeSearchEntry): boolean {
  return (
    c.name === entry.name &&
    c.set === entry.set &&
    c.collectorNumber === entry.collectorNumber &&
    c.finish === resolveTradeFinish(entry.scryfallCard, entry.finish) &&
    c.condition === entry.condition &&
    // Language is a variant dimension like finish; folded so a bare line and an
    // explicit `en` compare equal.
    displayLanguage(c.language) === displayLanguage(entry.language) &&
    c.note === entry.note &&
    // Labels and custom art are part of a row's identity, not decoration on it:
    // a `PROXY`/`CUSTOM` copy is worth nothing while its plain twin is worth
    // retail, so merging the two would price one of them wrong — and a
    // keep-labeled copy folded into an unlabeled stack would lose the badge that
    // guards it. Compared as *facts*, not as display URLs, so a reference whose
    // file the build could not deploy still fails to match a plain copy.
    sameCardLabels(c.labels, entry.labels) &&
    c.customArt === entry.customArt &&
    cardPricelessReason(c) === cardPricelessReason(entry) &&
    c.source === entry.sourceKind &&
    c.sourceName === entry.sourceName
  )
}

/**
 * The row one copy of `entry` becomes. Its finish is resolved against its
 * printing; only a row with no printing carries the entry's price.
 */
function tradeCardFromEntry(entry: TradeSearchEntry): TradeCardEntry {
  return {
    name: entry.name,
    set: entry.set,
    collectorNumber: entry.collectorNumber,
    finish: resolveTradeFinish(entry.scryfallCard, entry.finish),
    condition: entry.condition,
    language: entry.language,
    labels: entry.labels,
    tags: entry.tags,
    customArt: entry.customArt,
    hasCustomArt: entry.hasCustomArt,
    note: entry.note,
    price: entry.scryfallCard ? undefined : entry.price,
    scryfallCard: entry.scryfallCard,
    source: entry.sourceKind,
    sourceName: entry.sourceName,
    qty: 1,
    maxQty: entry.sourceKind === 'wanted' ? undefined : entry.maxQty,
    editable: entry.editable,
    sourceCardIds: entry.cardIds,
  }
}

/** Whether one more copy of `entry` fits on a side holding `cards`. */
export function canAddMore(cards: readonly TradeCardEntry[], entry: TradeSearchEntry): boolean {
  const existing = cards.find((c) => matchesTradeEntry(c, entry))
  if (existing) return existing.maxQty === undefined || existing.qty < existing.maxQty
  const byId = totalQtyByCardIds(cards, entry)
  return byId < 0 || byId < entry.maxQty
}

/** Whether `entry` (or a copy sharing its source card IDs) is already on a side holding `cards`. */
export function isAlreadyInList(
  cards: readonly TradeCardEntry[],
  entry: TradeSearchEntry,
): boolean {
  if (cards.some((c) => matchesTradeEntry(c, entry))) return true
  if (entry.cardIds.length > 0) return cards.some((c) => sharesSourceCardId(c, entry))
  return false
}

/** What {@link addTradeEntry} answers: the side's rows, and whether a copy was added. */
type TradeAddResult = { cards: readonly TradeCardEntry[]; added: boolean }

/**
 * `cards` with one copy of `entry` added: its row incremented, or a new row,
 * when {@link canAddMore} allows it. Returns `cards` itself when nothing changed.
 */
export function addTradeEntry(
  cards: readonly TradeCardEntry[],
  entry: TradeSearchEntry,
): TradeAddResult {
  if (!canAddMore(cards, entry)) return { cards, added: false }
  const existing = cards.find((c) => matchesTradeEntry(c, entry))
  if (existing) {
    return {
      cards: cards.map((c) => (c === existing ? { ...c, qty: c.qty + 1 } : c)),
      added: true,
    }
  }
  return { cards: [...cards, tradeCardFromEntry(entry)], added: true }
}

/**
 * `cards` with each row's printing swapped for its fresh copy in `updated`
 * (keyed by Scryfall id) and its finish resolved against it. The price is
 * derived from the card ({@link tradeRowPrice}), so nothing else changes.
 * Returns `cards` itself when no row had a fresh copy.
 */
export function withUpdatedCards(
  cards: readonly TradeCardEntry[],
  updated: ReadonlyMap<string, ScryfallCard>,
): readonly TradeCardEntry[] {
  let changed = false
  const next = cards.map((c) => {
    const fresh = c.scryfallCard ? updated.get(c.scryfallCard.id) : undefined
    if (!fresh) return c
    changed = true
    return { ...c, scryfallCard: fresh, finish: resolveTradeFinish(fresh, c.finish) }
  })
  return changed ? next : cards
}
