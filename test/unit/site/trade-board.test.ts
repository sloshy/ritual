import { describe, test, expect, beforeEach } from 'bun:test'
import {
  addTradeEntry,
  isAlreadyInList,
  tradeEntryPrice,
  tradeRowPrice,
  withUpdatedCards,
} from '../../../src/site/trade-board'
import type { TradeSearchEntry } from '../../../src/site/trade-entries'
import type { TradeCardEntry } from '../../../src/list/site-data'
import { makeScryfallCard, makeTradeSearchEntry } from '../../test-utils'

const makeEntry = makeTradeSearchEntry

/**
 * The board's rules over plain arrays. `left` stands for one side's rows: each
 * test adds through {@link addTradeEntry} as the store does.
 */
let left: readonly TradeCardEntry[]
beforeEach(() => {
  left = []
})

/** Add one copy to {@link left}; returns whether it was added. */
function addLeft(entry: TradeSearchEntry): boolean {
  const result = addTradeEntry(left, entry)
  left = result.cards
  return result.added
}

/** The rows' prices in dollars, as the board shows them. */
const prices = (cards: readonly TradeCardEntry[]): (number | undefined)[] =>
  cards.map((c) => tradeRowPrice(c, 'usd'))

describe('isAlreadyInList', () => {
  test('returns false when card not in list', () => {
    expect(isAlreadyInList(left, makeEntry())).toBe(false)
  })

  test('returns true after card is added (maxQty 1)', () => {
    const entry = makeEntry({ maxQty: 1 })
    addLeft(entry)
    expect(isAlreadyInList(left, entry)).toBe(true)
  })

  test('returns true after first add even when maxQty > 1', () => {
    const entry = makeEntry({ maxQty: 4, cardIds: [1, 2, 3, 4] })
    addLeft(entry)
    expect(isAlreadyInList(left, entry)).toBe(true)
  })

  test('returns false again after card is removed from list', () => {
    const entry = makeEntry({ maxQty: 1 })
    addLeft(entry)
    expect(isAlreadyInList(left, entry)).toBe(true)
    left = []
    expect(isAlreadyInList(left, entry)).toBe(false)
  })

  test('returns true for a different variant sharing source card IDs', () => {
    const card = makeScryfallCard({ finishes: ['nonfoil', 'foil'], id: 'sf-2' })
    const nonfoilEntry = makeEntry({ finish: 'nonfoil', scryfallCard: card, cardIds: [10] })
    const foilEntry = makeEntry({ finish: 'foil', scryfallCard: card, cardIds: [10] })
    addLeft(nonfoilEntry)
    // Different finish, same physical card ID — should be treated as already in list.
    expect(isAlreadyInList(left, foilEntry)).toBe(true)
  })

  test('returns false for an entry with no overlapping card IDs', () => {
    const entry = makeEntry({ cardIds: [1] })
    const other = makeEntry({ name: 'Counterspell', nameKey: 'counterspell', cardIds: [2] })
    addLeft(entry)
    expect(isAlreadyInList(left, other)).toBe(false)
  })

  test('empty-cardIds entries still match via the exact-match path', () => {
    // Without card IDs there is no identity to compare, so no ID-based match.
    const entry = makeEntry({ cardIds: [] })
    const other = makeEntry({ cardIds: [] })
    addLeft(entry)
    // The exact-match path still catches it since all other fields match.
    expect(isAlreadyInList(left, other)).toBe(true)
  })
})

describe('addTradeEntry', () => {
  test('a second copy increments the row up to its cap, then changes nothing', () => {
    const entry = makeEntry({ maxQty: 2, cardIds: [1, 2] })
    expect(addLeft(entry)).toBe(true)
    expect(addLeft(entry)).toBe(true)
    const full = left
    const result = addTradeEntry(full, entry)
    expect(result).toEqual({ cards: full, added: false })
    // Nothing changed, so the same array: the store's write notifies nobody.
    expect(result.cards).toBe(full)
    expect(left[0]?.qty).toBe(2)
  })

  test('a card-less entry carries its own price onto the row, under the priceless rule', () => {
    addLeft(makeEntry({ scryfallCard: null, price: 4, cardIds: [1] }))
    addLeft(makeEntry({ scryfallCard: null, price: 4, labels: ['proxy'], cardIds: [2] }))
    expect(prices(left)).toEqual([4, 0])
  })

  test('a row with a card stores no price of its own', () => {
    addLeft(makeEntry({ price: 9 }))
    expect(left[0]?.price).toBeUndefined()
  })

  test("a row's finish is resolved against its printing", () => {
    const foilOnly = makeScryfallCard({ finishes: ['foil'], id: 'foil-only' })
    addLeft(makeEntry({ scryfallCard: foilOnly, finish: undefined }))
    expect(left[0]?.finish).toBe('foil')
  })
})

describe('language as a trade variant dimension', () => {
  test('a [ja] entry never merges into its English twin', () => {
    const en = makeEntry({ maxQty: 2, cardIds: [1, 2] })
    const ja = makeEntry({ language: 'ja', maxQty: 2, cardIds: [3, 4] })
    addLeft(en)
    addLeft(ja)
    expect(left).toHaveLength(2)
    expect(left[1]).toMatchObject({ language: 'ja', qty: 1 })
  })

  test('an explicit en entry merges with a bare (language-less) one', () => {
    const bare = makeEntry({ maxQty: 3, cardIds: [1, 2, 3] })
    const explicitEn = makeEntry({ language: 'en', maxQty: 3, cardIds: [1, 2, 3] })
    addLeft(bare)
    addLeft(explicitEn)
    expect(left).toHaveLength(1)
    expect(left[0]?.qty).toBe(2)
  })
})

describe('a copy with no price by rule', () => {
  const priced = makeScryfallCard({ prices: { usd: '3.00' } })

  test('a proxy row lands on the board at nothing, whatever its printing is worth', () => {
    addLeft(makeEntry({ scryfallCard: priced, labels: ['proxy'] }))
    expect(tradeRowPrice(left[0]!, 'usd')).toBe(0)
    expect(left[0]?.labels).toEqual(['proxy'])
  })

  test('a custom-art row does too, and carries the art reference with it', () => {
    addLeft(makeEntry({ scryfallCard: priced, customArt: 'art/sol-ring.jpg' }))
    expect(tradeRowPrice(left[0]!, 'usd')).toBe(0)
    expect(left[0]?.customArt).toBe('art/sol-ring.jpg')
  })

  test('an ordinary row still prices from its printing', () => {
    addLeft(makeEntry({ scryfallCard: priced }))
    expect(tradeRowPrice(left[0]!, 'usd')).toBe(3)
  })

  // A row is one tradable unit with one price, so anything that changes what a
  // copy is worth has to be part of its identity — otherwise the second add
  // increments the first row and the board quotes a proxy at retail (or hides a
  // real card's value behind a CUSTOM marker).
  test('a proxy copy never merges into a priced row of the same printing', () => {
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [1], maxQty: 2 }))
    addLeft(makeEntry({ scryfallCard: priced, labels: ['proxy'], cardIds: [2], maxQty: 2 }))
    expect(left).toHaveLength(2)
    expect(prices(left)).toEqual([3, 0])
  })

  test('a custom-art copy never merges into a priced row of the same printing', () => {
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [1], maxQty: 2 }))
    addLeft(
      makeEntry({ scryfallCard: priced, customArt: 'art/sol-ring.jpg', cardIds: [2], maxQty: 2 }),
    )
    expect(left).toHaveLength(2)
    expect(prices(left)).toEqual([3, 0])
  })

  test('a reference the build could not deploy still splits the row', () => {
    // No display URL to compare — only `hasCustomArt` says this copy wears art.
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [1], maxQty: 2 }))
    addLeft(makeEntry({ scryfallCard: priced, hasCustomArt: true, cardIds: [2], maxQty: 2 }))
    expect(left).toHaveLength(2)
    expect(prices(left)).toEqual([3, 0])
  })

  test('two copies wearing the same art still stack', () => {
    const art: Partial<TradeSearchEntry> = {
      customArt: 'art/sol-ring.jpg',
      hasCustomArt: true,
      maxQty: 2,
    }
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [1], ...art }))
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [2], ...art }))
    expect(left).toHaveLength(1)
    expect(left[0]?.qty).toBe(2)
  })

  test('a keep-labeled copy never merges into an unlabeled row', () => {
    addLeft(makeEntry({ scryfallCard: priced, cardIds: [1], maxQty: 2 }))
    addLeft(makeEntry({ scryfallCard: priced, labels: ['keep'], cardIds: [2], maxQty: 2 }))
    expect(left).toHaveLength(2)
    expect(left[1]?.labels).toEqual(['keep'])
  })
})

describe('tradeRowPrice', () => {
  const row = (overrides: Partial<TradeCardEntry> = {}): TradeCardEntry => ({
    name: 'Sol Ring',
    scryfallCard: makeScryfallCard({
      finishes: ['nonfoil', 'foil'],
      prices: { usd: '3.00', usd_foil: '7.00', eur: '2.50' },
    }),
    finish: 'nonfoil',
    source: 'collection',
    sourceName: 'Box',
    qty: 1,
    ...overrides,
  })

  test('a row with no card reads its stored price', () => {
    expect(tradeRowPrice(row({ scryfallCard: null, price: 4 }), 'usd')).toBe(4)
    expect(tradeRowPrice(row({ scryfallCard: null }), 'usd')).toBe(0)
  })

  test("a row's card is priced at the row's finish, whatever price it stored", () => {
    expect(tradeRowPrice(row({ price: 99 }), 'usd')).toBe(3)
    expect(tradeRowPrice(row({ finish: 'foil' }), 'usd')).toBe(7)
  })

  test("a finish the printing does not come in falls back to the printing's own", () => {
    const foilOnly = makeScryfallCard({ finishes: ['foil'], prices: { usd_foil: '7.00' } })
    expect(tradeRowPrice(row({ scryfallCard: foilOnly, finish: 'nonfoil' }), 'usd')).toBe(7)
  })

  test('follows the currency asked for', () => {
    expect(tradeRowPrice(row(), 'eur')).toBe(2.5)
  })

  test('a priceless copy is worth nothing in any currency', () => {
    expect(tradeRowPrice(row({ labels: ['proxy'] }), 'usd')).toBe(0)
    expect(tradeRowPrice(row({ hasCustomArt: true }), 'eur')).toBe(0)
  })
})

describe('withUpdatedCards', () => {
  test('swaps in the fresh printing, re-resolving the finish, and keeps the rest', () => {
    const stale = makeScryfallCard({ id: 'a', finishes: ['nonfoil', 'foil'] })
    const fresh = makeScryfallCard({ id: 'a', finishes: ['foil'], prices: { usd_foil: '9.00' } })
    const other = makeScryfallCard({ id: 'b' })
    const rows: TradeCardEntry[] = [
      {
        name: 'A',
        scryfallCard: stale,
        finish: 'nonfoil',
        source: 'scryfall',
        sourceName: 's',
        qty: 1,
      },
      { name: 'B', scryfallCard: other, source: 'scryfall', sourceName: 's', qty: 1 },
    ]
    const next = withUpdatedCards(rows, new Map([['a', fresh]]))
    expect(next[0]).toMatchObject({ scryfallCard: fresh, finish: 'foil' })
    expect(tradeRowPrice(next[0]!, 'usd')).toBe(9)
    expect(next[1]).toBe(rows[1])
  })

  test('answers the same array when no row has a fresh copy', () => {
    const rows: TradeCardEntry[] = [
      { name: 'A', scryfallCard: null, source: 'scryfall', sourceName: 's', qty: 1 },
    ]
    expect(withUpdatedCards(rows, new Map())).toBe(rows)
  })
})

describe('tradeEntryPrice', () => {
  const card = makeScryfallCard({
    finishes: ['nonfoil', 'foil'],
    prices: { usd: '3.00', usd_foil: '7.00', eur: '2.50' },
  })

  test("an entry's card is priced at its finish in the currency asked for", () => {
    expect(tradeEntryPrice(makeEntry({ scryfallCard: card, price: 99 }), 'usd')).toBe(3)
    expect(tradeEntryPrice(makeEntry({ scryfallCard: card, finish: 'foil' }), 'usd')).toBe(7)
    expect(tradeEntryPrice(makeEntry({ scryfallCard: card }), 'eur')).toBe(2.5)
  })

  test('an entry with no card reads its own price; a priceless one is worth nothing', () => {
    expect(tradeEntryPrice(makeEntry({ scryfallCard: null, price: 4 }), 'usd')).toBe(4)
    expect(tradeEntryPrice(makeEntry({ scryfallCard: card, labels: ['proxy'] }), 'usd')).toBe(0)
  })
})
