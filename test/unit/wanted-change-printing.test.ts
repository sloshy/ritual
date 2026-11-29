import { describe, expect, test } from 'bun:test'
import { applyWantedChangePrinting } from '../../src/editor/wanted-config'
import { createEditTransaction } from '../../src/editor/edit-transaction'
import { WANTED, stateOf, wantedLoad, withoutStamps } from '../helpers/editor-model'
import { makeContextInfo } from '../test-utils'

/** A wanted list holding one Sol Ring (LEA:161) under `&1`. */
function wantedState() {
  return stateOf(
    wantedLoad([{ name: 'Sol Ring', set: 'lea', collectorNumber: '161', cardId: 1 }]),
    WANTED,
  )
}

/** The tile of that Sol Ring. */
const SOL_RING_TILE = makeContextInfo({
  cardName: 'Sol Ring',
  cardIds: [1],
  set: 'lea',
  collectorNumber: '161',
  condition: 'NM',
})

describe('applyWantedChangePrinting', () => {
  test('a condition-only difference is no change: wanted lines carry no condition', () => {
    const state = wantedState()
    const tx = createEditTransaction(state, WANTED)
    applyWantedChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 1,
      options: { set: 'lea', collectorNumber: '161', condition: 'LP' },
    })
    expect(tx.state).toBe(state)
  })

  test('another printing retargets the entry with one set-printing that names no condition', () => {
    const tx = createEditTransaction(wantedState(), WANTED)
    applyWantedChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 1,
      options: { set: 'm21', collectorNumber: '220', condition: 'LP' },
    })
    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'set-printing',
        cardName: 'Sol Ring',
        set: 'm21',
        collectorNumber: '220',
        cardId: 1,
      },
    ])
    expect(tx.data.map((entry) => [entry.cardId, entry.set, entry.collectorNumber])).toEqual([
      [1, 'm21', '220'],
    ])
  })
})
