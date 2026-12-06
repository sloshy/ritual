/**
 * Run by `test/integration/quote-book.test.ts` under `bun --conditions=browser`,
 * so `solid-js` is Solid's client reactive core, where a deferred request and
 * its continuation run as they do in the apps. Builds the pricing store over
 * plain signals with a hand-driven quote transport, and prints what each
 * scenario observed, as JSON.
 */
import { createRoot, createSignal, flush, type Accessor } from 'solid-js'
import type { BuylistQuoteRequest, BuylistQuotesResponse } from '../../src/buylist'
import { quoteRequestKey, type BuylistFetcher } from '../../src/list-view/buylist-quotes'
import { DEFAULT_PRICE_VIEW } from '../../src/list-view/price-view'
import { createPricing, type Pricing, type QuoteDemand } from '../../src/list-view/pricing'
import { HttpStatusError } from '../../src/list-view/fetch-json'
import type { SyncMessageRef } from '../../src/sync/message'
import { makeBakedBuylist, makeBuylistQuote, makeBuylistQuotesResponse } from './cards'

/** One request the transport received, answered by hand. */
type Call = {
  keys: string[]
  signal: AbortSignal | undefined
  answer: () => void
  /** Answer with a body that is not a quote response (no `quotes`). */
  answerMalformed: () => void
  fail: (error: unknown) => void
}

/**
 * What the transport does when a request's signal aborts: reject with an
 * `AbortError` as `fetch` does, reject with a network error as some transports
 * do, or nothing (the answer is already on the wire).
 */
type AbortBehaviour = 'abort-error' | 'network-error' | 'ignore'

/** A transport answered by hand, and the requests it received. */
type HandTransport = {
  calls: Call[]
  fetcher: BuylistFetcher
}

/** A pricing store in its own root. */
type ProbeStore = {
  pricing: Pricing
  dispose: () => void
}

/** A surface's demand in its own root, so a scenario can unmount it. */
type MountedDemand = {
  demand: QuoteDemand
  dispose: () => void
}

type NothingWantedProbe = { calls: number; loading: boolean }

type OneDemandProbe = {
  asked: string[][]
  loadingOut: boolean
  loadingAfter: boolean
  priceBuy: number | undefined
}

type TwoDemandsProbe = {
  asked: string[][]
  firstAbortedBySecond: boolean
  callsAfterSecondLanded: number
  firstLoadingAfterSecondLanded: boolean
  bothLoadingAfter: [page: boolean, picker: boolean]
  /** The page's two printings and the picker's own, after both landed. */
  quotedAfter: [page1: number | undefined, page2: number | undefined, picker: number | undefined]
  callsForAnswered: number
}

type FailureProbe = {
  error: SyncMessageRef | null
  loading: boolean
  retried: string[]
  errorAfterRetry: SyncMessageRef | null
}

type MalformedProbe = { errorKey: string | undefined; loading: boolean }

type GrownProbe = {
  firstAborted: boolean
  asked: string[][]
  errorAfterSettle: SyncMessageRef | null
}
type ShrunkProbe = {
  aborted: boolean
  calls: number
  loading: boolean
  priceBuy: number | undefined
}
type EmptiedProbe = { aborted: boolean; loading: boolean; error: SyncMessageRef | null }
type SupersedeProbe = { grown: GrownProbe; shrunk: ShrunkProbe; emptied: EmptiedProbe }

type AbsorbProbe = {
  priceBuy: number | undefined
  calls: number
  errorBeforeAbsorb: SyncMessageRef | null
  errorAfterAbsorb: SyncMessageRef | null
}

type InvalidateProbe = {
  droppedAtOnce: boolean
  askedByCall: string[][]
  oldAborted: boolean
  staleAnswerIgnored: boolean
  requotedAfter: boolean
}

type RetryAfterInvalidateProbe = {
  loadingAfterFailure: boolean
  loadingAfterInvalidate: boolean
  newCalls: number
  loadingAfterAnswer: boolean
  priceBuy: number | undefined
}

type TransportSwapProbe = {
  firstAborted: boolean
  callsOnNewTransport: number
  loadingAfterWrite: boolean
  loadingAfterFlush: boolean
  loadingAfterAnswer: boolean
}

type IdleProbe = { loadingSeen: boolean[]; calls: number }

type TransportArrivesProbe = {
  before: { calls: number; loading: boolean }
  after: { calls: number; loading: boolean }
}

type DisposeProbe = { aborted: boolean; lateAnswerFolded: boolean }

/** What the probe read, one field per scenario. */
export type QuoteBookProbe = {
  nothingWanted: NothingWantedProbe
  oneDemand: OneDemandProbe
  twoDemands: TwoDemandsProbe
  failure: FailureProbe
  malformed: MalformedProbe
  supersede: SupersedeProbe
  absorb: AbsorbProbe
  invalidate: InvalidateProbe
  retryAfterInvalidate: RetryAfterInvalidateProbe
  transportSwap: TransportSwapProbe
  idle: IdleProbe
  transportArrives: TransportArrivesProbe
  dispose: DisposeProbe
}

const ask = (collectorNumber: string): BuylistQuoteRequest => ({
  set: 'dsk',
  collectorNumber,
  finish: 'nonfoil',
})

/** An answer offering `priceBuy` for every printing asked about. */
function answerFor(
  printings: readonly BuylistQuoteRequest[],
  priceBuy: number,
): BuylistQuotesResponse {
  return makeBuylistQuotesResponse(
    Object.fromEntries(
      printings.map((printing) => [quoteRequestKey(printing), makeBuylistQuote({ priceBuy })]),
    ),
  )
}

/** A transport answered by hand, offering `priceBuy` for whatever it is asked. */
function handTransport(priceBuy: number, onAbort: AbortBehaviour = 'abort-error'): HandTransport {
  const calls: Call[] = []
  const fetcher: BuylistFetcher = (_buyer, printings, signal) =>
    new Promise<BuylistQuotesResponse>((resolve, reject) => {
      calls.push({
        keys: printings.map(quoteRequestKey),
        signal,
        answer: () => resolve(answerFor(printings, priceBuy)),
        answerMalformed: () => resolve({ success: true } as unknown as BuylistQuotesResponse),
        fail: reject,
      })
      if (onAbort === 'ignore') return
      signal?.addEventListener('abort', () =>
        reject(
          onAbort === 'abort-error'
            ? new DOMException('The request was aborted.', 'AbortError')
            : new TypeError('network connection lost'),
        ),
      )
    })
  return { calls, fetcher }
}

/** Let continuations run, then flush what they wrote. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  flush()
}

/** A pricing store over `transport`, in its own root. */
function pricingOver(transport: Accessor<BuylistFetcher | null>): ProbeStore {
  return createRoot((dispose): ProbeStore => ({
    pricing: createPricing({
      config: () => DEFAULT_PRICE_VIEW,
      sellOffered: () => true,
      transport,
      quoteSource: 'live',
    }).pricing,
    dispose,
  }))
}

/** A demand in its own root, so a scenario can unmount it. */
function mount(
  pricing: Pricing,
  requests: Accessor<readonly BuylistQuoteRequest[]>,
): MountedDemand {
  return createRoot((dispose): MountedDemand => ({
    demand: pricing.quotes.demand(requests),
    dispose,
  }))
}

const priceOf = (pricing: Pricing, collectorNumber: string): number | undefined =>
  pricing.quotes.quoteFor('dsk', collectorNumber, 'nonfoil')?.priceBuy

async function nothingWanted(): Promise<NothingWantedProbe> {
  const { calls, fetcher } = handTransport(1)
  const store = pricingOver(() => fetcher)
  const surface = mount(store.pricing, () => [])
  flush()
  const result: NothingWantedProbe = { calls: calls.length, loading: surface.demand.loading() }
  surface.dispose()
  store.dispose()
  return result
}

async function oneDemand(): Promise<OneDemandProbe> {
  const { calls, fetcher } = handTransport(2)
  const store = pricingOver(() => fetcher)
  const surface = mount(store.pricing, () => [ask('1'), ask('2'), ask('1')])
  flush()
  const loadingOut = surface.demand.loading()
  calls[0]!.answer()
  await settle()
  const result: OneDemandProbe = {
    asked: calls.map((call) => call.keys),
    loadingOut,
    loadingAfter: surface.demand.loading(),
    priceBuy: priceOf(store.pricing, '1'),
  }
  surface.dispose()
  store.dispose()
  return result
}

async function twoDemands(): Promise<TwoDemandsProbe> {
  const { calls, fetcher } = handTransport(3)
  const store = pricingOver(() => fetcher)
  const page = mount(store.pricing, () => [ask('1'), ask('2')])
  flush()
  // A picker asks for one of the page's printings and one of its own: nothing
  // is shared in flight, and its landing first does not restart the page's.
  const picker = mount(store.pricing, () => [ask('2'), ask('9')])
  flush()
  calls[1]!.answer()
  await settle()
  const firstAbortedBySecond = calls[0]!.signal?.aborted ?? false
  const callsAfterSecondLanded = calls.length
  const firstLoadingAfterSecondLanded = page.demand.loading()
  calls[0]!.answer()
  await settle()
  const bothLoadingAfter: TwoDemandsProbe['bothLoadingAfter'] = [
    page.demand.loading(),
    picker.demand.loading(),
  ]
  // The page's continuation folded over the book as it is now, the picker's
  // answer included, not over a copy taken when it asked.
  const quotedAfter: TwoDemandsProbe['quotedAfter'] = [
    priceOf(store.pricing, '1'),
    priceOf(store.pricing, '2'),
    priceOf(store.pricing, '9'),
  ]
  const before = calls.length
  const later = mount(store.pricing, () => [ask('1')])
  flush()
  const result: TwoDemandsProbe = {
    asked: calls.map((call) => call.keys),
    firstAbortedBySecond,
    callsAfterSecondLanded,
    firstLoadingAfterSecondLanded,
    bothLoadingAfter,
    quotedAfter,
    callsForAnswered: calls.length - before,
  }
  later.dispose()
  picker.dispose()
  page.dispose()
  store.dispose()
  return result
}

async function failure(): Promise<FailureProbe> {
  const { calls, fetcher } = handTransport(4)
  const store = pricingOver(() => fetcher)
  const [wanted, setWanted] = createSignal<readonly BuylistQuoteRequest[]>([ask('1')])
  const surface = mount(store.pricing, wanted)
  flush()
  calls[0]!.fail(new HttpStatusError(503))
  await settle()
  const error = store.pricing.quotes.error()
  const loading = surface.demand.loading()
  setWanted([ask('1'), ask('2')])
  flush()
  const retried = calls[1]!.keys
  calls[1]!.answer()
  await settle()
  const result: FailureProbe = {
    error,
    loading,
    retried,
    errorAfterRetry: store.pricing.quotes.error(),
  }
  surface.dispose()
  store.dispose()
  return result
}

async function malformed(): Promise<MalformedProbe> {
  const { calls, fetcher } = handTransport(4)
  const store = pricingOver(() => fetcher)
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  // A 200 whose body carries no quotes: the fold throws, and the request
  // records it as a failure instead of rejecting into its readers.
  calls[0]!.answerMalformed()
  await settle()
  const result: MalformedProbe = {
    errorKey: store.pricing.quotes.error()?.messageKey,
    loading: surface.demand.loading(),
  }
  surface.dispose()
  store.dispose()
  return result
}

async function supersede(): Promise<SupersedeProbe> {
  // A transport whose aborted request fails with a network error, not an
  // AbortError: a superseded run must still record nothing.
  const { calls, fetcher } = handTransport(5, 'network-error')
  const store = pricingOver(() => fetcher)
  const [wanted, setWanted] = createSignal<readonly BuylistQuoteRequest[]>([ask('1')])
  const surface = mount(store.pricing, wanted)
  flush()
  setWanted([ask('1'), ask('2')])
  flush()
  const firstAborted = calls[0]!.signal?.aborted ?? false
  await settle()
  const grown: GrownProbe = {
    firstAborted,
    asked: calls.map((call) => call.keys),
    errorAfterSettle: store.pricing.quotes.error(),
  }

  setWanted([ask('2')])
  flush()
  const shrunkCall = calls[1]!
  const shrunkAborted = shrunkCall.signal?.aborted ?? false
  const shrunkCalls = calls.length
  shrunkCall.answer()
  await settle()
  const shrunk: ShrunkProbe = {
    aborted: shrunkAborted,
    calls: shrunkCalls,
    loading: surface.demand.loading(),
    priceBuy: priceOf(store.pricing, '2'),
  }

  setWanted([ask('3')])
  flush()
  const third = calls[2]!
  setWanted([])
  flush()
  await settle()
  const emptied: EmptiedProbe = {
    aborted: third.signal?.aborted ?? false,
    loading: surface.demand.loading(),
    error: store.pricing.quotes.error(),
  }
  surface.dispose()
  store.dispose()
  return { grown, shrunk, emptied }
}

async function absorb(): Promise<AbsorbProbe> {
  const { calls, fetcher } = handTransport(6)
  const store = pricingOver(() => fetcher)
  const failing = mount(store.pricing, () => [ask('8')])
  flush()
  calls[0]!.fail(new Error('network down'))
  await settle()
  failing.dispose()
  const errorBeforeAbsorb = store.pricing.quotes.error()
  store.pricing.quotes.absorb(
    makeBakedBuylist({ 'dsk:1:nonfoil': makeBuylistQuote({ priceBuy: 7 }) }),
  )
  flush()
  const errorAfterAbsorb = store.pricing.quotes.error()
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  const result: AbsorbProbe = {
    priceBuy: priceOf(store.pricing, '1'),
    calls: calls.length - 1,
    errorBeforeAbsorb,
    errorAfterAbsorb,
  }
  surface.dispose()
  store.dispose()
  return result
}

async function invalidate(): Promise<InvalidateProbe> {
  // A transport that answers even after the abort: an answer already on the
  // wire when the feed is refreshed.
  const { calls, fetcher } = handTransport(7, 'ignore')
  const store = pricingOver(() => fetcher)
  const [wanted, setWanted] = createSignal<readonly BuylistQuoteRequest[]>([ask('1')])
  const surface = mount(store.pricing, wanted)
  flush()
  calls[0]!.answer()
  await settle()
  setWanted([ask('1'), ask('2')])
  flush()
  const quotedBefore = priceOf(store.pricing, '1') !== undefined
  store.pricing.quotes.invalidate()
  flush()
  const droppedAtOnce = quotedBefore && priceOf(store.pricing, '1') === undefined
  const oldAborted = calls[1]!.signal?.aborted ?? false
  // The request asked before the refresh answers now: it must not fill the new book.
  calls[1]!.answer()
  await settle()
  const staleAnswerIgnored = priceOf(store.pricing, '2') === undefined
  // The request for the new feed answers: both printings read again.
  calls[2]!.answer()
  await settle()
  const result: InvalidateProbe = {
    droppedAtOnce,
    askedByCall: calls.map((call) => call.keys),
    oldAborted,
    staleAnswerIgnored,
    requotedAfter:
      priceOf(store.pricing, '1') !== undefined && priceOf(store.pricing, '2') !== undefined,
  }
  surface.dispose()
  store.dispose()
  return result
}

async function retryAfterInvalidate(): Promise<RetryAfterInvalidateProbe> {
  const { calls, fetcher } = handTransport(10)
  const store = pricingOver(() => fetcher)
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  calls[0]!.fail(new HttpStatusError(503))
  await settle()
  const loadingAfterFailure = surface.demand.loading()
  // The same printing is still outstanding; only the epoch moves.
  store.pricing.quotes.invalidate()
  flush()
  const loadingAfterInvalidate = surface.demand.loading()
  const newCalls = calls.length - 1
  calls[1]!.answer()
  await settle()
  const result: RetryAfterInvalidateProbe = {
    loadingAfterFailure,
    loadingAfterInvalidate,
    newCalls,
    loadingAfterAnswer: surface.demand.loading(),
    priceBuy: priceOf(store.pricing, '1'),
  }
  surface.dispose()
  store.dispose()
  return result
}

async function transportSwap(): Promise<TransportSwapProbe> {
  const first = handTransport(11)
  const second = handTransport(12)
  // A function value: given bare, `createSignal` would take it for a derivation.
  const [transport, setTransport] = createSignal<BuylistFetcher | null>(() => first.fetcher)
  const store = pricingOver(transport)
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  setTransport(() => second.fetcher)
  const loadingAfterWrite = surface.demand.loading()
  flush()
  const loadingAfterFlush = surface.demand.loading()
  const firstAborted = first.calls[0]!.signal?.aborted ?? false
  const callsOnNewTransport = second.calls.length
  second.calls[0]!.answer()
  await settle()
  const result: TransportSwapProbe = {
    firstAborted,
    callsOnNewTransport,
    loadingAfterWrite,
    loadingAfterFlush,
    loadingAfterAnswer: surface.demand.loading(),
  }
  surface.dispose()
  store.dispose()
  return result
}

async function idle(): Promise<IdleProbe> {
  const first = handTransport(13)
  const second = handTransport(14)
  // A function value: given bare, `createSignal` would take it for a derivation.
  const [transport, setTransport] = createSignal<BuylistFetcher | null>(() => first.fetcher)
  const store = pricingOver(transport)
  const surface = mount(store.pricing, () => [])
  const loadingSeen: boolean[] = []
  flush()
  loadingSeen.push(surface.demand.loading())
  store.pricing.quotes.invalidate()
  loadingSeen.push(surface.demand.loading())
  flush()
  loadingSeen.push(surface.demand.loading())
  setTransport(() => second.fetcher)
  loadingSeen.push(surface.demand.loading())
  flush()
  loadingSeen.push(surface.demand.loading())
  await settle()
  loadingSeen.push(surface.demand.loading())
  const result: IdleProbe = { loadingSeen, calls: first.calls.length + second.calls.length }
  surface.dispose()
  store.dispose()
  return result
}

async function transportArrives(): Promise<TransportArrivesProbe> {
  const { calls, fetcher } = handTransport(15)
  const [transport, setTransport] = createSignal<BuylistFetcher | null>(null)
  const store = pricingOver(transport)
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  const before = { calls: calls.length, loading: surface.demand.loading() }
  setTransport(() => fetcher)
  flush()
  const after = { calls: calls.length, loading: surface.demand.loading() }
  calls[0]?.answer()
  await settle()
  surface.dispose()
  store.dispose()
  return { before, after }
}

async function disposeDuringFlight(): Promise<DisposeProbe> {
  // A transport that answers even after the abort, so the late answer reaches
  // the continuation of a surface that is gone.
  const { calls, fetcher } = handTransport(8, 'ignore')
  const store = pricingOver(() => fetcher)
  const surface = mount(store.pricing, () => [ask('1')])
  flush()
  surface.dispose()
  flush()
  const aborted = calls[0]!.signal?.aborted ?? false
  calls[0]!.answer()
  await settle()
  const result: DisposeProbe = {
    aborted,
    lateAnswerFolded: priceOf(store.pricing, '1') !== undefined,
  }
  store.dispose()
  return result
}

const probe: QuoteBookProbe = {
  nothingWanted: await nothingWanted(),
  oneDemand: await oneDemand(),
  twoDemands: await twoDemands(),
  failure: await failure(),
  malformed: await malformed(),
  supersede: await supersede(),
  absorb: await absorb(),
  invalidate: await invalidate(),
  retryAfterInvalidate: await retryAfterInvalidate(),
  transportSwap: await transportSwap(),
  idle: await idle(),
  transportArrives: await transportArrives(),
  dispose: await disposeDuringFlight(),
}

process.stdout.write(JSON.stringify(probe))
