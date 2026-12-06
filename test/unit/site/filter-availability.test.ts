import { describe, expect, test } from 'bun:test'
import {
  createDefaultCardFilters,
  offeredLabels,
  withoutUnavailableFilters,
  type CardFilters,
  type FilterAvailability,
} from '../../../src/site/card-filters'
import { labelFiltersFor } from '../../../src/card/card-labels'

/** Everything applies: sell mode on, prices shown, every collection chip, a deck's own key, extras. */
const ALL: FilterAvailability = {
  sell: true,
  prices: true,
  labels: labelFiltersFor('collection'),
  ownShareKey: 'deck:alpha',
  extras: true,
}

/** Nothing applies: sell mode off, no prices, no chips, no extras; the page has a share key. */
const NONE: FilterAvailability = {
  sell: false,
  prices: false,
  labels: [],
  ownShareKey: 'deck:alpha',
  extras: false,
}

const filtersWith = (patch: Partial<CardFilters>): CardFilters => ({
  ...createDefaultCardFilters(),
  ...patch,
})

describe('offeredLabels (per-page narrowing of a URL selection)', () => {
  const DECK_CHIPS = labelFiltersFor('deck')

  test('keeps a selection the page offers', () => {
    expect(offeredLabels(['proxy'], DECK_CHIPS)).toEqual(['proxy'])
    expect(offeredLabels(['sale', 'trade'], labelFiltersFor('collection'))).toEqual([
      'sale',
      'trade',
    ])
  })

  test('is empty for a selection none of whose values this page offers', () => {
    // A collection link pasted onto a deck: filtering on `sale` there would
    // empty the list behind a chip the deck's toolbar cannot show or clear.
    expect(offeredLabels(['sale'], DECK_CHIPS)).toEqual([])
    expect(offeredLabels(['keep'], DECK_CHIPS)).toEqual([])
  })

  test('narrows a mixed selection to the offered half', () => {
    expect(offeredLabels(['sale', 'proxy'], DECK_CHIPS)).toEqual(['proxy'])
  })

  test('a page with no labels at all keeps no selection', () => {
    expect(offeredLabels(['none'], labelFiltersFor('wanted'))).toEqual([])
    expect(offeredLabels(['proxy'], [])).toEqual([])
  })
})

describe('withoutUnavailableFilters', () => {
  test('answers the filters themselves when nothing is stranded', () => {
    const filters = filtersWith({
      onBuylist: ['on'],
      buylistPrice: 5,
      price: 2,
      hideUnpriced: true,
      labels: ['sale'],
      sharedWith: ['deck:beta'],
      hideExtras: true,
    })
    expect(withoutUnavailableFilters(filters, ALL)).toBe(filters)
  })

  test('answers the default filters themselves where nothing applies: nothing is stranded', () => {
    const filters = createDefaultCardFilters()
    expect(withoutUnavailableFilters(filters, NONE)).toBe(filters)
  })

  // One active field per row: each rule fires on its field alone.
  test.each<[string, Partial<CardFilters>, Partial<CardFilters>]>([
    ['onBuylist alone', { onBuylist: ['on'] }, { onBuylist: [] }],
    ['buylistPrice alone', { buylistPrice: 5 }, { buylistPrice: null }],
    ['price alone', { price: 2 }, { price: null }],
    ['hideUnpriced alone', { hideUnpriced: true }, { hideUnpriced: false }],
    ['an unoffered label alone', { labels: ['sale'] }, { labels: [] }],
    ['the own key in sharedWith alone', { sharedWith: ['deck:alpha'] }, { sharedWith: [] }],
    [
      'the own key in notSharedWith alone',
      { notSharedWith: ['deck:alpha'] },
      { notSharedWith: [] },
    ],
    ['hideExtras alone', { hideExtras: true }, { hideExtras: false }],
  ])('%s is ignored', (_label, stranded, inForce) => {
    const filters = filtersWith(stranded)
    const result = withoutUnavailableFilters(filters, NONE)
    expect(result).not.toBe(filters)
    expect(result).toEqual(filtersWith(inForce))
  })

  test('the own key only in notSharedWith: the untouched selection keeps its array', () => {
    const filters = filtersWith({
      sharedWith: ['deck:beta'],
      notSharedWith: ['deck:alpha', 'wanted:someday'],
    })
    const inForce = withoutUnavailableFilters(filters, ALL)
    expect(inForce).toEqual({ ...filters, notSharedWith: ['wanted:someday'] })
    expect(inForce.sharedWith).toBe(filters.sharedWith)
  })

  test('outside sell mode the buylist filters are ignored, the operator left', () => {
    const filters = filtersWith({ onBuylist: ['on'], buylistPrice: 5, buylistPriceOp: '<' })
    const inForce = withoutUnavailableFilters(filters, { ...ALL, sell: false })
    expect(inForce.onBuylist).toEqual([])
    expect(inForce.buylistPrice).toBeNull()
    expect(inForce.buylistPriceOp).toBe('<')
  })

  test('with no price store the price filter and hide-unpriced are ignored', () => {
    const filters = filtersWith({ price: 2, priceOp: '>', hideUnpriced: true })
    const inForce = withoutUnavailableFilters(filters, { ...ALL, prices: false })
    expect(inForce.price).toBeNull()
    expect(inForce.hideUnpriced).toBe(false)
    expect(inForce.priceOp).toBe('>')
  })

  test('labels the page has no chip for are dropped, the offered half kept', () => {
    const deck = { ...ALL, labels: labelFiltersFor('deck') }
    expect(
      withoutUnavailableFilters(filtersWith({ labels: ['sale', 'proxy'] }), deck).labels,
    ).toEqual(['proxy'])
    expect(withoutUnavailableFilters(filtersWith({ labels: ['sale'] }), deck).labels).toEqual([])
  })

  test("a share chip naming the page's own list is dropped from both selections", () => {
    const filters = filtersWith({
      sharedWith: ['deck:alpha', 'deck:beta'],
      notSharedWith: ['deck:alpha', 'wanted:someday'],
    })
    const inForce = withoutUnavailableFilters(filters, ALL)
    expect(inForce.sharedWith).toEqual(['deck:beta'])
    expect(inForce.notSharedWith).toEqual(['wanted:someday'])
  })

  test('hide-extras is ignored on a page with no extras', () => {
    const filters = filtersWith({ hideExtras: true, name: 'bolt' })
    expect(withoutUnavailableFilters(filters, { ...ALL, extras: false })).toEqual({
      ...filters,
      hideExtras: false,
    })
  })

  test('a multi-list surface has no own list: every share chip stays', () => {
    const filters = filtersWith({ sharedWith: ['deck:alpha'] })
    expect(withoutUnavailableFilters(filters, { ...ALL, ownShareKey: undefined })).toBe(filters)
  })

  test('the fields no rule names are kept as they are', () => {
    const filters = filtersWith({ name: 'bolt', colors: ['R'], onBuylist: ['on'] })
    const inForce = withoutUnavailableFilters(filters, { ...ALL, sell: false })
    expect(inForce).toEqual({ ...filters, onBuylist: [], buylistPrice: null })
    expect(inForce.colors).toBe(filters.colors)
  })

  test('the input is left untouched', () => {
    const filters = filtersWith({
      onBuylist: ['on'],
      price: 2,
      labels: ['sale'],
      sharedWith: ['deck:alpha'],
    })
    const before = structuredClone(filters)
    withoutUnavailableFilters(filters, NONE)
    expect(filters).toEqual(before)
  })
})
