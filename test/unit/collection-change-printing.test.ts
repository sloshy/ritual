import { describe, expect, test } from 'bun:test'
import { applyCollectionChangePrinting } from '../../src/editor/collection-config'
import { createEditTransaction } from '../../src/editor/edit-transaction'
import type { CollectionCardEntry } from '../../src/list/site-data'
import { FLAT, flatEntries, flatLoad, stateOf, withoutStamps } from '../helpers/editor-model'
import { makeContextInfo } from '../test-utils'

/** A binder with two copies of one Sol Ring printing, grouped into one tile. */
function binder() {
  return stateOf(
    flatLoad(
      flatEntries(
        { name: 'Sol Ring', set: 'c21', collectorNumber: '263', condition: 'NM', cardId: 1 },
        { name: 'Sol Ring', set: 'c21', collectorNumber: '263', condition: 'NM', cardId: 2 },
      ),
    ),
    FLAT,
  )
}

/** The grouped tile of both copies. */
const TILE = makeContextInfo({
  cardName: 'Sol Ring',
  cardIds: [1, 2],
  quantity: 2,
  set: 'c21',
  collectorNumber: '263',
  condition: 'NM',
})

/** Each entry's id, set and condition. */
function printings(entries: readonly CollectionCardEntry[]): unknown[][] {
  return entries.map((entry) => [entry.cardId, entry.set, entry.condition])
}

describe('applyCollectionChangePrinting', () => {
  test('retargets the first copies of the group, one set-printing each', () => {
    const tx = createEditTransaction(binder(), FLAT)
    applyCollectionChangePrinting(tx, {
      target: TILE,
      count: 1,
      options: { set: 'lea', collectorNumber: '270', condition: 'NM' },
    })
    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'set-printing',
        cardName: 'Sol Ring',
        set: 'lea',
        collectorNumber: '270',
        condition: 'NM',
        cardId: 1,
      },
    ])
    expect(printings(tx.data)).toEqual([
      [1, 'lea', 'NM'],
      [2, 'c21', 'NM'],
    ])
  })

  test('a tile without ids answers false and records nothing', () => {
    const tx = createEditTransaction(binder(), FLAT)
    const landed = applyCollectionChangePrinting(tx, {
      target: { ...TILE, cardIds: [] },
      count: 1,
      options: { set: 'lea', collectorNumber: '270', condition: 'NM' },
    })
    expect(landed).toBe(false)
    expect(tx.changes).toEqual([])
  })

  test('a count above the group retargets the whole group and no more', () => {
    const tx = createEditTransaction(binder(), FLAT)
    applyCollectionChangePrinting(tx, {
      target: TILE,
      count: 5,
      options: { set: 'lea', collectorNumber: '270', condition: 'NM' },
    })
    expect(tx.changes.map((change) => ('cardId' in change ? change.cardId : undefined))).toEqual([
      1, 2,
    ])
  })

  test('a condition-only difference retargets: a collection line carries its condition', () => {
    const tx = createEditTransaction(binder(), FLAT)
    applyCollectionChangePrinting(tx, {
      target: TILE,
      count: 1,
      options: { set: 'c21', collectorNumber: '263', condition: 'LP' },
    })
    expect(printings(tx.data)).toEqual([
      [1, 'c21', 'LP'],
      [2, 'c21', 'NM'],
    ])
  })
})
