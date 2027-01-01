import { describe, expect, test } from 'bun:test'
import {
  adoptMetadata,
  allocateCardId,
  bindingIsCurrent,
  bindingOf,
  liveCategoriesOf,
  NO_IN_FLIGHT_IDS,
  createEditorState,
  discard,
  endedLines,
  importChanges,
  importableCount,
  isDirty,
  liveChangesOf,
  recordEvent,
  recordTags,
  latestEditFor,
  lineIsInFile,
  originalDataFor,
  replayApply,
  restoreSession,
  resumeSession,
  sectionOrderOf,
  undo,
  type EditorModelOps,
  type EditorState,
  type EventOutcome,
  type LatestOutcome,
  type RememberedSession,
  type TagEditOutcome,
} from '../../../src/editor/editor-model'
import type { MissReason } from '../../../src/changes/apply-batch'
import {
  beginSave,
  planSaveArtFlush,
  renumberingPlan,
  settleSave,
} from '../../../src/editor/editor-save'
import { NO_ART_FLUSH, stagedArtOf } from '../../../src/editor/editor-art'
import { createEditTransaction, type EditTransaction } from '../../../src/editor/edit-transaction'
import { addCopies, removeCategory } from '../../../src/editor/edit-gestures'
import { incrementDeckCard } from '../../../src/editor/deck-gestures'
import { structurallyEqual } from '../../../src/editor/same-lines'
import { loadChanges } from '../../../src/editor/change-log'
import {
  consolidateSetCategories,
  consolidateSetFinish,
  consolidateSetLanguage,
  consolidateSetPrinting,
  consolidateSetSection,
  createAddChange,
  createMoveFromChange,
  createMoveToChange,
  createRemoveChange,
  createSetCategoriesChange,
  createSetCommanderChange,
  createSetFinishChange,
  createSetLanguageChange,
  type ChangeEvent,
  type ListRef,
} from '../../../src/changes/change-event'
import type { Card } from '../../../src/card/card'
import type { DeckData } from '../../../src/list/deck'
import {
  BINDER,
  BOLT_ART,
  BOLT_PRINTING,
  BRAINSTORM,
  DECK,
  FLAT,
  RING,
  SOL_PRINTING,
  binderEntries,
  binderState,
  changeCardNames,
  deckLoad,
  deckOf,
  deepFreeze,
  expectArtFollowsLines,
  expectModelInvariants,
  expectPoolCoversLines,
  flatEntries,
  flatTx,
  flatLoad,
  poolIds,
  refusingOps,
  replayOf,
  saveEffect,
  stateOf,
  withoutStamps,
  type FlatData,
  recordLatestEdit,
} from '../../helpers/editor-model'

/**
 * The editor model's operations, against the invariants its header states:
 * data and log change together or not at all (a refused edit hands the same
 * state back), the data is the last data with one event applied or a replay,
 * and I1–I3 (the pool covers the lines and the pending adds; staged art
 * follows its line).
 */

type FlatState = EditorState<FlatData, FlatData[number]>

/** Remove a flat entry as the flat controller does: the event carries its id and printing. */
function removeEntry(state: FlatState, cardId: number) {
  const entry = state.data.find((e) => e.cardId === cardId)!
  const { set, collectorNumber, finish, condition, tags } = entry
  return recordEvent(state, FLAT, {
    record: {
      action: 'remove',
      cardName: entry.name,
      set,
      collectorNumber,
      finish,
      condition,
      tags,
      cardId,
    },
    removedCardData: { ...entry },
  })
}

/** Undo, asserting it popped an entry. */
function undone<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
) {
  const step = undo(state, ops)
  if (step.outcome.kind !== 'undone') throw new Error('expected an undo')
  return { state: step.state, outcome: step.outcome }
}

describe('createEditorState', () => {
  test('seeds the pool from the lines, the baselines from the load, and an empty log', () => {
    const data = flatEntries(
      { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1, section: 'Main' },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 4, section: 'Binder' },
    )
    const load = flatLoad(data, {
      contentHash: 'abc',
      categories: { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } },
      labels: ['trade'],
      customArt: { '4': RING },
    })
    const state = stateOf(load, FLAT)

    expect(state.baseline).toBe(load.data)
    expect(state.data).toBe(load.data)
    expect(state.log.changes).toEqual([])
    expect(state.log.undoStack).toEqual([])
    expect(poolIds(state)).toEqual([1, 4])
    // The gap the lines leave is what the next card gets.
    expect(allocateCardId(state).outcome).toBe(2)
    expect(state.baselineSectionOrder).toEqual(['Main', 'Binder'])
    expect(liveCategoriesOf(state, FLAT).cards.get('sol ring')?.categories).toEqual(['Ramp'])
    expect(state.listLabels).toEqual(['trade'])
    expect(state.contentHash).toBe('abc')
    expect(state.load.slug).toBe('test-list')
    expect([state.hasSavedThisSession, state.saving, state.reloadOwed]).toEqual([
      false,
      false,
      false,
    ])
    expect(state.inFlightIds).toBe(NO_IN_FLIGHT_IDS)
    expect(state.art.saved.get(4)).toEqual(RING)
    expect([...state.art.savedIds]).toEqual([1, 4])
    expect(isDirty(state, FLAT)).toBe(false)
  })

  test('marks every load with a fresh marker, even for the same load', () => {
    const load = flatLoad(binderEntries())
    expect(createEditorState(load, FLAT).load).not.toBe(createEditorState(load, FLAT).load)
  })
})

describe('recorded edits', () => {
  test('an add changes the data and the log together, and reports the event', () => {
    const state = binderState()
    const step = recordEvent(state, FLAT, { record: BRAINSTORM })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [] })
    if (step.outcome.kind !== 'recorded') throw new Error('unreachable')
    expect(step.state.log.changes).toEqual([step.outcome.change])
    expect(step.state.data.map((e) => e.name)).toEqual(['Lightning Bolt', 'Sol Ring', 'Brainstorm'])
    // An id the pool never handed out is claimed once its line exists.
    expect(poolIds(step.state)).toEqual([1, 2, 3])
    expectModelInvariants(step.state, FLAT)
  })

  test('a set-finish applies the very event it records', () => {
    const step = recordLatestEdit(binderState(), FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    )

    expect(step.outcome).toMatchObject({ kind: 'recorded', replaced: null, refused: [] })
    if (step.outcome.kind !== 'recorded') throw new Error('unreachable')
    expect(step.state.log.changes).toEqual([step.outcome.change])
    expect(step.state.data.find((e) => e.cardId === 2)?.finish).toBe('foil')
    expectModelInvariants(step.state, FLAT)
  })
})

describe('refused edits (B4)', () => {
  test('set-finish foil on a name-only line: same state back, nothing pending', () => {
    const state = stateOf(
      deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] })),
      DECK,
    )
    const step = recordLatestEdit(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 1),
    )

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'needs-printing' })
    expect(step.state).toBe(state)
  })

  test('set-language for a card the list does not hold', () => {
    const state = binderState()
    const step = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetLanguage(changes, 'Ghost Card', 'ja', undefined, 9),
    )

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'no-target' })
    expect(step.state).toBe(state)
  })

  test('a commander action on a flat list', () => {
    const state = binderState()
    const step = recordEvent(state, FLAT, {
      record: { action: 'set-commander', cardName: 'Sol Ring', cardId: 2 },
    })

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'not-applicable' })
    expect(step.state).toBe(state)
  })

  test('a commander action on a deck for a card it does not hold', () => {
    const state = stateOf(
      deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] })),
      DECK,
    )
    const step = recordEvent(state, DECK, {
      record: { action: 'set-commander', cardName: 'Ghost Card' },
    })

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'no-target' })
    expect(step.state).toBe(state)
  })

  test('a refused latest-wins edit keeps the pending event it would have displaced', () => {
    const deck = deckOf({
      Main: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 }],
    })
    const onDisk = { set: 'c21', collectorNumber: '263' }
    const repinned = recordLatestEdit(stateOf(deckLoad(deck), DECK), DECK, (changes) =>
      consolidateSetPrinting(
        changes,
        'Sol Ring',
        { set: 'c20', collectorNumber: '100' },
        onDisk,
        1,
      ),
    ).state
    // A foil with no printing: the consolidation would displace the pending
    // re-pin, but the replay refuses the event it would record instead.
    const step = recordLatestEdit(repinned, DECK, (changes) =>
      consolidateSetPrinting(changes, 'Sol Ring', { finish: 'foil' }, onDisk, 1),
    )

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'needs-printing' })
    expect(step.state).toBe(repinned)
    expect(withoutStamps(repinned.log.changes)).toMatchObject([
      { action: 'set-printing', cardName: 'Sol Ring', set: 'c20', collectorNumber: '100' },
    ])
  })
})

describe('an edit aimed at an id no line carries is refused (A1)', () => {
  // Two Lightning Bolt lines, &1 and &2; the session removes &2, so a
  // selection or menu taken before that still names it. The reducers would
  // fall back to the first Bolt line (&1) by name: the model refuses instead.
  const ELSEWHERE: ListRef = { type: 'deck', name: 'Burn' }
  type CardEditOutcome = EventOutcome | LatestOutcome | TagEditOutcome
  type CardEdit = <TData, TCardEntry>(
    tx: EditTransaction<TData, TCardEntry>,
    cardId: number,
  ) => CardEditOutcome
  const EDITS: readonly (readonly [string, CardEdit])[] = [
    ['remove', (tx, cardId) => tx.removeCard('Lightning Bolt', { cardId })],
    ['set-language', (tx, cardId) => tx.setLanguage('Lightning Bolt', 'ja', cardId)],
    ['set-label', (tx, cardId) => tx.setLabel('Lightning Bolt', ['proxy'], cardId)],
    [
      'tags',
      (tx, cardId) =>
        tx.setTags({ cardName: 'Lightning Bolt', cardId, tags: ['Burn'], currentTags: undefined }),
    ],
    ['move-from', (tx, cardId) => tx.moveCardToList('Lightning Bolt', ELSEWHERE, { cardId })],
    ['set-finish', (tx, cardId) => tx.setFinish('Lightning Bolt', 'foil', cardId)],
    ['set-section', (tx, cardId) => tx.setSection('Lightning Bolt', 'Sideboard', cardId)],
    [
      'set-printing',
      (tx, cardId) =>
        tx.setPrinting('Lightning Bolt', { set: 'm11', collectorNumber: '146' }, cardId),
    ],
  ]
  /** The edits that land their id: recorded under an id no line carries. */
  const LANDING: readonly (readonly [string, CardEdit])[] = [
    [
      'add',
      (tx, cardId) => tx.addCard('Lightning Bolt', { set: 'm11', collectorNumber: '146', cardId }),
    ],
    [
      'move-to',
      (tx, cardId) =>
        tx.addChange({ action: 'move-to', cardName: 'Lightning Bolt', from: ELSEWHERE, cardId }),
    ],
  ]

  function refusesInList<TData extends FlatData | DeckData, TCardEntry>(
    list: string,
    open: () => EditTransaction<TData, TCardEntry>,
    edits: readonly (readonly [string, CardEdit])[] = EDITS,
  ): void {
    const withBoltTwoRemoved = (): EditTransaction<TData, TCardEntry> => {
      const tx = open()
      expect(tx.removeCard('Lightning Bolt', { cardId: 2 }).kind).toBe('recorded')
      return tx
    }
    for (const [action, edit] of LANDING) {
      test(`${action} in ${list} under an id no line carries is recorded`, () => {
        const tx = withBoltTwoRemoved()
        const before = tx.data

        expect(edit(tx, 9)).toMatchObject({ kind: 'recorded' })
        expect(tx.ops.namesWithId(tx.data, 9)).toEqual(['Lightning Bolt'])
        expect(tx.data).not.toEqual(before)
        expectModelInvariants(tx.state, tx.ops)
      })
    }
    for (const [action, edit] of edits) {
      test(`${action} in ${list} aimed at a gone id with no line of the card left: no target`, () => {
        const tx = withBoltTwoRemoved()
        expect(tx.removeCard('Lightning Bolt', { cardId: 1 }).kind).toBe('recorded')
        const before = tx.state

        expect(edit(tx, 2)).toEqual({ kind: 'refused', reason: 'no-target' })
        expect(tx.state).toBe(before)
      })

      test(`${action} in ${list}: nothing recorded, the data unchanged`, () => {
        const tx = withBoltTwoRemoved()
        const before = tx.state

        expect(edit(tx, 2)).toEqual({ kind: 'refused', reason: 'not-applicable' })
        expect(tx.state).toBe(before)
      })

      test(`${action} in ${list} on the line that holds the id is recorded`, () => {
        const tx = withBoltTwoRemoved()

        expect(edit(tx, 1)).toMatchObject({ kind: 'recorded' })
        expectModelInvariants(tx.state, tx.ops)
      })
    }
  }

  refusesInList('a collection', () =>
    flatTx(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 2 },
        { name: 'Sol Ring', ...SOL_PRINTING, cardId: 3 },
      ),
    ),
  )
  refusesInList(
    'a deck',
    () =>
      createEditTransaction(
        stateOf<DeckData>(
          deckLoad(
            deckOf({
              Main: [
                { quantity: 1, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
                { quantity: 1, name: 'Lightning Bolt', cardId: 2 },
                { quantity: 1, name: 'Sol Ring', cardId: 3 },
              ],
            }),
          ),
          DECK,
        ),
        DECK,
      ),
    [
      ...EDITS,
      [
        'set-commander',
        (tx, cardId) =>
          tx.addChange({ action: 'set-commander', cardName: 'Lightning Bolt', cardId }),
      ],
    ],
  )
})

describe('data equals a replay whenever a pending change goes (D9)', () => {
  test('B2: a card added foil this session has foil as its original', () => {
    const added = recordEvent(binderState(), FLAT, {
      record: { ...BRAINSTORM, finish: 'foil' },
    }).state
    const original = (state: FlatState) =>
      FLAT.findFinish(
        originalDataFor(state, FLAT, latestEditFor(state, FLAT, 'set-finish', 'Brainstorm', 3)),
        'Brainstorm',
        3,
      )
    expect(original(added)).toBe('foil')
    const step = recordLatestEdit(added, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Brainstorm', 'nonfoil', original(added), 3),
    )

    expect(step.outcome).toMatchObject({ kind: 'recorded', replaced: null })
    expect(step.state.data.find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    expect(replayOf(step.state, FLAT).find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    // With the un-foil pending, the original is still the add's value.
    expect(original(step.state)).toBe('foil')
    expectModelInvariants(step.state, FLAT)
  })

  test('B3: re-adding a removed line restores the line the file has, note and position', () => {
    const state = binderState()
    const allocated = allocateCardId(removeEntry(state, 1).state)
    expect(allocated.outcome).toBe(1)
    const step = recordEvent(allocated.state, FLAT, {
      record: { action: 'add', cardName: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
    })

    expect(step.outcome.kind).toBe('cancelled')
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data).toEqual(state.baseline)
    expect(step.state.data[0]?.note).toBe('mint')
    // The id drawn for the re-add is the line's, which came back.
    expect(poolIds(step.state)).toEqual([1, 2])
    expectModelInvariants(step.state, FLAT)
  })

  test('restoring a finish while a pending set-printing also set it shows the replay', () => {
    let state = recordLatestEdit(binderState(), FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    ).state
    state = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetPrinting(
        changes,
        'Sol Ring',
        { set: 'c21', collectorNumber: '263', finish: 'etched' },
        { set: 'c21', collectorNumber: '263', finish: 'nonfoil' },
        2,
      ),
    ).state
    // Back to the on-disk finish: the pending set-finish goes, and the
    // set-printing's etched is what the file will hold.
    const step = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'nonfoil', 'nonfoil', 2),
    )

    expect(step.outcome.kind).toBe('cancelled')
    expect(step.state.data.find((e) => e.cardId === 2)?.finish).toBe('etched')
    expectModelInvariants(step.state, FLAT)
  })

  test('a latest-wins edit that replaces a pending one aimed elsewhere replays', () => {
    const data = flatEntries(
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 4 },
    )
    const target = { set: 'cmr', collectorNumber: '472' }
    const tx = createEditTransaction(
      stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT),
      FLAT,
    )
    tx.setPrinting('Sol Ring', target, 4)
    // No id: the transaction aims it at the name's first line, &3.
    tx.setPrinting('Sol Ring', { set: 'm21', collectorNumber: '252' })

    expectModelInvariants(tx.state, FLAT)
    expect(tx.data.map((e) => [e.cardId, e.set])).toEqual([
      [3, 'm21'],
      [4, 'cmr'],
    ])
  })
})

describe('structurallyEqual', () => {
  test('plain objects compare key by key, and a key holding undefined reads as absent', () => {
    expect(structurallyEqual({ a: 1, b: [1, { c: 'x' }] }, { b: [1, { c: 'x' }], a: 1 })).toBe(true)
    expect(structurallyEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(structurallyEqual({ a: 1 }, { a: 2 })).toBe(false)
    expect(structurallyEqual([1, 2], [2, 1])).toBe(false)
    expect(structurallyEqual([1], { 0: 1 })).toBe(false)
  })

  test('a Map, Set, Date or class instance is equal only to itself', () => {
    const map = new Map([[1, 'a']])
    expect(structurallyEqual(map, map)).toBe(true)
    expect(structurallyEqual(new Map([[1, 'a']]), new Map([[1, 'b']]))).toBe(false)
    expect(structurallyEqual(new Set([1]), new Set([2]))).toBe(false)
    expect(structurallyEqual(new Date(0), new Date(1))).toBe(false)
    class Point {
      constructor(readonly x: number) {}
    }
    expect(structurallyEqual(new Point(1), new Point(2))).toBe(false)
    expect(structurallyEqual(new Point(1), { x: 1 })).toBe(false)
  })
})

describe('line effects (D10, I1, I2)', () => {
  test('removing a flat entry releases its id, which the next add gets', () => {
    const step = removeEntry(binderState(), 1)

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [1] })
    expect(poolIds(step.state)).toEqual([2])
    expect(allocateCardId(step.state).outcome).toBe(1)
    expectModelInvariants(step.state, FLAT)
  })

  test('decrementing a deck line of quantity 2 releases nothing', () => {
    const deck = deckOf({ Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }] })
    const step = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Sol Ring', cardId: 1 },
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [] })
    expect(poolIds(step.state)).toEqual([1])
    expectModelInvariants(step.state, DECK)
  })

  test('B1: decrementing one of two lines of a card frees neither id', () => {
    const deck = deckOf({
      Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }],
      Sideboard: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
    })
    const step = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Sol Ring', cardId: 1 },
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [] })
    expect(step.state.data.sections.map((s) => s.cards[0]?.quantity)).toEqual([1, 1])
    // The next card added is given a number no line holds.
    expect(allocateCardId(step.state).outcome).toBe(3)
    expectModelInvariants(step.state, DECK)
  })

  test('taking a deck line’s last copy releases its id, which the next add gets', () => {
    const deck = deckOf({
      Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }],
      Sideboard: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
    })
    const step = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Sol Ring', cardId: 2 },
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [2] })
    expect(allocateCardId(step.state).outcome).toBe(2)
    expectModelInvariants(step.state, DECK)
  })

  test('an id a pending add still carries stays claimed after its line leaves (I2)', () => {
    // The add lands untagged; the tag edit tags the line; the removal carries
    // the tags, so it is not the add's opposite and both stay pending.
    let state = recordEvent(binderState(), FLAT, {
      record: { ...BRAINSTORM, cardId: 7 },
    }).state
    state = recordTags(state, FLAT, {
      cardName: 'Brainstorm',
      cardId: 7,
      tags: ['ramp'],
      currentTags: undefined,
    }).state
    const step = removeEntry(state, 7)

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [] })
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['add', 'add-tag', 'remove'])
    expect(poolIds(step.state)).toEqual([1, 2, 7])
    expectModelInvariants(step.state, FLAT)
  })
})

describe('staged art follows its line (I3)', () => {
  test('a removal drops the line’s staged art, and its undo brings it back', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.stageArt(2, BOLT_ART)
    tx.removeCard('Sol Ring', { set: 'c21', collectorNumber: '263', cardId: 2 })
    expect(stagedArtOf(tx.state.art, 2)).toBeUndefined()
    expectArtFollowsLines(tx.state, FLAT)

    tx.undo()
    expect(stagedArtOf(tx.state.art, 2)).toEqual(BOLT_ART)
    expectModelInvariants(tx.state, FLAT)
  })

  test('two removals in one gesture undo one at a time, each line with its own art', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.stageArt(1, RING)
    tx.stageArt(2, BOLT_ART)
    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 })
    expect(tx.data).toEqual([])

    tx.undo()
    expect(tx.data.map((e) => e.cardId)).toEqual([2])
    expect(stagedArtOf(tx.state.art, 2)).toEqual(BOLT_ART)
    expect(stagedArtOf(tx.state.art, 1)).toBeUndefined()
    expectModelInvariants(tx.state, FLAT)

    tx.undo()
    expect(tx.data.map((e) => e.cardId).sort()).toEqual([1, 2])
    expect(stagedArtOf(tx.state.art, 1)).toEqual(RING)
    expectModelInvariants(tx.state, FLAT)
  })

  test('art staged on an added line and then removed does not reach the card an import gives its id', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const id = tx.allocateId()
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: id })
    tx.stageArt(id, RING)
    // Removing it cancels the pending add; the line, and its art, leave.
    expect(
      tx.removeCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: id }).kind,
    ).toBe('cancelled')
    tx.importChanges([createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 40 })])

    expect(tx.data.find((e) => e.cardId === id)?.name).toBe('Ponder')
    expect(stagedArtOf(tx.state.art, id)).toBeUndefined()
    expectModelInvariants(tx.state, FLAT)
  })

  test('an import keeps art on an unchanged baseline line and drops art on an id that now names another card', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const id = tx.allocateId()
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: id })
    tx.stageArt(id, RING)
    tx.stageArt(2, BOLT_ART)
    const savedBefore = tx.state.art.saved
    // The import starts again from the baseline, and its own add lands on &3.
    tx.importChanges([createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 40 })])

    expect(tx.data.find((e) => e.cardId === id)?.name).toBe('Ponder')
    expect(stagedArtOf(tx.state.art, id)).toBeUndefined()
    expect(stagedArtOf(tx.state.art, 2)).toEqual(BOLT_ART)
    expect(tx.state.art.saved).toBe(savedBefore)
  })

  test('a restore keeps art on an unchanged baseline line and drops art on an id that now names another card', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    tx.stageArt(3, RING)
    tx.stageArt(2, BOLT_ART)
    tx.restore([createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 3 })])

    expect(stagedArtOf(tx.state.art, 3)).toBeUndefined()
    expect(stagedArtOf(tx.state.art, 2)).toEqual(BOLT_ART)
    expectModelInvariants(tx.state, FLAT)
  })

  test('an import that hands a saved-art id to another card stages a clear for it', () => {
    const load = flatLoad(
      flatEntries(...binderEntries(), {
        name: 'Brainstorm',
        set: 'ice',
        collectorNumber: '61',
        cardId: 3,
      }),
      { customArt: { '3': RING } },
    )
    const removal: ChangeEvent = {
      id: 'r',
      timestamp: 1,
      action: 'remove',
      cardName: 'Brainstorm',
      set: 'ice',
      collectorNumber: '61',
      cardId: 3,
    }
    const step = importChanges(stateOf(load, FLAT), FLAT, [
      removal,
      createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 40 }),
    ])

    expect(step.state.data.find((e) => e.cardId === 3)?.name).toBe('Ponder')
    expect(stagedArtOf(step.state.art, 3)).toBeNull()
    expectArtFollowsLines(step.state, FLAT)
  })

  test('an import clears saved art on an id the session had freed and the import reuses', () => {
    const load = flatLoad(binderEntries(), { customArt: { '2': RING } })
    // The session removed Sol Ring &2 before the import, so no line held 2.
    const removed = removeEntry(stateOf(load, FLAT), 2).state
    const removal: ChangeEvent = {
      id: 'r',
      timestamp: 1,
      action: 'remove',
      cardName: 'Sol Ring',
      set: 'c21',
      collectorNumber: '263',
      cardId: 2,
    }
    const step = importChanges(removed, FLAT, [
      removal,
      createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 40 }),
    ])

    expect(step.state.data.find((e) => e.cardId === 2)?.name).toBe('Ponder')
    expect(stagedArtOf(step.state.art, 2)).toBeNull()
    expectArtFollowsLines(step.state, FLAT)
  })

  test('a restore that brings back a removed baseline line leaves its saved art alone', () => {
    const load = flatLoad(binderEntries(), { customArt: { '2': RING } })
    const removed = removeEntry(stateOf(load, FLAT), 2).state
    const step = restoreSession(removed, FLAT, [
      createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 1 }),
    ])

    expect(step.state.data.find((e) => e.cardId === 2)?.name).toBe('Sol Ring')
    expect(step.state.art.staged.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })

  test('an import that leaves a saved-art id on the same card stages nothing', () => {
    const load = flatLoad(binderEntries(), { customArt: { '2': RING } })
    const step = importChanges(stateOf(load, FLAT), FLAT, [
      createAddChange('Ponder', { set: 'm12', collectorNumber: '73', cardId: 40 }),
    ])

    expect(step.state.data.find((e) => e.cardId === 2)?.name).toBe('Sol Ring')
    expect(step.state.art.staged.size).toBe(0)
    expectArtFollowsLines(step.state, FLAT)
  })

  test('undoing an add whose art was re-staged afterwards keeps the later art off the gone line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    tx.applyArtPlan([{ kind: 'set', cardId: 3, art: RING }], tx.changes.at(-1)?.id)
    // The art dialog re-stages the new line after the add.
    tx.stageArt(3, BOLT_ART)
    tx.undo()

    // The undo leaves the later edit alone, but the line it was for is gone.
    expect(stagedArtOf(tx.state.art, 3)).toBeUndefined()
    expectModelInvariants(tx.state, FLAT)
  })

  test('undoing a later edit leaves an add’s re-staged art standing on its line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    tx.applyArtPlan([{ kind: 'set', cardId: 3, art: RING }], tx.changes.at(-1)?.id)
    tx.stageArt(3, BOLT_ART)
    tx.setFinish('Sol Ring', 'foil', 2)
    tx.undo()

    expect(stagedArtOf(tx.state.art, 3)).toEqual(BOLT_ART)
  })
})

describe('undo', () => {
  test('nothing to undo leaves the state alone', () => {
    const state = binderState()
    const step = undo(state, FLAT)
    expect(step.outcome).toEqual({ kind: 'nothing-to-undo' })
    expect(step.state).toBe(state)
  })

  test('undoing a removal reclaims its &N, replays the line back, and hands back what it took', () => {
    const state = binderState()
    const { state: back, outcome } = undone(removeEntry(state, 1).state, FLAT)

    expect(outcome.claimedIds).toEqual([1])
    expect(outcome.releasedIds).toEqual([])
    expect(back.data).toEqual(state.baseline)
    expect(poolIds(back)).toEqual([1, 2])
    // The entry keeps the editor's card type: what the removal took is readable as-is.
    expect(outcome.entry.removedCardData?.note).toBe('mint')
    expectModelInvariants(back, FLAT)
  })

  test('undoing a move-from reclaims the card id, as undoing a removal does', () => {
    const moved = recordEvent(binderState(), FLAT, {
      record: { action: 'move-from', cardName: 'Sol Ring', cardId: 2, to: BINDER },
    })
    expect(moved.outcome).toMatchObject({ releasedIds: [2] })
    const { state, outcome } = undone(moved.state, FLAT)

    expect(outcome.claimedIds).toEqual([2])
    expect(poolIds(state)).toEqual([1, 2])
    expectModelInvariants(state, FLAT)
  })

  test('undoing an add frees its id', () => {
    const allocated = allocateCardId(binderState())
    const added = recordEvent(allocated.state, FLAT, { record: BRAINSTORM }).state
    const { state, outcome } = undone(added, FLAT)

    expect(outcome.releasedIds).toEqual([3])
    expect(poolIds(state)).toEqual([1, 2])
    expectModelInvariants(state, FLAT)
  })

  test('undoing an add whose line is still there (an increment) releases nothing', () => {
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Lightning Bolt', cardId: 4 }] })
    const added = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'add', cardName: 'Lightning Bolt', cardId: 4 },
    }).state
    const { state, outcome } = undone(added, DECK)

    expect(outcome.releasedIds).toEqual([])
    expect(state.data.sections[0]?.cards[0]?.quantity).toBe(1)
    expect(poolIds(state)).toEqual([4])
    expectModelInvariants(state, DECK)
  })

  test('restoring a decrement the line outlives (its cancelling add undone) releases nothing', () => {
    // Deck `&5 ×3`, decrement, then an add of the same line cancels the decrement.
    // Undoing that add brings the decrement back, but the line keeps two copies.
    const deck = deckOf({ Main: [{ quantity: 3, name: 'Lightning Bolt', cardId: 5 }] })
    const decremented = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Lightning Bolt', cardId: 5 },
    }).state
    const readded = recordEvent(decremented, DECK, {
      record: { action: 'add', cardName: 'Lightning Bolt', cardId: 5 },
    })
    expect(readded.outcome.kind).toBe('cancelled')
    const { state, outcome } = undone(readded.state, DECK)

    expect(outcome.releasedIds).toEqual([])
    expect(outcome.claimedIds).toEqual([])
    expect(state.data.sections[0]?.cards[0]?.quantity).toBe(2)
    expectModelInvariants(state, DECK)
  })

  test('undoing a move-to that merged onto a line still in the list releases nothing', () => {
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Lightning Bolt', cardId: 5 }] })
    const arrived = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'move-to', cardName: 'Lightning Bolt', cardId: 5, from: BINDER },
    }).state
    const { state, outcome } = undone(arrived, DECK)

    expect(outcome.releasedIds).toEqual([])
    expect(outcome.claimedIds).toEqual([])
    expectModelInvariants(state, DECK)
  })

  test('restoring a removal whose line is gone releases its id', () => {
    const allocated = allocateCardId(removeEntry(binderState(), 1).state)
    const readded = recordEvent(allocated.state, FLAT, {
      record: {
        action: 'add',
        cardName: 'Lightning Bolt',
        ...BOLT_PRINTING,
        cardId: allocated.outcome,
      },
    }).state
    const { state, outcome } = undone(readded, FLAT)

    expect(outcome.releasedIds).toEqual([1])
    expect(poolIds(state)).toEqual([2])
    expectModelInvariants(state, FLAT)
  })

  test('undoing a removal that cancelled a pending add reclaims the add’s id', () => {
    const added = recordEvent(allocateCardId(binderState()).state, FLAT, {
      record: BRAINSTORM,
    }).state
    const removed = recordEvent(added, FLAT, { record: { ...BRAINSTORM, action: 'remove' } })
    expect(removed.outcome).toMatchObject({ kind: 'cancelled', releasedIds: [3] })
    const { state, outcome } = undone(removed.state, FLAT)

    expect(outcome.claimedIds).toEqual([3])
    expect(state.data.map((e) => e.cardId)).toEqual([1, 2, 3])
    expect(poolIds(state)).toEqual([1, 2, 3])
    expectModelInvariants(state, FLAT)
  })

  test('one copy of a multi-copy deck add keeps the shared id until the last copy goes', () => {
    let state: EditorState<DeckData> = stateOf(deckLoad(deckOf({ Main: [] })), DECK)
    for (let copy = 0; copy < 3; copy++) {
      state = recordEvent(state, DECK, {
        record: { action: 'add', cardName: 'Bolt', cardId: 5 },
      }).state
    }
    const first = undone(state, DECK)
    expect(first.outcome.releasedIds).toEqual([])
    const second = undone(first.state, DECK)
    expect(second.outcome.releasedIds).toEqual([])
    const last = undone(second.state, DECK)
    expect(last.outcome.releasedIds).toEqual([5])
    expect(last.state.data.sections[0]?.cards).toEqual([])
    expectModelInvariants(last.state, DECK)
  })

  test('undoing a move-to releases its fresh destination id once no sibling still uses it', () => {
    let state: EditorState<DeckData> = stateOf(deckLoad(deckOf({ Main: [] })), DECK)
    for (let copy = 0; copy < 2; copy++) {
      state = recordEvent(state, DECK, {
        record: { action: 'move-to', cardName: 'Bolt', cardId: 50, from: BINDER },
      }).state
    }
    const first = undone(state, DECK)
    expect(first.outcome.releasedIds).toEqual([])
    const last = undone(first.state, DECK)
    expect(last.outcome.releasedIds).toEqual([50])
    expect(last.outcome.claimedIds).toEqual([])
    expectModelInvariants(last.state, DECK)
  })

  test('a move-from without a cardId touches neither side of the pool', () => {
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Bolt' }] })
    const moved = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'move-from', cardName: 'Bolt', to: BINDER },
    }).state
    const { outcome } = undone(moved, DECK)

    expect(outcome.claimedIds).toEqual([])
    expect(outcome.releasedIds).toEqual([])
  })

  test('undoing a pin that split a name-only line claims the restored line’s id', () => {
    // The swap wizard pins Sol Ring &5 from another list: one copy leaves the
    // name-only line (which goes) and lands on a fresh line.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 5 }] })
    const allocated = allocateCardId(stateOf<DeckData>(deckLoad(deck), DECK))
    const pinned = recordEvent(allocated.state, DECK, {
      record: {
        action: 'move-to',
        cardName: 'Sol Ring',
        set: 'c21',
        collectorNumber: '263',
        cardId: allocated.outcome,
        replacesCardId: 5,
        from: BINDER,
      },
    })
    expect(pinned.outcome).toMatchObject({ kind: 'recorded', releasedIds: [5] })
    const { state, outcome } = undone(pinned.state, DECK)

    expect(outcome.claimedIds).toEqual([5])
    expect(outcome.releasedIds).toEqual([allocated.outcome])
    expect(state.data.sections[0]?.cards).toMatchObject([{ name: 'Sol Ring', cardId: 5 }])
    expect(poolIds(state)).toEqual([5])
    expectModelInvariants(state, DECK)
  })

  test('a re-pin takes the first pin’s place, so the foil it allowed still replays after it', () => {
    // Pin, foil, re-pin. Appended, the new pin would replay after the foil, and
    // a foil with no printing before it is refused.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 9 }] })
    const pin = (set: string) => (changes: readonly ChangeEvent[]) =>
      consolidateSetPrinting(
        changes,
        'Sol Ring',
        { set, collectorNumber: '221' },
        { set: undefined, collectorNumber: undefined },
        9,
      )
    let state: EditorState<DeckData> = stateOf(deckLoad(deck), DECK)
    state = recordLatestEdit(state, DECK, pin('c19')).state
    state = recordLatestEdit(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 9),
    ).state
    const repinned = recordLatestEdit(state, DECK, pin('c20'))

    expect(repinned.outcome).toMatchObject({ kind: 'recorded', refused: [] })
    expect(withoutStamps(repinned.state.log.changes)).toMatchObject([
      { action: 'set-printing', set: 'c20' },
      { action: 'set-finish', finish: 'foil' },
    ])
    expect(DECK.findFinish(repinned.state.data, 'Sol Ring', 9)).toBe('foil')
    expectModelInvariants(repinned.state, DECK)
    // Undo returns the first pin, in its place.
    const { state: back } = undone(repinned.state, DECK)
    expect(withoutStamps(back.log.changes)).toMatchObject([
      { action: 'set-printing', set: 'c19' },
      { action: 'set-finish', finish: 'foil' },
    ])
    expect(DECK.findFinish(back.data, 'Sol Ring', 9)).toBe('foil')
    expectModelInvariants(back, DECK)
  })

  test('an edit of a re-added line leaves the removed line’s edit alone, and lands after the re-add', () => {
    // Sol Ring &2 nonfoil on disk: foil it, remove it, re-add it nonfoil (it
    // takes &2 back), foil the new line. The first set-finish is the removed
    // line's (it comes before the add that carries &2 again), so the new one
    // is appended after the re-add, where it takes effect.
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setFinish('Sol Ring', 'foil', 2)
    tx.removeCard('Sol Ring', { set: 'c21', collectorNumber: '263', finish: 'foil', cardId: 2 })
    const id = tx.allocateId()
    expect(id).toBe(2)
    tx.addCard('Sol Ring', { set: 'c21', collectorNumber: '263', finish: 'nonfoil', cardId: id })
    expect(tx.setFinish('Sol Ring', 'foil', 2)).toMatchObject({ kind: 'recorded', refused: [] })

    expect(tx.changes.map((c) => c.action)).toEqual(['set-finish', 'remove', 'add', 'set-finish'])
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('foil')
    expectModelInvariants(tx.state, FLAT)
  })

  test('a set-section given a hand-picked original stays after a section rename it would otherwise jump', () => {
    // In the first set-section's place, the move to C would create a C before
    // the rename turned B into a second one.
    // The consolidation is given the on-disk section B as the original, so the
    // move to C is a replacement (the transaction, which reads C as the
    // original, cancels instead: the case below).
    const deck = deckOf({ A: [], B: [{ quantity: 1, name: 'Sol Ring', cardId: 5 }] })
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(deck), DECK), DECK)
    tx.setSection('Sol Ring', 'A', 5)
    tx.addChange({ action: 'rename-section', section: 'B', newSection: 'C' })
    const step = recordLatestEdit(tx.state, DECK, (changes) =>
      consolidateSetSection(changes, 'Sol Ring', 'C', 'B', 5),
    )
    expect(step.outcome).toMatchObject({ kind: 'recorded' })

    const sections = step.state.data.sections.filter((section) => section.name === 'C')
    expect(sections).toHaveLength(1)
    expect(sections[0]?.cards).toMatchObject([{ name: 'Sol Ring', cardId: 5 }])
    expectModelInvariants(step.state, DECK)
  })

  test('moving a card into the section its own was renamed to cancels its pending move', () => {
    const deck = deckOf({ A: [], B: [{ quantity: 1, name: 'Sol Ring', cardId: 5 }] })
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(deck), DECK), DECK)
    tx.setSection('Sol Ring', 'A', 5)
    tx.addChange({ action: 'rename-section', section: 'B', newSection: 'C' })

    expect(tx.setSection('Sol Ring', 'C', 5).kind).toBe('cancelled')
    expect(tx.changes.map((c) => c.action)).toEqual(['rename-section'])
    expect(tx.data.sections.find((section) => section.name === 'C')?.cards).toMatchObject([
      { name: 'Sol Ring', cardId: 5 },
    ])
    expectModelInvariants(tx.state, DECK)
  })

  test('an edit of a line made after an id-less edit of its name leaves that edit, and is appended', () => {
    // A name-only foil (it lands on the first Ponder line), then a second
    // Ponder line under &3, then a foil for &3: the id-less event was made
    // before &3's line existed, so it is not &3's to replace; in its place the
    // new one would replay before &3 exists.
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Ponder', { set: 'm12', collectorNumber: '73' })
    const first = recordLatestEdit(tx.state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Ponder', 'foil', 'nonfoil'),
    )
    expect(first.outcome).toMatchObject({ kind: 'recorded' })
    const pondered = createEditTransaction(first.state, FLAT)
    const id = pondered.allocateId()
    pondered.addCard('Ponder', { set: 'lrw', collectorNumber: '79', cardId: id })
    const step = recordLatestEdit(pondered.state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Ponder', 'foil', 'nonfoil', id),
    )

    expect(step.outcome).toMatchObject({ kind: 'recorded', replaced: null, refused: [] })
    expect(step.state.log.changes.map((c) => c.action)).toEqual([
      'add',
      'set-finish',
      'add',
      'set-finish',
    ])
    expect(step.state.data.filter((e) => e.name === 'Ponder').map((e) => e.finish)).toEqual([
      'foil',
      'foil',
    ])
    expectModelInvariants(step.state, FLAT)
  })

  test('undo puts a replaced event back in front of its neighbour, past a dormant category event', () => {
    // Pending: Brainstorm's categories, a pin of Sol Ring &5. Foil &5, re-pin
    // it (in place), remove Brainstorm's last line (its categories go dormant
    // where they stand, first), undo the removal, undo the re-pin: the first
    // pin returns in front of the foil it allows, and the dormant event's
    // place at the head of the list does not move it.
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Brainstorm', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', cardId: 5 },
      ],
    })
    const pin = (set: string) => (changes: readonly ChangeEvent[]) =>
      consolidateSetPrinting(
        changes,
        'Sol Ring',
        { set, collectorNumber: '221' },
        { set: undefined, collectorNumber: undefined },
        5,
      )
    let state: EditorState<DeckData> = stateOf(deckLoad(deck), DECK)
    state = recordLatestEdit(state, DECK, (changes) =>
      consolidateSetCategories(changes, 'Brainstorm', ['Draw'], undefined),
    ).state
    state = recordLatestEdit(state, DECK, pin('c19')).state
    state = recordLatestEdit(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 5),
    ).state
    state = recordLatestEdit(state, DECK, pin('c20')).state
    const removed = recordEvent(state, DECK, {
      record: { action: 'remove', cardName: 'Brainstorm', cardId: 1 },
    })
    expect(removed.outcome.kind).toBe('recorded')
    expectModelInvariants(removed.state, DECK)
    expect(removed.state.log.changes[0]).toMatchObject({ action: 'set-categories' })
    expect(liveChangesOf(removed.state, DECK).map((c) => c.action)).toEqual([
      'set-printing',
      'set-finish',
      'remove',
    ])
    state = undone(removed.state, DECK).state
    const { state: back, outcome } = undone(state, DECK)

    expect(outcome.refused).toEqual([])
    expect(withoutStamps(back.log.changes)).toMatchObject([
      { action: 'set-categories', cardName: 'Brainstorm' },
      { action: 'set-printing', set: 'c19' },
      { action: 'set-finish', finish: 'foil' },
    ])
    expect(DECK.findFinish(back.data, 'Sol Ring', 5)).toBe('foil')
    expectModelInvariants(back, DECK)
  })

  test('a change the replay after an undo refuses is dropped and reported', () => {
    let state = recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state
    state = recordTags(state, FLAT, {
      cardName: 'Brainstorm',
      cardId: 3,
      tags: ['ramp'],
      currentTags: undefined,
    }).state
    state = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    ).state
    // The undo's replay runs through a reducer that will not take the tag.
    const { state: back, outcome } = undone(state, refusingOps('add-tag', 'no-target'))

    expect(outcome.refused).toMatchObject([{ change: { action: 'add-tag' }, reason: 'no-target' }])
    expect(back.log.changes.map((c) => c.action)).toEqual(['add'])
  })
})

describe('a cancel is taken only when the log without the cancelled change replays to the screen', () => {
  /** Bolt `&1` (LEA) and Bolt `&2` (M10) in Main, Sol Ring `&3`: no name-only Bolt line. */
  const deckTx = () =>
    createEditTransaction(
      stateOf<DeckData>(
        deckLoad(
          deckOf({
            Main: [
              { quantity: 1, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
              {
                quantity: 1,
                name: 'Lightning Bolt',
                set: 'm10',
                collectorNumber: '146',
                cardId: 2,
              },
              { quantity: 1, name: 'Sol Ring', cardId: 3 },
            ],
          }),
        ),
        DECK,
      ),
      DECK,
    )
  /** A name-only Bolt copy under a fresh id: a new line while no name-only line matches it. */
  const addNameOnly = (tx: EditTransaction<DeckData, unknown>) =>
    addCopies(tx, { cardName: 'Lightning Bolt', printing: {}, art: null, copies: 1 })
  /** Each Bolt line as `[cardId, quantity, language, tags]`. */
  const bolts = (deck: DeckData) =>
    deck.sections
      .flatMap((section) => section.cards)
      .filter((card) => card.name === 'Lightning Bolt')
      .map((card) => [card.cardId, card.quantity, card.language, card.tags])
  /** The pending list as `[action, cardId]`. */
  const pending = (tx: EditTransaction<DeckData, unknown>) =>
    tx.changes.map((change) => [change.action, 'cardId' in change ? change.cardId : undefined])

  test('[+ name-only, set-language &4, + name-only, − &4]: the removal is recorded, and undo brings &4 back in Japanese', () => {
    const tx = deckTx()
    addNameOnly(tx)
    expect(tx.setLanguage('Lightning Bolt', 'ja', 4).kind).toBe('recorded')
    addNameOnly(tx)
    // Cancelling the add would orphan the language edit: the removal is recorded instead.
    expect(tx.removeCard('Lightning Bolt', { cardId: 4 }).kind).toBe('recorded')

    expect(pending(tx)).toEqual([
      ['add', 4],
      ['set-language', 4],
      ['add', 5],
      ['remove', 4],
    ])
    expect(bolts(tx.data)).toEqual([
      [1, 1, undefined, undefined],
      [2, 1, undefined, undefined],
      [5, 1, undefined, undefined],
    ])
    expectModelInvariants(tx.state, DECK)

    expect(tx.undo().kind).toBe('undone')
    expect(bolts(tx.data)).toEqual([
      [1, 1, undefined, undefined],
      [2, 1, undefined, undefined],
      [4, 1, 'ja', undefined],
      [5, 1, undefined, undefined],
    ])
    expectModelInvariants(tx.state, DECK)
  })

  test('a removal whose cancel orphans nothing still cancels the add', () => {
    const tx = deckTx()
    addNameOnly(tx)
    expect(tx.removeCard('Lightning Bolt', { cardId: 4 }).kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
  })

  test('[+ name-only, tag Fire &4, + name-only, untag &4]: the tag is cancelled, and the two lines stay', () => {
    const tx = deckTx()
    addNameOnly(tx)
    expect(
      tx.setTags({ cardName: 'Lightning Bolt', cardId: 4, tags: ['Fire'], currentTags: undefined })
        .kind,
    ).toBe('recorded')
    // The tagged &4 does not merge the second copy: it is a line of its own.
    addNameOnly(tx)
    // Each add names its own line, so without the tag they still replay apart.
    expect(
      tx.setTags({ cardName: 'Lightning Bolt', cardId: 4, tags: [], currentTags: ['Fire'] }),
    ).toMatchObject({ kind: 'recorded', added: [] })

    expect(pending(tx)).toEqual([
      ['add', 4],
      ['add', 5],
    ])
    expect(bolts(tx.data)).toEqual([
      [1, 1, undefined, undefined],
      [2, 1, undefined, undefined],
      [4, 1, undefined, undefined],
      [5, 1, undefined, undefined],
    ])
    expectModelInvariants(tx.state, DECK)

    expect(tx.undo().kind).toBe('undone')
    expect(bolts(tx.data)).toEqual([
      [1, 1, undefined, undefined],
      [2, 1, undefined, undefined],
      [4, 1, undefined, ['Fire']],
      [5, 1, undefined, undefined],
    ])
    expectModelInvariants(tx.state, DECK)
  })
})

describe('recordTags', () => {
  test('applies the per-tag delta and records one event per tag', () => {
    const step = recordTags(binderState(), FLAT, {
      cardName: 'Sol Ring',
      cardId: 2,
      tags: ['ramp', 'staple'],
      currentTags: undefined,
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', cancelled: [] })
    expect(step.state.data.find((e) => e.cardId === 2)?.tags).toEqual(['ramp', 'staple'])
    expect(withoutStamps(step.state.log.changes)).toEqual([
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'ramp', cardId: 2 },
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'staple', cardId: 2 },
    ])
    expect(step.state.log.undoStack).toHaveLength(2)
    expectModelInvariants(step.state, FLAT)
  })

  test('taking back a tag added this session cancels its pending add', () => {
    const edit = { cardName: 'Sol Ring', cardId: 2 }
    const tagged = recordTags(binderState(), FLAT, {
      ...edit,
      tags: ['ramp'],
      currentTags: undefined,
    }).state
    const step = recordTags(tagged, FLAT, { ...edit, tags: [], currentTags: ['ramp'] })

    expect(step.outcome).toMatchObject({ kind: 'recorded', added: [] })
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data.find((e) => e.cardId === 2)?.tags).toBeUndefined()
  })

  test('a tag edit for a card the list does not hold is refused whole', () => {
    const state = binderState()
    const step = recordTags(state, FLAT, {
      cardName: 'Ghost Card',
      tags: ['ramp'],
      currentTags: undefined,
    })

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'no-target' })
    expect(step.state).toBe(state)
  })

  test('a miss on a later tag keeps the earlier ones off the data too', () => {
    // The edit's `add-tag` applies first, then its `remove-tag` misses.
    const ops = refusingOps('remove-tag', 'no-target')
    const state = binderState(ops)
    const step = recordTags(state, ops, {
      cardName: 'Sol Ring',
      cardId: 2,
      tags: ['draw'],
      currentTags: ['staple'],
    })

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'no-target' })
    expect(step.state).toBe(state)
  })

  test('the same set in another order changes nothing', () => {
    const state = binderState()
    const step = recordTags(state, FLAT, {
      cardName: 'Sol Ring',
      cardId: 2,
      tags: ['b', 'a'],
      currentTags: ['a', 'b'],
    })

    expect(step.outcome).toEqual({ kind: 'unchanged' })
    expect(step.state).toBe(state)
  })
})

describe('refused replays and per-line tag edits', () => {
  test('a pending foil the deck reducer refuses on a line with no printing is reported and dropped', () => {
    // The case a refused replay exists for: the set-printing that pinned the
    // card is gone (undone, or never restored), so the set-finish that relied
    // on it can no longer apply to the on-disk line.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 9 }] })
    const setFoil = {
      id: 'c-foil',
      timestamp: 1,
      action: 'set-finish',
      cardName: 'Sol Ring',
      cardId: 9,
      finish: 'foil',
    } as const satisfies ChangeEvent
    const step = restoreSession(stateOf<DeckData>(deckLoad(deck), DECK), DECK, [setFoil])

    expect(step.outcome).toEqual({
      kind: 'restored',
      restored: 0,
      refused: [{ change: setFoil, reason: 'needs-printing' }],
    })
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data.sections[0]?.cards[0]?.finish).toBeUndefined()
    expectModelInvariants(step.state, DECK)
  })

  test('a tag edit aimed at one of two same-name lines by its id leaves the other’s tags', () => {
    const tx = createEditTransaction(
      stateOf(
        flatLoad(
          flatEntries(
            { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1, tags: ['old'] },
            { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2, tags: ['old'] },
          ),
        ),
        FLAT,
      ),
      FLAT,
    )
    tx.setTags({ cardName: 'Sol Ring', cardId: 1, tags: ['ramp'], currentTags: ['old'] })

    expect(tx.changes.map((change) => change.action)).toEqual(['add-tag', 'remove-tag'])
    expect(tx.data.map((entry) => [entry.cardId, entry.tags])).toEqual([
      [1, ['ramp']],
      [2, ['old']],
    ])
    // Setting the line's tags back cancels both pending events.
    tx.setTags({ cardName: 'Sol Ring', cardId: 1, tags: ['old'], currentTags: ['ramp'] })
    expect(tx.changes).toEqual([])
    expect(tx.data.map((entry) => entry.tags)).toEqual([['old'], ['old']])
  })
})

describe('importChanges', () => {
  test('re-targets ids, rebuilds the pool from the imported lines, and reports conflicts', () => {
    const step = importChanges(binderState(), FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 }),
      {
        id: 'r',
        timestamp: 1,
        action: 'remove',
        cardName: 'Sol Ring',
        set: 'c21',
        collectorNumber: '263',
        cardId: 2,
      },
      createSetLanguageChange('Ghost Card', { language: 'ja', cardId: 77 }),
    ])

    expect(step.outcome).toMatchObject({
      kind: 'imported',
      loaded: 2,
      conflicts: [
        { change: { action: 'set-language', cardName: 'Ghost Card' }, reason: 'target-not-found' },
      ],
      addedCardNames: ['Brainstorm'],
    })
    // The add lands under the next free id (3), not the exported 40.
    expect(step.state.data.find((e) => e.name === 'Brainstorm')?.cardId).toBe(3)
    expect(step.state.data.some((e) => e.name === 'Sol Ring')).toBe(false)
    expect(poolIds(step.state)).toEqual([1, 3])
    expect(step.state.log.undoStack).toEqual([])
    expectModelInvariants(step.state, FLAT)
  })

  test('ends on the replay: an edit re-aimed onto a line the import removed is dropped and reported', () => {
    // The bundle adds a Bolt (exported &40), removes it, then edits it. The
    // re-target follows &40 to the line the add made, which the removal took:
    // by name, the edit would land on the binder's Bolt &1.
    const step = importChanges(binderState(), FLAT, [
      createAddChange('Lightning Bolt', { set: 'm10', collectorNumber: '146', cardId: 40 }),
      {
        id: 'r',
        timestamp: 1,
        action: 'remove',
        cardName: 'Lightning Bolt',
        set: 'm10',
        collectorNumber: '146',
        cardId: 40,
      },
      createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 40 }),
    ])

    expect(step.outcome).toMatchObject({
      kind: 'imported',
      loaded: 2,
      conflicts: [
        {
          change: { action: 'set-language', cardName: 'Lightning Bolt' },
          reason: 'target-not-found',
        },
      ],
    })
    expect(step.state.data.find((e) => e.cardId === 1)?.language).toBe('en')
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['add', 'remove'])
    expectModelInvariants(step.state, FLAT)
  })

  test('an edit of a copy merged onto a line without an id is a conflict, and no other line changes', () => {
    // Bolt `&1` (LEA) and a name-only Bolt without an id. The bundle's
    // name-only copy (exported &40) merges onto the id-less line, so the edit
    // that follows loses its id: by name it would reach &1.
    const state = stateOf<DeckData>(
      deckLoad(
        deckOf({
          Main: [
            { quantity: 1, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
            { quantity: 1, name: 'Lightning Bolt' },
          ],
        }),
      ),
      DECK,
    )
    const step = importChanges(state, DECK, [
      createAddChange('Lightning Bolt', { cardId: 40 }),
      createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 40 }),
    ])

    expect(step.outcome).toMatchObject({
      kind: 'imported',
      loaded: 1,
      conflicts: [
        {
          change: { action: 'set-language', cardName: 'Lightning Bolt' },
          reason: 'target-not-found',
        },
      ],
    })
    const bolts = step.state.data.sections.flatMap((s) => s.cards)
    expect(bolts.map((c) => [c.cardId, c.quantity, c.language])).toEqual([
      [1, 1, undefined],
      [undefined, 2, undefined],
    ])
    expectModelInvariants(step.state, DECK)
  })

  describe('a deck removal whose id is gone', () => {
    const M10_PRINTING = { set: 'm10', collectorNumber: '146' } as const
    const removal: ChangeEvent = {
      id: 'r',
      timestamp: 1,
      action: 'remove',
      cardName: 'Lightning Bolt',
      ...M10_PRINTING,
      cardId: 9,
    }
    const bolt = (cardId: number, quantity: number, printing: object): Card => ({
      quantity,
      name: 'Lightning Bolt',
      ...printing,
      cardId,
    })
    // The re-aim does not narrow by board or section: only the printing a
    // removal records tells its line apart.
    test.each([
      [
        'goes to the section holding its printing',
        { Main: [bolt(1, 4, BOLT_PRINTING)], Sideboard: [bolt(2, 2, M10_PRINTING)] },
        { loaded: 1, conflicts: [] },
        [
          ['Main', [[1, 4]]],
          ['Sideboard', [[2, 1]]],
        ],
      ],
      [
        'is a conflict when two sections hold its printing',
        { Main: [bolt(1, 4, M10_PRINTING)], Sideboard: [bolt(2, 2, M10_PRINTING)] },
        { loaded: 0, conflicts: [{ change: removal, reason: 'target-not-found' }] },
        [
          ['Main', [[1, 4]]],
          ['Sideboard', [[2, 2]]],
        ],
      ],
    ])('%s', (_name, sections, outcome, after) => {
      const state = stateOf<DeckData>(deckLoad(deckOf(sections)), DECK)
      const step = importChanges(state, DECK, [removal])

      expect(step.outcome).toMatchObject({ kind: 'imported', ...outcome })
      expect(
        step.state.data.sections.map((s) => [s.name, s.cards.map((c) => [c.cardId, c.quantity])]),
      ).toEqual(after)
      expectModelInvariants(step.state, DECK)
    })
  })

  test('replaces pending edits: the old log and undo stack go, and a reused id is the new card’s', () => {
    const pending = removeEntry(binderState(), 2).state
    const step = importChanges(pending, FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 }),
    ])

    expect(changeCardNames(step.state.log.changes)).toEqual(['Brainstorm'])
    expect(step.state.log.undoStack).toEqual([])
    expect(step.state.data.map((e) => [e.name, e.cardId])).toEqual([
      ['Lightning Bolt', 1],
      ['Sol Ring', 2],
      ['Brainstorm', 3],
    ])
    expectModelInvariants(step.state, FLAT)
  })

  test('counts the loaded set-categories whose card has no line as dormant', () => {
    const step = importChanges(binderState(), FLAT, [
      createSetCategoriesChange('Sol Ring', ['Ramp']),
      createSetCategoriesChange('Ghost Card', ['Burn']),
      {
        id: 'r',
        timestamp: 1,
        action: 'remove',
        cardName: 'Lightning Bolt',
        ...BOLT_PRINTING,
        cardId: 1,
      },
      createSetCategoriesChange('Lightning Bolt', ['Burn']),
    ])

    // Ghost Card never had a line and Bolt's only line is removed: both of
    // their category events are loaded, and neither is a pending change.
    expect(step.outcome).toMatchObject({ kind: 'imported', loaded: 4, dormant: 2 })
    expect(liveChangesOf(step.state, FLAT)).toHaveLength(2)
    // Dormant, not dropped: every loaded event is in the pending list.
    expect(changeCardNames(step.state.log.changes)).toEqual([
      'Sol Ring',
      'Ghost Card',
      'Lightning Bolt',
      'Lightning Bolt',
    ])
    expectModelInvariants(step.state, FLAT)
  })

  test('counts nothing dormant when every loaded event has its card', () => {
    const step = importChanges(binderState(), FLAT, [
      createSetCategoriesChange('Sol Ring', ['Ramp']),
    ])
    expect(step.outcome).toMatchObject({ kind: 'imported', loaded: 1, dormant: 0 })
  })

  test('matches a card’s category event by its folded name', () => {
    const step = importChanges(binderState(), FLAT, [
      createSetCategoriesChange('SOL RING', ['Ramp']),
    ])
    expect(step.outcome).toMatchObject({ kind: 'imported', loaded: 1, dormant: 0 })
  })

  test('a category event before the add that brings its card is not dormant', () => {
    const step = importChanges(binderState(), FLAT, [
      createSetCategoriesChange('Brainstorm', ['Draw']),
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 }),
    ])
    // Dormancy is read off the data the import leaves: Brainstorm has a line.
    expect(step.outcome).toMatchObject({ kind: 'imported', loaded: 2, dormant: 0 })
    expect(liveChangesOf(step.state, FLAT)).toHaveLength(2)
  })

  test('keeps the id an imported copy that merged onto a deck line carries', () => {
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
      ],
    })
    const step = importChanges(stateOf<DeckData>(deckLoad(deck), DECK), DECK, [
      createAddChange('Lightning Bolt', { set: 'lea', collectorNumber: '161', cardId: 40 }),
    ])

    expect(step.state.data.sections[0]?.cards).toMatchObject([{ quantity: 2, cardId: 1 }])
    expectModelInvariants(step.state, DECK)
  })

  test('is refused while a save is out', () => {
    const begun = beginSave(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state, FLAT)
    const step = importChanges(begun.state, FLAT, [createAddChange('Ponder', {})])
    expect(step.outcome).toEqual({ kind: 'refused', reason: 'saving' })
    expect(step.state).toBe(begun.state)
  })

  test('cannot hand a saved line’s id to another card: refused while saving, then numbered past it', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 6 })
    const begun = beginSave(tx.state, FLAT)
    if (begun.outcome.kind !== 'ready') throw new Error('expected a ticket')
    const forest = [createAddChange('Forest', { set: 'm21', collectorNumber: '274', cardId: 6 })]
    expect(importChanges(begun.state, FLAT, forest).outcome).toEqual({
      kind: 'refused',
      reason: 'saving',
    })
    const settled = settleSave(
      begun.state,
      FLAT,
      begun.outcome.ticket,
      {
        kind: 'saved',
        contentHash: 'h1',
        linesCombined: [],
        effects: [saveEffect('added', 6)],
        prunedCategories: [],
      },
      NO_ART_FLUSH,
    ).state
    const step = importChanges(settled, FLAT, forest)

    expect(step.state.data.find((e) => e.name === 'Forest')?.cardId).not.toBe(6)
    expectModelInvariants(step.state, FLAT)
  })
})

describe('importableCount', () => {
  /** A bolt line `&1` and a name-only bolt with no id, as a deck. */
  const deckWithIdlessBolt = (): EditorState<DeckData, unknown> =>
    stateOf<DeckData>(
      deckLoad(
        deckOf({
          Main: [
            { quantity: 1, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
            { quantity: 1, name: 'Lightning Bolt' },
          ],
        }),
      ),
      DECK,
    )

  /** One import: the list it lands on, what it carries, and the badge it leaves. */
  type Row = {
    name: string
    count: () => { counted: number; badge: number }
    expected: number
  }

  /** The count, and the badge the import itself leaves, for a flat list. */
  const flat =
    (state: () => FlatState, changes: () => ChangeEvent[]) =>
    (): { counted: number; badge: number } => {
      const base = state()
      return {
        counted: importableCount(base, FLAT, changes()),
        badge: liveChangesOf(importChanges(base, FLAT, changes()).state, FLAT).length,
      }
    }

  const rows: Row[] = [
    {
      name: 'an add and a category event',
      count: flat(binderState, () => [
        createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 }),
        createSetCategoriesChange('Sol Ring', ['Ramp']),
      ]),
      expected: 2,
    },
    {
      name: 'a removal, and a category event for the card it removes (dormant)',
      count: flat(binderState, () => [
        createRemoveChange('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 }),
        createSetCategoriesChange('Lightning Bolt', ['Burn']),
      ]),
      expected: 1,
    },
    { name: 'no changes', count: flat(binderState, () => []), expected: 0 },
    {
      name: 'only a change aimed at a card the list lacks',
      count: flat(binderState, () => [
        createSetLanguageChange('Ghost Card', { language: 'ja', cardId: 77 }),
      ]),
      expected: 0,
    },
    {
      name: 'only a category event whose card has no line',
      count: flat(binderState, () => [createSetCategoriesChange('Ghost Card', ['Burn'])]),
      expected: 0,
    },
    {
      name: 'only a deck event, on a flat list',
      count: flat(binderState, () => [createSetCommanderChange('Sol Ring', { cardId: 2 })]),
      expected: 0,
    },
    {
      name: 'pending edits in the state: the import replaces them',
      count: flat(
        () => removeEntry(binderState(), 2).state,
        () => [createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 })],
      ),
      expected: 1,
    },
    {
      name: 'a line edit that lost its id',
      count: () => {
        const changes = [
          createAddChange('Lightning Bolt', { cardId: 40 }),
          createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 40 }),
        ]
        const base = deckWithIdlessBolt()
        return {
          counted: importableCount(base, DECK, changes),
          badge: liveChangesOf(importChanges(base, DECK, changes).state, DECK).length,
        }
      },
      expected: 1,
    },
  ]

  for (const row of rows) {
    test(`${row.name}: counts what the import leaves on the badge`, () => {
      const { counted, badge } = row.count()
      expect(counted).toBe(row.expected)
      expect(counted).toBe(badge)
    })
  }

  test('is zero while a save is out', () => {
    const begun = beginSave(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state, FLAT)
    expect(importableCount(begun.state, FLAT, [createAddChange('Ponder', {})])).toBe(0)
  })

  test('changes nothing in the state it counts against', () => {
    const state = deepFreeze(removeEntry(binderState(), 2).state)
    const before = structuredClone(state)
    importableCount(state, FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 40 }),
      createRemoveChange('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 }),
      createSetCategoriesChange('Lightning Bolt', ['Burn']),
    ])
    expect(state).toEqual(before)
  })
})

describe('restoreSession', () => {
  test('keeps every id verbatim, drops what the replay refuses, and seeds the pool from the replay', () => {
    const step = restoreSession(binderState(), FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 7 }),
      createSetLanguageChange('Ghost Card', { language: 'ja', cardId: 77 }),
    ])

    expect(step.outcome).toMatchObject({
      kind: 'restored',
      restored: 1,
      refused: [{ change: { cardName: 'Ghost Card' } }],
    })
    expect(step.state.data.find((e) => e.name === 'Brainstorm')?.cardId).toBe(7)
    expect(changeCardNames(step.state.log.changes)).toEqual(['Brainstorm'])
    // The refused change's id names nothing: it is not held.
    expect(poolIds(step.state)).toEqual([1, 2, 7])
    expectModelInvariants(step.state, FLAT)
  })

  test('replaces a non-empty log', () => {
    const pending = removeEntry(binderState(), 2).state
    const step = restoreSession(pending, FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 }),
    ])

    expect(changeCardNames(step.state.log.changes)).toEqual(['Brainstorm'])
    expect(step.state.data.some((e) => e.name === 'Sol Ring')).toBe(true)
    expectModelInvariants(step.state, FLAT)
  })

  test('replays in order, so a change an earlier one made possible applies', () => {
    // A foil token needs a printing; the pin before it supplies one.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 9 }] })
    const step = restoreSession(stateOf(deckLoad(deck), DECK), DECK, [
      {
        id: 'p',
        timestamp: 1,
        action: 'set-printing',
        cardName: 'Sol Ring',
        cardId: 9,
        set: 'c19',
        collectorNumber: '221',
      },
      {
        id: 'f',
        timestamp: 2,
        action: 'set-finish',
        cardName: 'Sol Ring',
        cardId: 9,
        finish: 'foil',
      },
    ])

    expect(step.outcome).toEqual({ kind: 'restored', restored: 2, refused: [] })
    expect(step.state.data.sections[0]?.cards[0]?.finish).toBe('foil')
  })

  test('an empty list restores nothing and keeps the state', () => {
    const state = binderState()
    const step = restoreSession(state, FLAT, [])
    expect(step.outcome).toEqual({ kind: 'restored', restored: 0, refused: [] })
    expect(step.state).toBe(state)
  })

  test('is refused while a save is out', () => {
    const begun = beginSave(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state, FLAT)
    expect(restoreSession(begun.state, FLAT, [createAddChange('Ponder', {})]).outcome).toEqual({
      kind: 'refused',
      reason: 'saving',
    })
  })
})

describe('replayApply: a card event applies only where every line under its id is its card', () => {
  /** Bolt `&1` and Opt `&2`. */
  const boltAndOpt = () =>
    flatEntries(
      { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
      { name: 'Opt', set: 'xln', collectorNumber: '65', cardId: 2 },
    )

  /** Replay `change` over `data`, collecting the misses. */
  function replayOne<TData>(ops: EditorModelOps<TData>, data: TData, change: ChangeEvent) {
    const misses: MissReason[] = []
    const after = replayApply(ops)(data, change, { onMiss: (miss) => misses.push(miss) })
    return { after, misses }
  }

  /** A remove, a set-finish and a move-from of Lightning Bolt under `cardId`. */
  const boltEdits = (cardId: number): ChangeEvent[] => [
    createRemoveChange('Lightning Bolt', { cardId }),
    createSetFinishChange('Lightning Bolt', { finish: 'foil', cardId }),
    createMoveFromChange('Lightning Bolt', { cardId, to: BINDER }),
  ]

  /** Replaying each of `changes` over `data` is refused as not applicable, and leaves `data`. */
  function expectRefused<TData>(ops: EditorModelOps<TData>, data: TData, changes: ChangeEvent[]) {
    for (const change of changes) {
      const { after, misses } = replayOne(ops, data, change)
      expect({ action: change.action, misses }).toEqual({
        action: change.action,
        misses: ['not-applicable'],
      })
      expect(after).toBe(data)
    }
  }

  test('refuses a remove, a set-finish and a move-from whose id names another card', () => {
    expectRefused(FLAT, boltAndOpt(), boltEdits(2))
  })

  test('refuses them when one of two lines under the id is its card and the other is not', () => {
    const flat = flatEntries(
      { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 2 },
      { name: 'Opt', set: 'xln', collectorNumber: '65', cardId: 2 },
    )
    const deck = deckOf({
      Main: [{ quantity: 2, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 2 }],
      Sideboard: [{ quantity: 1, name: 'Opt', set: 'xln', collectorNumber: '65', cardId: 2 }],
    })
    expectRefused(FLAT, flat, boltEdits(2))
    expectRefused(DECK, deck, boltEdits(2))
  })

  test('applies when every line under the id is its card', () => {
    const { after, misses } = replayOne(
      FLAT,
      boltAndOpt(),
      createRemoveChange('Opt', { set: 'xln', collectorNumber: '65', cardId: 2 }),
    )
    expect(misses).toEqual([])
    expect(after.map((e) => e.name)).toEqual(['Lightning Bolt'])
  })

  test('leaves an add, a move-to and an event without an id to the reducer', () => {
    const deck = deckOf({
      Main: [
        { quantity: 2, name: 'Lightning Bolt', cardId: 1 },
        { quantity: 1, name: 'Opt', cardId: 2 },
      ],
    })
    for (const change of [
      createAddChange('Shock', { cardId: 2 }),
      createMoveToChange('Shock', { cardId: 2, from: BINDER }),
      createRemoveChange('Opt'),
    ]) {
      const reduced = DECK.applyChange(deck, change, {})
      expect(replayOne(DECK, deck, change).after).toEqual(reduced)
    }
  })
})

describe('resumeSession', () => {
  const BOLT = { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 } as const
  const SECOND_BOLT = {
    name: 'Lightning Bolt',
    set: 'm10',
    collectorNumber: '146',
    cardId: 2,
  } as const
  const SOL = { name: 'Sol Ring', ...SOL_PRINTING, cardId: 3 } as const
  const OPT = { name: 'Opt', set: 'xln', collectorNumber: '65' } as const

  const loadFlat = (data: FlatData) => stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT)

  /** The removal of Bolt `&2` (M10), remembered against Bolt `&1`, Bolt `&2` and Sol Ring `&3`. */
  function removedSecondBolt(): RememberedSession<FlatData> {
    const loaded = loadFlat(flatEntries(BOLT, SECOND_BOLT, SOL))
    return {
      changes: removeEntry(loaded, 2).state.log.changes,
      baseline: loaded.baseline,
      listLabels: loaded.listLabels,
    }
  }

  test('over the same lines, parsed again or in another order: verbatim, every id as recorded', () => {
    const remembered = removedSecondBolt()
    for (const data of [flatEntries(BOLT, SECOND_BOLT, SOL), flatEntries(SOL, BOLT, SECOND_BOLT)]) {
      const step = resumeSession(loadFlat(data), FLAT, remembered)

      expect(step.outcome).toEqual({ kind: 'resumed', how: 'verbatim', restored: 1, refused: [] })
      expect(step.state.log.changes).toEqual(remembered.changes)
      expect(step.state.data.map((e) => e.cardId).sort()).toEqual([1, 3])
      expectModelInvariants(step.state, FLAT)
    }
  })

  test('over a list whose number now names another card: the removal is a conflict, every line kept', () => {
    // `&2` is Opt now: replayed by id, the removal would take Opt. By name, the
    // one Bolt line left is LEA, not the M10 copy that was removed.
    const remembered = removedSecondBolt()
    const [removal] = remembered.changes
    const step = resumeSession(
      loadFlat(flatEntries(BOLT, { ...OPT, cardId: 2 }, SOL)),
      FLAT,
      remembered,
    )

    expect(step.outcome).toEqual({
      kind: 'resumed',
      how: 're-aimed',
      restored: 0,
      conflicts: [{ change: removal!, reason: 'target-not-found' }],
    })
    expect(step.state.data.map((e) => [e.name, e.cardId])).toEqual([
      ['Lightning Bolt', 1],
      ['Opt', 2],
      ['Sol Ring', 3],
    ])
    expect(step.state.log.changes).toEqual([])
    expectModelInvariants(step.state, FLAT)
  })

  test('over a list whose removed copy moved to another number: re-aimed to it, the other printing kept', () => {
    // `&2` is Opt now and the M10 Bolt sits at `&4`: the removal follows the
    // printing it records, not the first Bolt line.
    const step = resumeSession(
      loadFlat(flatEntries(BOLT, { ...OPT, cardId: 2 }, SOL, { ...SECOND_BOLT, cardId: 4 })),
      FLAT,
      removedSecondBolt(),
    )

    expect(step.outcome).toEqual({ kind: 'resumed', how: 're-aimed', restored: 1, conflicts: [] })
    expect(step.state.data.map((e) => [e.name, e.set, e.cardId])).toEqual([
      ['Lightning Bolt', 'lea', 1],
      ['Opt', 'xln', 2],
      ['Sol Ring', SOL.set, 3],
    ])
    expect(step.state.log.changes).toMatchObject([
      { action: 'remove', cardName: 'Lightning Bolt', set: 'm10', cardId: 4 },
    ])
    expectModelInvariants(step.state, FLAT)
  })

  test('over a list without its card: re-aimed, and what it could not place is reported', () => {
    const remembered = removedSecondBolt()
    const step = resumeSession(loadFlat(flatEntries({ ...OPT, cardId: 2 }, SOL)), FLAT, remembered)

    expect(step.outcome).toMatchObject({ kind: 'resumed', how: 're-aimed', restored: 0 })
    if (step.outcome.kind !== 'resumed' || step.outcome.how !== 're-aimed') return
    expect(step.outcome.conflicts.map((conflict) => conflict.change)).toEqual([
      ...remembered.changes,
    ])
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data.map((e) => e.name)).toEqual(['Opt', 'Sol Ring'])
  })

  test('over a list that changed in any other way: re-aimed', () => {
    const remembered = removedSecondBolt()
    const changed: [string, FlatData][] = [
      ['a line gone', flatEntries(BOLT, SOL)],
      ['a new line', flatEntries(BOLT, SECOND_BOLT, SOL, { ...OPT, cardId: 4 })],
      ['an id-less line gained', flatEntries(BOLT, SECOND_BOLT, SOL, OPT)],
      [
        'a second line of another card under &3',
        flatEntries(BOLT, SECOND_BOLT, SOL, { ...OPT, cardId: 3 }),
      ],
    ]
    for (const [name, data] of changed) {
      const step = resumeSession(loadFlat(data), FLAT, remembered)
      expect({ name, how: step.outcome.kind === 'resumed' ? step.outcome.how : null }).toEqual({
        name,
        how: 're-aimed',
      })
    }
  })

  test('over a deck whose line changed its quantity or section, or shares its number: re-aimed', () => {
    const bolt = { quantity: 2, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 } as const
    const sol = { quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 3 } as const
    const loaded = stateOf<DeckData, unknown>(deckLoad(deckOf({ Main: [bolt, sol] })), DECK)
    const tx = createEditTransaction(loaded, DECK)
    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })
    const remembered: RememberedSession<DeckData> = {
      changes: tx.state.log.changes,
      baseline: loaded.baseline,
      listLabels: loaded.listLabels,
    }
    const changed: [string, DeckData][] = [
      ['a quantity changed', deckOf({ Main: [{ ...bolt, quantity: 3 }, sol] })],
      ['a line moved to another section', deckOf({ Main: [sol], Sideboard: [bolt] })],
      [
        'a second line of another card under &1',
        deckOf({ Main: [bolt, sol], Sideboard: [{ quantity: 1, ...OPT, cardId: 1 }] }),
      ],
    ]
    for (const [name, data] of changed) {
      const fresh = stateOf<DeckData, unknown>(deckLoad(data), DECK)
      const step = resumeSession(fresh, DECK, remembered)
      expect({ name, how: step.outcome.kind === 'resumed' ? step.outcome.how : null }).toEqual({
        name,
        how: 're-aimed',
      })
    }
  })

  test('over the same deck lines under other default labels: re-aimed', () => {
    // A deck line carries no labels: whether an add merges onto it compares
    // the add's labels with the list's default.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 1 }] })
    const loaded = stateOf<DeckData, unknown>(deckLoad(deck), DECK)
    const tx = createEditTransaction(loaded, DECK)
    tx.addCard('Sol Ring', { ...SOL_PRINTING, cardId: 1 })
    const remembered: RememberedSession<DeckData> = {
      changes: tx.state.log.changes,
      baseline: loaded.baseline,
      listLabels: loaded.listLabels,
    }
    const same = resumeSession(stateOf(deckLoad(deck), DECK), DECK, remembered)
    expect(same.outcome).toMatchObject({ kind: 'resumed', how: 'verbatim' })
    const relabelled = stateOf<DeckData, unknown>(deckLoad(deck, { labels: ['proxy'] }), DECK)
    const step = resumeSession(relabelled, DECK, remembered)
    expect(step.outcome).toMatchObject({ kind: 'resumed', how: 're-aimed' })
  })

  test('a deck `+` on a pinned line, resumed over the line with fewer copies: re-aimed onto that line', () => {
    const bolt = { quantity: 3, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 9 } as const
    const sol = { quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 3 } as const
    const loaded = stateOf<DeckData, Card>(deckLoad(deckOf({ Main: [bolt, sol] })), DECK)
    const tx = createEditTransaction(loaded, DECK)
    expect(incrementDeckCard(tx, 'Lightning Bolt', 9).kind).toBe('recorded')
    const remembered: RememberedSession<DeckData> = {
      changes: tx.state.log.changes,
      baseline: loaded.baseline,
      listLabels: loaded.listLabels,
    }
    const fresh = stateOf<DeckData, unknown>(
      deckLoad(deckOf({ Main: [{ ...bolt, quantity: 2 }, sol] })),
      DECK,
    )
    const step = resumeSession(fresh, DECK, remembered)

    expect(step.outcome).toEqual({ kind: 'resumed', how: 're-aimed', restored: 1, conflicts: [] })
    expect(
      step.state.data.sections.flatMap((s) => s.cards.map((c) => [c.quantity, c.set, c.cardId])),
    ).toEqual([
      [3, BOLT_PRINTING.set, 9],
      [1, SOL_PRINTING.set, 3],
    ])
    expectModelInvariants(step.state, DECK)
  })

  test('over a list holding a number twice: re-aimed, even over the list it was recorded against', () => {
    const data = flatEntries(BOLT, SECOND_BOLT, SOL, { ...OPT, cardId: 3 })
    const loaded = loadFlat(data)
    const tx = createEditTransaction(loaded, FLAT)
    tx.setFinish('Lightning Bolt', 'foil', 2)
    const step = resumeSession(loadFlat(data), FLAT, {
      changes: tx.state.log.changes,
      baseline: loaded.baseline,
      listLabels: loaded.listLabels,
    })
    expect(step.outcome).toMatchObject({ kind: 'resumed', how: 're-aimed' })
  })

  test('recorded without a baseline: re-aimed', () => {
    const { changes } = removedSecondBolt()
    const step = resumeSession(loadFlat(flatEntries(BOLT, SECOND_BOLT, SOL)), FLAT, {
      changes,
      baseline: null,
      listLabels: undefined,
    })

    expect(step.outcome).toEqual({ kind: 'resumed', how: 're-aimed', restored: 1, conflicts: [] })
    expect(step.state.data.map((e) => e.cardId)).toEqual([1, 3])
    expectModelInvariants(step.state, FLAT)
  })

  test('is refused while a save is out', () => {
    const begun = beginSave(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state, FLAT)
    const remembered = {
      changes: [createAddChange('Ponder', {})],
      baseline: null,
      listLabels: undefined,
    }
    expect(resumeSession(begun.state, FLAT, remembered).outcome).toEqual({
      kind: 'refused',
      reason: 'saving',
    })
  })
})

describe('lineIsInFile', () => {
  test('a loaded line is; a line added this session is not, nor an id the file never held', () => {
    const state = recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state
    expect(lineIsInFile(state, FLAT, 1)).toBe(true)
    expect(lineIsInFile(state, FLAT, 3)).toBe(false)
    expect(lineIsInFile(state, FLAT, 9)).toBe(false)
  })

  test('a saved line with a pending removal is not: no line on screen carries it', () => {
    const state = removeEntry(binderState(), 1).state
    expect(state.art.savedIds.has(1)).toBe(true)
    expect(lineIsInFile(state, FLAT, 1)).toBe(false)
  })

  test('a card added or moved in onto the number a removed line freed is not, though the file holds it', () => {
    const added = createEditTransaction(removeEntry(binderState(), 1).state, FLAT)
    added.addCard('Opt', { set: 'xln', collectorNumber: '65', cardId: added.allocateId() })
    expect(added.data.find((e) => e.name === 'Opt')?.cardId).toBe(1)
    expect(lineIsInFile(added.state, FLAT, 1)).toBe(false)

    const moved = createEditTransaction(removeEntry(binderState(), 1).state, FLAT)
    moved.addChange(
      createMoveToChange('Opt', {
        set: 'xln',
        collectorNumber: '65',
        cardId: moved.allocateId(),
        from: BINDER,
      }),
    )
    expect(moved.data.find((e) => e.name === 'Opt')?.cardId).toBe(1)
    expect(moved.state.art.savedIds.has(1)).toBe(true)
    expect(lineIsInFile(moved.state, FLAT, 1)).toBe(false)
  })

  test('a sent add is not while its save is out, and is once it has landed', () => {
    const begun = beginSave(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state, FLAT)
    if (begun.outcome.kind !== 'ready') throw new Error('expected a save to post')
    expect(lineIsInFile(begun.state, FLAT, 3)).toBe(false)

    const landed = settleSave(
      begun.state,
      FLAT,
      begun.outcome.ticket,
      {
        kind: 'saved',
        contentHash: 'hash-1',
        linesCombined: [],
        effects: [saveEffect('added', 3)],
        prunedCategories: [],
      },
      NO_ART_FLUSH,
    )
    expect(lineIsInFile(landed.state, FLAT, 3)).toBe(true)
  })
})

describe('discard', () => {
  test('goes back to the baseline: log empty, pool rebuilt, staged art gone', () => {
    const tx = createEditTransaction(removeEntry(binderState(), 1).state, FLAT)
    tx.stageArt(2, RING)
    const state = discard(tx.state, FLAT)

    expect(state.data).toBe(state.baseline)
    expect(state.log.changes).toEqual([])
    expect(state.log.undoStack).toEqual([])
    expect(poolIds(state)).toEqual([1, 2])
    expect(state.art.staged.size).toBe(0)
    expectModelInvariants(state, FLAT)
  })

  test('returns the state itself when there is nothing to discard', () => {
    const state = binderState()
    expect(discard(state, FLAT)).toBe(state)
  })
})

describe('adoptMetadata', () => {
  test('adopts the hash, and the labels only when the write set them', () => {
    const edited = removeEntry(binderState(), 1).state
    const hashOnly = adoptMetadata(edited, FLAT, { contentHash: 'h2', labels: ['sale'] }, false)
    expect(hashOnly.contentHash).toBe('h2')
    expect(hashOnly.listLabels).toBeUndefined()
    expect(hashOnly.data).toBe(edited.data)

    const withLabels = adoptMetadata(edited, FLAT, { contentHash: 'h3', labels: ['sale'] }, true)
    expect(withLabels.listLabels).toEqual(['sale'])
    expectModelInvariants(withLabels, FLAT)
  })

  test('the lines the file has not numbered follow the write to its new hash', () => {
    const loaded = binderState()
    const contentHash = loaded.contentHash
    const state = { ...loaded, unnumbered: { contentHash, cardIds: [2] } }
    const adopted = adoptMetadata(state, FLAT, { contentHash: 'h2' }, false)
    expect(adopted.unnumbered).toEqual({ contentHash: 'h2', cardIds: [2] })

    // Left behind by a save, which numbered them: a later write does not bring them back.
    const saved = { ...state, contentHash: 'saved' }
    const after = adoptMetadata(saved, FLAT, { contentHash: 'h3' }, false)
    expect(after.unnumbered?.contentHash).toBe(contentHash)
  })

  test('new default labels replay the pending list, so the screen shows what the save writes', () => {
    // A proxy arriving in a deck with no default writes `[proxy]`; once the deck
    // is a proxy deck it needs no override of its own.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Opt', cardId: 1 }] })
    const arrived = recordEvent(stateOf<DeckData>(deckLoad(deck), DECK), DECK, {
      record: {
        action: 'move-to',
        cardName: 'Lightning Bolt',
        ...BOLT_PRINTING,
        labels: ['proxy'],
        cardId: 2,
        from: BINDER,
      },
    }).state
    const labels = (state: EditorState<DeckData, unknown>) =>
      state.data.sections[0]?.cards.find((card) => card.cardId === 2)?.labels
    expect(labels(arrived)).toEqual(['proxy'])
    const adopted = adoptMetadata(arrived, DECK, { contentHash: 'h2', labels: ['proxy'] }, true)

    expect(labels(adopted)).toBeUndefined()
    expect(adopted.data).toEqual(replayOf(adopted, DECK))
    expectPoolCoversLines(adopted, DECK)
  })
})

describe('sectionOrderOf', () => {
  test('replays a flat list’s pending section changes over its loaded order', () => {
    const added = recordEvent(binderState(), FLAT, {
      record: { action: 'add-section', section: 'Trades' },
    }).state

    expect(sectionOrderOf(added, FLAT)).toEqual(['Main', 'Trades'])
  })

  test('reads a deck’s order from its data', () => {
    const deck = deckOf({ Main: [], Sideboard: [] })
    expect(sectionOrderOf(stateOf(deckLoad(deck), DECK), DECK)).toEqual(['Main', 'Sideboard'])
  })
})

describe('invariant helpers', () => {
  test('expectPoolCoversLines fails on a duplicated id', () => {
    const data = flatEntries(
      { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
    )
    expect(() => expectPoolCoversLines(stateOf(flatLoad(data), FLAT), FLAT)).toThrow()
  })

  test('expectPoolCoversLines fails on a live id the pool holds free', () => {
    const state = binderState()
    const broken = { ...state, pool: { ...state.pool, availablePool: [2] } }
    expect(() => expectPoolCoversLines(broken, FLAT)).toThrow()
  })

  test('expectPoolCoversLines fails on an id the save that is out sends but the pool holds free', () => {
    const state = binderState()
    const broken = { ...state, inFlightIds: new Set([7]) }
    expect(() => expectPoolCoversLines(broken, FLAT)).toThrow()
  })

  test('the helper renumberLine renumbers the line of the named card', () => {
    const data = flatEntries(
      { name: 'Brainstorm', set: 'ice', collectorNumber: '61', cardId: 3 },
      { name: 'Ponder', set: 'm12', collectorNumber: '73', cardId: 3 },
    )
    expect(FLAT.renumberLine(data, 3, 4, 'Brainstorm').map((e) => [e.name, e.cardId])).toEqual([
      ['Brainstorm', 4],
      ['Ponder', 3],
    ])
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Brainstorm', cardId: 3 },
        { quantity: 1, name: 'Ponder', cardId: 3 },
      ],
    })
    expect(DECK.renumberLine(deck, 3, 4, 'Brainstorm').sections[0]?.cards).toMatchObject([
      { name: 'Brainstorm', cardId: 4 },
      { name: 'Ponder', cardId: 3 },
    ])
  })

  test('expectArtFollowsLines fails on art staged for an id no line holds', () => {
    const state = binderState()
    const broken = { ...state, art: { ...state.art, staged: new Map([[9, RING]]) } }
    expect(() => expectArtFollowsLines(broken, FLAT)).toThrow()
  })
})

describe('no operation writes into the state it is given', () => {
  /** A frozen, deeply built state for the table. */
  const frozen = <S>(state: S): S => deepFreeze(state)

  const pending = frozen(recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state)
  const begun = beginSave(pending, FLAT)
  if (begun.outcome.kind !== 'ready') throw new Error('expected a ticket')
  const ticket = begun.outcome.ticket
  const saving = frozen(begun.state)
  // The save's add taken back while it is out: a removal of its own.
  const savingRemoved = frozen(
    recordEvent(saving, FLAT, { record: { ...BRAINSTORM, action: 'remove' } }).state,
  )
  const emptied = frozen(removeEntry(removeEntry(binderState(), 1).state, 2).state)
  const boltRemoved = frozen(removeEntry(binderState(), 1).state)
  // Sol Ring categorized, then removed: the removal folded the categories.
  const solFolded = (() => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setCategories('Sol Ring', ['Ramp'])
    tx.removeCard('Sol Ring', { set: 'c21', collectorNumber: '263', cardId: 2 })
    return frozen(tx.state)
  })()
  // Ponder added under &4, with art, while Brainstorm's add is out.
  const savingPonder = (() => {
    const tx = createEditTransaction(saving, FLAT)
    tx.addCard('Ponder', { set: 'm12', collectorNumber: '73', cardId: tx.allocateId() })
    tx.stageArt(4, RING)
    return frozen(tx.state)
  })()
  // Brainstorm foiled while its add is out.
  const savingFoiled = (() => {
    const tx = createEditTransaction(saving, FLAT)
    tx.setFinish('Brainstorm', 'foil', 3)
    return frozen(tx.state)
  })()
  // Pending although the baseline cannot take it: what only an out-of-model write leaves.
  const allRefused = frozen({
    ...binderState(),
    log: loadChanges([createSetLanguageChange('Ghost Card', { language: 'ja', cardId: 9 })]),
  })
  const foiled = frozen(
    recordLatestEdit(binderState(), FLAT, (c) =>
      consolidateSetFinish(c, 'Sol Ring', 'foil', 'nonfoil', 2),
    ).state,
  )

  const rows: [string, FlatState, (state: FlatState) => unknown][] = [
    ['recordEvent', binderState(), (s) => recordEvent(s, FLAT, { record: BRAINSTORM })],
    [
      'recordEvent cancelling',
      pending,
      (s) => recordEvent(s, FLAT, { record: { ...BRAINSTORM, action: 'remove' } }),
    ],
    [
      'recordLatest',
      binderState(),
      (s) =>
        recordLatestEdit(s, FLAT, (c) => consolidateSetFinish(c, 'Sol Ring', 'foil', 'nonfoil', 2)),
    ],
    [
      'recordLatest cancelling',
      foiled,
      (s) =>
        recordLatestEdit(s, FLAT, (c) =>
          consolidateSetFinish(c, 'Sol Ring', 'nonfoil', 'nonfoil', 2),
        ),
    ],
    [
      'recordTags',
      binderState(),
      (s) =>
        recordTags(s, FLAT, {
          cardName: 'Sol Ring',
          cardId: 2,
          tags: ['ramp'],
          currentTags: undefined,
        }),
    ],
    [
      'recordEvent opposite of a sent change',
      saving,
      (s) => recordEvent(s, FLAT, { record: { ...BRAINSTORM, action: 'remove' } }),
    ],
    [
      'recordLatest while saving',
      saving,
      (s) =>
        recordLatestEdit(s, FLAT, (c) =>
          consolidateSetFinish(c, 'Brainstorm', 'foil', 'nonfoil', 3),
        ),
    ],
    [
      'originalDataFor with a pending edit to leave out',
      foiled,
      (s) => originalDataFor(s, FLAT, latestEditFor(s, FLAT, 'set-finish', 'Sol Ring', 2)),
    ],
    [
      'recordTags while saving',
      saving,
      (s) =>
        recordTags(s, FLAT, {
          cardName: 'Brainstorm',
          cardId: 3,
          tags: ['draw'],
          currentTags: undefined,
        }),
    ],
    [
      'transaction setFinish on a line the session made',
      pending,
      (s) => createEditTransaction(s, FLAT).setFinish('Brainstorm', 'foil', 3),
    ],
    [
      'transaction setPrinting, setSection and setLabel',
      pending,
      (s) => {
        const tx = createEditTransaction(s, FLAT)
        tx.setPrinting('Brainstorm', { set: 'cmr', collectorNumber: '100' }, 3)
        tx.setSection('Brainstorm', 'Trades', 3)
        tx.setLabel('Brainstorm', ['trade'], 3)
      },
    ],
    [
      'recordEvent cancelling a removal that folded categories',
      solFolded,
      (s) =>
        recordEvent(s, FLAT, {
          record: {
            action: 'add',
            cardName: 'Sol Ring',
            set: 'c21',
            collectorNumber: '263',
            cardId: 2,
          },
        }),
    ],
    ['undo of a cancel that revived categories', solFolded, (s) => undo(s, FLAT)],
    [
      'removeCategory with a gone card',
      solFolded,
      (s) => removeCategory(createEditTransaction(s, FLAT), 'Ramp'),
    ],
    [
      'settleSave saved with a renumbered line',
      savingFoiled,
      (s) =>
        settleSave(
          s,
          FLAT,
          ticket,
          {
            kind: 'saved',
            contentHash: 'h',
            linesCombined: [],
            effects: [saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' })],
            prunedCategories: [],
          },
          NO_ART_FLUSH,
        ),
    ],
    [
      'settleSave saved moving a pending line off the new number',
      savingPonder,
      (s) =>
        settleSave(
          s,
          FLAT,
          ticket,
          {
            kind: 'saved',
            contentHash: 'h',
            linesCombined: [],
            effects: [saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' })],
            prunedCategories: [],
          },
          NO_ART_FLUSH,
        ),
    ],
    [
      'renumberingPlan',
      savingPonder,
      (s) =>
        renumberingPlan(
          FLAT,
          ticket.replayed,
          s.log.changes,
          [
            saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' }),
            saveEffect('updated', 5, { name: 'Card' }),
          ],
          s.pool,
        ),
    ],
    [
      'planSaveArtFlush with an unfollowed renumbering',
      savingPonder,
      (s) =>
        planSaveArtFlush(s, FLAT, ticket, {
          effects: [saveEffect('updated', 4, { previousCardId: 3, name: 'Ponder' })],
          linesCombined: [],
        }),
    ],
    [
      'planSaveArtFlush',
      savingPonder,
      (s) =>
        planSaveArtFlush(s, FLAT, ticket, {
          effects: [saveEffect('updated', 4, { previousCardId: 3 })],
          linesCombined: [],
        }),
    ],
    [
      'transaction setCategories while saving',
      saving,
      (s) => createEditTransaction(s, FLAT).setCategories('Brainstorm', ['Draw']),
    ],
    [
      'addCopies per entry after a cancelled removal',
      boltRemoved,
      (s) =>
        addCopies(createEditTransaction(s, FLAT), {
          cardName: 'Lightning Bolt',
          printing: BOLT_PRINTING,
          art: RING,
          copies: 2,
        }),
    ],
    ['allocateCardId', binderState(), (s) => allocateCardId(s)],
    ['undo', pending, (s) => undo(s, FLAT)],
    ['importChanges', pending, (s) => importChanges(s, FLAT, [createAddChange('Ponder', {})])],
    ['restoreSession', pending, (s) => restoreSession(s, FLAT, [createAddChange('Ponder', {})])],
    ['discard', pending, (s) => discard(s, FLAT)],
    ['discard while saving', saving, (s) => discard(s, FLAT)],
    ['undo while saving', saving, (s) => undo(s, FLAT)],
    [
      'adoptMetadata',
      pending,
      (s) => adoptMetadata(s, FLAT, { contentHash: 'h', labels: ['sale'] }, true),
    ],
    ['beginSave', pending, (s) => beginSave(s, FLAT)],
    ['beginSave all refused', allRefused, (s) => beginSave(s, FLAT)],
    ['beginSave of an emptied list', emptied, (s) => beginSave(s, FLAT)],
    [
      'settleSave saved with an in-flight edit',
      savingRemoved,
      (s) =>
        settleSave(
          s,
          FLAT,
          ticket,
          {
            kind: 'saved',
            contentHash: 'h',
            linesCombined: [],
            effects: [saveEffect('added', 3)],
            prunedCategories: [],
          },
          NO_ART_FLUSH,
        ),
    ],
    [
      'settleSave failed with an in-flight edit',
      savingRemoved,
      (s) => settleSave(s, FLAT, ticket, { kind: 'failed' }, NO_ART_FLUSH),
    ],
    [
      'settleSave saved',
      saving,
      (s) =>
        settleSave(
          s,
          FLAT,
          ticket,
          {
            kind: 'saved',
            contentHash: 'h',
            linesCombined: [],
            effects: [saveEffect('added', 3), saveEffect('added', 42)],
            prunedCategories: [],
          },
          NO_ART_FLUSH,
        ),
    ],
    [
      'settleSave failed',
      saving,
      (s) => settleSave(s, FLAT, ticket, { kind: 'failed' }, NO_ART_FLUSH),
    ],
    [
      'settleSave stale',
      binderState(),
      (s) => settleSave(s, FLAT, ticket, { kind: 'failed' }, NO_ART_FLUSH),
    ],
  ]

  for (const [label, input, run] of rows) {
    test(label, () => {
      const before = structuredClone(input)
      run(input)
      expect(input).toEqual(before)
      expect(input.pool.nextSequential).toBe(before.pool.nextSequential)
    })
  }
})

describe('endedLines', () => {
  const names = (entries: [number, string][]): ReadonlyMap<number, string> => new Map(entries)

  test('an id that is gone ends its line', () => {
    const before = names([
      [1, 'Sol Ring'],
      [2, 'Lightning Bolt'],
    ])
    expect(endedLines(before, names([[1, 'Sol Ring']]))).toEqual([
      { name: 'Lightning Bolt', cardId: 2 },
    ])
  })

  test('an id that now names another card ends the old line', () => {
    const before = names([[3, 'Sol Ring']])
    expect(endedLines(before, names([[3, 'Counterspell']]))).toEqual([
      { name: 'Sol Ring', cardId: 3 },
    ])
  })

  test('an unchanged map ends nothing', () => {
    const before = names([
      [1, 'Sol Ring'],
      [2, 'Lightning Bolt'],
    ])
    expect(endedLines(before, new Map(before))).toEqual([])
  })

  test('an id added ends nothing', () => {
    const before = names([[1, 'Sol Ring']])
    expect(
      endedLines(
        before,
        names([
          [1, 'Sol Ring'],
          [2, 'Lightning Bolt'],
        ]),
      ),
    ).toEqual([])
  })
})

describe('bindingIsCurrent', () => {
  const loaded = binderState()
  const reloaded = createEditorState(flatLoad(binderEntries()), FLAT)
  const renumbered = { ...loaded, renumberings: loaded.renumberings + 1 }

  test.each([
    ['the same load and count', bindingOf(loaded), loaded, true],
    ['another load of the same list', bindingOf(loaded), reloaded, false],
    ['a renumbering since', bindingOf(loaded), renumbered, false],
    ['a renumbering before the binding and none since', bindingOf(renumbered), renumbered, true],
  ] as const)('%s', (_name, binding, state, current) => {
    expect(bindingIsCurrent(binding, state)).toBe(current)
  })
})
