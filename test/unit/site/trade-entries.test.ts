import { describe, test, expect } from 'bun:test'
import {
  collectionTradeEntries,
  deckTradeEntries,
  searchTradeEntries,
  tradeEntriesOf,
  wantedTradeEntries,
  type TradeSearchEntry,
} from '../../../src/site/trade-entries'
import type {
  CollectionCardEntry,
  CollectionDetail,
  DeckDetail,
  WantedListCardEntry,
  WantedListDetail,
} from '../../../src/list/site-data'
import { normalizeCardName } from '../../../src/card/term-match'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import { makeCollectionEntry, makeScryfallCard } from '../../test-utils'

/**
 * The trade page's search over the cards you own and want. How names are matched
 * and ranked is `term-match`'s business (and is pinned there); what this layer
 * owns is the wiring: matching against the key cached on each entry, searching
 * several lists at once, and ranking before the result cap rather than after.
 */

function entry(
  name: string,
  sourceKind: TradeSearchEntry['sourceKind'] = 'collection',
): TradeSearchEntry {
  return {
    name,
    nameKey: normalizeCardName(name),
    scryfallCard: makeScryfallCard({ name }),
    sourceName: 'Shoebox',
    sourceKind,
    maxQty: 1,
    cardIds: [1],
  }
}

const names = (entries: TradeSearchEntry[]): string[] => entries.map((e) => e.name)

describe('searchTradeEntries', () => {
  const collection = [entry("Lim-Dûl's Vault"), entry('Lightning Bolt')]

  test('matches the normalized key cached on each entry', () => {
    // Neither the accent nor the apostrophe has to be typed — the entry's nameKey
    // and the query are folded the same way.
    expect(names(searchTradeEntries('limduls vault', [collection]))).toEqual(["Lim-Dûl's Vault"])
  })

  test('searches every list it is given, in order', () => {
    const decks = [entry('Lightning Bolt', 'deck')]
    const results = searchTradeEntries('lightning bolt', [collection, decks])
    expect(results.map((e) => e.sourceKind)).toEqual(['collection', 'deck'])
  })

  test('a whole-name match survives the result cap', () => {
    // Ranking has to happen before the cut, or the card you spelled out in full is
    // dropped in favour of 20 longer names that merely contain it.
    const islands = [
      ...Array.from({ length: 25 }, (_, i) => entry(`Island of Wak-Wak ${i}`)),
      entry('Island'),
    ]
    const results = searchTradeEntries('island', [islands])
    expect(results).toHaveLength(20)
    expect(results[0]!.name).toBe('Island')
  })

  test('matches nothing until two characters are typed', () => {
    expect(searchTradeEntries('l', [collection])).toEqual([])
    expect(names(searchTradeEntries('li', [collection]))).toEqual([
      "Lim-Dûl's Vault",
      'Lightning Bolt',
    ])
  })

  test('a query of nothing but punctuation and spaces matches nothing', () => {
    // It normalizes away to no terms at all, which would otherwise match every card.
    expect(searchTradeEntries('  ', [collection])).toEqual([])
    expect(searchTradeEntries('!!', [collection])).toEqual([])
  })
})

/** A collection holding `entries`, whose printing is the fixture's `tst:1`. */
function collection(entries: CollectionCardEntry[], name = 'Shoebox'): CollectionDetail {
  return {
    name,
    entries,
    cards: { 'tst:1': makeScryfallCard() },
    printings: {},
    symbolMap: {},
    useScryfallImgUrls: false,
    totalPrice: 0,
  }
}

function wantedLine(overrides: Partial<WantedListCardEntry> = {}): WantedListCardEntry {
  return {
    name: 'Test Card',
    price: 0,
    fileOrder: 0,
    section: 'Main',
    state: 'name-only',
    ...overrides,
  }
}

function wantedList(entries: WantedListCardEntry[]): WantedListDetail {
  return {
    name: 'Wants',
    entries,
    cards: {},
    printings: {},
    symbolMap: {},
    useScryfallImgUrls: false,
    totalPrice: 0,
  }
}

describe('collectionTradeEntries', () => {
  test('identical note-less copies are one entry offering every copy', () => {
    const [entry, ...rest] = collectionTradeEntries(
      collection([makeCollectionEntry({ cardId: 1 }), makeCollectionEntry({ cardId: 2 })]),
    )
    expect(rest).toEqual([])
    expect(entry).toMatchObject({ maxQty: 2, cardIds: [1, 2], sourceName: 'Shoebox', set: 'tst' })
    expect(entry?.scryfallCard?.id).toBe('test-id')
  })

  test('a set code is lowercased, whatever case the source wrote', () => {
    const [entry] = collectionTradeEntries(collection([makeCollectionEntry({ set: 'TST' })]))
    expect(entry?.set).toBe('tst')
  })

  test("the collection's default labels apply to its entries", () => {
    const detail = {
      ...collection([makeCollectionEntry({ cardId: 1 })]),
      labels: ['proxy' as const],
    }
    expect(collectionTradeEntries(detail)[0]?.labels).toEqual(['proxy'])
  })

  test('a noted copy stays its own entry', () => {
    const entries = collectionTradeEntries(
      collection([
        makeCollectionEntry({ cardId: 1 }),
        makeCollectionEntry({ cardId: 2, note: 'signed' }),
      ]),
    )
    expect(entries.map((e) => [e.note, e.maxQty])).toEqual([
      ['signed', 1],
      [undefined, 1],
    ])
  })

  test('one keep-marked copy guards the whole stack', () => {
    const [entry] = collectionTradeEntries(
      collection([
        makeCollectionEntry({ cardId: 1 }),
        makeCollectionEntry({ cardId: 2, labels: ['keep'] }),
      ]),
    )
    expect(entry).toMatchObject({ maxQty: 2, labels: ['keep'] })
  })

  test('a priceless copy never joins a priced stack', () => {
    const entries = collectionTradeEntries(
      collection([
        makeCollectionEntry({ cardId: 1 }),
        makeCollectionEntry({ cardId: 2, labels: ['proxy'] }),
      ]),
    )
    expect(entries.map((e) => e.maxQty)).toEqual([1, 1])
  })
})

describe('wantedTradeEntries', () => {
  test('aggregates identical lines and keeps a priceless one apart', () => {
    const entries = wantedTradeEntries(
      wantedList([
        wantedLine({ cardId: 1 }),
        wantedLine({ cardId: 2 }),
        wantedLine({ cardId: 3, hasCustomArt: true }),
      ]),
    )
    expect(entries.map((e) => [e.cardIds, e.sourceKind])).toEqual([
      [[1, 2], 'wanted'],
      [[3], 'wanted'],
    ])
  })
})

describe('wantedTradeEntries notes', () => {
  test('a noted wanted line stays its own entry', () => {
    const entries = wantedTradeEntries(
      wantedList([wantedLine({ cardId: 1 }), wantedLine({ cardId: 2, note: 'for the cube' })]),
    )
    expect(entries.map((e) => [e.note, e.cardIds])).toEqual([
      ['for the cube', [2]],
      [undefined, [1]],
    ])
  })
})

describe('deckTradeEntries', () => {
  test("one printing's copies sum across the deck's sections", () => {
    const detail: DeckDetail = {
      deck: {
        name: 'Burn',
        sections: [
          { name: 'Main', cards: [{ quantity: 3, name: 'Lightning Bolt', cardId: 1 }] },
          { name: 'Sideboard', cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 2 }] },
        ],
      },
      cards: { 'Lightning Bolt': makeScryfallCard({ name: 'Lightning Bolt' }) },
      printings: {},
      symbolMap: {},
      useScryfallImgUrls: false,
    }
    const entries = deckTradeEntries(detail)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      name: 'Lightning Bolt',
      maxQty: 4,
      cardIds: [1, 2],
      sourceName: 'Burn',
    })
  })
})

describe('tradeEntriesOf', () => {
  test('every loaded list through the builder for its kind, in list order', () => {
    const ref = (type: NamedListRef['type'], slug: string): NamedListRef => ({
      type,
      slug,
      name: slug,
    })
    const deck: DeckDetail = {
      deck: { name: 'Burn', sections: [{ name: 'Main', cards: [{ quantity: 2, name: 'Shock' }] }] },
      cards: {},
      printings: {},
      symbolMap: {},
      useScryfallImgUrls: false,
    }
    const entries = tradeEntriesOf({
      lists: [
        { ref: ref('wanted', 'w'), name: 'w', kind: 'wanted', detail: wantedList([wantedLine()]) },
        { ref: ref('deck', 'd'), name: 'd', kind: 'deck', detail: deck },
        {
          ref: ref('collection', 'c'),
          name: 'c',
          kind: 'collection',
          detail: collection([makeCollectionEntry({ cardId: 1 })]),
        },
      ],
      failed: [],
    })
    expect(entries.map((e) => [e.sourceKind, e.sourceName, e.maxQty])).toEqual([
      ['wanted', 'Wants', 1],
      ['deck', 'Burn', 2],
      ['collection', 'Shoebox', 1],
    ])
  })
})
