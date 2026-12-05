/**
 * The quote book's pure half: the book's shape and the folds that put quotes
 * into it, the request builders, the quote transport factory, and the buylist
 * fields of a tile. The state is the pricing store's (`pricing.ts`): a list's
 * loader folds its baked quotes in, and a surface that prices printings no
 * list carried asks for what the book does not answer yet.
 *
 * One book per app rather than per page: the same printing is quoted the same
 * everywhere, a combined view spans several lists, and quotes survive in-SPA
 * navigation so switching lists does not reload them.
 */

import {
  BUYERS,
  buylistRequestFor as buildBuylistRequest,
  isActiveOffer,
  isQuotableCard,
  quoteKey,
  type BuyerId,
  type BuylistQuote,
  type BuylistQuoteRequest,
  type BuylistQuotesResponse,
  BUYLIST_CURRENCY,
  roundCents,
} from '../buylist'
import type { BakedBuylist } from '../list/site-data'
import { displayFinish, type Finish } from '../card/finish-condition'
import { isPricelessCard, type PricelessCard } from './priceless'
import type { CardLanguage } from '../card/card-language'
import { sitePriceForFinish, type PriceReads } from './price-view'
import type { ScryfallCard } from '../scryfall/types'
import { syncRef, type SyncMessageRef } from '../sync/message'
import { HttpStatusError } from './fetch-json'
import { sameFields, sameItems } from '../ui/equals'

/** Printings per request; the server caps a batch at 500. */
const QUOTE_BATCH_SIZE = 400

/** How a quote request is issued: the admin's credentialed fetch, or a public backend's endpoint. */
export type BuylistFetcher = (
  buyer: BuyerId,
  printings: readonly BuylistQuoteRequest[],
  signal?: AbortSignal,
) => Promise<BuylistQuotesResponse>

/** What a {@link createBuylistFetcher} transport varies. */
export type BuylistFetcherOptions = {
  /** Absolute or app-relative quote endpoint. */
  url: string
  /** Set to `'same-origin'` where the endpoint requires the session cookie (admin). */
  credentials?: RequestCredentials
}

/**
 * A quote transport. One factory so the public and admin sites differ only in
 * the URL and credentials, rather than in two copies of the same request.
 */
export function createBuylistFetcher(options: BuylistFetcherOptions): BuylistFetcher {
  return async (buyer, printings, signal) => {
    const response = await fetch(options.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buyer, printings }),
      ...(options.credentials ? { credentials: options.credentials } : {}),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) throw new HttpStatusError(response.status)
    return (await response.json()) as BuylistQuotesResponse
  }
}

/**
 * Why a quote request failed, as a reason phrase: the HTTP status when the
 * server answered, else the error the request raised (a network failure, whose
 * text is the browser's own).
 */
export function quoteFailureReason(e: unknown): SyncMessageRef {
  if (e instanceof HttpStatusError)
    return syncRef('site.sell.quotesHttpFailed', { status: e.status })
  return syncRef('site.sell.quotesFailed', { detail: e instanceof Error ? e.message : String(e) })
}

/** The buylist half of a `CardData`, derived from the quote book. */
export type BuylistCardFields = {
  /**
   * The active per-copy offer, or 0 when there is none. 0 is the "no price"
   * sentinel the site's filters, grouping and sorting already use for missing
   * card prices, so buylist prices slot into that machinery unchanged. A paused
   * offer (the buyer publishes a price but is not currently buying) reads as 0
   * too: it is not money you can get today.
   */
  buylistPrice: number
  buylistSpread: number
  onBuylist: boolean
}

/** No quote: what every card carries while sell mode is off. */
const NO_BUYLIST_FIELDS: Readonly<BuylistCardFields> = Object.freeze({
  buylistPrice: 0,
  buylistSpread: 0,
  onBuylist: false,
})

/**
 * The buylist fields for the printing a tile is actually displaying. Quoting the
 * displayed printing (rather than a list entry's own pin, which may be absent on
 * decks and wanted lists) is what keeps the buylist figure about the same copy
 * as the retail price shown beside it.
 *
 * Takes the same {@link QuotableRow} the page's quote requests are built from,
 * so the request side and the lookup side read one card, finish and language.
 * Its `priceless` is required — build it with `pricelessFacts`. It carries the
 * entry's *effective* labels and its custom-art facts: a
 * proxy is not a real card and a custom-art copy is not the printing a quote
 * would be for, so no buyer is offering anything for either — the same rule the
 * price engine and the bakers apply. It is one object rather than loose
 * arguments so a caller cannot pass the display URL and forget the
 * `hasCustomArt` fact beside it (an undeployed file has only the latter).
 *
 * Reads sell mode and the quotes through `reads`, so calling this inside a memo
 * makes that memo re-run when the mode flips or quotes arrive.
 */
export function buylistFieldsFor(reads: PriceReads, row: QuotableRow): Readonly<BuylistCardFields> {
  const { card, finish, language, priceless } = row
  // Gated on the mode, not just on the book: quotes outlive a toggle-off (they
  // are only dropped when the feed is refreshed), so without this a card would keep its
  // buylist price — and its on-buylist grouping — after sell mode was turned off.
  if (!reads.sellActive()) return NO_BUYLIST_FIELDS
  if (isPricelessCard(priceless)) return NO_BUYLIST_FIELDS
  // The entry's own language token as well as the resolved object's: under the
  // default `en` cache a `[ja]` line resolves to the English card, whose key an
  // English sibling in the same list may have baked. `isQuotableCard` is the one
  // rule the bake applies too.
  if (!isQuotableCard(card, language)) return NO_BUYLIST_FIELDS
  const resolvedFinish = displayFinish(card, finish)
  const quote = reads.quoteFor(card.set, card.collector_number, resolvedFinish)
  // Retail read in the buyer's currency, not the page's: subtracting a EUR
  // price from a USD offer would produce a number that means nothing. Source-
  // aware: under the Card Kingdom price view the spread is CK-buy vs CK-retail
  // (apples to apples for selling to CK), and switching the view to TCGplayer
  // compares the offer against the market price instead.
  const retail = sitePriceForFinish(reads, card, resolvedFinish, BUYLIST_CURRENCY)
  // Both sides fall back to 0 when missing, so the spread is always a number: a
  // card with no offer is simply the worst possible deal on its retail price,
  // and one with no USD retail is measured against the offer alone.
  const buylistPrice = isActiveOffer(quote) ? quote.priceBuy : 0
  return {
    buylistPrice,
    buylistSpread: roundCents(buylistPrice - retail),
    // "On the buylist" means the buyer will take the card *today*, not merely
    // that their catalog lists the printing. Card Kingdom's feed carries every
    // product they have ever sold — nearly half of it with `qtyBuying: 0` — so
    // keying this on the quote's mere existence made the filter and the grouping
    // pass almost every English printing, while the tile beside them showed no
    // offer at all.
    //
    // Derived from the price rather than re-read from `quote.buying`, so the
    // "true exactly when `buylistPrice > 0`" the tile badge, the buylist-price
    // filter and `CardData.onBuylist`'s doc all rely on is a property of this
    // line — not a claim about what a buyer's adapter happens to publish.
    onBuylist: buylistPrice > 0,
  }
}

/**
 * The quote request for a displayed printing, or null when it has no resolved
 * card or is not quotable.
 *
 * Delegates to the shared `src/buylist/request.ts` rule rather than restating
 * it: the server-side bake builds its keys through the same function, and the
 * two must agree exactly or a baked quote is never found.
 */
export function buylistRequestFor(
  card: ScryfallCard | null,
  finish: Finish | undefined,
  language?: CardLanguage,
): BuylistQuoteRequest | null {
  return buildBuylistRequest(card, finish, language)
}

/** One line of a page as the quote rule sees it: the card it shows and what is known about the copy, before any price. */
export type QuotableRow = {
  card: ScryfallCard | null
  finish: Finish | undefined
  language: CardLanguage | undefined
  priceless: PricelessCard
}

/** The quote requests for a page's lines, one per printing and finish. */
export function quoteRequestsFor(rows: readonly QuotableRow[]): BuylistQuoteRequest[] {
  // Both helpers are the canonical ones: rolling the key format by hand here
  // would let the request side drift from the book's lookups. The entry's own
  // language token goes through too: a `[ja]` copy resolving to the English
  // card object must not be quoted at the English price.
  const requests = new Map<string, BuylistQuoteRequest>()
  for (const row of rows) {
    // A proxy and a custom-art copy are never quoted (see `buylistFieldsFor`),
    // so asking about the printing would spend a request on an answer nothing
    // can display.
    if (isPricelessCard(row.priceless)) continue
    const request = buylistRequestFor(row.card, row.finish, row.language)
    if (!request) continue
    requests.set(quoteRequestKey(request), request)
  }
  return [...requests.values()]
}

/** One buyer's quotes. */
export type QuoteShelf = {
  /** The buyer's offers by quote key. Keeps its identity while no offer changes. */
  readonly quotes: ReadonlyMap<string, BuylistQuote>
  /** Keys answered for, with or without a product, so they are never asked again. */
  readonly resolved: ReadonlySet<string>
}

/** The session's quotes. Immutable: a fold returns a new book, or the same one when nothing changed. */
export type QuoteBookState = {
  /** The feed generation these quotes belong to; `invalidate` starts the next. */
  readonly epoch: number
  readonly shelves: ReadonlyMap<BuyerId, QuoteShelf>
}

/** Nothing to ask. One shared array, so "nothing outstanding" is an identity. */
export const NO_QUOTE_REQUESTS: readonly BuylistQuoteRequest[] = Object.freeze([])

const NO_QUOTES: ReadonlyMap<string, BuylistQuote> = new Map()

const EMPTY_SHELF: QuoteShelf = { quotes: NO_QUOTES, resolved: new Set() }

/** A book holding no quotes, for the feed generation `epoch`. */
export function emptyQuoteBook(epoch: number): QuoteBookState {
  return { epoch, shelves: new Map() }
}

/** The buyer's offers; one shared empty map when the book holds none for them. */
export function quotesOf(book: QuoteBookState, buyer: BuyerId): ReadonlyMap<string, BuylistQuote> {
  return book.shelves.get(buyer)?.quotes ?? NO_QUOTES
}

/** `book` with `shelves` replaced; `book` itself when no shelf changed. */
function withShelves(
  book: QuoteBookState,
  changed: ReadonlyMap<BuyerId, QuoteShelf>,
): QuoteBookState {
  if (changed.size === 0) return book
  const shelves = new Map(book.shelves)
  for (const [buyer, shelf] of changed) shelves.set(buyer, shelf)
  return { epoch: book.epoch, shelves }
}

/** One offer against another, field by field; a field added to the type must be compared here. */
const sameQuote = sameFields<BuylistQuote>({
  priceBuy: Object.is,
  qtyBuying: Object.is,
  priceRetail: Object.is,
  qtyRetail: Object.is,
  finish: Object.is,
  matchVia: Object.is,
  ambiguous: Object.is,
  productId: Object.is,
  name: Object.is,
  edition: Object.is,
  variation: Object.is,
  url: Object.is,
  buying: Object.is,
})

/**
 * `shelf` with `quotes` written over it and `keys` marked answered; `shelf`
 * itself when nothing changed. A quote replaces the shelf's only when a field
 * differs: the same offer parsed again (a list downloaded twice) folds to
 * nothing, so the page that reads the shelf is not rebuilt.
 */
function foldIntoShelf(
  shelf: QuoteShelf,
  quotes: Iterable<readonly [string, BuylistQuote]>,
  keys: Iterable<string>,
): QuoteShelf {
  let nextQuotes: Map<string, BuylistQuote> | null = null
  for (const [key, quote] of quotes) {
    const held = shelf.quotes.get(key)
    if (held !== undefined && sameQuote(held, quote)) continue
    nextQuotes ??= new Map(shelf.quotes)
    nextQuotes.set(key, quote)
  }
  let nextResolved: Set<string> | null = null
  for (const key of keys) {
    if (shelf.resolved.has(key) || nextResolved?.has(key)) continue
    nextResolved ??= new Set(shelf.resolved)
    nextResolved.add(key)
  }
  if (nextQuotes === null && nextResolved === null) return shelf
  return { quotes: nextQuotes ?? shelf.quotes, resolved: nextResolved ?? shelf.resolved }
}

/** `book` with a list's baked quotes folded in, for every buyer the payload names. */
export function foldBakedQuotes(book: QuoteBookState, baked: BakedBuylist): QuoteBookState {
  const changed = new Map<BuyerId, QuoteShelf>()
  for (const buyer of BUYERS) {
    const payload = baked[buyer]
    if (!payload) continue
    const shelf = book.shelves.get(buyer) ?? EMPTY_SHELF
    // Every baked key counts as answered for, so the book never asks again for
    // a printing a list already settled.
    const next = foldIntoShelf(shelf, Object.entries(payload.quotes), Object.keys(payload.quotes))
    if (next !== shelf) changed.set(buyer, next)
  }
  return withShelves(book, changed)
}

/** Whether the payload carries quotes for `buyer`; with no buyer, for any. */
export function hasBakedQuotes(baked: BakedBuylist | undefined, buyer?: BuyerId): boolean {
  if (buyer !== undefined) return baked?.[buyer] !== undefined
  return BUYERS.some((each) => baked?.[each] !== undefined)
}

/** The quote key of a request. */
export function quoteRequestKey(request: BuylistQuoteRequest): string {
  return quoteKey(request.set, request.collectorNumber, request.finish)
}

/** The requests `book` has no answer for, one per quote key, in `requests`' order. */
export function unresolvedRequests(
  book: QuoteBookState,
  buyer: BuyerId,
  requests: readonly BuylistQuoteRequest[],
): readonly BuylistQuoteRequest[] {
  const resolved = book.shelves.get(buyer)?.resolved
  const taken = new Set<string>()
  const missing: BuylistQuoteRequest[] = []
  for (const request of requests) {
    const key = quoteRequestKey(request)
    if (resolved?.has(key) || taken.has(key)) continue
    taken.add(key)
    missing.push(request)
  }
  return missing.length === 0 ? NO_QUOTE_REQUESTS : missing
}

/** One request against another, field by field; a field added to the type must be compared here. */
const sameQuoteRequest = sameFields<BuylistQuoteRequest>({
  set: Object.is,
  collectorNumber: Object.is,
  finish: Object.is,
  scryfallId: Object.is,
  language: Object.is,
})

/** The same requests in the same order (field by field). */
export function sameQuoteRequests(
  a: readonly BuylistQuoteRequest[],
  b: readonly BuylistQuoteRequest[],
): boolean {
  return sameItems(a, b, sameQuoteRequest)
}

/**
 * Whether a request for `inForce` still serves a demand whose outstanding
 * printings are now `next`: something is left to ask, and all of it is in
 * `inForce`. The equality of a demand's outstanding list, so a list that only
 * shrank does not restart the request that already covers it.
 *
 * Deliberately not symmetric, and an empty `next` is never covered (unless it
 * is `inForce` itself): "nothing left" must replace the list, which is what ends
 * a request's loading and what cancels it when quotes stop being wanted.
 */
export function coversQuoteRequests(
  inForce: readonly BuylistQuoteRequest[],
  next: readonly BuylistQuoteRequest[],
): boolean {
  if (inForce === next) return true
  if (next.length === 0) return false
  const keys = new Set(inForce.map(quoteRequestKey))
  return next.every((request) => keys.has(quoteRequestKey(request)))
}

/** `book` with the answers to `asked` folded in; `book` itself when it is another epoch's. */
export function foldQuoteResponses(
  book: QuoteBookState,
  epoch: number,
  buyer: BuyerId,
  asked: readonly BuylistQuoteRequest[],
  responses: readonly BuylistQuotesResponse[],
): QuoteBookState {
  if (book.epoch !== epoch) return book
  const shelf = book.shelves.get(buyer) ?? EMPTY_SHELF
  // Every asked key is answered for, a printing the buyer has no product for
  // included: a miss is an answer too.
  const next = foldIntoShelf(
    shelf,
    responses.flatMap((response) => Object.entries(response.quotes)),
    asked.map(quoteRequestKey),
  )
  return next === shelf ? book : withShelves(book, new Map([[buyer, next]]))
}

/**
 * Ask `fetcher` for `requests` in batches of {@link QUOTE_BATCH_SIZE}, one after
 * another. Rejects with the first failure, or with the abort.
 */
export async function fetchQuoteBatches(
  fetcher: BuylistFetcher,
  buyer: BuyerId,
  requests: readonly BuylistQuoteRequest[],
  signal: AbortSignal,
): Promise<BuylistQuotesResponse[]> {
  const responses: BuylistQuotesResponse[] = []
  for (let i = 0; i < requests.length; i += QUOTE_BATCH_SIZE) {
    signal.throwIfAborted()
    responses.push(await fetcher(buyer, requests.slice(i, i + QUOTE_BATCH_SIZE), signal))
  }
  return responses
}
