import { describe, expect, test } from 'bun:test'
import { makeBuylistOffer as offer, withQuotes } from '../test-utils'
import {
  allocateSellQuantities,
  isEmptySellSummary,
  sellShortfallNote,
  selectionToCartCsv,
  summarizeSellValue,
  type SellableCard,
} from '../../src/site/sell-value'

const card = (collectorNumber: string, quantity: number): SellableCard => ({
  quantity,
  set: 'dsk',
  collectorNumber,
  finish: 'nonfoil',
  scryfallCard: null,
})

describe('allocateSellQuantities', () => {
  const reads = withQuotes({ 'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 2, qtyBuying: 3 }) })

  test('caps a tile at the buyer’s remaining quantity and prices only those copies', () => {
    expect(allocateSellQuantities(reads, [card('1', 5)])[0]).toMatchObject({
      sellableQuantity: 3,
      value: 6,
    })
  })

  test('never quotes a proxy, however good the buyer’s offer for the printing is', () => {
    expect(
      allocateSellQuantities(reads, [{ ...card('1', 2), labels: ['proxy'] }])[0],
    ).toMatchObject({
      quote: undefined,
      sellableQuantity: 0,
      value: 0,
    })
    // The cart never carries a row for it either.
    expect(selectionToCartCsv(reads, [{ ...card('1', 2), labels: ['proxy'] }]).cardCount).toBe(0)
  })

  test('never quotes a copy wearing custom art — it is not that printing', () => {
    const custom = { ...card('1', 2), customArt: 'art/sol-ring.jpg' }
    expect(allocateSellQuantities(reads, [custom])[0]).toMatchObject({
      quote: undefined,
      sellableQuantity: 0,
      value: 0,
    })
    expect(selectionToCartCsv(reads, [custom]).cardCount).toBe(0)
  })

  test('shares one budget across tiles resolving to the same product', () => {
    const allocations = allocateSellQuantities(reads, [card('1', 2), card('1', 2)])

    expect(allocations.map((a) => a.sellableQuantity)).toEqual([2, 1])
  })

  test('allocates nothing for a paused offer, but still reports the quote', () => {
    const paused = withQuotes({
      'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 5, qtyBuying: 0 }),
    })

    expect(allocateSellQuantities(paused, [card('1', 2)])[0]).toMatchObject({
      sellableQuantity: 0,
      value: 0,
      quote: { buying: false },
    })
  })
})

describe('summarizeSellValue', () => {
  test('separates copies with no offer from copies over the buyer’s limit', () => {
    const reads = withQuotes({
      'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 2, qtyBuying: 1 }),
      'dsk:2:nonfoil': offer({ productId: 11, priceBuy: 4, qtyBuying: 0 }),
    })

    const summary = summarizeSellValue(reads, [card('1', 3), card('2', 2), card('9', 1)])

    expect(summary).toEqual({
      value: 2,
      sellableCount: 1,
      // 2 paused copies + 1 unquoted copy.
      notOnBuylistCount: 3,
      overLimitCount: 2,
      nonEnglishCount: 0,
    })
  })

  test('is all zeros with no quotes loaded, so sell mode off costs nothing', () => {
    expect(summarizeSellValue(withQuotes({}), [card('1', 4)])).toEqual({
      value: 0,
      sellableCount: 0,
      notOnBuylistCount: 4,
      overLimitCount: 0,
      nonEnglishCount: 0,
    })
  })

  test('counts non-English copies separately — they are never quotable', () => {
    const reads = withQuotes({
      'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 2, qtyBuying: 4 }),
    })

    // Same printing, but the entry carries a [ja] token: the English quote for
    // dsk:1 must not price it.
    const jaCard = { ...card('1', 2), language: 'ja' as const }
    expect(summarizeSellValue(reads, [jaCard])).toEqual({
      value: 0,
      sellableCount: 0,
      notOnBuylistCount: 0,
      overLimitCount: 0,
      nonEnglishCount: 2,
    })
  })
})

describe('isEmptySellSummary', () => {
  test('is true only when no copies at all went into the summary', () => {
    // The header stats read their visibility off this, so a summary whose copies
    // are all *unsellable* must still count as non-empty: "$0.00 (3 cards not on
    // buylist)" is the answer for a page the buyer wants nothing from.
    const reads = withQuotes({})
    expect(isEmptySellSummary(summarizeSellValue(reads, []))).toBe(true)
    expect(isEmptySellSummary(summarizeSellValue(reads, [card('1', 3)]))).toBe(false)
  })
})

describe('sellShortfallNote', () => {
  test('is null when the buyer takes everything', () => {
    expect(
      sellShortfallNote({
        value: 10,
        sellableCount: 4,
        notOnBuylistCount: 0,
        overLimitCount: 0,
        nonEnglishCount: 0,
      }),
    ).toBeNull()
  })

  test('names both shortfall kinds, singularizing a lone card', () => {
    expect(
      sellShortfallNote({
        value: 0,
        sellableCount: 0,
        notOnBuylistCount: 1,
        overLimitCount: 2,
        nonEnglishCount: 0,
      }),
    ).toBe("(1 card not on buylist, 2 over the buyer's limit)")
  })

  test('names non-English copies with their own not-quotable wording', () => {
    expect(
      sellShortfallNote({
        value: 0,
        sellableCount: 0,
        notOnBuylistCount: 0,
        overLimitCount: 0,
        nonEnglishCount: 1,
      }),
    ).toBe('(1 non-English card — not quotable)')
  })
})

describe('selectionToCartCsv', () => {
  test('uses the buyer’s own listing title and the capped quantities', () => {
    const reads = withQuotes({
      'dsk:1:nonfoil': offer({
        productId: 10,
        priceBuy: 2,
        qtyBuying: 2,
        name: 'Overlord of the Balemurk',
        edition: 'Duskmourn: House of Horror',
        // CK's listed title for a variant printing carries their variant note.
        variation: '298 - Borderless',
      }),
    })

    const cart = selectionToCartCsv(reads, [card('1', 5)])

    expect(cart.csv).toBe(
      'Overlord of the Balemurk (298 - Borderless),Duskmourn: House of Horror,false,2\n',
    )
  })

  test('omits cards the buyer has no active offer for', () => {
    const reads = withQuotes({
      'dsk:1:nonfoil': offer({ productId: 10, priceBuy: 5, qtyBuying: 0 }),
    })

    expect(selectionToCartCsv(reads, [card('1', 2)]).cardCount).toBe(0)
  })
})
