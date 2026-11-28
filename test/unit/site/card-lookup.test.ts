import { describe, test, expect, afterEach } from 'bun:test'
import {
  cardLookupSource,
  cardLookupSourceLabelKey,
  fetchCardsByIds,
} from '../../../src/site/card-lookup'
import { resetApiBase, setApiBase } from '../../../src/list-view/api-base'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import { recordingConnection } from '../../helpers/data-connection'
import { makeScryfallCard } from '../../test-utils'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

/**
 * The by-ID card lookup behind trade-URL restores: which backend answers, and
 * the source label the resulting rows carry. The static path delegates to
 * `batchFetchScryfall`, pinned in scryfall-collection.test.ts.
 */

let stubbed: StubbedFetch | undefined

/** Stub `GET /api/cards`, recording the ids each batch asked for. */
function stubCardsApi(respond: (ids: string[]) => Response): string[][] {
  const batches: string[][] = []
  stubbed = stubFetch({
    '': (request) => {
      const url = new URL(request.url, 'http://site.test')
      if (!url.pathname.endsWith('/api/cards')) throw new Error(`unexpected request: ${url.href}`)
      const ids = (url.searchParams.get('ids') ?? '').split(',')
      batches.push(ids)
      return respond(ids)
    },
  })
  return batches
}

describe('cardLookupSource', () => {
  test('reads the connection, not the module state', () => {
    setApiBase('https://api.test')
    try {
      expect(cardLookupSource(recordingConnection(null))).toBe('scryfall')
    } finally {
      resetApiBase()
    }
  })

  test('names the backend that answers the lookup, as a code', () => {
    expect(cardLookupSource(recordingConnection(null))).toBe('scryfall')
    expect(cardLookupSource(recordingConnection(''))).toBe('cache')
    expect(cardLookupSource(recordingConnection('https://api.test'))).toBe('cache')
  })
})

describe('cardLookupSourceLabelKey', () => {
  test('words each backend code through its own trade-row key', () => {
    expect(cardLookupSourceLabelKey('cache')).toBe('site.tradeRow.sourceCache')
    expect(cardLookupSourceLabelKey('scryfall')).toBe('site.tradeRow.sourceScryfall')
  })

  test.each(['Scryfall', 'constructor', ''])('has no key for %p', (name) => {
    expect(cardLookupSourceLabelKey(name)).toBeUndefined()
  })
})

describe('fetchCardsByIds — static', () => {
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  test('asks Scryfall for a static connection, whatever the module state says', async () => {
    const bolt = makeScryfallCard({ id: 'bolt', name: 'Lightning Bolt' })
    stubbed = stubFetch({
      'https://api.scryfall.com/cards/collection': () =>
        Response.json({ data: [bolt], not_found: [] }),
    })
    setApiBase('https://api.test')
    try {
      const cards = await fetchCardsByIds(recordingConnection(null), ['bolt'])
      expect([...cards.keys()]).toEqual(['bolt'])
      expect(stubbed.sent.map((request) => request.url)).toEqual([
        'https://api.scryfall.com/cards/collection',
      ])
    } finally {
      resetApiBase()
    }
  })
})

describe('fetchCardsByIds — hosted', () => {
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  test('keys the API cards by id and asks Scryfall for nothing', async () => {
    const bolt = makeScryfallCard({ id: 'bolt', name: 'Lightning Bolt' })
    const batches = stubCardsApi(() => Response.json({ success: true, cards: [bolt] }))

    const cards = await fetchCardsByIds(recordingConnection(''), ['bolt'])
    expect([...cards.keys()]).toEqual(['bolt'])
    expect(cards.get('bolt')).toEqual(bolt)
    expect(batches).toEqual([['bolt']])
  })

  test('splits large inputs into batches and merges them', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`)
    const batches = stubCardsApi((batchIds) =>
      Response.json({
        success: true,
        cards: batchIds.map((id) => makeScryfallCard({ id, name: id })),
      }),
    )

    const cards = await fetchCardsByIds(recordingConnection(''), ids)
    expect(batches.map((b) => b.length)).toEqual([100, 1])
    expect(cards.size).toBe(101)
  })

  test('a failed batch costs only its own ids, not the whole restore, and is reported', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`)
    const batches = stubCardsApi((batchIds) => {
      // The first batch of 100 dies; the second still lands.
      if (batches.length === 1) return new Response('nope', { status: 500 })
      return Response.json({
        success: true,
        cards: batchIds.map((id) => makeScryfallCard({ id, name: id })),
      })
    })

    const connection = recordingConnection('')

    const cards = await fetchCardsByIds(connection, ids)
    expect([...cards.keys()]).toEqual(['id-100'])
    expect(connection.failures).toHaveLength(1)
    expect(connection.failures[0]).toBeInstanceOf(HttpStatusError)
    expect((connection.failures[0] as HttpStatusError).status).toBe(500)
  })

  test('an unresolvable id is simply absent', async () => {
    stubCardsApi(() => Response.json({ success: true, cards: [] }))
    expect((await fetchCardsByIds(recordingConnection(''), ['ghost'])).size).toBe(0)
  })

  test('an error response yields nothing rather than throwing', async () => {
    stubCardsApi(() => Response.json({ success: false, cards: [], message: 'boom' }))
    expect((await fetchCardsByIds(recordingConnection(''), ['bolt'])).size).toBe(0)
  })

  test('an unreachable backend yields nothing and reports the failure', async () => {
    const offline = new Error('offline')
    stubbed = stubFetch({
      '': () => {
        throw offline
      },
    })
    const remote = recordingConnection('https://api.test')

    expect((await fetchCardsByIds(remote, ['bolt'])).size).toBe(0)
    // The report is what degrades a remote deployment to static mode.
    expect(remote.failures).toEqual([offline])
  })

  test('no ids means no request', async () => {
    const batches = stubCardsApi(() => Response.json({ success: true, cards: [] }))
    expect((await fetchCardsByIds(recordingConnection(''), [])).size).toBe(0)
    expect(batches).toEqual([])
  })
})
