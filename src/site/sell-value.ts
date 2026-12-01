/**
 * What a selection is worth to the chosen buyer, and what the buyer would
 * actually take.
 *
 * Mirrors the sell report engine's per-product budget (`src/sell-report.ts`):
 * several selected tiles can resolve to the same buyer product, and the buyer
 * only takes `qtyBuying` copies of it in total. Without the budget the site's
 * "sell value" would quietly exceed what `ritual sell` reports and what a cart
 * upload could actually ship.
 */

import {
  buildCkCartCsv,
  isActiveOffer,
  roundCents,
  type CkCartItem,
  type SellCartCsv,
} from '../buylist'
import type { BuylistQuote } from '../buylist'
import { type Finish, displayFinish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import { isNonEnglishCard, type QuoteReads } from '../list-view/price-view'
import { displayLanguage, type CardLanguage } from '../card/card-language'
import type { CardData } from '../list-view/card-sorting'
import type { CardLabel } from '../card/card-labels'
import { isPricelessCard } from '../list-view/priceless'
import { formatUnitList } from '../i18n/format'
import { currentLocale } from '../i18n/runtime'
import { t } from '../i18n/t'

/**
 * The minimum a card must carry to be priced against a buylist: how many copies,
 * and which printing. `SelectedCard` satisfies this structurally; `CardData` is
 * adapted by {@link sellableFromCardData}.
 */
export type SellableCard = {
  quantity: number
  /** Lowercase set code, when the entry pins one. */
  set?: string
  collectorNumber?: string
  finish?: Finish
  /** The entry's language token, when present. Absent means `en`. Non-English copies are never quotable. */
  language?: CardLanguage
  /**
   * The entry's effective labels. A `proxy` copy is not a real card, so it is
   * never quoted — the same rule `buylistFieldsFor` and the sell report apply.
   */
  labels?: readonly CardLabel[]
  /**
   * The entry's baked custom art, when it has any. A copy wearing art of its own
   * is not the printing a quote would be for, so it is never quoted either.
   */
  customArt?: string
  /**
   * Whether the entry has custom art at all — the fact the rule reads, since a
   * reference whose file the build could not deploy carries no display URL and
   * is still not the printing a buyer is bidding on.
   */
  hasCustomArt?: boolean
  /** The printing actually displayed, used when the entry pins none. */
  scryfallCard: ScryfallCard | null
}

/**
 * Whether a tile carries no offer from any buyer by rule — a proxy, or a copy
 * wearing custom art. The site's single {@link isPricelessCard} rule.
 */
export function isPricelessSellable(card: SellableCard): boolean {
  return isPricelessCard(card)
}

/**
 * Whether a tile is a non-English copy — by its entry's own language token or by
 * the language of the card object it displays. The buyer's feed is
 * English-only, so these are never quoted (see `isNonEnglishCard`); counting
 * them separately lets the shortfall note say why instead of lumping them under
 * "not on buylist".
 */
export function isNonEnglishSellable(card: SellableCard): boolean {
  return displayLanguage(card.language) !== 'en' || isNonEnglishCard(card.scryfallCard)
}

/**
 * Adapt a list tile to the sellable shape (`CardData` spells the card `card`).
 *
 * `language` is carried across deliberately: the cart-export path runs every
 * filtered tile through here, and without the entry's own token a `[ja]` copy
 * resolving to the English card object would land in the buyer's cart at the
 * English price — while the selection path, which keeps the token, excludes it.
 */
export function sellableFromCardData(card: CardData): SellableCard {
  return {
    quantity: card.quantity,
    finish: card.finish,
    language: card.language,
    labels: card.labels,
    customArt: card.customArt,
    hasCustomArt: card.hasCustomArt,
    scryfallCard: card.card,
  }
}

/** One tile's share of its buyer product's remaining buy capacity. */
export type SellAllocation = {
  card: SellableCard
  /** The buyer's offer for the tile's printing, or undefined when it has none. */
  quote: BuylistQuote | undefined
  /** Copies the buyer will take from this tile, after the shared budget. */
  sellableQuantity: number
  /** `priceBuy × sellableQuantity`. */
  value: number
}

/**
 * The quote for a selected tile's printing. A tile with no pinned set/collector
 * number is quoted through its resolved Scryfall card, which is the printing the
 * tile displays — the same rule `buylistFieldsFor` uses.
 */
function quoteForSelection(reads: QuoteReads, card: SellableCard): BuylistQuote | undefined {
  // Never quote a non-English copy: its `set:cn` is shared with the English
  // printing, so the store *would* answer — with the English offer. A proxy and
  // a custom-art copy share their printing's key for the same reason and are
  // refused for the same one: nobody is buying a card that is not that printing.
  if (isNonEnglishSellable(card) || isPricelessSellable(card)) return undefined
  // Card-first, matching `buylistFieldsFor` and the request builder: the quote
  // belongs to the printing the tile is actually showing, which for an unpinned
  // line is not the one the line names. (Casing no longer matters either way —
  // `quoteKey` folds it — but the pin and the resolved printing can genuinely
  // differ, so the fallback order is still load-bearing.)
  const set = card.scryfallCard?.set ?? card.set
  const collectorNumber = card.scryfallCard?.collector_number ?? card.collectorNumber
  if (set === undefined || collectorNumber === undefined) return undefined
  return reads.quoteFor(set, collectorNumber, displayFinish(card.scryfallCard, card.finish))
}

/**
 * Allocate each selected tile a share of its buyer product's buy limit, in
 * selection order, and price the copies that fit. Tiles sharing a product draw
 * down one budget, so the totals never promise more than the buyer will take.
 */
export function allocateSellQuantities(
  reads: QuoteReads,
  cards: readonly SellableCard[],
): SellAllocation[] {
  const budgets = new Map<number, number>()
  return cards.map((card): SellAllocation => {
    const quote = quoteForSelection(reads, card)
    if (!isActiveOffer(quote)) return { card, quote, sellableQuantity: 0, value: 0 }
    const remaining = budgets.get(quote.productId) ?? quote.qtyBuying
    const sellableQuantity = Math.min(card.quantity, remaining)
    budgets.set(quote.productId, remaining - sellableQuantity)
    return {
      card,
      quote,
      sellableQuantity,
      value: roundCents(quote.priceBuy * sellableQuantity),
    }
  })
}

/** What a selection is worth to the buyer, and what they would leave behind. */
export type SellValueSummary = {
  /** Total cash the buyer would pay for the copies they will take. */
  value: number
  /** Copies the buyer will take. */
  sellableCount: number
  /** Copies with no active offer at all — unquoted, or the buyer has paused them. */
  notOnBuylistCount: number
  /** Copies the buyer has an active offer for but is already full on. */
  overLimitCount: number
  /** Non-English copies — the buyer's feed is English-only, so never quotable. */
  nonEnglishCount: number
}

/**
 * Whether a summary covers no copies at all. The stats read their own gate off
 * this rather than taking a card count beside the summary: two same-typed
 * numbers next to each other are two arguments that can be swapped, and a
 * summary already knows how many copies went into it.
 */
export function isEmptySellSummary(summary: SellValueSummary): boolean {
  return (
    summary.sellableCount +
      summary.notOnBuylistCount +
      summary.overLimitCount +
      summary.nonEnglishCount ===
    0
  )
}

/** Summarize {@link allocateSellQuantities} into the header/dialog figures. */
export function summarizeSellValue(
  reads: QuoteReads,
  cards: readonly SellableCard[],
): SellValueSummary {
  const summary: SellValueSummary = {
    value: 0,
    sellableCount: 0,
    notOnBuylistCount: 0,
    overLimitCount: 0,
    nonEnglishCount: 0,
  }
  for (const allocation of allocateSellQuantities(reads, cards)) {
    summary.value = roundCents(summary.value + allocation.value)
    summary.sellableCount += allocation.sellableQuantity
    const leftover = allocation.card.quantity - allocation.sellableQuantity
    if (leftover === 0) continue
    if (isActiveOffer(allocation.quote)) summary.overLimitCount += leftover
    else if (isNonEnglishSellable(allocation.card)) summary.nonEnglishCount += leftover
    else summary.notOnBuylistCount += leftover
  }
  return summary
}

/**
 * The parenthetical after a sell value, naming the copies the buyer will not
 * take. Null when they would take everything selected.
 */
export function sellShortfallNote(summary: SellValueSummary): string | null {
  const parts: string[] = []
  if (summary.notOnBuylistCount > 0) {
    parts.push(t('site.sell.notOnBuylist', { count: summary.notOnBuylistCount }))
  }
  if (summary.overLimitCount > 0) {
    parts.push(t('site.sell.overLimit', { count: summary.overLimitCount }))
  }
  if (summary.nonEnglishCount > 0) {
    // The buyer's feed is English-only; these copies are structurally
    // unquotable, not merely unlisted, so they get their own wording.
    parts.push(t('site.sell.nonEnglish', { count: summary.nonEnglishCount }))
  }
  return parts.length > 0
    ? t('site.sell.shortfall', { parts: formatUnitList(currentLocale(), parts) })
    : null
}

/**
 * Render a selection as the buyer's cart CSV, using the buyer's own listing
 * title (card name plus variant note), edition spelling, and the
 * budget-capped quantities — the same rows
 * `ritual sell --output csv` writes for the same cards.
 */
export function selectionToCartCsv(reads: QuoteReads, cards: readonly SellableCard[]): SellCartCsv {
  const items = allocateSellQuantities(reads, cards).flatMap(
    ({ quote, sellableQuantity }): CkCartItem[] =>
      // `isActiveOffer` rather than a truthiness check: a cart row is a promise
      // to sell, so it must come from an offer the buyer will honor — today
      // that is implied by `sellableQuantity > 0`, but only because the
      // allocator zeroes paused quotes, which is not visible from here.
      isActiveOffer(quote) && sellableQuantity > 0
        ? [
            {
              name: quote.name,
              edition: quote.edition,
              variation: quote.variation,
              finish: quote.finish,
              quantity: sellableQuantity,
            },
          ]
        : [],
  )
  return buildCkCartCsv(items)
}
