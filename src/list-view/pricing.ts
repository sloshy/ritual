/**
 * The pricing store: sell mode, the price view (which store every price in
 * view comes from) and the quotes, one per app.
 *
 * App-wide rather than per page: the same printing must price the same
 * everywhere, a chosen store and sell mode survive in-app navigation, and the
 * cross-list selection dialog has no page to ask. Each app creates it once in
 * its providers and hands it the deployment's config as accessors (the public
 * site derives them from the index in force; the admin hands it plain state its
 * loaders write). Read with {@link usePricing}.
 *
 * The store is the one choice: every store has exactly one currency, so the
 * currency in view is always derived, never held.
 */

import {
  createContext,
  createMemo,
  createSignal,
  onCleanup,
  useContext,
  type Accessor,
  type SignalOptions,
} from 'solid-js'
import { DEFAULT_BUYER, supportsCartCsv, type BuyerId } from '../buylist'
import type { PriceCurrency } from '../pricing/price-currency'
import { sourceCurrency, type PriceSource, type UsdPriceSource } from '../pricing/price-source'
import type { SyncMessageRef } from '../sync/message'
import { sameItems } from '../ui/equals'
import { apiUrl } from './api-base'
import {
  buylistError,
  buylistLoading,
  createBuylistFetcher,
  quoteFor,
  resetBuylistQuotes,
  setBuylistFetcher,
  type BuylistFetcher,
} from './buylist-quotes'
import {
  offeredPick,
  offeredPriceSources,
  offersUsdSourceChoiceFor,
  pricesEnabledFor,
  resolveActiveStore,
  resolveUsdSource,
  usdSourceChoices,
  type PriceReads,
  type PriceViewConfig,
  type QuoteLookup,
} from './price-view'

/** Whether a deployment's list pages carry their quotes baked or ask for them. */
export type QuoteSourceKind = 'baked' | 'live'

/** Session state a shared link carries. */
export type UrlSession = {
  sellMode?: boolean | undefined
  buyer?: BuyerId | undefined
  priceSource?: PriceSource | undefined
}

export type PricingInputs = {
  /**
   * Enabled stores and the default store. Settled wherever the store is
   * created, and never in flight afterwards: a value held in force, or plain
   * state a loader's continuation writes.
   */
  config: Accessor<PriceViewConfig>
  /** Whether this deployment offers sell mode. Same rule as `config`. */
  sellOffered: Accessor<boolean>
  /** How to quote on demand, or null when there is no backend to ask. */
  transport: Accessor<BuylistFetcher | null>
  /** Public `'baked'`, admin `'live'`. */
  quoteSource: QuoteSourceKind
}

export type SellMode = {
  /** Whether this deployment offers sell mode. */
  offered: Accessor<boolean>
  /** On and offered. */
  active: Accessor<boolean>
  /**
   * True from the click until the mode turns on, one paint later. Read only by
   * the toolbar's toggle: turning sell mode on rebuilds every card on the page,
   * so the flip waits for the pressed toggle to paint. Controls that display
   * sell data read {@link SellMode.active}.
   */
  engaging: Accessor<boolean>
  /** The buyer sell mode quotes against. */
  buyer: Accessor<BuyerId>
  /**
   * The buyer to offer a cart export for, or null: null whenever sell mode is
   * off or the buyer's cart format is one Ritual cannot render. The one answer
   * every surface that offers a cart file asks.
   */
  cartBuyer: Accessor<BuyerId | null>
  /** The click path: paint the control first, then turn the mode on. */
  engage: () => void
  /** Set at once, dropping a pending engage: turning off, and state that arrives from a link. */
  set: (next: boolean) => void
  setBuyer: (next: BuyerId) => void
}

export type PriceView = {
  /**
   * Whether the site displays prices at all. False when `priceSources` is an
   * explicit empty list: every price surface hides itself on this one answer.
   */
  enabled: Accessor<boolean>
  /** The stores the header's picker offers, in picker order. Keeps its identity while the list is equal. */
  offered: Accessor<readonly PriceSource[]>
  /** The store every price in view comes from. */
  store: Accessor<PriceSource>
  /** The currency in view: the store's one currency. */
  currency: Accessor<PriceCurrency>
  /** The USD store in force. */
  usdSource: Accessor<UsdPriceSource>
  /** The USD stores a dialog's USD-store selector offers. Keeps its identity while the list is equal. */
  usdChoices: Accessor<readonly UsdPriceSource[]>
  /** Whether a dialog offers a USD-store choice in `currency`. */
  offersUsdChoice: (currency: PriceCurrency) => boolean
  /**
   * Whether the store in view is an explicit pick this deployment can honour,
   * rather than the default or sell mode's courtesy default. The URL sync
   * writes the store only then, so a default is never baked into a shared link.
   */
  explicit: Accessor<boolean>
  /** A deliberate pick by the user. Runs the `onPicked` listeners in the same frame. */
  pick: (source: PriceSource) => void
  /** Run `listener` on every user pick. Returns the unsubscribe. */
  onPicked: (listener: () => void) => () => void
}

/** The quotes: reads, and the feed's invalidation. */
export type QuoteBook = {
  quoteFor: QuoteLookup
  /** True while a quote request is out. */
  loading: Accessor<boolean>
  /** Why quotes are missing, or null. */
  error: Accessor<SyncMessageRef | null>
  /** Whether quotes can be requested on demand. */
  online: Accessor<boolean>
  source: QuoteSourceKind
  /** Drop every loaded quote; the server's feed changed. */
  invalidate: () => void
}

export type Pricing = {
  sell: SellMode
  view: PriceView
  quotes: QuoteBook
  reads: PriceReads
  /** Apply what a link asked for. A link's store is not a user pick: no `onPicked` listener runs. */
  applyUrlSession: (session: UrlSession) => void
}

/**
 * The pricing store. Nothing in it reads the quotes to decide sell or view
 * state: the quotes are requested for what sell mode and the view show, so a
 * view that read them back would never settle.
 */
export function createPricing(inputs: PricingInputs): Pricing {
  // --- sell mode ---
  // A page opened from a shared link writes these while it sets up
  // (`applyUrlSession` from `useListViewUrlSync`), until that moves to the
  // navigation; hence `ownedWrite` on all four.
  const URL_WRITTEN = { ownedWrite: true } satisfies SignalOptions<unknown>
  // The user's switch. It turns itself off when the deployment stops offering
  // sell mode, and a returning offer does not turn it back on.
  const [on, setOn] = createSignal<boolean>(
    (prev) => (inputs.sellOffered() ? (prev ?? false) : false),
    URL_WRITTEN,
  )
  const [buyer, setBuyer] = createSignal<BuyerId>(DEFAULT_BUYER, URL_WRITTEN)
  const [engaging, setEngaging] = createSignal(false, URL_WRITTEN)
  // Gated again where it is read, and every write below is guarded too. The
  // gate keeps a write from showing while the mode is not offered; the guard
  // keeps it from being stored at all, since a writable derivation keeps a
  // local write until its source changes and then recomputes with it as
  // `prev`: an `on` written true while the offer was withdrawn would turn sell
  // mode on when the offer returns.
  const active = createMemo(() => inputs.sellOffered() && on())
  const cartBuyer = createMemo<BuyerId | null>(() =>
    active() && supportsCartCsv(buyer()) ? buyer() : null,
  )

  // The pending engage's scheduler handles, so an explicit set can cancel it.
  let pendingFrame: number | null = null
  let pendingFlip: ReturnType<typeof setTimeout> | null = null
  const cancelEngage = (): void => {
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame)
    if (pendingFlip !== null) clearTimeout(pendingFlip)
    pendingFrame = null
    pendingFlip = null
  }
  onCleanup(cancelEngage)
  // Turn sell mode on once the browser has painted the pressed toggle. The wait
  // is one frame plus a task: a `requestAnimationFrame` callback still runs
  // before the paint it belongs to, so the timeout inside it puts the flip
  // after pixels are on screen. A hidden tab pauses frames, which only delays a
  // mode the user cannot see turning on. Turning sell mode off has no such
  // wait: there is no busy state to show for it.
  const engage = (): void => {
    if (active() || engaging()) return
    setEngaging(true)
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null
      pendingFlip = setTimeout(() => {
        pendingFlip = null
        // Both land in one flush, so the toggle never renders un-pressed between
        // them. An offer withdrawn while the flip waited leaves the mode off.
        setEngaging(false)
        if (inputs.sellOffered()) setOn(true)
      }, 0)
    })
  }
  const set = (next: boolean): void => {
    cancelEngage()
    setEngaging(false)
    setOn(next && inputs.sellOffered())
  }

  // --- price view ---
  // The store picked on purpose (the header, a dialog, a shared link); null
  // until then, when the view follows the configured default.
  const [picked, setPicked] = createSignal<PriceSource | null>(null, URL_WRITTEN)
  const enabled = createMemo(() => pricesEnabledFor(inputs.config()))
  const offered = createMemo<readonly PriceSource[]>(() => offeredPriceSources(inputs.config()), {
    equals: sameItems,
  })
  const usdChoices = createMemo<readonly UsdPriceSource[]>(
    () => usdSourceChoices(inputs.config()),
    { equals: sameItems },
  )
  const store = createMemo(() => resolveActiveStore(inputs.config(), picked(), active()))
  const usdSource = createMemo(() => resolveUsdSource(inputs.config(), store()))
  const currency = createMemo(() => sourceCurrency(store()))
  const explicit = createMemo(() => offeredPick(offered(), picked()) !== null)
  // An event emitter, not state: a pick tells its listeners in its own frame.
  const listeners = new Set<() => void>()
  const pick = (source: PriceSource): void => {
    setPicked(source)
    for (const listener of listeners) listener()
  }
  const onPicked = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  // --- quotes: transitional, until the quote book replaces the quote module ---
  // The quote module still holds the quotes and issues the requests. Its one
  // transport is installed here, resolved per call from the transport in force;
  // with no backend it asks the same-origin endpoint, as it always has, so a
  // static host's 404 is the failure it records.
  // Mirrors the quote module's own default fetcher, until the quote book replaces both.
  const sameOrigin = createBuylistFetcher({ url: apiUrl(null, 'api/buylist/quotes') })
  setBuylistFetcher((asked, printings) => (inputs.transport() ?? sameOrigin)(asked, printings))
  const quotes: QuoteBook = {
    quoteFor,
    loading: buylistLoading,
    error: buylistError,
    online: () => inputs.transport() !== null,
    source: inputs.quoteSource,
    invalidate: resetBuylistQuotes,
  }

  return {
    sell: {
      offered: inputs.sellOffered,
      active,
      engaging,
      buyer,
      cartBuyer,
      engage,
      set,
      setBuyer: (next) => {
        setBuyer(next)
      },
    },
    view: {
      enabled,
      offered,
      store,
      currency,
      usdSource,
      usdChoices,
      offersUsdChoice: (shown) => offersUsdSourceChoiceFor(inputs.config(), shown),
      explicit,
      pick,
      onPicked,
    },
    quotes,
    reads: { usdSource, sellActive: active, quoteFor },
    applyUrlSession: (session) => {
      if (session.sellMode) set(true)
      if (session.buyer) setBuyer(session.buyer)
      if (session.priceSource) setPicked(session.priceSource)
    },
  }
}

/** The app's pricing store, provided by each app's providers. */
export const PricingContext = createContext<Pricing>()

/** The pricing store in force. */
export function usePricing(): Pricing {
  return useContext(PricingContext)
}
