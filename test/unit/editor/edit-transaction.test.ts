import { describe, expect, test } from 'bun:test'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { stagedArtOf } from '../../../src/editor/editor-art'
import { createAddChange } from '../../../src/changes/change-event'
import {
  BINDER,
  BOLT_PRINTING,
  FLAT,
  RING,
  binderState,
  changeCardNames,
  expectArtFollowsLines,
  expectPoolCoversLines,
  poolIds,
} from '../../helpers/editor-model'

/**
 * The transaction is a cursor: each call runs one model operation against the
 * state the previous call left and returns that operation's outcome. What the
 * operations do is pinned in `editor-model.test.ts`; this covers the threading
 * and the transaction's own rules (ids filled, set codes lowercased, art filed
 * by change id).
 */

describe('createEditTransaction', () => {
  test('returns each outcome and threads the state: a second removal sees the first', () => {
    const start = binderState()
    const tx = createEditTransaction(start, FLAT)

    expect(tx.removeCard('Lightning Bolt', { cardId: 1 })).toMatchObject({
      kind: 'recorded',
      releasedIds: [1],
    })
    expect(tx.data.map((e) => e.name)).toEqual(['Sol Ring'])
    expect(tx.removeCard('Sol Ring', { cardId: 2 })).toMatchObject({
      kind: 'recorded',
      releasedIds: [2],
    })
    expect(tx.data).toEqual([])
    expect(changeCardNames(tx.changes)).toEqual(['Lightning Bolt', 'Sol Ring'])
    expect(tx.state.log.undoStack).toHaveLength(2)

    // The state it started from is untouched.
    expect(start.data).toHaveLength(2)
    expect(poolIds(start)).toEqual([1, 2])
    expectPoolCoversLines(tx.state, FLAT)
  })

  test('allocateId threads the pool', () => {
    const start = binderState()
    const tx = createEditTransaction(start, FLAT)

    expect([tx.allocateId(), tx.allocateId()]).toEqual([3, 4])
    expect(poolIds(tx.state)).toEqual([1, 2, 3, 4])
    expect(poolIds(start)).toEqual([1, 2])
  })

  test('removeCard carries what the line was and how to apply it', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const bolt = tx.data[0]!
    tx.removeCard(
      'Lightning Bolt',
      { ...BOLT_PRINTING, cardId: 1 },
      {
        removedCardData: bolt,
        apply: { action: 'remove', cardName: 'Lightning Bolt', fileOrder: 0 },
      },
    )

    expect(tx.state.log.undoStack.at(-1)?.removedCardData).toBe(bolt)
    expect(tx.data.map((e) => e.name)).toEqual(['Sol Ring'])
  })

  test('applyArtPlan files the restores on the entry of the change it names, and only that one', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    const brainstorm = tx.changes.at(-1)?.id
    tx.addCard('Ponder', { set: 'm12', collectorNumber: '73', cardId: 4 })

    tx.applyArtPlan([{ kind: 'set', cardId: 3, art: RING }], brainstorm)

    expect(tx.state.log.undoStack.map((entry) => entry.artRestores)).toEqual([
      [{ cardId: 3, before: undefined, after: RING }],
      undefined,
    ])
    expect(changeCardNames(tx.changes)).toEqual(['Brainstorm', 'Ponder'])
  })

  test('applyArtPlan still stages the art when the change it names has no entry left', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    tx.applyArtPlan([{ kind: 'set', cardId: 3, art: RING }], 'no-such-change')

    expect(stagedArtOf(tx.state.art, 3)).toEqual(RING)
    expect(tx.state.log.undoStack.at(-1)).not.toHaveProperty('artRestores')
  })

  test('stageArt ignores an id no line holds: staged art follows its line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const before = tx.state
    tx.stageArt(9, RING)

    expect(tx.state).toBe(before)
    expectArtFollowsLines(tx.state, FLAT)
  })

  test('a refused call leaves the transaction where it was', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.removeCard('Lightning Bolt', { cardId: 1 })
    const before = tx.state

    expect(tx.setLanguage('Ghost Card', 'ja', 9)).toEqual({ kind: 'refused', reason: 'no-target' })
    expect(tx.state).toBe(before)
  })

  test('every latest-wins setter fills a missing id from the data', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const ids = [
      tx.setFinish('Sol Ring', 'foil'),
      tx.setPrinting(
        'Sol Ring',
        { set: 'cmr', collectorNumber: '472' },
        { set: 'c21', collectorNumber: '263' },
      ),
      tx.setSection('Sol Ring', 'Trades', 'Main'),
      tx.setLabel('Sol Ring', ['trade'], undefined),
    ].map((outcome) => (outcome.kind === 'recorded' ? outcome.change : null))

    expect(ids.map((change) => (change && 'cardId' in change ? change.cardId : null))).toEqual([
      2, 2, 2, 2,
    ])
  })
})

describe('set codes at the write boundary', () => {
  const BOLT = { ...BOLT_PRINTING, set: 'LEA' } as const

  test('addCard records a lowercase set, and cancels the removal of the lowercase line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(
      tx.addCard('Brainstorm', { set: 'ICE', collectorNumber: '61', cardId: 3 }),
    ).toMatchObject({ kind: 'recorded', change: { set: 'ice' } })

    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })
    expect(tx.addCard('Lightning Bolt', { ...BOLT, cardId: 1 }).kind).toBe('cancelled')
  })

  test('removeCard records a lowercase set, and cancels the add of the lowercase line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(
      tx.removeCard('Sol Ring', { set: 'C21', collectorNumber: '263', cardId: 2 }),
    ).toMatchObject({ kind: 'recorded', change: { set: 'c21' } })

    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    expect(tx.removeCard('Brainstorm', { set: 'ICE', collectorNumber: '61', cardId: 3 }).kind).toBe(
      'cancelled',
    )
  })

  test('moveCardToList records a lowercase set', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(
      tx.moveCardToList('Sol Ring', BINDER, { set: 'C21', collectorNumber: '263', cardId: 2 }),
    ).toMatchObject({ kind: 'recorded', change: { action: 'move-from', set: 'c21' } })
  })

  test('addChange records a lowercase set', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(
      tx.addChange({ ...createAddChange('Ponder', { collectorNumber: '73' }), set: 'M12' }),
    ).toMatchObject({ kind: 'recorded', change: { set: 'm12' } })
  })

  test('setPrinting compares and records lowercase', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const onDisk = { set: 'c21', collectorNumber: '263' }
    // The on-disk printing in another case is no change at all.
    expect(tx.setPrinting('Sol Ring', { set: 'C21', collectorNumber: '263' }, onDisk, 2)).toEqual({
      kind: 'unchanged',
    })
    expect(
      tx.setPrinting('Sol Ring', { set: 'CMR', collectorNumber: '472' }, onDisk, 2),
    ).toMatchObject({ kind: 'recorded', change: { set: 'cmr' } })
    expect(tx.data.find((e) => e.cardId === 2)?.set).toBe('cmr')
  })
})
