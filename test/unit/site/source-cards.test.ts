import { describe, expect, test } from 'bun:test'
import {
  sourceCard,
  sourceCards,
  usingCardKingdomPrintings,
  type SourceCardMaps,
} from '../../../src/list-view/source-cards'
import { resolveWantedCardEntry } from '../../../src/list-view/resolve-card'
import type { WantedListCardEntry } from '../../../src/list/site-data'
import { makeScryfallCard, noOverlay } from '../../test-utils'

const tcgBolt = makeScryfallCard({
  id: 'bolt-tcg',
  name: 'Lightning Bolt',
  set: 'lea',
  collector_number: '161',
})
const ckBolt = makeScryfallCard({
  id: 'bolt-ck',
  name: 'Lightning Bolt',
  set: 'm10',
  collector_number: '146',
})

/** A list's maps with a Card Kingdom pick for Lightning Bolt, under the given view. */
function maps(view: Pick<SourceCardMaps, 'currency' | 'usdSource'>): SourceCardMaps {
  return {
    cards: { 'Lightning Bolt': tcgBolt, 'lea:161': tcgBolt },
    cardKingdom: { 'Lightning Bolt': ckBolt },
    ...view,
  }
}

describe('Card Kingdom printing picks', () => {
  test('apply only in USD with Card Kingdom as the USD store', () => {
    const inForce = maps({ currency: 'usd', usdSource: 'cardkingdom' })
    expect(usingCardKingdomPrintings(inForce.cardKingdom, 'usd', 'cardkingdom')).toBe(true)
    expect(sourceCard(inForce, 'Lightning Bolt')).toBe(ckBolt)

    // Another USD store, or another currency, reads the Scryfall pick.
    expect(sourceCard(maps({ currency: 'usd', usdSource: 'tcgplayer' }), 'Lightning Bolt')).toBe(
      tcgBolt,
    )
    expect(sourceCard(maps({ currency: 'eur', usdSource: 'cardkingdom' }), 'Lightning Bolt')).toBe(
      tcgBolt,
    )
  })

  test('a list without picks is never on them', () => {
    expect(usingCardKingdomPrintings(undefined, 'usd', 'cardkingdom')).toBe(false)
  })

  test('a key Card Kingdom has no pick for falls back to the Scryfall map', () => {
    expect(sourceCard(maps({ currency: 'usd', usdSource: 'cardkingdom' }), 'lea:161')).toBe(tcgBolt)
  })
})

describe('sourceCards', () => {
  test('returns the Scryfall map by identity while the picks are not in force', () => {
    const otherStore = maps({ currency: 'usd', usdSource: 'tcgplayer' })
    expect(sourceCards(otherStore)).toBe(otherStore.cards)
    const otherCurrency = maps({ currency: 'eur', usdSource: 'cardkingdom' })
    expect(sourceCards(otherCurrency)).toBe(otherCurrency.cards)
  })

  test('merges the picks over the Scryfall map while they are', () => {
    const merged = sourceCards(maps({ currency: 'usd', usdSource: 'cardkingdom' }))
    expect(merged['Lightning Bolt']).toBe(ckBolt)
    expect(merged['lea:161']).toBe(tcgBolt)
  })
})

describe('resolveWantedCardEntry', () => {
  const entry = (overrides: Partial<WantedListCardEntry>): WantedListCardEntry => ({
    name: 'Lightning Bolt',
    price: 0,
    fileOrder: 0,
    section: 'Main',
    state: 'name-only',
    ...overrides,
  })
  const inForce = maps({ currency: 'usd', usdSource: 'cardkingdom' })

  test('a name-only line takes the Card Kingdom pick', () => {
    expect(resolveWantedCardEntry(noOverlay, entry({}), inForce)).toBe(ckBolt)
  })

  test('a name-only line reads the Scryfall pick while the picks are not in force', () => {
    const otherStore = maps({ currency: 'usd', usdSource: 'tcgplayer' })
    expect(resolveWantedCardEntry(noOverlay, entry({}), otherStore)).toBe(tcgBolt)
  })

  test('a name-only line Card Kingdom has no pick for falls back to the Scryfall card', () => {
    const counterspell = makeScryfallCard({
      id: 'counterspell',
      name: 'Counterspell',
      set: 'lea',
      collector_number: '54',
    })
    const withCounterspell = { ...inForce, cards: { ...inForce.cards, Counterspell: counterspell } }
    expect(
      resolveWantedCardEntry(noOverlay, entry({ name: 'Counterspell' }), withCounterspell),
    ).toBe(counterspell)
  })

  test('a pinned line displays the printing it names, whatever store prices it', () => {
    const pinned = entry({ set: 'lea', collectorNumber: '161', state: 'printing' })
    expect(resolveWantedCardEntry(noOverlay, pinned, inForce)).toBe(tcgBolt)
  })
})
