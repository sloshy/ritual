import { describe, it, expect, beforeEach } from 'bun:test'
import type { ScryfallCard } from '../../src/scryfall/types'
import { createSessionCache, type SessionCache } from '../../src/list-view/session-cache'

/** Build a minimal ScryfallCard; only id/name/prices.usd matter for these tests. */
function card(id: string, name: string, usd: string | null): ScryfallCard {
  return {
    id,
    name,
    prices: { usd, usd_foil: null, usd_etched: null, eur: null, eur_foil: null, tix: null },
  } as unknown as ScryfallCard
}

describe('createSessionCache', () => {
  let cache: SessionCache
  beforeEach(() => {
    cache = createSessionCache()
  })

  it('seeds baked cards as un-dated and returns them by id', () => {
    cache.seedCards({ 'tst:1': card('id-a', 'Aardvark', '1.00') })
    expect(cache.cardById('id-a')?.name).toBe('Aardvark')
    expect(cache.updatedAt('id-a')).toBeNull() // baked: present but no session timestamp
    expect(cache.updatedAt('id-missing')).toBeUndefined()
  })

  it('does not overwrite a session-fetched card when re-seeded', () => {
    cache.putFetchedCards([card('id-a', 'Aardvark', '5.00')], 1234)
    cache.seedCards({ 'tst:1': card('id-a', 'Aardvark', '1.00') })
    expect(cache.cardById('id-a')?.prices.usd).toBe('5.00')
    expect(cache.updatedAt('id-a')).toBe(1234)
  })

  it('overlay prefers the fresher session entry, passing null through', () => {
    const baked = card('id-a', 'Aardvark', '1.00')
    expect(cache.overlay(baked)).toBe(baked) // nothing fresher yet
    cache.putFetchedCards([card('id-a', 'Aardvark', '9.00')], 999)
    expect(cache.overlay(baked)?.prices.usd).toBe('9.00')
    expect(cache.overlay(null)).toBeNull()
  })

  it('overlay leaves a card alone while the cache holds only a seeded copy of it', () => {
    cache.seedCards({ 'tst:1': card('id-a', 'Aardvark', '1.00') })
    const refetched = card('id-a', 'Aardvark', '9.00')
    expect(cache.overlay(refetched)).toBe(refetched)
    cache.putFetchedCards([card('id-a', 'Aardvark', '5.00')], 7)
    expect(cache.overlay(refetched)?.prices.usd).toBe('5.00')
  })

  it('seeds and overrides printings by name', () => {
    cache.seedPrintings({ Aardvark: [card('id-a', 'Aardvark', '1.00')] })
    expect(cache.printingsByName('Aardvark')).toHaveLength(1)
    cache.putFetchedPrintings(
      'Aardvark',
      [card('id-a', 'Aardvark', '1.00'), card('id-b', 'Aardvark', '2.00')],
      42,
    )
    expect(cache.printingsByName('Aardvark')).toHaveLength(2)
    expect(cache.updatedAt('id-b')).toBe(42)
  })

  it('keeps each cache to itself', () => {
    cache.seedCards({ 'tst:1': card('id-a', 'Aardvark', '1.00') })
    expect(createSessionCache().cardById('id-a')).toBeUndefined()
  })

  it('bumps the version only when fetched data lands', () => {
    const before = cache.version()
    cache.seedCards({ 'tst:1': card('id-a', 'Aardvark', '1.00') })
    cache.seedPrintings({ Aardvark: [card('id-a', 'Aardvark', '1.00')] })
    expect(cache.version()).toBe(before) // seeding does not bump
    cache.putFetchedCards([card('id-a', 'Aardvark', '2.00')], 7)
    expect(cache.version()).toBe(before + 1)
    cache.putFetchedCards([], 8)
    expect(cache.version()).toBe(before + 1) // nothing fetched, nothing to re-derive
    cache.putFetchedPrintings('Aardvark', [card('id-b', 'Aardvark', '3.00')], 9)
    expect(cache.version()).toBe(before + 2)
  })

  it('overlaid() and updatedAtOf() hand back the plain readers', () => {
    expect(cache.overlaid()).toBe(cache.overlay)
    expect(cache.updatedAtOf()).toBe(cache.updatedAt)
  })
})
