import { describe, expect, test } from 'bun:test'
import { applySwapOps, type SwapOpDeps } from '../../../src/editor/swap-apply'
import { createEditTransaction, runTransaction } from '../../../src/editor/edit-transaction'
import type { SwapMove } from '../../../src/editor/swap-printings'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import { FLAT, binderState, refusingOps, type FlatData } from '../../helpers/editor-model'
import { CUBE, boltLea, boltM10 } from '../swap-printings/fixtures'

/** The swap's op loop over a transaction: every op, or none kept. */

const EDITED: NamedListRef = { type: 'collection', slug: 'binder', name: 'Binder' }

/** A flat host's probes: one copy per entry, never a merge, always in place. */
const FLAT_DEPS: SwapOpDeps<FlatData, FlatData[number]> = {
  kind: 'flat',
  quantityOf: () => 1,
  mergeLine: () => null,
  pinConvertsInPlace: () => true,
}

/** Bolt `&1` (LEA) leaves for the cube; an M10 Bolt arrives from it. */
const MOVES: SwapMove[] = [
  {
    direction: 'out',
    cardName: 'Lightning Bolt',
    count: 1,
    set: 'lea',
    collectorNumber: '161',
    condition: 'NM',
    from: EDITED,
    to: CUBE,
    sourceCardIds: [1],
    card: boltLea,
  },
  {
    direction: 'in',
    cardName: 'Lightning Bolt',
    count: 1,
    set: 'm10',
    collectorNumber: '146',
    finish: 'nonfoil',
    from: CUBE,
    to: EDITED,
    sourceCardIds: [500],
    section: 'Main',
    card: boltM10,
  },
]

describe('applySwapOps', () => {
  test('records every op in order and answers true', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(applySwapOps(tx, MOVES, FLAT_DEPS)).toBe(true)
    expect(tx.changes.map((change) => change.action)).toEqual(['move-from', 'move-to'])
    expect(tx.data.find((e) => e.name === 'Lightning Bolt')?.set).toBe('m10')
  })

  test('answers false at the first refused op, and a run kept only when whole leaves the state as it was', () => {
    const ops = refusingOps('move-to', 'no-target')
    const prev = binderState(ops)
    const run = runTransaction(prev, ops, (tx) => applySwapOps(tx, MOVES, FLAT_DEPS), {
      keep: (whole) => whole,
    })
    expect(run.result).toBe(false)
    expect(run.next).toBe(prev)
  })
})
