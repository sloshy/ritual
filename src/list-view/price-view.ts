/**
 * The client's price view: which stores a deployment offers prices from,
 * which store the user is looking at, and the one price-read helper every
 * source-aware surface goes through.
 *
 * The rules are pure functions of a deployment's {@link PriceViewConfig}, the
 * user's pick and the sell mode ({@link resolveActiveStore},
 * {@link resolveUsdSource}); the price helpers take the reactive reads they
 * need as a {@link PriceReads}, so a memo calling one tracks only what it
 * calls.
 *
 * Module-level (like `sell-mode` and `buylist-quotes`) rather than per-page:
 * the same printing must price the same everywhere, and the chosen store
 * survives in-SPA navigation. Both SPAs share it — the public site seeds it
 * from `index.json`, the admin site from `/api/config` ({@link seedPriceView}).
 *
 * The store is the one choice: every store has exactly one currency, so the
 * currency in view is always derived ({@link activeCurrency}), never held.
 */

import { type Accessor } from 'solid-js'
import { createLatestSignal } from '../ui/latest-signal'
import { sameFields, sameItems } from '../ui/equals'
import { displayFinish, type Finish } from '../card/finish-condition'
import {
  getCardPriceForEntry,
  getCardPriceForFinish,
  type PriceCurrency,
} from '../pricing/price-currency'
import { displayLanguage, scryfallCardLanguage, type CardLanguage } from '../card/card-language'
import {
  DEFAULT_PRICE_SOURCE,
  DEFAULT_PRICE_SOURCES,
  USD_PRICE_SOURCES,
  isUsdPriceSource,
  orderedPriceSources,
  sourceCurrency,
  type PriceSource,
  type UsdPriceSource,
} from '../pricing/price-source'
import type { BuylistQuote } from '../buylist'
import { sellModeActive } from './sell-mode'
import type { ScryfallCard } from '../scryfall/types'

// Re-exported so the site modules keep one import home for the choice axis.
export type { UsdPriceSource } from '../pricing/price-source'

/** What a deployment offers: its stores and the one it opens on. */
export type PriceViewConfig = {
  stores: readonly PriceSource[]
  defaultSource: PriceSource
}

/** The shipped defaults: what a store reads before a deployment has said anything. */
export const DEFAULT_PRICE_VIEW: Readonly<PriceViewConfig> = Object.freeze({
  stores: DEFAULT_PRICE_SOURCES,
  defaultSource: DEFAULT_PRICE_SOURCE,
})

/** Equal stores in equal order, and the same store to open on. */
export const samePriceViewConfig: (a: PriceViewConfig, b: PriceViewConfig) => boolean =
  sameFields<PriceViewConfig>({ stores: sameItems, defaultSource: Object.is })

/** The buyer's offer for a printing at a finish, or undefined. */
export type QuoteLookup = (
  set: string,
  collectorNumber: string,
  finish: Finish,
) => BuylistQuote | undefined

/**
 * The reactive reads a pure price or quote helper needs. Functions, so a
 * helper tracks only what it calls.
 */
export type PriceReads = {
  /** The USD store in force. */
  usdSource: () => UsdPriceSource
  /** Whether sell mode is on. */
  sellActive: () => boolean
  quoteFor: QuoteLookup
}

/** The slice a helper that only looks quotes up takes. */
export type QuoteReads = Pick<PriceReads, 'quoteFor'>

/** The stores the header's picker offers: every enabled store, in picker order. */
export function offeredPriceSources(config: PriceViewConfig): PriceSource[]
/** The module view's offered stores (transitional, until the pricing store replaces the module state). */
export function offeredPriceSources(): PriceSource[]
export function offeredPriceSources(config: PriceViewConfig = moduleConfig()): PriceSource[] {
  return orderedPriceSources(config.stores)
}

/**
 * Whether the site displays prices at all. False when the `priceSources`
 * config key is an explicit empty array — every price surface (per-card
 * prices, totals, price sort/filter/grouping, the header's store picker) hides
 * itself on this one answer.
 */
export function pricesEnabledFor(config: PriceViewConfig): boolean {
  return config.stores.length > 0
}

/**
 * The user's pick as this deployment can honour it: the pick when offered,
 * else an offered store in the same currency, else null. A pick for a store
 * with no offered sibling (a link built for another deployment) is no pick at
 * all — it neither suppresses sell mode's courtesy default nor makes the view
 * explicit, so the URL sync never bakes the fallback into the link.
 */
export function offeredPick(
  offered: readonly PriceSource[],
  picked: PriceSource | null,
): PriceSource | null {
  if (picked === null || offered.includes(picked)) return picked
  return offered.find((source) => sourceCurrency(source) === sourceCurrency(picked)) ?? null
}

/**
 * The store every price in view comes from:
 *
 * - the user's pick, while it is offered — or, when a changed store list took
 *   it away, another offered store in the same currency;
 * - otherwise the configured default when offered, else the first offered
 *   store — except that sell mode switches a USD default to Card Kingdom
 *   retail (when offered), so the offer sits beside what CK charges. A
 *   non-USD view is left alone: sell mode never changes the currency.
 */
export function resolveActiveStore(
  config: PriceViewConfig,
  picked: PriceSource | null,
  sellActive: boolean,
): PriceSource {
  const offered = offeredPriceSources(config)
  const honoured = offeredPick(offered, picked)
  if (honoured !== null) return honoured
  const configured = config.defaultSource
  const opening = offered.includes(configured) ? configured : (offered[0] ?? configured)
  if (sellActive && isUsdPriceSource(opening) && offered.includes('cardkingdom')) {
    return 'cardkingdom'
  }
  return opening
}

/**
 * The USD store in force: the active store when it is a USD one, else the USD
 * store a dollar comparison (sell mode's spread) reads while EUR or tix is in
 * view — the configured default when it is an offered USD store, else the
 * first offered one, else TCGplayer.
 */
export function resolveUsdSource(config: PriceViewConfig, store: PriceSource): UsdPriceSource {
  if (isUsdPriceSource(store)) return store
  const configured = config.defaultSource
  if (isUsdPriceSource(configured) && config.stores.includes(configured)) return configured
  return usdSourceChoices(config)[0] ?? 'tcgplayer'
}

/** The USD stores a dialog's USD-store selector offers, in canonical order. */
export function usdSourceChoices(config: PriceViewConfig): UsdPriceSource[]
/** The module view's USD-store choices (transitional, until the pricing store replaces the module state). */
export function usdSourceChoices(): UsdPriceSource[]
export function usdSourceChoices(config: PriceViewConfig = moduleConfig()): UsdPriceSource[] {
  return USD_PRICE_SOURCES.filter((source) => config.stores.includes(source))
}

/**
 * Whether a dialog offers a USD-store choice at all: only while USD is in
 * view, and only when more than one USD store is enabled.
 */
export function offersUsdSourceChoiceFor(
  config: PriceViewConfig,
  currency: PriceCurrency,
): boolean {
  return currency === 'usd' && usdSourceChoices(config).length > 1
}

/**
 * Whether a displayed card object is a non-English printing. The buyer's feed
 * is English-only and keyed by `set:cn`, which an alternate-language object
 * *shares* with its English twin — so quoting it would silently price a
 * Japanese card at the English offer. Non-English cards are therefore never
 * requested or priced; they surface as "non-English — not quotable".
 */
export function isNonEnglishCard(card: ScryfallCard | null): boolean {
  return card !== null && scryfallCardLanguage(card) !== 'en'
}

/**
 * The price a source-aware surface displays for a printing+finish in a
 * currency.
 *
 * USD under the Card Kingdom source reads the buylist quote's `priceRetail`
 * (0 when CK has no product for the printing — an honest N/A, never a
 * TCGplayer fallback; an out-of-stock product keeps its listed price).
 * Everything else reads Scryfall exactly as before. Reactive through `reads`:
 * it reads the USD store and (on the CK path) the quotes, so a memo calling it
 * re-runs on a source switch and as quotes arrive.
 *
 * The printing pickers and the card modal's other-printings grid *do* go
 * through this, and are the reason quotes exist for printings no list displays:
 * a build with the CK source enabled bakes every printing a list carries, and a
 * live backend quotes the rest on demand (`printing-quotes.ts`). A printing the
 * buyer has no product for still reads 0 — an honest N/A beside the finishes
 * they do stock.
 *
 * Surfaces that do not go through this helper: the trade board's own
 * valuations and the deck page's lowest-price printing selection stay Scryfall
 * (baked per currency), and the index page's summary totals read figures baked
 * per store instead (`getSummaryTotalPrice` at the active store).
 */
export function sitePriceForFinish(
  reads: PriceReads,
  card: ScryfallCard,
  finish: Finish,
  currency: PriceCurrency,
): number {
  if (currency === 'usd' && reads.usdSource() === 'cardkingdom') {
    return cardKingdomRetailFromQuotes(reads, card, finish)
  }
  return getCardPriceForFinish(card, finish, currency)
}

/** The tokens of a list entry that decide its price. */
export type PricedEntryTokens = {
  /** The entry's own finish token; absent means the printing's default finish. */
  finish?: Finish
  /** The entry's own language token; a non-English copy has no Card Kingdom offer. */
  language?: CardLanguage
}

/**
 * A list entry's price under the active store: {@link getCardPriceForEntry}'s
 * rule for Scryfall's stores, and the Card Kingdom quote at the same display
 * finish — never for a non-English copy, which the buyer does not buy. The
 * client twin of what the bake and `ritual price` compute for the same entry.
 */
export function sitePriceForEntry(
  reads: PriceReads,
  card: ScryfallCard,
  entry: PricedEntryTokens,
  currency: PriceCurrency,
): number {
  if (currency === 'usd' && reads.usdSource() === 'cardkingdom') {
    return cardKingdomRetailFromQuotes(reads, card, entry.finish, entry.language)
  }
  return getCardPriceForEntry(card, entry.finish, currency)
}

/** {@link sitePriceForEntry} for a card shown with no entry behind it (a primer or changelog card). */
export function sitePrice(reads: PriceReads, card: ScryfallCard, currency: PriceCurrency): number {
  return sitePriceForEntry(reads, card, {}, currency)
}

/**
 * Card Kingdom's NM retail for the printing at the finish a tile displays it,
 * read off the *quotes* — the client-side twin of `cardKingdomRetail` in
 * `src/cardkingdom/retail.ts`, which answers the same question against the feed
 * on the server. The two must agree; keep any change to one in step with the
 * other. The finish resolves through `displayFinish`, the
 * same rule `buylistRequestFor` applied when the quote was baked or requested
 * — the two must agree or the lookup misses a quote that is sitting there.
 */
function cardKingdomRetailFromQuotes(
  reads: PriceReads,
  card: ScryfallCard,
  finish: Finish | undefined,
  language?: CardLanguage,
): number {
  // A buyer's feed is English-only and keyed by `set:cn`, which an
  // alternate-language object *shares* with its English twin — so reading a
  // quote for one would price a Japanese card at the English offer. The write
  // side (`buylistRequestFor`) has always refused to ask for them; the read side
  // must refuse to answer, now that the printing grid and the pickers render one
  // row per language and would otherwise show the twin's money on every one.
  // The entry's own language decides too: a `[ja]` deck line resolves to the
  // English object (decks hold no per-language objects), so the card alone
  // would price a Japanese copy at the English offer.
  if (isNonEnglishCard(card) || displayLanguage(language) !== 'en') return 0
  const retail =
    reads.quoteFor(card.set, card.collector_number, displayFinish(card, finish))?.priceRetail ?? 0
  return retail > 0 ? retail : 0
}

// --- Module view state: transitional, until the pricing store (`pricing.ts`) replaces it. ---

const [enabled, setEnabled] = createLatestSignal<readonly PriceSource[]>([...DEFAULT_PRICE_SOURCES])

/** The deployment's configured default store (`defaultPriceSource`). */
const [defaultSource, setDefaultSource] = createLatestSignal<PriceSource>(DEFAULT_PRICE_SOURCE)

/**
 * The store the user (or a shared URL) picked on purpose this session; null
 * until then, when the view follows the configured default. The one "user
 * picked" fact both SPAs read: a re-seed never overrides it, and sell mode's
 * courtesy default yields to it.
 */
// `ownedWrite`: a page opened from a shared link picks the store while it sets
// up (see `useListViewUrlSync`); what already rendered from the old value
// updates in the same flush. Latest-valued, like the store's other signals:
// a pick is read back (the active store, its currency) in the same handler.
const [pickedStore, setPickedStore] = createLatestSignal<PriceSource | null>(null, {
  ownedWrite: true,
})

/** The module view's config, as the pure rules take it. */
function moduleConfig(): PriceViewConfig {
  return { stores: enabled(), defaultSource: defaultSource() }
}

/** Whether the module view displays prices at all ({@link pricesEnabledFor}). */
export function pricesEnabled(): boolean {
  return pricesEnabledFor(moduleConfig())
}

/**
 * Seed the enabled stores. `undefined` reads as the default. Identity-guarded:
 * the seed re-runs on every live index refetch (tab refocus, navigation), and
 * an unchanged list must not invalidate every price memo on the page.
 */
function setEnabledPriceSources(sources: readonly PriceSource[] | undefined): void {
  const next = sources ? [...sources] : [...DEFAULT_PRICE_SOURCES]
  setEnabled((prev) => (sameItems(next, prev) ? prev : next))
}

/** What a deployment offers, as the module view is seeded with it. */
export type PriceViewSeed = PriceViewConfig

/**
 * Seed the view from the deployment's config (`index.json` on the public site,
 * `/api/config` on the admin). Safe to re-run on every fetch: it only ever
 * moves the view when nothing was picked, and a pick survives it.
 */
export function seedPriceView(seed: PriceViewSeed): void {
  setEnabledPriceSources(seed.stores)
  setDefaultSource(seed.defaultSource)
}

/**
 * The store every price in view comes from ({@link resolveActiveStore}). Reads
 * the global sell mode straight, not relayed through a page effect, so the
 * store switches in the same pass as the mode — one rebuild, not two.
 */
export const activeStore: Accessor<PriceSource> = () =>
  resolveActiveStore(moduleConfig(), pickedStore(), sellModeActive())

/** The currency in view: the active store's one currency. */
export const activeCurrency: Accessor<PriceCurrency> = () => sourceCurrency(activeStore())

/** The USD store in force ({@link resolveUsdSource}). */
export const activeUsdSource: Accessor<UsdPriceSource> = () =>
  resolveUsdSource(moduleConfig(), activeStore())

/**
 * Whether the store in view is an explicit choice (the header's picker, a
 * dialog's selector, a shared URL) rather than the default or sell mode's
 * courtesy default. The URL sync writes the store only then — a default must
 * not be baked into a shared link and promoted to a pick when it is opened.
 */
export const storeIsExplicit: Accessor<boolean> = () =>
  offeredPick(offeredPriceSources(moduleConfig()), pickedStore()) !== null

/**
 * Pick a store on purpose. The caller owns the currency-epoch bump for a user
 * click (see `pickPriceStore`); a shared URL's pick does not bump it.
 */
export function selectStore(source: PriceSource): void {
  setPickedStore(source)
}

/** Whether a dialog offers the module view a USD-store choice ({@link offersUsdSourceChoiceFor}). */
export function offersUsdSourceChoice(currency: PriceCurrency): boolean {
  return offersUsdSourceChoiceFor(moduleConfig(), currency)
}

/** Reset to the default state. Intended for tests. */
export function resetPriceView(): void {
  setEnabled([...DEFAULT_PRICE_SOURCES])
  setDefaultSource(DEFAULT_PRICE_SOURCE)
  setPickedStore(null)
}
