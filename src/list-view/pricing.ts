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
  createDeferred,
  createMemo,
  createSignal,
  onCleanup,
  useContext,
  type Accessor,
} from 'solid-js'
import {
  DEFAULT_BUYER,
  quoteKey,
  supportsCartCsv,
  type BuyerId,
  type BuylistQuoteRequest,
} from '../buylist'
import type { BakedBuylist } from '../list/site-data'
import type { PriceCurrency } from '../pricing/price-currency'
import { sourceCurrency, type PriceSource, type UsdPriceSource } from '../pricing/price-source'
import type { SyncMessageRef } from '../sync/message'
import { sameItems } from '../ui/equals'
import { isAbortError } from '../util/errors'
import {
  NO_QUOTE_REQUESTS,
  coversQuoteRequests,
  emptyQuoteBook,
  fetchQuoteBatches,
  foldBakedQuotes,
  foldQuoteResponses,
  hasBakedQuotes,
  quoteFailureReason,
  quotesOf,
  sameQuoteRequests,
  unresolvedRequests,
  type BuylistFetcher,
  type QuoteBookState,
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

/** Every member of {@link UrlSession}, so a new member fails to compile until it is listed. */
const URL_SESSION_FIELDS = {
  sellMode: true,
  buyer: true,
  priceSource: true,
} as const satisfies Record<keyof UrlSession, true>

/** The members of {@link UrlSession}: the link keys that name no view of a page's own. */
export const URL_SESSION_KEYS = Object.keys(URL_SESSION_FIELDS) as readonly (keyof UrlSession)[]

/** A link that asks nothing of the session. */
export const NO_URL_SESSION: Readonly<UrlSession> = Object.freeze({})

/**
 * What `session` asks of the store where sell mode is offered or not: its sell
 * mode and buyer count only where sell mode is offered, as a link's `sell=1`
 * itself does; its price store counts everywhere.
 */
function sessionWhere(
  session: Readonly<UrlSession> | undefined,
  sellOffered: boolean,
): Readonly<UrlSession> {
  if (session === undefined) return NO_URL_SESSION
  if (sellOffered) return session
  return session.priceSource === undefined ? NO_URL_SESSION : { priceSource: session.priceSource }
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
  /**
   * What the link the app opened with asked for: the store's first values.
   * Absent where no link carries session state (the admin).
   */
  initial?: Readonly<UrlSession>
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
  /** Set at once, dropping a pending engage: turning off, and state that arrives with a link. */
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

/** A surface's standing request for quotes. */
export type QuoteDemand = {
  /** True from the change that asked until its answer, or its failure, has landed. */
  loading: Accessor<boolean>
}

/** The session's quotes. */
export type QuoteBook = {
  quoteFor: QuoteLookup
  /**
   * Why the last quote request failed, or null. Sticky until a request
   * succeeds, a list arrives quoted or the feed is refreshed (`invalidate`);
   * held unrendered, so the notice that shows it relabels with the page.
   */
  error: Accessor<SyncMessageRef | null>
  /** Whether this deployment's list pages arrive quoted or ask. */
  source: QuoteSourceKind
  /**
   * Fold a list's baked quotes in. Called where the list's detail arrives: its
   * loader's continuation, never a computation or an effect.
   */
  absorb: (baked: BakedBuylist | undefined) => void
  /**
   * Keep the book supplied with offers for `requests` while the caller is
   * mounted: whatever the book does not answer yet is asked for, when there is
   * a backend to ask. Call it during a component's setup; the computations it
   * creates are the caller's and go with it. `requests` answers
   * `NO_QUOTE_REQUESTS` while nothing is wanted.
   */
  demand: (requests: Accessor<readonly BuylistQuoteRequest[]>) => QuoteDemand
  /** Drop every quote and start the next feed generation; every mounted demand asks again. */
  invalidate: () => void
}

/** Everything a demand's request depends on. A new object whenever any of it moves. */
type QuoteQuestion = {
  readonly asked: readonly BuylistQuoteRequest[]
  readonly fetcher: BuylistFetcher | null
  readonly buyer: BuyerId
  readonly epoch: number
}

export type Pricing = {
  sell: SellMode
  view: PriceView
  quotes: QuoteBook
  reads: PriceReads
}

/** The pricing store as its creator holds it: the store, and the writer only the creator calls. */
export type PricingStore = {
  readonly pricing: Pricing
  /**
   * Apply what a followed link asked for. Called from the navigation's handler.
   * A link's store is not a user pick: no `onPicked` listener runs.
   */
  readonly applyUrlSession: (session: Readonly<UrlSession>) => void
}

/**
 * The pricing store. Nothing in it reads the quotes to decide sell or view
 * state: the quotes are requested for what sell mode and the view show, so a
 * view that read them back would never settle.
 */
export function createPricing(inputs: PricingInputs): PricingStore {
  // --- sell mode ---
  // The user's switch, starting from the link the app opened with. It turns
  // itself off when the deployment stops offering sell mode, and a returning
  // offer does not turn it back on. The link is the first value only: it is
  // never read again, so nothing re-applies it.
  const [on, setOn] = createSignal<boolean>((prev) =>
    inputs.sellOffered() ? (prev ?? inputs.initial?.sellMode === true) : false,
  )
  // A link's buyer counts only where sell mode is offered.
  const [buyer, setBuyer] = createSignal<BuyerId>(
    (prev) => prev ?? sessionWhere(inputs.initial, inputs.sellOffered()).buyer ?? DEFAULT_BUYER,
  )
  const [engaging, setEngaging] = createSignal(false)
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
  const [picked, setPicked] = createSignal<PriceSource | null>(inputs.initial?.priceSource ?? null)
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

  // --- quotes ---
  // Plain state, written where quotes arrive (a list loader's continuation
  // through `absorb`, a request's continuation in `demand`) and by `invalidate`.
  // Nothing here is derived from a page: a page's data can be pending, or failed
  // after a re-read, and this store sits above every page's boundary.
  const [book, setBook] = createSignal<QuoteBookState>(emptyQuoteBook(0))
  const [quoteError, setQuoteError] = createSignal<SyncMessageRef | null>(null)
  // The buyer in force's offers. Its identity moves only when an offer does, so
  // a landing that only marks printings answered wakes no tile.
  const shelfQuotes = createMemo(() => quotesOf(book(), buyer()))
  const feedEpoch = createMemo(() => book().epoch)
  const quoteFor: QuoteLookup = (set, collectorNumber, finish) =>
    shelfQuotes().get(quoteKey(set, collectorNumber, finish))

  // Runs in a loader's continuation, so it reads no signal: the fold is over the
  // setter's own previous value and covers every buyer the payload names.
  const absorb = (baked: BakedBuylist | undefined): void => {
    if (!baked) return
    setBook((prev) => foldBakedQuotes(prev, baked))
    if (hasBakedQuotes(baked)) setQuoteError(null)
  }

  const demand = (requests: Accessor<readonly BuylistQuoteRequest[]>): QuoteDemand => {
    // Gated twice. `wanted` keeps the caller's walk from re-running on every
    // book write.
    const wanted = createMemo<readonly BuylistQuoteRequest[]>(
      () => (inputs.transport() === null ? NO_QUOTE_REQUESTS : requests()),
      { equals: sameQuoteRequests },
    )
    // What the request in force must cover. Replaced only when it is empty or
    // holds a printing the list in force does not, so a write that answers none
    // of this demand's printings, or answers some of them first (another
    // surface's landing, an absorbed list), and a card removed from the page, do
    // not restart a request that already covers what is left.
    const outstanding = createMemo<readonly BuylistQuoteRequest[]>(
      () => unresolvedRequests(book(), buyer(), wanted()),
      { equals: coversQuoteRequests },
    )
    // Everything the request depends on, as one value: a new question whenever
    // what is outstanding, the transport, the buyer or the feed epoch moves.
    const question = createMemo<QuoteQuestion>(() => ({
      asked: outstanding(),
      fetcher: inputs.transport(),
      buyer: buyer(),
      epoch: feedEpoch(),
    }))
    // The question last answered: by its request landing or failing, or at once
    // when it asks nothing. Deferred with a loading value, so nothing waits on
    // it: the page renders unquoted and the figures fill in. Its own answer
    // empties `outstanding`, which re-runs it to the synchronous "nothing asked".
    // It reads the gated memos and the epoch, never `book()`: a read of the book
    // here would restart the request on every write to it. The request never
    // rejects, and its continuations use only the question's own fields.
    const answered = createDeferred<QuoteQuestion | null>(
      () => {
        const q = question()
        const fetcher = q.fetcher
        if (q.asked.length === 0 || fetcher === null) return q
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        return (
          fetchQuoteBatches(fetcher, q.buyer, q.asked, controller.signal)
            .then((responses) => {
              setBook((prev) => foldQuoteResponses(prev, q.epoch, q.buyer, q.asked, responses))
              setQuoteError(null)
            })
            // A failed request degrades the page instead of breaking it: the
            // reason is recorded and the flight ends on a value. A run that was
            // superseded or unmounted records nothing.
            .catch((failure: unknown) => {
              if (!controller.signal.aborted && !isAbortError(failure))
                setQuoteError(quoteFailureReason(failure))
            })
            .then(() => q)
        )
      },
      { loadingValue: null },
    )
    const loading = (): boolean => {
      const q = question()
      // A question that asks nothing is never loading, whether or not the
      // deferred has caught up with it.
      return q.asked.length > 0 && q.fetcher !== null && answered() !== q
    }
    return { loading }
  }

  const invalidate = (): void => {
    setBook((prev) => emptyQuoteBook(prev.epoch + 1))
    setQuoteError(null)
  }

  const pricing: Pricing = {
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
    quotes: {
      quoteFor,
      error: quoteError,
      source: inputs.quoteSource,
      absorb,
      demand,
      invalidate,
    },
    reads: { usdSource, sellActive: active, quoteFor },
  }
  return {
    pricing,
    // Called by the navigation that follows a link, never by a page.
    applyUrlSession: (session) => {
      const asked = sessionWhere(session, inputs.sellOffered())
      if (asked.sellMode) set(true)
      if (asked.buyer) setBuyer(asked.buyer)
      if (asked.priceSource) setPicked(asked.priceSource)
    },
  }
}

/** The app's pricing store, provided by each app's providers. */
export const PricingContext = createContext<Pricing>()

/** The pricing store in force. */
export function usePricing(): Pricing {
  return useContext(PricingContext)
}
