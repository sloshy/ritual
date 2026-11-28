import { beforeEach, describe, test, expect, afterEach } from 'bun:test'
import { autocompleteCardNames, fetchCardPrintings } from '../../../src/site/card-search'
import { isAbortError } from '../../../src/util/errors'
import { createSessionCache, type SessionCache } from '../../../src/list-view/session-cache'
import { recordingConnection } from '../../helpers/data-connection'
import { rejectionOf } from '../../helpers/rejection'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import { makeScryfallCard } from '../../test-utils'
import { mapScryfallCard } from '../../../src/scryfall/card-utils'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'
import type { ScryfallCard } from '../../../src/scryfall/types'

/**
 * The public site's browser card-search client, shared by the trade page's
 * search box and the list editors' search modal. Dispatches per call: live-API
 * endpoints when a backend is configured, Scryfall otherwise.
 */

let stubbed: StubbedFetch | undefined
/** A fresh session cache per test, as each app creates one per tab. */
let cache: SessionCache

/** Per-endpoint Scryfall stubs. An omitted endpoint answers 404. */
type ScryfallStubs = {
  autocomplete?: (query: string) => string[]
  search?: () => Response
  named?: () => Response
}

/** Stub Scryfall, routing by endpoint. Read `.sent` for what the client asked. */
function stubScryfall(handlers: ScryfallStubs): StubbedFetch {
  const notFound = (): Response => Response.json({ object: 'error' }, { status: 404 })
  const scryfall = 'https://api.scryfall.com/cards'
  stubbed = stubFetch({
    [`${scryfall}/autocomplete`]: (request) =>
      Response.json({
        object: 'catalog',
        total_values: 0,
        data: handlers.autocomplete?.(new URL(request.url).searchParams.get('q') ?? '') ?? [],
      }),
    [`${scryfall}/search`]: () => handlers.search?.() ?? notFound(),
    [`${scryfall}/named`]: () => handlers.named?.() ?? notFound(),
  })
  return stubbed
}

function cardList(...cards: ScryfallCard[]): Response {
  return Response.json({ object: 'list', has_more: false, data: cards })
}

beforeEach(() => {
  cache = createSessionCache()
})

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
})

describe('autocompleteCardNames', () => {
  // Scryfall ranks its suggestions by popularity, so "The End" comes back last.
  const popularityOrder = ['The Enduring Renown', 'The Endless Swarm', 'The End']

  test('offers a fully typed card name ahead of more popular partial matches', async () => {
    stubScryfall({ autocomplete: () => popularityOrder })
    expect((await autocompleteCardNames(recordingConnection(null), 'The End'))[0]).toBe('The End')
  })

  test("leaves Scryfall's order alone for a partially typed name", async () => {
    stubScryfall({ autocomplete: () => popularityOrder })
    expect(await autocompleteCardNames(recordingConnection(null), 'The En')).toEqual(
      popularityOrder,
    )
  })

  test('folds a reversible printing ("X // X") into its card, once', async () => {
    // Scryfall's live answer for this query, verbatim.
    stubScryfall({ autocomplete: () => ['Blood Crypt', 'Blood Crypt // Blood Crypt'] })
    expect(await autocompleteCardNames(recordingConnection(null), 'blood crypt')).toEqual([
      'Blood Crypt',
    ])
  })

  test('a reversible printing with no plain twin in the answer is kept, folded, in place', async () => {
    stubScryfall({ autocomplete: () => ['Bloodghast', 'Blood Crypt // Blood Crypt'] })
    expect(await autocompleteCardNames(recordingConnection(null), 'blood')).toEqual([
      'Bloodghast',
      'Blood Crypt',
    ])
  })

  test('rejects with the status when Scryfall answers with an error', async () => {
    stubbed = stubFetch({ '': () => Response.json({ object: 'error' }, { status: 400 }) })
    const error = await rejectionOf(autocompleteCardNames(recordingConnection(null), '!!'))
    expect(error).toBeInstanceOf(HttpStatusError)
    expect((error as HttpStatusError).status).toBe(400)
  })

  test('rejects when Scryfall cannot be reached', async () => {
    const offline = new TypeError('Failed to fetch')
    stubbed = stubFetch({
      '': () => {
        throw offline
      },
    })
    expect(await rejectionOf(autocompleteCardNames(recordingConnection(null), 'bolt'))).toBe(
      offline,
    )
  })

  test('a cancelled autocomplete rejects, with the signal sent', async () => {
    const { sent } = (stubbed = stubFetch({
      '': () => {
        throw new DOMException('aborted', 'AbortError')
      },
    }))
    const controller = new AbortController()

    const error = await rejectionOf(
      autocompleteCardNames(recordingConnection(null), 'bolt', controller.signal),
    )
    expect(isAbortError(error)).toBeTrue()
    expect(sent.map((request) => request.init?.signal)).toEqual([controller.signal])
  })

  test('asks a multi-term query as-is — one request, Scryfall order kept', async () => {
    // The admin editor and CLI apply term matching over the local cache (`in
    // tre` finds "In the Trenches"); the public site deliberately surfaces
    // Scryfall's own contiguous-string results instead of widening the query
    // with extra requests. The search dialog discloses the difference.
    const contiguousOnly = ['Intrepid Ace', 'Kin-Tree Warden']
    const { sent: requests } = stubScryfall({ autocomplete: () => contiguousOnly })

    expect(await autocompleteCardNames(recordingConnection(null), 'in tre')).toEqual(contiguousOnly)
    expect(requests).toHaveLength(1)
  })
})

describe('fetchCardPrintings', () => {
  const bolt = makeScryfallCard({ id: 'bolt-lea', name: 'Lightning Bolt', set: 'lea' })
  const boltReprint = makeScryfallCard({ id: 'bolt-2x2', name: 'Lightning Bolt', set: '2x2' })

  test('returns the exact-name search results and caches them for the session', async () => {
    const { sent: requests } = stubScryfall({ search: () => cardList(bolt, boltReprint) })

    // Mapped as the card cache maps Scryfall's objects (see `mapScryfallCard`).
    const mapped = [bolt, boltReprint].map(mapScryfallCard)
    expect(await fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt')).toEqual(
      mapped,
    )
    expect(cache.printingsByName('Lightning Bolt')).toEqual(mapped)
    expect(requests).toHaveLength(1)
  })

  test('serves an already-cached name without hitting Scryfall', async () => {
    cache.seedPrintings({ 'Lightning Bolt': [bolt] })
    const { sent: requests } = stubScryfall({})

    expect(await fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt')).toEqual([
      bolt,
    ])
    expect(requests).toEqual([])
  })

  test('names a reversible printing after its card, so picking it adds the card', async () => {
    const plain = makeScryfallCard({ id: 'crypt-rna', name: 'Blood Crypt', set: 'rna' })
    const reversible = makeScryfallCard({
      id: 'crypt-ecl',
      name: 'Blood Crypt // Blood Crypt',
      set: 'ecl',
    })
    stubScryfall({ search: () => cardList(plain, reversible) })

    const printings = await fetchCardPrintings(recordingConnection(null), cache, 'Blood Crypt')
    expect(printings.map((printing) => [printing.set, printing.name])).toEqual([
      ['rna', 'Blood Crypt'],
      ['ecl', 'Blood Crypt'],
    ])
  })

  test('asks for the folded name when given a doubled one (an older list line)', async () => {
    const { sent: requests } = stubScryfall({ search: () => cardList() })
    await fetchCardPrintings(recordingConnection(null), cache, 'Blood Crypt // Blood Crypt')
    expect(new URL(requests[0]!.url).searchParams.get('q')).toBe('!"Blood Crypt"')
  })

  test('falls back to a fuzzy lookup when the exact search 404s', async () => {
    // Scryfall's exact search misses some names (tokens and other edge cases).
    const { sent: requests } = stubScryfall({ named: () => Response.json(bolt) })

    expect(await fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt')).toEqual([
      mapScryfallCard(bolt),
    ])
    expect(requests.map((r) => r.url.split('?')[0])).toEqual([
      'https://api.scryfall.com/cards/search',
      'https://api.scryfall.com/cards/named',
    ])
  })

  test('any failed exact search falls back to the fuzzy lookup', async () => {
    const { sent: requests } = stubScryfall({
      search: () => Response.json({ object: 'error' }, { status: 400 }),
      named: () => Response.json(bolt),
    })

    expect(await fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt')).toEqual([
      mapScryfallCard(bolt),
    ])
    expect(requests).toHaveLength(2)
  })

  test('resolves empty when neither lookup finds the card', async () => {
    stubScryfall({})
    expect(await fetchCardPrintings(recordingConnection(null), cache, 'Not A Card')).toEqual([])
    expect(cache.printingsByName('Not A Card')).toBeUndefined()
  })

  test('rejects with the status when the fuzzy lookup answers a server error', async () => {
    stubScryfall({ named: () => Response.json({ object: 'error' }, { status: 500 }) })
    const error = await rejectionOf(
      fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt'),
    )
    expect((error as HttpStatusError).status).toBe(500)
    expect(cache.printingsByName('Lightning Bolt')).toBeUndefined()
  })

  test('rejects when Scryfall cannot be reached', async () => {
    const offline = new TypeError('Failed to fetch')
    stubbed = stubFetch({
      '': () => {
        throw offline
      },
    })
    expect(
      await rejectionOf(fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt')),
    ).toBe(offline)
    // A network failure is not a miss: no fuzzy lookup follows it.
    expect(stubbed.sent).toHaveLength(1)
  })

  test('a cancelled fetch rejects rather than resolving empty, with the signal sent', async () => {
    // The caller (the trade page's search box) needs "cancelled" to look different
    // from "no results", so it can leave the previous suggestions on screen.
    const { sent } = (stubbed = stubFetch({
      '': () => {
        throw new DOMException('aborted', 'AbortError')
      },
    }))
    const controller = new AbortController()

    const error = await rejectionOf(
      fetchCardPrintings(recordingConnection(null), cache, 'Lightning Bolt', controller.signal),
    )
    expect(isAbortError(error)).toBeTrue()
    expect(sent.map((request) => request.init?.signal)).toEqual([controller.signal])
  })
})

describe('live-API dispatch', () => {
  const bolt = makeScryfallCard({ id: 'bolt-lea', name: 'Lightning Bolt', set: 'lea' })

  /**
   * Stub the live API endpoints; anything else (e.g. Scryfall) is an error. One
   * catch-all route rather than a per-endpoint table: the API base may be
   * absolute or relative depending on the case, so the match is on the path.
   */
  function stubApi(handlers: {
    autocomplete?: () => Response
    printings?: () => Response
  }): StubbedFetch {
    stubbed = stubFetch({
      '': (request) => {
        if (request.url.includes('/api/autocomplete')) {
          return handlers.autocomplete?.() ?? Response.json({ success: true, names: [] })
        }
        if (request.url.includes('/api/card-printings')) {
          return handlers.printings?.() ?? Response.json({ success: true, printings: [] })
        }
        throw new Error(`unexpected request in API mode: ${request.url}`)
      },
    })
    return stubbed
  }

  test('autocomplete asks the API and keeps the server order verbatim', async () => {
    // The server already ranked; the client must not re-promote "The End".
    const serverOrder = ['The Enduring Renown', 'The End']
    const { sent: requests } = stubApi({
      autocomplete: () => Response.json({ success: true, names: serverOrder }),
    })

    expect(await autocompleteCardNames(recordingConnection(''), 'The End')).toEqual(serverOrder)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toContain('/api/autocomplete?q=The%20End')
  })

  test('a remote base prefixes the endpoint URLs', async () => {
    const { sent: requests } = stubApi({})
    await autocompleteCardNames(recordingConnection('https://api.example.com'), 'bolt')
    expect(requests[0]!.url).toBe('https://api.example.com/api/autocomplete?q=bolt')
  })

  test('printings come from the API and land in the session cache', async () => {
    const { sent: requests } = stubApi({
      printings: () => Response.json({ success: true, printings: [bolt] }),
    })

    expect(await fetchCardPrintings(recordingConnection(''), cache, 'Lightning Bolt')).toEqual([
      bolt,
    ])
    expect(cache.printingsByName('Lightning Bolt')).toEqual([bolt])
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toContain('/api/card-printings?name=Lightning%20Bolt')
  })

  test('the session cache still answers first in API mode', async () => {
    cache.seedPrintings({ 'Lightning Bolt': [bolt] })
    const { sent: requests } = stubApi({})

    expect(await fetchCardPrintings(recordingConnection(''), cache, 'Lightning Bolt')).toEqual([
      bolt,
    ])
    expect(requests).toEqual([])
  })

  test('an API error status rejects without caching', async () => {
    stubApi({ printings: () => Response.json({ success: false, printings: [] }, { status: 500 }) })

    const error = await rejectionOf(
      fetchCardPrintings(recordingConnection(''), cache, 'Lightning Bolt'),
    )
    expect((error as HttpStatusError).status).toBe(500)
    expect(cache.printingsByName('Lightning Bolt')).toBeUndefined()
  })

  test.each([
    [
      'autocomplete',
      (): Promise<unknown> => autocompleteCardNames(recordingConnection(''), 'bolt'),
    ],
    [
      'printings',
      (): Promise<unknown> => fetchCardPrintings(recordingConnection(''), cache, 'Lightning Bolt'),
    ],
  ])('an unreachable API rejects %s with the thrown error', async (_, run) => {
    const offline = new TypeError('Failed to fetch')
    stubbed = stubFetch({
      '': () => {
        throw offline
      },
    })
    expect(await rejectionOf(run())).toBe(offline)
  })

  test('an API error status rejects autocomplete', async () => {
    stubApi({ autocomplete: () => Response.json({ success: false }, { status: 503 }) })
    const error = await rejectionOf(autocompleteCardNames(recordingConnection(''), 'bolt'))
    expect((error as HttpStatusError).status).toBe(503)
  })
})
