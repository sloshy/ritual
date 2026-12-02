import { describe, expect, test } from 'bun:test'
import { applySwapOps, type SwapOpDeps } from '../../../src/editor/swap-apply'
import {
  createEditTransaction,
  runTransaction,
  type EditTransaction,
} from '../../../src/editor/edit-transaction'
import type { SwapMove } from '../../../src/editor/swap-printings'
import { DECK_SWAP_OP_DEPS } from '../../../src/editor/swap-targets'
import type { Card } from '../../../src/card/card'
import type { DeckData } from '../../../src/list/deck'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import {
  DECK,
  FLAT,
  binderState,
  deckLoad,
  deckOf,
  expectPoolCoversLines,
  flatEntries,
  flatTx,
  lineIdsIn,
  poolIds,
  refusingOps,
  stateOf,
  type FlatData,
} from '../../helpers/editor-model'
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

describe('the pool after a swap', () => {
  const BURN: NamedListRef = { type: 'deck', slug: 'burn', name: 'Burn' }
  /** Bolt (M10) copies leaving the deck's `&7` for the cube. */
  const out = (overrides: Partial<SwapMove> = {}): SwapMove => ({
    direction: 'out',
    cardName: 'Lightning Bolt',
    count: 1,
    set: 'm10',
    collectorNumber: '146',
    from: BURN,
    to: CUBE,
    sourceCardIds: [7],
    card: boltM10,
    ...overrides,
  })
  /** Bolt (LEA) copies arriving from the cube into Main. */
  const arrive = (overrides: Partial<SwapMove> = {}): SwapMove => ({
    direction: 'in',
    cardName: 'Lightning Bolt',
    count: 1,
    set: 'lea',
    collectorNumber: '161',
    from: CUBE,
    to: BURN,
    sourceCardIds: [100],
    section: 'Main',
    card: boltLea,
    ...overrides,
  })
  const bolt: Card = {
    name: 'Lightning Bolt',
    quantity: 2,
    set: 'm10',
    collectorNumber: '146',
    cardId: 7,
  }
  const ring: Card = { name: 'Sol Ring', quantity: 1, cardId: 8 }
  const nameOnly: Card = { name: 'Lightning Bolt', quantity: 2, cardId: 4 }

  /** The line ids, ascending: their order is the reducer's placement, not these tests' subject. */
  function sortedLineIds(data: FlatData | DeckData): number[] {
    return lineIdsIn(data).sort((a, b) => a - b)
  }

  function deckTx(main: Card[]): EditTransaction<DeckData, Card> {
    return createEditTransaction(stateOf(deckLoad(deckOf({ Main: main })), DECK), DECK)
  }

  /** Apply `moves` to a deck holding `main`; the swap must apply whole and leave the pool covering every line. */
  function swapDeck(main: Card[], moves: SwapMove[]): EditTransaction<DeckData, Card> {
    const tx = deckTx(main)
    expect(applySwapOps(tx, moves, DECK_SWAP_OP_DEPS)).toBe(true)
    expectPoolCoversLines(tx.state, DECK)
    return tx
  }

  test('flat: the copy arriving for a leaving one takes its freed id', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(applySwapOps(tx, MOVES, FLAT_DEPS)).toBe(true)
    expectPoolCoversLines(tx.state, FLAT)
    expect(sortedLineIds(tx.data)).toEqual([1, 2])
    expect(poolIds(tx.state)).toEqual([1, 2])
  })

  test('deck: both copies of a line leaving free its id', () => {
    const tx = swapDeck([bolt, ring], [out({ count: 2, sourceCardIds: [7, 7] })])
    expect(sortedLineIds(tx.data)).toEqual([8])
    expect(poolIds(tx.state)).toEqual([8])
  })

  test('deck: one of two copies leaving keeps the line and its id', () => {
    const tx = swapDeck([bolt, ring], [out()])
    expect(sortedLineIds(tx.data)).toEqual([7, 8])
    expect(poolIds(tx.state)).toEqual([7, 8])
  })

  test('deck: a name-only line filled whole by one printing keeps its id', () => {
    const tx = swapDeck(
      [nameOnly, ring],
      [arrive({ count: 2, pinsCardIds: [4, 4], sourceCardIds: [100, 101] })],
    )
    expect(sortedLineIds(tx.data)).toEqual([4, 8])
    expect(poolIds(tx.state)).toEqual([4, 8])
  })

  test('deck: a name-only line split by two printings frees its id only once its last copy is taken', () => {
    // Dense ids: the arrivals draw 3 then 4. Were `&1` freed with the first
    // copy taken, the second arrival would draw it while the line still holds it.
    const tx = swapDeck(
      [
        { ...nameOnly, cardId: 1 },
        { ...ring, cardId: 2 },
      ],
      [
        arrive({ pinsCardIds: [1] }),
        arrive({
          set: 'm10',
          collectorNumber: '146',
          card: boltM10,
          pinsCardIds: [1],
          sourceCardIds: [200],
        }),
      ],
    )
    expect(sortedLineIds(tx.data)).toEqual([2, 3, 4])
    expect(poolIds(tx.state)).toEqual([2, 3, 4])
  })

  test('flat: two name-only lines pinned in place by one move keep their ids', () => {
    // A collection line without a printing is name-only.
    const nameOnlyLine = { name: 'Lightning Bolt', set: '', collectorNumber: '' }
    const tx = flatTx(flatEntries({ ...nameOnlyLine, cardId: 1 }, { ...nameOnlyLine, cardId: 2 }))
    expect(
      applySwapOps(
        tx,
        [
          {
            ...arrive({ count: 2, pinsCardIds: [1, 2], sourceCardIds: [100, 101] }),
            to: EDITED,
            section: undefined,
          },
        ],
        FLAT_DEPS,
      ),
    ).toBe(true)
    expectPoolCoversLines(tx.state, FLAT)
    expect(sortedLineIds(tx.data)).toEqual([1, 2])
    expect(poolIds(tx.state)).toEqual([1, 2])
    expect(tx.data.map((entry) => entry.set)).toEqual(['lea', 'lea'])
  })

  test('deck: one of three name-only copies pinned keeps the line, the arrival takes a new id', () => {
    const tx = swapDeck([{ ...nameOnly, quantity: 3 }, ring], [arrive({ pinsCardIds: [4] })])
    expect(sortedLineIds(tx.data)).toEqual([1, 4, 8])
    expect(poolIds(tx.state)).toEqual([1, 4, 8])
  })
})
