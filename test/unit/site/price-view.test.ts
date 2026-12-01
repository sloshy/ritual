import { describe, expect, test } from 'bun:test'
import {
  offeredPick,
  offeredPriceSources,
  offersUsdSourceChoiceFor,
  pricesEnabledFor,
  resolveActiveStore,
  resolveUsdSource,
  samePriceViewConfig,
  sitePrice,
  sitePriceForEntry,
  sitePriceForFinish,
  usdSourceChoices,
  type PriceViewConfig,
} from '../../../src/list-view/price-view'
import type { PriceSource } from '../../../src/pricing/price-source'
import { cardKingdomRetailReads, makePriceReads, makeScryfallCard } from '../../test-utils'

const card = makeScryfallCard({
  set: 'tst',
  collector_number: '7',
  finishes: ['nonfoil', 'foil'],
  prices: { usd: '2.00', usd_foil: '5.00', eur: '1.50' },
})

/** A deployment's config, its default the first store unless named. */
function config(
  stores: PriceSource[],
  defaultSource: PriceSource = stores[0] ?? 'tcgplayer',
): PriceViewConfig {
  return { stores, defaultSource }
}

describe('offered stores', () => {
  test('an empty store list offers nothing to price in', () => {
    const empty = config([], 'tcgplayer')
    expect(offeredPriceSources(empty)).toEqual([])
    expect(usdSourceChoices(empty)).toEqual([])
  })

  test('offers every store in picker order, the USD stores together', () => {
    expect(offeredPriceSources(config(['cardmarket', 'tcgplayer', 'cardkingdom']))).toEqual([
      'tcgplayer',
      'cardkingdom',
      'cardmarket',
    ])
  })

  test('a dialog offers the enabled USD stores, in canonical order', () => {
    expect(usdSourceChoices(config(['cardkingdom', 'cardmarket', 'tcgplayer']))).toEqual([
      'tcgplayer',
      'cardkingdom',
    ])
    expect(usdSourceChoices(config(['tcgplayer']))).toEqual(['tcgplayer'])
  })

  test('prices are enabled by any store, and disabled by an empty list', () => {
    expect(pricesEnabledFor(config([], 'tcgplayer'))).toBe(false)
    expect(pricesEnabledFor(config(['cardmarket']))).toBe(true)
  })

  test('a dialog offers a USD-store choice only in USD with two USD stores enabled', () => {
    const twoUsd = config(['tcgplayer', 'cardkingdom'])
    expect(offersUsdSourceChoiceFor(twoUsd, 'usd')).toBe(true)
    expect(offersUsdSourceChoiceFor(twoUsd, 'eur')).toBe(false)
    expect(offersUsdSourceChoiceFor(config(['tcgplayer', 'cardmarket']), 'usd')).toBe(false)
  })
})

describe('samePriceViewConfig', () => {
  test('equal content in fresh arrays is equal', () => {
    expect(
      samePriceViewConfig(
        config(['tcgplayer', 'cardmarket'], 'cardmarket'),
        config(['tcgplayer', 'cardmarket'], 'cardmarket'),
      ),
    ).toBe(true)
  })

  test('a reordered list, or another default, is not', () => {
    expect(
      samePriceViewConfig(config(['tcgplayer', 'cardmarket']), config(['cardmarket', 'tcgplayer'])),
    ).toBe(false)
    expect(
      samePriceViewConfig(
        config(['tcgplayer', 'cardmarket'], 'tcgplayer'),
        config(['tcgplayer', 'cardmarket'], 'cardmarket'),
      ),
    ).toBe(false)
  })
})

describe('offeredPick', () => {
  const offered: PriceSource[] = ['tcgplayer', 'cardmarket']

  test('is the pick while it is offered, and null with no pick', () => {
    expect(offeredPick(offered, 'cardmarket')).toBe('cardmarket')
    expect(offeredPick(offered, null)).toBeNull()
  })

  test('a pick no longer offered settles on an offered store of its currency', () => {
    expect(offeredPick(offered, 'cardkingdom')).toBe('tcgplayer')
  })

  test('a pick with no offered sibling is no pick at all', () => {
    expect(offeredPick(offered, 'cardhoarder')).toBeNull()
  })
})

describe('the store in view', () => {
  test('opens on the configured default', () => {
    expect(
      resolveActiveStore(
        config(['tcgplayer', 'cardkingdom', 'cardmarket'], 'cardmarket'),
        null,
        false,
      ),
    ).toBe('cardmarket')
  })

  test('with no store offered, is the configured default', () => {
    expect(resolveActiveStore(config([], 'cardmarket'), null, false)).toBe('cardmarket')
  })

  test('a default the deployment does not offer opens on the first offered store', () => {
    expect(resolveActiveStore(config(['cardmarket'], 'tcgplayer'), null, false)).toBe('cardmarket')
  })

  test('a pick wins over the configured default', () => {
    expect(
      resolveActiveStore(config(['tcgplayer', 'cardmarket'], 'tcgplayer'), 'cardmarket', false),
    ).toBe('cardmarket')
  })

  test('a pick the store list took away settles on a store of the same currency', () => {
    const twoCurrencies = config(['tcgplayer', 'cardmarket'], 'cardmarket')
    expect(resolveActiveStore(twoCurrencies, 'cardkingdom', false)).toBe('tcgplayer')
    // …and on the default when nothing shares its currency.
    expect(resolveActiveStore(twoCurrencies, 'cardhoarder', false)).toBe('cardmarket')
  })

  test('a Card Kingdom-only deployment reads Card Kingdom without any pick', () => {
    const onlyCardKingdom = config(['cardkingdom'])
    const store = resolveActiveStore(onlyCardKingdom, null, false)
    expect(store).toBe('cardkingdom')
    expect(resolveUsdSource(onlyCardKingdom, store)).toBe('cardkingdom')
  })
})

describe("sell mode's courtesy Card Kingdom default", () => {
  const usd = config(['tcgplayer', 'cardkingdom'])

  test('switches a USD default to Card Kingdom, and leaving restores it', () => {
    expect(resolveActiveStore(usd, null, true)).toBe('cardkingdom')
    expect(resolveActiveStore(usd, null, false)).toBe('tcgplayer')
  })

  test('makes Card Kingdom the USD store a dollar comparison reads', () => {
    expect(resolveUsdSource(usd, resolveActiveStore(usd, null, true))).toBe('cardkingdom')
  })

  test('never overrides a pick', () => {
    expect(resolveActiveStore(usd, 'tcgplayer', true)).toBe('tcgplayer')
  })

  test('a pick this deployment cannot honour is no pick: the courtesy still applies', () => {
    // A link built for another deployment names a store with no offered sibling.
    expect(offeredPick(offeredPriceSources(usd), 'cardmarket')).toBeNull()
    expect(resolveActiveStore(usd, 'cardmarket', true)).toBe('cardkingdom')
  })

  test('leaves a non-USD view alone', () => {
    expect(
      resolveActiveStore(
        config(['tcgplayer', 'cardkingdom', 'cardmarket'], 'cardmarket'),
        null,
        true,
      ),
    ).toBe('cardmarket')
  })

  test('does nothing when Card Kingdom is not offered', () => {
    expect(resolveActiveStore(config(['tcgplayer']), null, true)).toBe('tcgplayer')
  })
})

describe('resolveUsdSource', () => {
  test('is the store in view when it is a USD one', () => {
    expect(resolveUsdSource(config(['tcgplayer', 'cardkingdom']), 'cardkingdom')).toBe(
      'cardkingdom',
    )
  })

  test('with EUR in view, is the USD store a dollar comparison reads', () => {
    // The configured default when it is an offered USD store…
    expect(
      resolveUsdSource(
        config(['tcgplayer', 'cardkingdom', 'cardmarket'], 'cardkingdom'),
        'cardmarket',
      ),
    ).toBe('cardkingdom')
    // …else the first offered USD store…
    expect(
      resolveUsdSource(
        config(['cardkingdom', 'tcgplayer', 'cardmarket'], 'cardmarket'),
        'cardmarket',
      ),
    ).toBe('tcgplayer')
    // …else TCGplayer.
    expect(resolveUsdSource(config(['cardmarket']), 'cardmarket')).toBe('tcgplayer')
  })

  test('a configured USD default the deployment does not enable is passed over', () => {
    expect(resolveUsdSource(config(['tcgplayer', 'cardmarket'], 'cardkingdom'), 'cardmarket')).toBe(
      'tcgplayer',
    )
  })
})

describe('sitePriceForFinish', () => {
  test('reads Scryfall under the default source, in every currency', () => {
    const reads = makePriceReads()
    expect(sitePriceForFinish(reads, card, 'foil', 'usd')).toBe(5)
    expect(sitePriceForFinish(reads, card, 'nonfoil', 'eur')).toBe(1.5)
    expect(sitePrice(reads, card, 'usd')).toBe(2)
  })

  test('reads CK retail from the quotes under the cardkingdom source — no fallback', () => {
    const reads = cardKingdomRetailReads({ 'tst:7:nonfoil': 3.75 })
    expect(sitePriceForFinish(reads, card, 'nonfoil', 'usd')).toBe(3.75)
    // The no-finish read resolves the printing's default finish (nonfoil here)
    // — the same key the bake requested for the entry.
    expect(sitePrice(reads, card, 'usd')).toBe(3.75)
    // The foil has no CK product: honestly unpriced, never the Scryfall $5.
    expect(sitePriceForFinish(reads, card, 'foil', 'usd')).toBe(0)
    // EUR is untouched by the USD source choice.
    expect(sitePriceForFinish(reads, card, 'nonfoil', 'eur')).toBe(1.5)
  })

  test('never prices a non-English printing at its English twin’s quote', () => {
    const reads = cardKingdomRetailReads({ 'tst:7:nonfoil': 3.75 })
    expect(sitePriceForFinish(reads, { ...card, lang: 'ja' }, 'nonfoil', 'usd')).toBe(0)
  })
})

describe('sitePriceForEntry', () => {
  const foilOnly = makeScryfallCard({
    set: 'tst',
    collector_number: '8',
    finishes: ['foil'],
    prices: { usd: null, usd_foil: '12.00' },
  })

  test.each([
    ['a [foil] token reads the foil price', card, { finish: 'foil' } as const, 5],
    ['a bare entry reads the default finish', card, {}, 2],
    ['a foil-only printing with no token reads its only finish', foilOnly, {}, 12],
  ])('%s under a Scryfall store', (_label, printing, entry, expected) => {
    expect(sitePriceForEntry(makePriceReads(), printing, entry, 'usd')).toBe(expected)
  })

  test('under Card Kingdom it reads the entry finish’s quote, and nothing for a non-English copy', () => {
    const reads = cardKingdomRetailReads({ 'tst:7:foil': 9 })
    expect(sitePriceForEntry(reads, card, { finish: 'foil' }, 'usd')).toBe(9)
    // The `[ja]` line resolves to the English object, but the buyer quotes
    // English copies only.
    expect(sitePriceForEntry(reads, card, { finish: 'foil', language: 'ja' }, 'usd')).toBe(0)
  })
})
