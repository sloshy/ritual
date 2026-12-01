import { describe, test, expect } from 'bun:test'
import { makePrintingIn as printing } from '../test-utils'
import type { ScryfallCard } from '../../src/scryfall/types'
import { useDeckCardData } from '../../src/editor/useDeckCardData'
import { useEntryCardData } from '../../src/editor/useEntryCardData'

/**
 * The editors' two card-data stores, on the one rule they share: `addCard`
 * *seeds* a name's representative, `setPrices` *assigns* it.
 *
 * The representative is what a line that pins no printing renders, so learning
 * one specific printing — the printing picker resolving some copies of a
 * name-only line, an add of a pinned copy of a card already on the list — must
 * leave the copies that still pin nothing showing what they showed before. A
 * price refresh is the opposite: it is *about* the by-name card, and replaces it.
 */

const LEA = printing('lea', '161')
const M10 = printing('m10', '146')
const STA_JA = printing('sta', '42', 'ja')

/** A fresh copy of `card` with its USD price set: a re-fetch of the same card. */
function repriced(card: ScryfallCard, usd: string): ScryfallCard {
  return { ...card, prices: { ...card.prices, usd } }
}

/** The deck store's by-name maps: which one a tile reads follows the Lowest Price toggle. */
const DECK_NAME_MAPS = [
  'cards',
  'lowestPriceCards',
  'lowestPriceCardsEur',
  'lowestPriceCardsTix',
] as const

describe('useDeckCardData', () => {
  test('a store derived from a load shows its cards', () => {
    // Its own source object: under the server build a derived store writes
    // through to the object it was derived from.
    const [state] = useDeckCardData(() => ({
      cards: { 'Lightning Bolt': LEA },
      printings: { 'Lightning Bolt': [LEA] },
      lowestPriceCards: { 'Lightning Bolt': LEA },
      lowestPriceCardsEur: {},
      lowestPriceCardsTix: {},
      symbolMap: { '{R}': 'r.svg' },
    }))

    expect(state.cards['Lightning Bolt']).toBe(LEA)
    expect(state.lowestPriceCards['Lightning Bolt']).toBe(LEA)
    expect(state.symbolMap['{R}']).toBe('r.svg')
  })

  test('two stores with no load do not share their contents', () => {
    const [first, firstActions] = useDeckCardData(() => undefined)
    const [second] = useDeckCardData(() => undefined)

    firstActions.addCard('Lightning Bolt', LEA, [LEA])

    expect(first.cards['Lightning Bolt']).toBe(LEA)
    expect(second.cards['Lightning Bolt']).toBeUndefined()
    expect(second.printings['Lightning Bolt']).toBeUndefined()
  })

  test('a printing learned later never displaces the representative, in any map', () => {
    const [state, actions] = useDeckCardData(() => undefined)
    actions.addCard('Lightning Bolt', LEA, [LEA, M10])

    actions.addCard('Lightning Bolt', M10, [LEA, M10])

    for (const map of DECK_NAME_MAPS) {
      expect(state[map]['Lightning Bolt']).toBe(LEA)
    }
    // The pinned line resolves its own printing out of the full list instead.
    expect(state.printings['Lightning Bolt']).toEqual([LEA, M10])
  })

  test('a card handed over with no printing list still lands in `printings`', () => {
    const [state, actions] = useDeckCardData(() => undefined)
    // Held onto: the store files the caller's array by reference, so filing the
    // loose card must rebuild the list rather than mutate what the caller (and
    // the site's session cache) still holds.
    const asHandedOver = [LEA]
    actions.addCard('Lightning Bolt', LEA, asHandedOver)

    // The pinned line resolves out of `printings`, and this is the only map a
    // deck keys printings in — so an unlisted card must not fall on the floor.
    actions.addCard('Lightning Bolt', M10)

    expect(state.printings['Lightning Bolt']).toEqual([LEA, M10])
    expect(asHandedOver).toEqual([LEA])
  })

  test('setPrices replaces the representative — the case the seed rule is not', () => {
    const [state, actions] = useDeckCardData(() => undefined)
    actions.addCard('Lightning Bolt', LEA, [LEA, M10])

    actions.setPrices('Lightning Bolt', M10, M10, null, M10, [LEA, M10])

    expect(state.cards['Lightning Bolt']).toBe(M10)
    expect(state.lowestPriceCards['Lightning Bolt']).toBe(M10)
  })

  test('setPrices with a re-fetch of the held card merges it into each slot', () => {
    const [state, actions] = useDeckCardData(() => undefined)
    // A fresh card, not a shared constant: under the server build a merge
    // writes into the held object itself, which would leak between tests.
    const held = printing('lea', '161')
    actions.addCard('Lightning Bolt', held, [held])
    const before = state.cards['Lightning Bolt']
    const beforeLowest = state.lowestPriceCards['Lightning Bolt']

    actions.setPrices('Lightning Bolt', repriced(held, '4.00'), null, null, repriced(held, '9.99'))

    // Merged, not assigned: each slot keeps the object it held, with the new price.
    expect(state.cards['Lightning Bolt']).toBe(before)
    expect(state.lowestPriceCards['Lightning Bolt']).toBe(beforeLowest)
    expect(state.lowestPriceCards['Lightning Bolt']?.prices.usd).toBe('4.00')
    expect(state.lowestPriceCardsEur['Lightning Bolt']).toBeNull()
  })
})

describe('useEntryCardData', () => {
  test('a store derived from a load shows its cards', () => {
    const [state] = useEntryCardData(() => ({
      cards: { 'Lightning Bolt': LEA, 'lea:161': LEA },
      printings: { 'Lightning Bolt': [LEA] },
      symbolMap: {},
    }))

    expect(state.cards['lea:161']).toBe(LEA)
    expect(state.printings['Lightning Bolt']).toEqual([LEA])
  })

  test('two stores with no load do not share their contents', () => {
    const [first, firstActions] = useEntryCardData(() => undefined)
    const [second] = useEntryCardData(() => undefined)

    firstActions.addCard('Lightning Bolt', LEA, [LEA])

    expect(first.cards['lea:161']).toBe(LEA)
    expect(second.cards['lea:161']).toBeUndefined()
    expect(second.cards['Lightning Bolt']).toBeUndefined()
  })

  test('a printing learned later keys itself without displacing the representative', () => {
    const [state, actions] = useEntryCardData(() => undefined)
    actions.addCard('Lightning Bolt', LEA, [LEA])

    actions.addCard('Lightning Bolt', M10, [LEA, M10])

    expect(state.cards['Lightning Bolt']).toBe(LEA)
    // The newly pinned entry still resolves, by its own `set:cn` key.
    expect(state.cards['m10:146']).toBe(M10)
  })

  test('setPrices replaces the representative', () => {
    const [state, actions] = useEntryCardData(() => undefined)
    actions.addCard('Lightning Bolt', LEA, [LEA])

    actions.setPrices('Lightning Bolt', M10, [LEA, M10])

    expect(state.cards['Lightning Bolt']).toBe(M10)
  })

  test('an English printing reclaims a representative a foreign one seeded', () => {
    const [state, actions] = useEntryCardData(() => undefined)
    actions.addCard('Lightning Bolt', STA_JA, [STA_JA])

    actions.addCard('Lightning Bolt', LEA, [LEA, STA_JA])

    expect(state.cards['Lightning Bolt']).toBe(LEA)
    expect(state.cards['sta:42@ja']).toBe(STA_JA)
  })

  test('a re-fetched printing list merges into the slots that hold it', () => {
    const [state, actions] = useEntryCardData(() => undefined)
    // A fresh card, not a shared constant (see the deck store's merge test).
    const held = printing('lea', '161')
    actions.addCard('Lightning Bolt', held, [held])
    const before = state.cards['lea:161']

    actions.setPrices('Lightning Bolt', undefined, [repriced(held, '4.20')])

    expect(state.cards['lea:161']).toBe(before)
    expect(state.cards['lea:161']?.prices.usd).toBe('4.20')
  })
})
