import { describe, expect, test } from 'bun:test'
import {
  formatWhereTable,
  rankWhereCards,
  whereRows,
  whereSuggestions,
} from '../../../src/commands/where'
import type { MovePhysicalCard } from '../../../src/card/card-index-types'
import { makeMovePhysicalCard } from '../../fixtures/lists'

/** One index copy, in the `burn` deck's Main unless the overrides say otherwise. */
function copy(
  overrides: Partial<MovePhysicalCard> & Pick<MovePhysicalCard, 'name'>,
): MovePhysicalCard {
  return makeMovePhysicalCard({ listSlug: 'burn', listName: 'Burn', ...overrides })
}

const BOLT = { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' } as const

describe('whereRows', () => {
  test('folds the copies of one line, and identical lines, into one row with their count', () => {
    const rows = whereRows(
      [
        copy({ ...BOLT, cardId: 1, copyIndex: 0 }),
        copy({ ...BOLT, cardId: 1, copyIndex: 1 }),
        // A second line of the same printing: a different `&N`, the same row.
        copy({ ...BOLT, cardId: 4 }),
        copy({ name: 'Lightning Bolt', set: '2xm', collectorNumber: '141', finish: 'foil' }),
        copy({ ...BOLT, cardId: 2, section: 'Sideboard' }),
      ],
      'lightning bolt',
    )
    expect(rows.map((row) => [row.quantity, row.section, row.printing])).toEqual([
      [3, 'Main', 'LEA:161'],
      [1, 'Main', '2XM:141 [foil]'],
      [1, 'Sideboard', 'LEA:161'],
    ])
  })

  test('copies in different lists stay apart, even a deck and a collection sharing a slug', () => {
    const rows = whereRows(
      [
        copy({ ...BOLT, cardId: 1 }),
        copy({ ...BOLT, cardId: 1, listSlug: 'aggro', listName: 'Aggro' }),
        copy({ ...BOLT, cardId: 1, listType: 'collection', listName: 'Burn binder' }),
      ],
      'lightning bolt',
    )
    expect(rows.map((row) => [row.quantity, row.listType, row.listName])).toEqual([
      [1, 'deck', 'Burn'],
      [1, 'deck', 'Aggro'],
      [1, 'collection', 'Burn binder'],
    ])
  })

  test('the printing cell writes the effective labels, tags and note, and marks a missing printing', () => {
    const rows = whereRows(
      [
        copy({
          name: 'Sol Ring',
          listType: 'collection',
          listSlug: 'binder',
          listName: 'Binder',
          set: 'c21',
          collectorNumber: '263',
          language: 'ja',
          labels: ['sale'],
          effectiveLabels: ['sale', 'trade'],
          tags: ['Ramp'],
          note: 'signed',
        }),
        copy({ name: 'Sol Ring', listType: 'wanted', listSlug: 'needs', listName: 'Needs' }),
      ],
      'sol ring',
    )
    expect(rows.map((row) => row.printing)).toEqual([
      'C21:263 [ja] [sale,trade] #Ramp {signed}',
      'no printing',
    ])
  })
})

describe('rankWhereCards', () => {
  test('keeps each card together when equally good matches are interleaved in the index', () => {
    const ranked = rankWhereCards(
      [
        copy({ name: 'Ajani Goldmane', listName: 'A' }),
        copy({ name: "Ajani's Pridemate", listName: 'B' }),
        copy({ name: 'Ajani Goldmane', listName: 'C' }),
        copy({ name: "Ajani's Pridemate", listName: 'D' }),
      ],
      'ajani',
    )
    expect(ranked.map((card) => card.listName)).toEqual(['A', 'C', 'B', 'D'])
  })

  test('puts the closest name first, even when it is last in the index and alphabetically', () => {
    const ranked = rankWhereCards(
      [
        copy({ name: 'Bloodking' }),
        copy({ name: 'Goblin King' }),
        copy({ name: 'King Macar, the Gold-Cursed' }),
      ],
      'king',
    )
    expect(ranked.map((card) => card.name)).toEqual([
      'King Macar, the Gold-Cursed',
      'Goblin King',
      'Bloodking',
    ])
  })
})

describe('formatWhereTable', () => {
  test('heads the columns, right-aligns the count and names the list type in words', () => {
    expect(
      formatWhereTable([
        {
          quantity: 12,
          name: 'Lightning Bolt',
          listType: 'deck',
          listName: 'Burn',
          section: 'Main',
          printing: 'LEA:161',
        },
        {
          quantity: 1,
          name: 'Lightning Bolt',
          listType: 'wanted',
          listName: 'Needs',
          section: 'Main',
          printing: 'no printing',
        },
      ]),
    ).toEqual([
      'Qty  Card            Type         List   Section  Printing',
      ' 12  Lightning Bolt  deck         Burn   Main     LEA:161',
      '  1  Lightning Bolt  wanted list  Needs  Main     no printing',
    ])
  })
})

describe('whereSuggestions', () => {
  test('lists each held name once, closest first', () => {
    const nacatl = 'Ajani, Nacatl Pariah // Ajani, Nacatl Avenger'
    expect(
      whereSuggestions(
        [
          copy({ name: 'Ajani Goldmane' }),
          copy({ name: nacatl }),
          copy({ name: 'Ajani Goldmane', listSlug: 'b' }),
        ],
        'ajani nacatl pariah',
      ),
    ).toEqual([nacatl, 'Ajani Goldmane'])
  })
})
