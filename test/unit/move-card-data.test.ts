import { describe, test, expect } from 'bun:test'
import {
  EMPTY_CARD_DATA,
  collectionEntriesOf,
  indexPrintingsByName,
  mergeCardData,
  wantedEntriesOf,
} from '../../src/admin/site/move-card-data'
import type { MoveCardData } from '../../src/admin/site/api'
import { makeScryfallCard } from '../fixtures/cards'

const OLD_BOLT = makeScryfallCard({
  id: 'bolt-lea',
  name: 'Lightning Bolt',
  set: 'lea',
  collector_number: '161',
  released_at: '1993-08-05',
})
const NEW_BOLT = makeScryfallCard({
  id: 'bolt-2xm',
  name: 'Lightning Bolt',
  set: '2xm',
  collector_number: '129',
  released_at: '2020-08-07',
})
/** Released the same day as {@link NEW_BOLT}. */
const NEW_BOLT_TWIN = makeScryfallCard({
  id: 'bolt-2x2',
  name: 'Lightning Bolt',
  set: '2x2',
  collector_number: '117',
  released_at: '2020-08-07',
})
const JA_BOLT = makeScryfallCard({
  id: 'bolt-2xm-ja',
  name: 'Lightning Bolt',
  set: '2xm',
  collector_number: '129',
  lang: 'ja',
  released_at: '2020-08-07',
})
const GROWTH = makeScryfallCard({
  id: 'growth-tst',
  name: 'Giant Growth',
  set: 'tst',
  collector_number: '7',
})

describe('indexPrintingsByName', () => {
  test('keys every printing by set:cn and the newest, wherever it is, under the name', () => {
    const data = indexPrintingsByName([{ name: 'Lightning Bolt', printings: [NEW_BOLT, OLD_BOLT] }])

    expect(data.cards).toEqual({
      'lea:161': OLD_BOLT,
      '2xm:129': NEW_BOLT,
      'Lightning Bolt': NEW_BOLT,
    })
    expect(data.printings).toEqual({ 'Lightning Bolt': [NEW_BOLT, OLD_BOLT] })
    expect(data.symbolMap).toEqual({})
  })

  test('of two printings released the same day, the first represents the name', () => {
    const first = indexPrintingsByName([
      { name: 'Lightning Bolt', printings: [OLD_BOLT, NEW_BOLT_TWIN, NEW_BOLT] },
    ])
    expect(first.cards['Lightning Bolt']).toBe(NEW_BOLT_TWIN)

    const swapped = indexPrintingsByName([
      { name: 'Lightning Bolt', printings: [NEW_BOLT, NEW_BOLT_TWIN] },
    ])
    expect(swapped.cards['Lightning Bolt']).toBe(NEW_BOLT)
  })

  test('puts a foreign-language object under set:cn@lang and keeps English on the plain key', () => {
    const data = indexPrintingsByName([{ name: 'Lightning Bolt', printings: [JA_BOLT, NEW_BOLT] }])

    expect(data.cards['2xm:129@ja']).toBe(JA_BOLT)
    expect(data.cards['2xm:129']).toBe(NEW_BOLT)
  })

  test('keeps each name with its own printings and leaves out a name with none', () => {
    const data = indexPrintingsByName([
      { name: 'Giant Growth', printings: [GROWTH] },
      { name: 'Unknown Card', printings: [] },
    ])

    expect(data.cards['Giant Growth']).toBe(GROWTH)
    expect(data.cards['tst:7']).toBe(GROWTH)
    expect(Object.keys(data.printings)).toEqual(['Giant Growth'])
    expect('Unknown Card' in data.cards).toBe(false)
  })

  test('copies the printings it is given rather than keeping the caller’s array', () => {
    const found = [OLD_BOLT]
    const data = indexPrintingsByName([{ name: 'Lightning Bolt', printings: found }])
    found.push(NEW_BOLT)

    expect(data.printings['Lightning Bolt']).toEqual([OLD_BOLT])
  })
})

describe('mergeCardData', () => {
  const primary: MoveCardData = {
    cards: { 'Lightning Bolt': OLD_BOLT },
    printings: { 'Lightning Bolt': [OLD_BOLT] },
    symbolMap: { '{R}': 'red.svg' },
  }
  const fallback: MoveCardData = {
    cards: { 'Lightning Bolt': NEW_BOLT, 'Giant Growth': GROWTH },
    printings: { 'Lightning Bolt': [NEW_BOLT], 'Giant Growth': [GROWTH] },
    symbolMap: { '{R}': 'other.svg', '{G}': 'green.svg' },
  }

  test('the primary data wins a key both carry, in every map', () => {
    expect(mergeCardData(primary, fallback)).toEqual({
      cards: { 'Lightning Bolt': OLD_BOLT, 'Giant Growth': GROWTH },
      printings: { 'Lightning Bolt': [OLD_BOLT], 'Giant Growth': [GROWTH] },
      symbolMap: { '{R}': 'red.svg', '{G}': 'green.svg' },
    })
  })

  test('changes neither input', () => {
    const primaryBefore = structuredClone(primary)
    const fallbackBefore = structuredClone(fallback)
    mergeCardData(primary, fallback)

    expect(primary).toEqual(primaryBefore)
    expect(fallback).toEqual(fallbackBefore)
  })

  test('merging with the empty data gives the other side', () => {
    expect(mergeCardData(primary, EMPTY_CARD_DATA)).toEqual(primary)
    expect(mergeCardData(EMPTY_CARD_DATA, fallback)).toEqual(fallback)
  })

  test('the empty data is frozen, maps included', () => {
    expect(Object.isFrozen(EMPTY_CARD_DATA)).toBe(true)
    expect(Object.isFrozen(EMPTY_CARD_DATA.cards)).toBe(true)
    expect(Object.isFrozen(EMPTY_CARD_DATA.printings)).toBe(true)
    expect(Object.isFrozen(EMPTY_CARD_DATA.symbolMap)).toBe(true)
  })
})

describe('collectionEntriesOf', () => {
  test('resolves a bare line, numbers the entries and keeps each one’s categories', () => {
    const entries = collectionEntriesOf([
      {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        section: 'Main',
        cardId: 1,
        effectiveLabels: [],
        categories: ['Burn'],
      },
      {
        name: 'Giant Growth',
        set: 'tst',
        collectorNumber: '7',
        finish: 'foil',
        condition: 'LP',
        language: 'ja',
        cardId: 2,
        effectiveLabels: [],
      },
    ])

    expect(entries).toEqual([
      {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        finish: 'nonfoil',
        condition: 'NM',
        language: 'en',
        labels: undefined,
        tags: undefined,
        price: 0,
        fileOrder: 0,
        section: 'Main',
        note: undefined,
        cardId: 1,
        categories: ['Burn'],
      },
      {
        name: 'Giant Growth',
        set: 'tst',
        collectorNumber: '7',
        finish: 'foil',
        condition: 'LP',
        language: 'ja',
        labels: undefined,
        tags: undefined,
        price: 0,
        fileOrder: 1,
        section: 'Main',
        note: undefined,
        cardId: 2,
      },
    ])
    expect('categories' in entries[1]!).toBe(false)
  })
})

describe('wantedEntriesOf', () => {
  test('derives each entry’s state, numbers the entries and keeps their categories', () => {
    const entries = wantedEntriesOf([
      { name: 'Lightning Bolt', cardId: 1, categories: ['Burn'] },
      { name: 'Giant Growth', set: 'tst', collectorNumber: '7', cardId: 2, section: 'Later' },
      { name: 'Sol Ring', set: 'c19', collectorNumber: '221', finish: 'foil', cardId: 3 },
    ])

    expect(
      entries.map((entry) => [entry.name, entry.state, entry.fileOrder, entry.section]),
    ).toEqual([
      ['Lightning Bolt', 'name-only', 0, 'Main'],
      ['Giant Growth', 'printing', 1, 'Later'],
      ['Sol Ring', 'fully-specified', 2, 'Main'],
    ])
    expect(entries.map((entry) => entry.price)).toEqual([0, 0, 0])
    expect(entries[0]!.categories).toEqual(['Burn'])
    expect('categories' in entries[1]!).toBe(false)
    // A wanted line's finish stays what the line says: absent is absent.
    expect(entries[1]!.finish).toBeUndefined()
  })
})
