import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import {
  fetchData,
  fetchListDetail,
  fetchListDetails,
  type ListDetailSinks,
} from '../../../src/list-view/list-detail'
import { createSessionCache, type SessionCache } from '../../../src/list-view/session-cache'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import type {
  BakedBuylist,
  CollectionDetail,
  DeckDetail,
  WantedListDetail,
} from '../../../src/list/site-data'
import { LoadError } from '../../../src/ui/load-error'
import { isAbortError } from '../../../src/util/errors'
import { recordingConnection } from '../../helpers/data-connection'
import { rejectionOf } from '../../helpers/rejection'
import { stubFetch, type StubRoute, type StubbedFetch } from '../../helpers/stub-fetch'
import { makeBakedBuylist, makeBuylistQuote } from '../../fixtures/cards'
import { makeScryfallCard } from '../../test-utils'

/**
 * The public site's list-detail fetchers: the remote backend's in-flight
 * fallback to the baked copy, the `LoadError` a failed load throws, and the
 * many-list load that answers its failures beside the lists that loaded.
 */

const REMOTE = 'https://api.test'
const bolt = makeScryfallCard({ id: 'bolt', name: 'Lightning Bolt' })

const burn: NamedListRef = { type: 'deck', slug: 'burn', name: 'Burn' }
const binder: NamedListRef = { type: 'collection', slug: 'binder', name: 'Binder' }
const wants: NamedListRef = { type: 'wanted', slug: 'wants', name: 'Wants' }

// Only the fields these fetchers and the cache seeding read.
const deckJson = {
  deck: { name: 'Burn', sections: [] },
  cards: { 'Lightning Bolt': bolt },
  printings: { 'Lightning Bolt': [bolt] },
} as unknown as DeckDetail
const collectionJson = {
  name: 'Binder',
  entries: [],
  cards: {},
  printings: {},
} as unknown as CollectionDetail
const wantedJson = {
  name: 'Wants',
  entries: [],
  cards: {},
  printings: {},
} as unknown as WantedListDetail
const counterspell = makeScryfallCard({ id: 'counterspell', name: 'Counterspell' })
const wantedWithCardJson = {
  name: 'Wants',
  entries: [],
  cards: { Counterspell: counterspell },
  printings: { Counterspell: [counterspell] },
} as unknown as WantedListDetail
// A body that parses but is no list detail: it has no `cards` or `printings`.
const malformedJson = { name: 'x' }

const notFound = (): Response => new Response('missing', { status: 404 })
const badGateway = (): Response => new Response('down', { status: 502 })
const aborted: StubRoute = () => {
  throw new DOMException('aborted', 'AbortError')
}

let stubbed: StubbedFetch | undefined
let cache: SessionCache
/** What `fetchListDetails` handed its quote sink, one entry per call. */
let absorbed: (BakedBuylist | undefined)[]
let sinks: ListDetailSinks
let consoleError: Mock<typeof console.error>

beforeEach(() => {
  cache = createSessionCache()
  absorbed = []
  sinks = { cache, quotes: { absorb: (baked) => absorbed.push(baked) } }
  consoleError = spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
  consoleError.mockRestore()
})

function sentUrls(): string[] {
  return (stubbed?.sent ?? []).map((request) => request.url)
}

describe('fetchData', () => {
  test('a remote failure is reported once and answered from the baked copy', async () => {
    stubbed = stubFetch({
      [`${REMOTE}/index.json`]: badGateway,
      'index.json': () => Response.json({ baked: true }),
    })
    const connection = recordingConnection(REMOTE)

    expect(await fetchData(connection, 'index.json')).toEqual({ baked: true })
    expect(connection.failures).toHaveLength(1)
    expect((connection.failures[0] as HttpStatusError).status).toBe(502)
    expect(sentUrls()).toEqual([`${REMOTE}/index.json`, 'index.json'])
  })

  test('a remote failure whose baked copy also fails rejects with the baked failure', async () => {
    stubbed = stubFetch({ [`${REMOTE}/index.json`]: badGateway, 'index.json': notFound })
    const connection = recordingConnection(REMOTE)

    const error = await rejectionOf(fetchData(connection, 'index.json'))
    expect((error as HttpStatusError).status).toBe(404)
    expect(connection.failures).toHaveLength(1)
    expect(sentUrls()).toEqual([`${REMOTE}/index.json`, 'index.json'])
  })

  test.each([null, ''])('a failure with base %p throws and reports nothing', async (base) => {
    stubbed = stubFetch({ 'index.json': () => new Response('down', { status: 500 }) })
    const connection = recordingConnection(base)

    const error = await rejectionOf(fetchData(connection, 'index.json'))
    expect((error as HttpStatusError).status).toBe(500)
    expect(connection.failures).toEqual([])
    expect(sentUrls()).toEqual(['index.json'])
  })

  test('an abort against a remote base neither reports nor falls back', async () => {
    stubbed = stubFetch({ [REMOTE]: aborted })
    const connection = recordingConnection(REMOTE)
    const controller = new AbortController()

    const error = await rejectionOf(fetchData(connection, 'index.json', controller.signal))
    expect(isAbortError(error)).toBeTrue()
    expect(connection.failures).toEqual([])
    expect(stubbed.sent).toHaveLength(1)
    expect(stubbed.sent[0]!.init?.signal).toBe(controller.signal)
  })
})

describe('fetchListDetail', () => {
  test("asks each list type's detail path and tags the result", async () => {
    stubbed = stubFetch({
      'decks/burn.json': () => Response.json(deckJson),
      'collections/binder.json': () => Response.json(collectionJson),
      'wanted/wants.json': () => Response.json(wantedJson),
    })
    const connection = recordingConnection(null)

    expect(await fetchListDetail(connection, burn)).toEqual({ kind: 'deck', detail: deckJson })
    expect(await fetchListDetail(connection, binder)).toEqual({
      kind: 'collection',
      detail: collectionJson,
    })
    expect(await fetchListDetail(connection, wants)).toEqual({
      kind: 'wanted',
      detail: wantedJson,
    })
  })

  test('a failed load throws a LoadError carrying the failure as its cause', async () => {
    stubbed = stubFetch({ 'decks/burn.json': notFound })

    const error = await rejectionOf(fetchListDetail(recordingConnection(null), burn))
    expect(error).toBeInstanceOf(LoadError)
    expect((error as LoadError).syncMessage.messageKey).toBe('ui.load.failed')
    expect(((error as LoadError).cause as HttpStatusError).status).toBe(404)
  })
})

describe('fetchListDetails', () => {
  test('answers the lists that loaded and the ones that failed, in selection order', async () => {
    // The first list answers last, and two of the three fail.
    let releaseBurn: (response: Response) => void = () => {}
    const heldBurn = new Promise<Response>((resolve) => {
      releaseBurn = resolve
    })
    stubbed = stubFetch({
      // A held answer: the stub awaits whatever the route returns.
      'decks/burn.json': (() => heldBurn) as unknown as StubRoute,
      'collections/binder.json': notFound,
      'wanted/wants.json': notFound,
    })
    const pending = fetchListDetails(recordingConnection(null), sinks, [burn, binder, wants])
    // Let the two failures settle before the deck answers.
    await Bun.sleep(0)
    releaseBurn(Response.json(deckJson))

    const load = await pending
    expect(load.lists.map((list) => [list.kind, list.name, list.ref])).toEqual([
      ['deck', 'Burn', burn],
    ])
    expect(load.failed).toEqual([binder, wants])
  })

  test('logs a failed list by its ref key', async () => {
    stubbed = stubFetch({ 'decks/burn.json': notFound })

    await fetchListDetails(recordingConnection(null), sinks, [burn])
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(String(consoleError.mock.calls[0]![0])).toContain('deck:burn')
  })

  test('a remote failure answered from the baked copy loads, reported once', async () => {
    stubbed = stubFetch({
      [`${REMOTE}/decks/burn.json`]: badGateway,
      'decks/burn.json': () => Response.json(deckJson),
    })
    const connection = recordingConnection(REMOTE)

    const load = await fetchListDetails(connection, sinks, [burn])
    expect(load.lists.map((list) => list.ref)).toEqual([burn])
    expect(load.failed).toEqual([])
    expect(connection.failures).toHaveLength(1)
    expect((connection.failures[0] as HttpStatusError).status).toBe(502)
  })

  test('a remote failure whose baked copy also fails is failed, reported once', async () => {
    stubbed = stubFetch({ [`${REMOTE}/decks/burn.json`]: badGateway, 'decks/burn.json': notFound })
    const connection = recordingConnection(REMOTE)

    const load = await fetchListDetails(connection, sinks, [burn])
    expect(load).toEqual({ lists: [], failed: [burn] })
    expect(connection.failures).toHaveLength(1)
  })

  test('seeds the loaded lists into the session cache before it resolves', async () => {
    stubbed = stubFetch({ 'decks/burn.json': () => Response.json(deckJson) })

    await fetchListDetails(recordingConnection(null), sinks, [burn])
    expect(cache.cardById('bolt')).toEqual(bolt)
    expect(cache.printingsByName('Lightning Bolt')).toEqual([bolt])
  })

  test('hands the quote sink the loaded lists’ baked quotes merged, the fresher feed winning', async () => {
    const older = makeBuylistQuote({ priceBuy: 1 })
    const newer = makeBuylistQuote({ priceBuy: 2 })
    const other = makeBuylistQuote({ priceBuy: 3 })
    stubbed = stubFetch({
      'decks/burn.json': () =>
        Response.json({
          ...deckJson,
          buylist: makeBakedBuylist({ 'tst:1:nonfoil': older }, { feedRetrievedAt: 1 }),
        }),
      'collections/binder.json': () =>
        Response.json({
          ...collectionJson,
          buylist: makeBakedBuylist(
            { 'tst:1:nonfoil': newer, 'tst:2:nonfoil': other },
            { feedRetrievedAt: 2 },
          ),
        }),
    })

    await fetchListDetails(recordingConnection(null), sinks, [burn, binder])
    expect(absorbed).toHaveLength(1)
    expect(absorbed[0]?.cardkingdom?.quotes).toEqual({
      'tst:1:nonfoil': newer,
      'tst:2:nonfoil': other,
    })
  })

  test('a list whose body cannot be seeded is failed, beside the lists that loaded', async () => {
    stubbed = stubFetch({
      'decks/burn.json': () => Response.json(deckJson),
      'collections/binder.json': () => Response.json(malformedJson),
      'wanted/wants.json': () => Response.json(wantedWithCardJson),
    })

    const load = await fetchListDetails(recordingConnection(null), sinks, [burn, binder, wants])
    expect(load.lists.map((list) => list.ref)).toEqual([burn, wants])
    expect(load.failed).toEqual([binder])
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(String(consoleError.mock.calls[0]![0])).toContain('collection:binder')
  })

  test('the lists around one that cannot be seeded are seeded', async () => {
    stubbed = stubFetch({
      'decks/burn.json': () => Response.json(deckJson),
      'collections/binder.json': () => Response.json(malformedJson),
      'wanted/wants.json': () => Response.json(wantedWithCardJson),
    })

    await fetchListDetails(recordingConnection(null), sinks, [burn, binder, wants])
    expect(cache.cardById('bolt')).toEqual(bolt)
    expect(cache.cardById('counterspell')).toEqual(counterspell)
    expect(cache.printingsByName('Counterspell')).toEqual([counterspell])
  })

  test('a list whose printings hold a non-list is failed, and the others seed', async () => {
    stubbed = stubFetch({
      'decks/burn.json': () => Response.json(deckJson),
      'collections/binder.json': () => Response.json({ cards: {}, printings: { X: 5 } }),
      'wanted/wants.json': () => Response.json(wantedWithCardJson),
    })

    const load = await fetchListDetails(recordingConnection(null), sinks, [burn, binder, wants])
    expect(load.lists.map((list) => list.ref)).toEqual([burn, wants])
    expect(load.failed).toEqual([binder])
    expect(cache.cardById('bolt')).toEqual(bolt)
    expect(cache.cardById('counterspell')).toEqual(counterspell)
  })

  test("a card's longest printing list is seeded, whichever list carries it", async () => {
    // The deck, first in the selection, was baked with a partial printing list.
    const boltReprint = makeScryfallCard({ id: 'bolt-2', name: 'Lightning Bolt' })
    const binderWithBoltJson = {
      ...collectionJson,
      cards: { 'Lightning Bolt': bolt },
      printings: { 'Lightning Bolt': [bolt, boltReprint] },
    }
    stubbed = stubFetch({
      'decks/burn.json': () => Response.json(deckJson),
      'collections/binder.json': () => Response.json(binderWithBoltJson),
    })

    await fetchListDetails(recordingConnection(null), sinks, [burn, binder])
    expect(cache.printingsByName('Lightning Bolt')).toEqual([bolt, boltReprint])
  })

  test('rejects when aborted, reporting nothing, with the signal on each request', async () => {
    stubbed = stubFetch({ '': aborted })
    const connection = recordingConnection('')
    const controller = new AbortController()

    const error = await rejectionOf(
      fetchListDetails(connection, sinks, [burn, binder], controller.signal),
    )
    expect(isAbortError(error)).toBeTrue()
    expect(connection.failures).toEqual([])
    expect(stubbed.sent.map((request) => request.init?.signal)).toEqual([
      controller.signal,
      controller.signal,
    ])
  })
})
