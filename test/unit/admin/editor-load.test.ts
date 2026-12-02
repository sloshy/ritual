import { afterEach, describe, expect, it } from 'bun:test'
import { AdminApiError } from '../../../src/admin/site/api-client'
import {
  adminLoadShared,
  deckCardPriceLoader,
  flatCardPriceLoader,
  type SharedLoadBody,
} from '../../../src/admin/site/editor-load'
import type { CardCategoriesJson } from '../../../src/list/card-categories-record'
import type { CardArtRecord } from '../../../src/list/card-art'
import type { ListImageRef } from '../../../src/list/list-image'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { makeScryfallCard } from '../../fixtures/cards'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

const REPRESENTATIVE = makeScryfallCard({ id: 'representative', name: 'Sol Ring' })
const PICKED = makeScryfallCard({ id: 'picked', name: 'Sol Ring' })
const PRINTINGS = [
  makeScryfallCard({ id: 'p1', name: 'Sol Ring' }),
  makeScryfallCard({ id: 'p2', name: 'Sol Ring' }),
]
const LOWEST_USD = makeScryfallCard({ id: 'lowest-usd', name: 'Sol Ring' })
const LOWEST_EUR = makeScryfallCard({ id: 'lowest-eur', name: 'Sol Ring' })
const LOWEST_TIX = makeScryfallCard({ id: 'lowest-tix', name: 'Sol Ring' })

/** What a `/api/card-price` answer names, beside its fixed lowest-price cards. */
type PriceAnswer = {
  printings: ScryfallCard[]
  representative: ScryfallCard | null
}

/** A `/api/card-price` answer. */
function priceAnswer(answer: PriceAnswer): Response {
  return Response.json({
    success: true,
    ...answer,
    lowestPriceCard: LOWEST_USD,
    lowestPriceCardEur: LOWEST_EUR,
    lowestPriceCardTix: LOWEST_TIX,
  })
}

/** One flat `setPrices` call as the loader made it. */
type FlatSetPricesCall = [
  cardName: string,
  representative: ScryfallCard | undefined,
  printings: ScryfallCard[] | undefined,
]

/** One deck `setPrices` call as the loader made it. */
type DeckSetPricesCall = [
  cardName: string,
  lowestPriceCard: ScryfallCard | null,
  lowestPriceCardEur: ScryfallCard | null,
  lowestPriceCardTix: ScryfallCard | null,
  representative: ScryfallCard | undefined,
  printings: ScryfallCard[] | undefined,
]

/** A loader under test, run once for `cardName`, recording its `setPrices` calls into `calls`. */
type LoaderRun<C> = (calls: C[], cardName: string, scryfallCard?: ScryfallCard) => Promise<void>

const runFlatInto: LoaderRun<FlatSetPricesCall> = (calls, cardName, scryfallCard) =>
  flatCardPriceLoader((name, representative, printings) =>
    calls.push([name, representative, printings]),
  )(cardName, scryfallCard)

const runDeckInto: LoaderRun<DeckSetPricesCall> = (calls, cardName, scryfallCard) =>
  deckCardPriceLoader((name, usd, eur, tix, representative, printings) =>
    calls.push([name, usd, eur, tix, representative, printings]),
  )(cardName, scryfallCard)

/** Run the flat loader once and answer its `setPrices` calls. */
async function runFlat(
  cardName: string,
  scryfallCard?: ScryfallCard,
): Promise<FlatSetPricesCall[]> {
  const calls: FlatSetPricesCall[] = []
  await runFlatInto(calls, cardName, scryfallCard)
  return calls
}

/** Run the deck loader once and answer its `setPrices` calls. */
async function runDeck(
  cardName: string,
  scryfallCard?: ScryfallCard,
): Promise<DeckSetPricesCall[]> {
  const calls: DeckSetPricesCall[] = []
  await runDeckInto(calls, cardName, scryfallCard)
  return calls
}

describe('adminLoadShared', () => {
  it('reads an absent categories record as null and absent warnings as none', () => {
    const body: SharedLoadBody = { contentHash: 'h1', customArt: undefined, image: undefined }

    expect(adminLoadShared('binder', body)).toStrictEqual({
      slug: 'binder',
      contentHash: 'h1',
      categories: null,
      categoryWarnings: [],
      customArt: undefined,
      image: undefined,
    })
  })

  it('passes the hash, the categories, the warnings, the art and the cover through as they are', () => {
    const categories: CardCategoriesJson = { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } }
    const categoryWarnings = ['The categories sidecar was unreadable.']
    const customArt: CardArtRecord = { '4': { url: 'https://example.test/a.png' } }
    const image: ListImageRef = { card: 4 }

    const shared = adminLoadShared('my-deck', {
      contentHash: 'h2',
      categories,
      categoryWarnings,
      customArt,
      image,
    })

    expect(shared.slug).toBe('my-deck')
    expect(shared.contentHash).toBe('h2')
    expect(shared.categories).toBe(categories)
    expect(shared.categoryWarnings).toBe(categoryWarnings)
    expect(shared.customArt).toBe(customArt)
    expect(shared.image).toBe(image)
  })
})

describe('the card price loaders', () => {
  let stubbed: StubbedFetch | undefined
  afterEach(() => {
    stubbed?.restore()
    stubbed = undefined
  })

  /** Serve `/api/card-price` with `answer`. */
  function serve(answer: PriceAnswer): StubbedFetch {
    stubbed = stubFetch({ '/api/card-price': () => priceAnswer(answer) })
    return stubbed
  }

  describe('flatCardPriceLoader', () => {
    it('takes the representative from the answer when the search passed no printing', async () => {
      const sent = serve({ printings: PRINTINGS, representative: REPRESENTATIVE }).sent

      expect(await runFlat('Sol Ring')).toStrictEqual([['Sol Ring', REPRESENTATIVE, PRINTINGS]])
      expect(sent.map((request) => request.url)).toEqual(['/api/card-price?name=Sol%20Ring'])
    })

    it('keeps the printing the search passed: no representative is set over it', async () => {
      serve({ printings: PRINTINGS, representative: REPRESENTATIVE })

      expect(await runFlat('Sol Ring', PICKED)).toStrictEqual([['Sol Ring', undefined, PRINTINGS]])
    })

    it('passes no representative when the answer has none', async () => {
      serve({ printings: PRINTINGS, representative: null })

      expect(await runFlat('Sol Ring')).toStrictEqual([['Sol Ring', undefined, PRINTINGS]])
    })

    it('passes no printings when the answer has none', async () => {
      serve({ printings: [], representative: REPRESENTATIVE })

      expect(await runFlat('Sol Ring')).toStrictEqual([['Sol Ring', REPRESENTATIVE, undefined]])
    })
  })

  describe('deckCardPriceLoader', () => {
    it('passes the cheapest printing per store through, with the flat representative rule', async () => {
      serve({ printings: PRINTINGS, representative: REPRESENTATIVE })

      expect(await runDeck('Sol Ring')).toStrictEqual([
        ['Sol Ring', LOWEST_USD, LOWEST_EUR, LOWEST_TIX, REPRESENTATIVE, PRINTINGS],
      ])
      expect(await runDeck('Sol Ring', PICKED)).toStrictEqual([
        ['Sol Ring', LOWEST_USD, LOWEST_EUR, LOWEST_TIX, undefined, PRINTINGS],
      ])
    })

    it('passes no representative and no printings when the answer has neither', async () => {
      serve({ printings: [], representative: null })

      expect(await runDeck('Sol Ring')).toStrictEqual([
        ['Sol Ring', LOWEST_USD, LOWEST_EUR, LOWEST_TIX, undefined, undefined],
      ])
    })
  })

  /** Serve `/api/card-price` with a failure the admin client rejects. */
  function serveFailure(): void {
    stubbed = stubFetch({
      '/api/card-price': () => Response.json({ success: false }, { status: 500 }),
    })
  }

  it('flatCardPriceLoader rejects with the client error when the request fails, setting nothing', async () => {
    serveFailure()
    const calls: FlatSetPricesCall[] = []

    // eslint-disable-next-line @typescript-eslint/await-thenable -- bun:test's expect().rejects.toThrow() resolves at runtime but the Matchers type doesn't expose Promise.
    await expect(runFlatInto(calls, 'Sol Ring')).rejects.toThrow(AdminApiError)
    expect(calls).toStrictEqual([])
  })

  it('deckCardPriceLoader rejects with the client error when the request fails, setting nothing', async () => {
    serveFailure()
    const calls: DeckSetPricesCall[] = []

    // eslint-disable-next-line @typescript-eslint/await-thenable -- bun:test's expect().rejects.toThrow() resolves at runtime but the Matchers type doesn't expose Promise.
    await expect(runDeckInto(calls, 'Sol Ring')).rejects.toThrow(AdminApiError)
    expect(calls).toStrictEqual([])
  })
})
