import { describe, test, expect, afterEach } from 'bun:test'
import { batchFetchApiPrices } from '../../../src/site/api-prices'
import { recordingConnection } from '../../helpers/data-connection'
import { makeScryfallCard } from '../../test-utils'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

let stubbed: StubbedFetch | undefined

type StubbedBatch = { names: string[] }

/** Stub `POST /api/card-prices`, answering each batch via `respond`. */
function stubCardPrices(
  respond: (names: string[], batchIndex: number) => Response,
): StubbedBatch[] {
  const batches: StubbedBatch[] = []
  stubbed = stubFetch({
    '': (request) => {
      if (!request.url.includes('/api/card-prices')) {
        throw new Error(`unexpected request: ${request.url}`)
      }
      const { names } = request.body as { names: string[] }
      batches.push({ names })
      return respond(names, batches.length - 1)
    },
  })
  return batches
}

describe('batchFetchApiPrices', () => {
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  test('returns the cards from a single batch', async () => {
    const bolt = makeScryfallCard({ id: 'bolt', name: 'Lightning Bolt' })
    const batches = stubCardPrices((names) =>
      Response.json({ success: true, cards: names.map(() => bolt) }),
    )

    const cards = await batchFetchApiPrices(recordingConnection(''), ['Lightning Bolt'])
    expect(cards).toEqual([bolt])
    expect(batches).toEqual([{ names: ['Lightning Bolt'] }])
  })

  test('a remote base prefixes the endpoint URL', async () => {
    stubCardPrices(() => Response.json({ success: true, cards: [] }))
    await batchFetchApiPrices(recordingConnection('https://api.test'), ['Lightning Bolt'])
    expect(stubbed?.sent.map((request) => request.url)).toEqual([
      'https://api.test/api/card-prices',
    ])
  })

  test('splits large inputs into batches and merges the results', async () => {
    const names = Array.from({ length: 401 }, (_, i) => `Card ${i}`)
    const batches = stubCardPrices((batchNames) =>
      Response.json({
        success: true,
        cards: batchNames.map((name) => makeScryfallCard({ id: name, name })),
      }),
    )

    const cards = await batchFetchApiPrices(recordingConnection(''), names)
    expect(batches.map((b) => b.names.length)).toEqual([400, 1])
    expect(cards).toHaveLength(401)
  })

  test('a failed batch contributes nothing, later batches still land', async () => {
    const names = Array.from({ length: 401 }, (_, i) => `Card ${i}`)
    const batches = stubCardPrices((batchNames, batchIndex) =>
      batchIndex === 0
        ? Response.json({ success: false, cards: [] }, { status: 500 })
        : Response.json({
            success: true,
            cards: batchNames.map((name) => makeScryfallCard({ id: name, name })),
          }),
    )

    const cards = await batchFetchApiPrices(recordingConnection(''), names)
    expect(batches).toHaveLength(2)
    expect(cards).toHaveLength(1)
  })

  test('resolves empty for an empty input without any request', async () => {
    const batches = stubCardPrices(() => Response.json({ success: true, cards: [] }))
    expect(await batchFetchApiPrices(recordingConnection(''), [])).toEqual([])
    expect(batches).toEqual([])
  })
})
