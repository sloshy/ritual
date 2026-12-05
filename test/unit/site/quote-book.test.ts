import { describe, expect, test } from 'bun:test'
import type { BuylistQuoteRequest } from '../../../src/buylist'
import {
  NO_QUOTE_REQUESTS,
  coversQuoteRequests,
  emptyQuoteBook,
  buylistFieldsFor,
  fetchQuoteBatches,
  foldBakedQuotes,
  foldQuoteResponses,
  hasBakedQuotes,
  quoteFailureReason,
  quoteRequestKey,
  quoteRequestsFor,
  quotesOf,
  sameQuoteRequests,
  unresolvedRequests,
  type BuylistFetcher,
  type QuotableRow,
} from '../../../src/list-view/buylist-quotes'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import { syncRef } from '../../../src/sync/message'
import {
  makeBakedBuylist as baked,
  makeBuylistOffer as offer,
  makeBuylistQuote,
  makeBuylistQuotesResponse as response,
  makeScryfallCard,
  withQuotes,
} from '../../test-utils'

/**
 * The quote book's pure half: the folds that put quotes into the session's book,
 * the request builders, and the batched request. The reactive half (absorb,
 * demand, invalidate) is `test/integration/quote-book.test.ts`, run on Solid's
 * client build.
 */

const BUYER = 'cardkingdom'

/** A request for `dsk:<collectorNumber>`, nonfoil unless stated. */
const ask = (
  collectorNumber: string,
  fields: Partial<BuylistQuoteRequest> = {},
): BuylistQuoteRequest => ({
  set: 'dsk',
  collectorNumber,
  finish: 'nonfoil',
  ...fields,
})

const ONE = makeBuylistQuote({ productId: 1 })
const TWO = makeBuylistQuote({ productId: 2 })

describe('foldBakedQuotes', () => {
  test('a payload’s quotes are found for its buyer, and folding it again changes nothing', () => {
    const payload = baked({ 'dsk:1:nonfoil': ONE })
    const book = foldBakedQuotes(emptyQuoteBook(0), payload)
    expect(quotesOf(book, BUYER).get('dsk:1:nonfoil')).toBe(ONE)
    expect(foldBakedQuotes(book, payload)).toBe(book)
  })

  test('a second list’s payload merges with the first', () => {
    const book = foldBakedQuotes(
      foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE })),
      baked({ 'dsk:2:nonfoil': TWO }),
    )
    expect([...quotesOf(book, BUYER).keys()]).toEqual(['dsk:1:nonfoil', 'dsk:2:nonfoil'])
  })

  test('the same payload parsed again returns the same book', () => {
    const book = foldBakedQuotes(
      emptyQuoteBook(0),
      baked({ 'dsk:1:nonfoil': ONE, 'dsk:2:nonfoil': TWO }),
    )
    const reparsed = baked({ 'dsk:1:nonfoil': { ...ONE }, 'dsk:2:nonfoil': { ...TWO } })
    expect(foldBakedQuotes(book, reparsed)).toBe(book)
  })

  test('one changed field replaces only that key, and moves the map’s identity', () => {
    const book = foldBakedQuotes(
      emptyQuoteBook(0),
      baked({ 'dsk:1:nonfoil': ONE, 'dsk:2:nonfoil': TWO }),
    )
    const changed = { ...ONE, priceBuy: ONE.priceBuy + 1 }
    const next = foldBakedQuotes(
      book,
      baked({ 'dsk:1:nonfoil': changed, 'dsk:2:nonfoil': { ...TWO } }),
    )
    expect(quotesOf(next, BUYER)).not.toBe(quotesOf(book, BUYER))
    expect(quotesOf(next, BUYER).get('dsk:1:nonfoil')).toBe(changed)
    expect(quotesOf(next, BUYER).get('dsk:2:nonfoil')).toBe(TWO)
  })

  test('an empty payload returns the same book', () => {
    const book = emptyQuoteBook(0)
    expect(foldBakedQuotes(book, {})).toBe(book)
  })
})

describe('hasBakedQuotes', () => {
  test('reads whether a payload carries quotes for the buyer, or for any', () => {
    expect(hasBakedQuotes(undefined, BUYER)).toBe(false)
    expect(hasBakedQuotes({}, BUYER)).toBe(false)
    expect(hasBakedQuotes(baked({}), BUYER)).toBe(true)
    expect(hasBakedQuotes(undefined)).toBe(false)
    expect(hasBakedQuotes({})).toBe(false)
    expect(hasBakedQuotes(baked({}))).toBe(true)
  })
})

describe('quoteRequestKey', () => {
  test('keys a request as the book keys its quote', () => {
    expect(quoteRequestKey(ask('1', { finish: 'foil' }))).toBe('dsk:1:foil')
  })
})

describe('unresolvedRequests', () => {
  test('one request per key, in input order', () => {
    expect(unresolvedRequests(emptyQuoteBook(0), BUYER, [ask('2'), ask('1'), ask('2')])).toEqual([
      ask('2'),
      ask('1'),
    ])
  })

  test('skips a baked key and a key answered with no product', () => {
    const book = foldQuoteResponses(
      foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE })),
      0,
      BUYER,
      [ask('2')],
      [response({})],
    )
    expect(unresolvedRequests(book, BUYER, [ask('1'), ask('2'), ask('3')])).toEqual([ask('3')])
  })

  test('another buyer’s shelf does not count', () => {
    const book = foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE }))
    // `BuyerId` has one member today; the shelf lookup is by buyer all the same.
    const other = 'otherbuyer' as typeof BUYER
    expect(unresolvedRequests(book, other, [ask('1')])).toEqual([ask('1')])
  })

  test('answers the shared constant itself when nothing is missing', () => {
    const book = foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE }))
    expect(unresolvedRequests(book, BUYER, [ask('1')])).toBe(NO_QUOTE_REQUESTS)
    expect(unresolvedRequests(book, BUYER, [])).toBe(NO_QUOTE_REQUESTS)
  })
})

describe('foldQuoteResponses', () => {
  test('resolves every asked key, a miss included, and merges several responses', () => {
    const book = foldQuoteResponses(
      emptyQuoteBook(0),
      0,
      BUYER,
      [ask('1'), ask('2'), ask('3')],
      [response({ 'dsk:1:nonfoil': ONE }), response({ 'dsk:2:nonfoil': TWO })],
    )
    expect(quotesOf(book, BUYER).get('dsk:1:nonfoil')).toBe(ONE)
    expect(quotesOf(book, BUYER).get('dsk:2:nonfoil')).toBe(TWO)
    expect(unresolvedRequests(book, BUYER, [ask('1'), ask('2'), ask('3')])).toBe(NO_QUOTE_REQUESTS)
  })

  test('an empty answer keeps the quotes map, and one that resolves nothing new keeps the book', () => {
    const book = foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE }))
    const answered = foldQuoteResponses(book, 0, BUYER, [ask('2')], [response({})])
    expect(answered).not.toBe(book)
    expect(quotesOf(answered, BUYER)).toBe(quotesOf(book, BUYER))
    expect(foldQuoteResponses(answered, 0, BUYER, [ask('2')], [response({})])).toBe(answered)
  })

  test('an answer for another epoch returns the same book', () => {
    const book = emptyQuoteBook(1)
    expect(
      foldQuoteResponses(book, 0, BUYER, [ask('1')], [response({ 'dsk:1:nonfoil': ONE })]),
    ).toBe(book)
  })

  test('leaves the other buyer’s shelf untouched', () => {
    const book = foldBakedQuotes(emptyQuoteBook(0), baked({ 'dsk:1:nonfoil': ONE }))
    const other = 'otherbuyer' as typeof BUYER
    const next = foldQuoteResponses(
      book,
      0,
      other,
      [ask('2')],
      [response({ 'dsk:2:nonfoil': TWO })],
    )
    expect(quotesOf(next, BUYER)).toBe(quotesOf(book, BUYER))
    expect(quotesOf(next, other).get('dsk:2:nonfoil')).toBe(TWO)
  })
})

describe('sameQuoteRequests', () => {
  test('compares field by field, in order', () => {
    expect(sameQuoteRequests([ask('1'), ask('2')], [ask('1'), ask('2')])).toBe(true)
    expect(sameQuoteRequests([ask('1'), ask('2')], [ask('2'), ask('1')])).toBe(false)
    expect(sameQuoteRequests([ask('1')], [ask('1'), ask('2')])).toBe(false)
    expect(sameQuoteRequests([ask('1')], [ask('1', { language: 'ja' })])).toBe(false)
  })
})

describe('coversQuoteRequests', () => {
  test('covers the same array, and a subset in another order', () => {
    const inForce = [ask('1'), ask('2'), ask('3')]
    expect(coversQuoteRequests(inForce, inForce)).toBe(true)
    expect(coversQuoteRequests(inForce, [ask('3'), ask('1')])).toBe(true)
  })

  test('does not cover a list with one new key', () => {
    expect(coversQuoteRequests([ask('1'), ask('2')], [ask('1'), ask('4')])).toBe(false)
  })

  test('never covers an empty list unless it is the same array', () => {
    expect(coversQuoteRequests([ask('1')], [])).toBe(false)
    expect(coversQuoteRequests([], [])).toBe(false)
    expect(coversQuoteRequests(NO_QUOTE_REQUESTS, NO_QUOTE_REQUESTS)).toBe(true)
  })
})

/** One batch a {@link recording} fetcher was asked for. */
type RecordedBatch = { size: number; signal: AbortSignal | undefined }

/** A fetcher and the batches it was asked for. */
type RecordingFetcher = { calls: RecordedBatch[]; fetcher: BuylistFetcher }

describe('fetchQuoteBatches', () => {
  /** A fetcher recording each batch's size and signal, answering with no quotes. */
  function recording(fail?: (call: number) => boolean): RecordingFetcher {
    const calls: RecordedBatch[] = []
    const fetcher: BuylistFetcher = async (_buyer, printings, signal) => {
      calls.push({ size: printings.length, signal })
      if (fail?.(calls.length)) throw new HttpStatusError(503)
      return response({})
    }
    return { calls, fetcher }
  }

  const requests = Array.from({ length: 801 }, (_, i) => ask(String(i)))

  test('asks in batches of 400, one after another, each with the signal', async () => {
    const { calls, fetcher } = recording()
    const controller = new AbortController()
    const responses = await fetchQuoteBatches(fetcher, BUYER, requests, controller.signal)
    expect(responses).toHaveLength(3)
    expect(calls.map((call) => call.size)).toEqual([400, 400, 1])
    expect(calls.every((call) => call.signal === controller.signal)).toBe(true)
  })

  test('rejects with the first failure and asks no further batch', async () => {
    const { calls, fetcher } = recording((call) => call === 2)
    const failure = await fetchQuoteBatches(
      fetcher,
      BUYER,
      requests,
      new AbortController().signal,
    ).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(HttpStatusError)
    expect(calls).toHaveLength(2)
  })

  test('an abort between batches rejects with an AbortError and asks no more', async () => {
    const controller = new AbortController()
    const calls: number[] = []
    const fetcher: BuylistFetcher = async (_buyer, printings) => {
      calls.push(printings.length)
      controller.abort()
      return response({})
    }
    const failure = await fetchQuoteBatches(fetcher, BUYER, requests, controller.signal).catch(
      (e: unknown) => e,
    )
    expect(failure).toMatchObject({ name: 'AbortError' })
    expect(calls).toEqual([400])
  })
})

describe('quoteFailureReason', () => {
  test('words an HTTP status, and a request that got no answer by its own text', () => {
    expect(quoteFailureReason(new HttpStatusError(503))).toEqual(
      syncRef('site.sell.quotesHttpFailed', { status: 503 }),
    )
    expect(quoteFailureReason(new Error('network down'))).toEqual(
      syncRef('site.sell.quotesFailed', { detail: 'network down' }),
    )
  })
})

describe('quoteRequestsFor', () => {
  const printing = makeScryfallCard({ id: 'sf-1', set: 'dsk', collector_number: '1' })
  const row = (fields: Partial<QuotableRow> = {}): QuotableRow => ({
    card: printing,
    finish: 'nonfoil',
    language: undefined,
    priceless: {},
    ...fields,
  })

  test('skips a proxy, a custom-art copy and a non-English copy', () => {
    expect(
      quoteRequestsFor([
        row({ priceless: { labels: ['proxy'] } }),
        row({ priceless: { hasCustomArt: true } }),
        row({ language: 'ja' }),
      ]),
    ).toEqual([])
  })

  test('two rows of one printing and finish are one request', () => {
    expect(quoteRequestsFor([row(), row()])).toEqual([
      { set: 'dsk', collectorNumber: '1', finish: 'nonfoil', scryfallId: 'sf-1' },
    ])
  })

  test('a foil-only printing with no finish stated asks foil', () => {
    const foilOnly = makeScryfallCard({
      id: 'sf-2',
      set: 'dsk',
      collector_number: '2',
      finishes: ['foil'],
    })
    expect(quoteRequestsFor([row({ card: foilOnly, finish: undefined })])).toMatchObject([
      { set: 'dsk', collectorNumber: '2', finish: 'foil' },
    ])
  })
})

describe('buylistFieldsFor', () => {
  const printing = makeScryfallCard({
    id: 'sf-1',
    set: 'dsk',
    collector_number: '1',
    prices: { usd: '6.00' },
  })
  const quotes = {
    'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 2, qtyBuying: 3, priceRetail: 8 }),
  }
  const selling = withQuotes(quotes, { sellActive: true })
  const NO_FIELDS = { buylistPrice: 0, buylistSpread: 0, onBuylist: false }

  test('quotes the printing while sell mode is on', () => {
    expect(
      buylistFieldsFor(selling, {
        card: printing,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }),
    ).toEqual({
      buylistPrice: 2,
      buylistSpread: -4,
      onBuylist: true,
    })
  })

  test.each([
    // Quotes outlive a toggle-off, so the mode — not the quotes — is the gate.
    // The spread is 0 rather than the -$4 the card would score in sell mode:
    // with the sort's controls gone, nothing may keep reordering the page.
    ['sell mode is off', withQuotes(quotes), printing, undefined, {}],
    ['the copy is a proxy', selling, printing, undefined, { labels: ['proxy' as const] }],
    // A copy wearing custom art is refused for the same reason: it is no longer
    // the printing the quote would be for.
    ['the copy wears custom art', selling, printing, undefined, { customArt: 'art/sol-ring.jpg' }],
    // And by the sidecar fact alone: an art file the build could not deploy
    // leaves the tile showing its real printing, with nothing to quote.
    [
      'the copy has custom art by its sidecar',
      selling,
      printing,
      undefined,
      { hasCustomArt: true },
    ],
    ['the entry is a non-English copy', selling, printing, 'ja' as const, {}],
    [
      'the card object is a non-English printing',
      selling,
      { ...printing, lang: 'ja' },
      undefined,
      {},
    ],
  ])('is all zeros when %s', (_label, reads, shown, language, priceless) => {
    expect(
      buylistFieldsFor(reads, { card: shown, finish: 'nonfoil', language, priceless }),
    ).toEqual(NO_FIELDS)
  })

  test('any other label leaves the quote exactly as it was', () => {
    expect(
      buylistFieldsFor(selling, {
        card: printing,
        finish: 'nonfoil',
        language: undefined,
        priceless: { labels: ['keep'] },
      }),
    ).toMatchObject({
      buylistPrice: 2,
      onBuylist: true,
    })
  })

  test('the spread compares against the selected price store, not always Scryfall', () => {
    // Card Kingdom as the USD store: offer vs CK's own $8.00 retail — apples
    // to apples.
    const cardKingdom = withQuotes(quotes, { sellActive: true, usdSource: 'cardkingdom' })
    expect(
      buylistFieldsFor(cardKingdom, {
        card: printing,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }).buylistSpread,
    ).toBe(-6)
    // TCGplayer as the USD store: offer vs Scryfall's $6.00.
    expect(
      buylistFieldsFor(selling, {
        card: printing,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }).buylistSpread,
    ).toBe(-4)
  })

  test('a paused offer does not count as being on the buylist', () => {
    const paused = makeScryfallCard({
      id: 'sf-5',
      set: 'dsk',
      collector_number: '5',
      prices: { usd: '3.00' },
    })
    const reads = withQuotes(
      { 'dsk:5:nonfoil': offer({ productId: 10, priceBuy: 9, qtyBuying: 0 }) },
      { sellActive: true },
    )

    expect(
      buylistFieldsFor(reads, {
        card: paused,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }),
    ).toMatchObject({
      buylistPrice: 0,
      // Card Kingdom's feed carries every product they have ever sold, ~45% of
      // it paused. Counting a mere catalog entry as "on the buylist" made the
      // filter and the grouping pass nearly every English printing while the
      // tile beside them showed no offer at all.
      onBuylist: false,
      // A paused offer is not money you can get today, so it counts as 0 on the
      // buylist side of the spread — leaving the card's retail price as a loss.
      buylistSpread: -3,
    })
  })

  test('resolves the finish from the printing when the entry states none', () => {
    // A foil-only printing is foil, not nonfoil — the `displayFinish` rule.
    const foilOnly = makeScryfallCard({
      id: 'sf-2',
      set: 'dsk',
      collector_number: '2',
      finishes: ['foil'],
      prices: { usd: '10.00', usd_foil: '30.00' },
    })
    const reads = withQuotes(
      { 'dsk:2:foil': offer({ productId: 11, priceBuy: 5, qtyBuying: 1 }) },
      { sellActive: true },
    )

    expect(
      buylistFieldsFor(reads, {
        card: foilOnly,
        finish: undefined,
        language: undefined,
        priceless: {},
      }),
    ).toMatchObject({
      buylistPrice: 5,
      // The retail half follows the same finish: against the nonfoil price the
      // spread would be -5.
      buylistSpread: -25,
      onBuylist: true,
    })
  })
})

describe('buylistFieldsFor spread', () => {
  test('is rounded to cents, not left to float drift', () => {
    const priced = makeScryfallCard({
      id: 'sf-7',
      set: 'dsk',
      collector_number: '7',
      prices: { usd: '10.30' },
    })
    const reads = withQuotes(
      { 'dsk:7:nonfoil': offer({ productId: 14, priceBuy: 4.1, qtyBuying: 1 }) },
      { sellActive: true },
    )

    // The raw subtraction is -6.199999999999999.
    expect(
      buylistFieldsFor(reads, {
        card: priced,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }).buylistSpread,
    ).toBe(-6.2)
  })

  test('counts a missing USD retail price as zero', () => {
    const eurOnly = makeScryfallCard({
      id: 'sf-4',
      set: 'dsk',
      collector_number: '4',
      prices: { eur: '9.00' },
    })
    const reads = withQuotes(
      { 'dsk:4:nonfoil': offer({ productId: 13, priceBuy: 4, qtyBuying: 1 }) },
      { sellActive: true },
    )

    // The EUR price is deliberately not substituted: the spread is USD on both
    // sides, and a card with no USD retail is compared against 0.
    expect(
      buylistFieldsFor(reads, {
        card: eurOnly,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }),
    ).toMatchObject({
      buylistPrice: 4,
      buylistSpread: 4,
      onBuylist: true,
    })
  })

  test('counts a card with no offer at all as the full retail loss', () => {
    const unquoted = makeScryfallCard({
      id: 'sf-6',
      set: 'dsk',
      collector_number: '6',
      prices: { usd: '7.50' },
    })

    expect(
      buylistFieldsFor(withQuotes({}, { sellActive: true }), {
        card: unquoted,
        finish: 'nonfoil',
        language: undefined,
        priceless: {},
      }),
    ).toMatchObject({
      buylistPrice: 0,
      buylistSpread: -7.5,
      onBuylist: false,
    })
  })
})
