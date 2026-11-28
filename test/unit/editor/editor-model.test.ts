import { describe, expect, test } from 'bun:test'
import {
  adoptMetadata,
  allocateCardId,
  categoriesRecordOf,
  NO_IN_FLIGHT_IDS,
  createEditorState,
  discard,
  importChanges,
  isDirty,
  recordEvent,
  recordLatest,
  recordTags,
  restoreSession,
  sectionOrderOf,
  undo,
  type EditorModelOps,
  type EditorState,
} from '../../../src/editor/editor-model'
import { beginSave, settleSave } from '../../../src/editor/editor-save'
import { NO_ART_FLUSH, stagedArtOf } from '../../../src/editor/editor-art'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { loadChanges } from '../../../src/editor/change-log'
import {
  consolidateSetCategories,
  consolidateSetFinish,
  consolidateSetLanguage,
  consolidateSetNote,
  consolidateSetPrinting,
  createAddChange,
  createSetLanguageChange,
  type ChangeEvent,
} from '../../../src/changes/change-event'
import { applyChangesCollectingMisses } from '../../../src/changes/apply-batch'
import type { DeckData } from '../../../src/list/deck'
import {
  BINDER,
  BOLT_ART,
  BOLT_PRINTING,
  BRAINSTORM,
  DECK,
  FLAT,
  RING,
  binderEntries,
  binderState,
  changeCardNames,
  deckLoad,
  deckOf,
  deepFreeze,
  expectArtFollowsLines,
  expectPoolCoversLines,
  flatEntries,
  flatLoad,
  poolIds,
  refusingOps,
  saveEffect,
  stateOf,
  withoutStamps,
  type FlatData,
} from '../../helpers/editor-model'

/**
 * The editor model's operations, against the invariants its header states:
 * data and log change together or not at all (a refused edit hands the same
 * state back), the data is the last data with one event applied or a replay,
 * and I1–I3 (the pool covers the lines and the pending adds; staged art
 * follows its line).
 */

type FlatState = EditorState<FlatData, FlatData[number]>

/** The data the state's pending list replays to over its baseline. */
function replayOf<TData>(state: EditorState<TData>, ops: EditorModelOps<TData>): TData {
  return applyChangesCollectingMisses(state.baseline, state.log.changes, ops.applyChange, {
    listLabels: state.listLabels,
  }).data
}

/** Both line invariants, and that the data is the replay of the log. */
function expectConsistent<TData extends FlatData | DeckData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  expect(state.data).toEqual(replayOf(state, ops))
  expectPoolCoversLines(state, ops)
  expectArtFollowsLines(state, ops)
}

/** Remove a flat entry as the flat controller does: the event carries the printing, the apply its file position. */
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
    apply: { action: 'remove', cardName: entry.name, cardId, fileOrder: entry.fileOrder },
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
    expect(categoriesRecordOf(state).cards.get('sol ring')?.categories).toEqual(['Ramp'])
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
    expect(isDirty(state)).toBe(false)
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

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [], goneCardNames: [] })
    if (step.outcome.kind !== 'recorded') throw new Error('unreachable')
    expect(step.state.log.changes).toEqual([step.outcome.change])
    expect(step.state.data.map((e) => e.name)).toEqual(['Lightning Bolt', 'Sol Ring', 'Brainstorm'])
    // An id the pool never handed out is claimed once its line exists.
    expect(poolIds(step.state)).toEqual([1, 2, 3])
    expectConsistent(step.state, FLAT)
  })

  test('a set-finish applies the very event it records', () => {
    const step = recordLatest(binderState(), FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    )

    expect(step.outcome).toMatchObject({ kind: 'recorded', replaced: null, refused: [] })
    if (step.outcome.kind !== 'recorded') throw new Error('unreachable')
    expect(step.state.log.changes).toEqual([step.outcome.change])
    expect(step.state.data.find((e) => e.cardId === 2)?.finish).toBe('foil')
    expectConsistent(step.state, FLAT)
  })
})

describe('refused edits (B4)', () => {
  test('set-finish foil on a name-only line: same state back, nothing pending', () => {
    const state = stateOf(
      deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] })),
      DECK,
    )
    const step = recordLatest(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 1),
    )

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'needs-printing' })
    expect(step.state).toBe(state)
  })

  test('set-language for a card the list does not hold', () => {
    const state = binderState()
    const step = recordLatest(state, FLAT, (changes) =>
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
    const repinned = recordLatest(stateOf(deckLoad(deck), DECK), DECK, (changes) =>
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
    const step = recordLatest(repinned, DECK, (changes) =>
      consolidateSetPrinting(changes, 'Sol Ring', { finish: 'foil' }, onDisk, 1),
    )

    expect(step.outcome).toEqual({ kind: 'refused', reason: 'needs-printing' })
    expect(step.state).toBe(repinned)
    expect(withoutStamps(repinned.log.changes)).toMatchObject([
      { action: 'set-printing', cardName: 'Sol Ring', set: 'c20', collectorNumber: '100' },
    ])
  })
})

describe('data equals a replay whenever a pending change goes (D9)', () => {
  test('B2: un-foiling a card added foil this session is a no-op, and the screen keeps foil', () => {
    const added = recordEvent(binderState(), FLAT, {
      record: { ...BRAINSTORM, finish: 'foil' },
    }).state
    // The on-disk value of a card not on disk is nonfoil, so restoring nonfoil
    // records nothing — and must change nothing on screen either.
    const step = recordLatest(added, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Brainstorm', 'nonfoil', 'nonfoil', 3),
    )

    expect(step.outcome).toEqual({ kind: 'unchanged' })
    expect(step.state).toBe(added)
    expect(step.state.data.find((e) => e.cardId === 3)?.finish).toBe('foil')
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
    expectConsistent(step.state, FLAT)
  })

  test('restoring a finish while a pending set-printing also set it shows the replay', () => {
    let state = recordLatest(binderState(), FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    ).state
    state = recordLatest(state, FLAT, (changes) =>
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
    const step = recordLatest(state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'nonfoil', 'nonfoil', 2),
    )

    expect(step.outcome.kind).toBe('cancelled')
    expect(step.state.data.find((e) => e.cardId === 2)?.finish).toBe('etched')
    expectConsistent(step.state, FLAT)
  })

  test('a latest-wins edit that replaces a pending one aimed elsewhere replays', () => {
    const data = flatEntries(
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 4 },
    )
    const target = { set: 'cmr', collectorNumber: '472' }
    const onDisk = { set: 'c21', collectorNumber: '263' }
    const tx = createEditTransaction(
      stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT),
      FLAT,
    )
    tx.setPrinting('Sol Ring', target, onDisk, 4)
    // No id: the transaction aims it at the name's first line, &3.
    tx.setPrinting('Sol Ring', { set: 'm21', collectorNumber: '252' }, onDisk)

    expectConsistent(tx.state, FLAT)
    expect(tx.data.map((e) => [e.cardId, e.set])).toEqual([
      [3, 'm21'],
      [4, 'cmr'],
    ])
  })
})

describe('line effects (D10, I1, I2)', () => {
  test('removing a flat entry releases its id, which the next add gets', () => {
    const step = removeEntry(binderState(), 1)

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [1] })
    expect(poolIds(step.state)).toEqual([2])
    expect(allocateCardId(step.state).outcome).toBe(1)
    expectConsistent(step.state, FLAT)
  })

  test('decrementing a deck line of quantity 2 releases nothing', () => {
    const deck = deckOf({ Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }] })
    const step = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Sol Ring', cardId: 1 },
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [], goneCardNames: [] })
    expect(poolIds(step.state)).toEqual([1])
    expectConsistent(step.state, DECK)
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
    expectConsistent(step.state, DECK)
  })

  test('taking a deck line’s last copy releases its id, which the next add gets', () => {
    const deck = deckOf({
      Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }],
      Sideboard: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
    })
    const step = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Sol Ring', cardId: 2 },
    })

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [2], goneCardNames: [] })
    expect(allocateCardId(step.state).outcome).toBe(2)
    expectConsistent(step.state, DECK)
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
    expectConsistent(step.state, FLAT)
  })

  test("removing a name's last line folds its pending categories onto the removal", () => {
    const categorized = recordLatest(binderState(), FLAT, (changes) =>
      consolidateSetCategories(changes, 'Sol Ring', ['Ramp'], undefined),
    ).state
    const step = removeEntry(categorized, 2)

    expect(step.outcome).toMatchObject({ kind: 'recorded', goneCardNames: ['Sol Ring'] })
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['remove'])
    expect(step.state.log.undoStack.at(-1)?.displacedChanges).toMatchObject([
      { action: 'set-categories', cardName: 'Sol Ring' },
    ])
    expectConsistent(step.state, FLAT)
  })

  test('removing one of two lines of a name folds nothing', () => {
    const data = flatEntries(
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
    )
    const start = stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT)
    const categorized = recordLatest(start, FLAT, (changes) =>
      consolidateSetCategories(changes, 'Sol Ring', ['Ramp'], undefined),
    ).state
    const step = removeEntry(categorized, 2)

    expect(step.outcome).toMatchObject({ kind: 'recorded', releasedIds: [2], goneCardNames: [] })
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['set-categories', 'remove'])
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
    expectConsistent(tx.state, FLAT)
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
    expectConsistent(tx.state, FLAT)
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
    expectConsistent(tx.state, FLAT)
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
    expectConsistent(step.state, FLAT)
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
    expectConsistent(tx.state, FLAT)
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
    expectConsistent(back, FLAT)
  })

  test('undoing a move-from reclaims the card id, as undoing a removal does', () => {
    const moved = recordEvent(binderState(), FLAT, {
      record: { action: 'move-from', cardName: 'Sol Ring', cardId: 2, to: BINDER },
    })
    expect(moved.outcome).toMatchObject({ releasedIds: [2] })
    const { state, outcome } = undone(moved.state, FLAT)

    expect(outcome.claimedIds).toEqual([2])
    expect(poolIds(state)).toEqual([1, 2])
    expectConsistent(state, FLAT)
  })

  test('undoing an add frees its id', () => {
    const allocated = allocateCardId(binderState())
    const added = recordEvent(allocated.state, FLAT, { record: BRAINSTORM }).state
    const { state, outcome } = undone(added, FLAT)

    expect(outcome.releasedIds).toEqual([3])
    expect(poolIds(state)).toEqual([1, 2])
    expectConsistent(state, FLAT)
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
    expectConsistent(state, DECK)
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
    expectConsistent(state, DECK)
  })

  test('undoing a move-to that merged onto a line still in the list releases nothing', () => {
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Lightning Bolt', cardId: 5 }] })
    const arrived = recordEvent(stateOf(deckLoad(deck), DECK), DECK, {
      record: { action: 'move-to', cardName: 'Lightning Bolt', cardId: 5, from: BINDER },
    }).state
    const { state, outcome } = undone(arrived, DECK)

    expect(outcome.releasedIds).toEqual([])
    expect(outcome.claimedIds).toEqual([])
    expectConsistent(state, DECK)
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
    expectConsistent(state, FLAT)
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
    expectConsistent(state, FLAT)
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
    expectConsistent(last.state, DECK)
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
    expectConsistent(last.state, DECK)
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
    expectConsistent(state, DECK)
  })

  test('undoing a removal whose stale id fell back to a name match claims the line it took', () => {
    // `&9` names no line, so the deck reducer removes Bolt's line &3 by name.
    const deck = deckOf({ Main: [{ quantity: 1, name: 'Lightning Bolt', cardId: 3 }] })
    const removed = recordEvent(stateOf<DeckData>(deckLoad(deck), DECK), DECK, {
      record: { action: 'remove', cardName: 'Lightning Bolt', cardId: 9 },
    })
    expect(removed.outcome).toMatchObject({ kind: 'recorded', releasedIds: [3] })
    const { state, outcome } = undone(removed.state, DECK)

    expect(outcome.claimedIds).toEqual([3])
    expect(poolIds(state)).toEqual([3])
    expectConsistent(state, DECK)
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
    state = recordLatest(state, DECK, pin('c19')).state
    state = recordLatest(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 9),
    ).state
    const repinned = recordLatest(state, DECK, pin('c20'))

    expect(repinned.outcome).toMatchObject({ kind: 'recorded', refused: [] })
    expect(withoutStamps(repinned.state.log.changes)).toMatchObject([
      { action: 'set-printing', set: 'c20' },
      { action: 'set-finish', finish: 'foil' },
    ])
    expect(DECK.findFinish(repinned.state.data, 'Sol Ring', 9)).toBe('foil')
    expectConsistent(repinned.state, DECK)
    // Undo returns the first pin, in its place.
    const { state: back } = undone(repinned.state, DECK)
    expect(withoutStamps(back.log.changes)).toMatchObject([
      { action: 'set-printing', set: 'c19' },
      { action: 'set-finish', finish: 'foil' },
    ])
    expect(DECK.findFinish(back.data, 'Sol Ring', 9)).toBe('foil')
    expectConsistent(back, DECK)
  })

  test('a replacement whose line was removed and re-added since stays after the re-add', () => {
    // Sol Ring &2 nonfoil on disk: foil it, remove it, re-add it nonfoil (it
    // takes &2 back), foil the new line. In the first set-finish's place, the
    // foil would replay before the re-add and the new line would stay nonfoil.
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setFinish('Sol Ring', 'foil', 2)
    const foiled = tx.data.find((e) => e.cardId === 2)!
    tx.removeCard(
      'Sol Ring',
      { set: 'c21', collectorNumber: '263', finish: 'foil', cardId: 2 },
      { apply: { action: 'remove', cardName: 'Sol Ring', cardId: 2, fileOrder: foiled.fileOrder } },
    )
    const id = tx.allocateId()
    expect(id).toBe(2)
    tx.addCard('Sol Ring', { set: 'c21', collectorNumber: '263', finish: 'nonfoil', cardId: id })
    expect(tx.setFinish('Sol Ring', 'foil', 2)).toMatchObject({ kind: 'recorded', refused: [] })

    expect(tx.changes.map((c) => c.action)).toEqual(['remove', 'add', 'set-finish'])
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('foil')
    expectConsistent(tx.state, FLAT)
  })

  test('a set-section stays after a section rename it would otherwise jump', () => {
    // In the first set-section's place, the move to C would create a C before
    // the rename turned B into a second one.
    const deck = deckOf({ A: [], B: [{ quantity: 1, name: 'Sol Ring', cardId: 5 }] })
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(deck), DECK), DECK)
    tx.setSection('Sol Ring', 'A', 'B', 5)
    tx.addChange({ action: 'rename-section', section: 'B', newSection: 'C' })
    expect(tx.setSection('Sol Ring', 'C', 'B', 5)).toMatchObject({ kind: 'recorded' })

    const sections = tx.data.sections.filter((section) => section.name === 'C')
    expect(sections).toHaveLength(1)
    expect(sections[0]?.cards).toMatchObject([{ name: 'Sol Ring', cardId: 5 }])
    expectConsistent(tx.state, DECK)
  })

  test('a replacement for a line an add made after an id-less event is appended, not refused', () => {
    // A name-only note, then a second Ponder line under &3, then a note for
    // &3: the consolidation replaces the id-less note, but in its place the
    // new one would replay before &3 exists.
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Ponder', { set: 'm12', collectorNumber: '73' })
    const first = recordLatest(tx.state, FLAT, (changes) =>
      consolidateSetNote(changes, 'Ponder', 'first', ''),
    )
    expect(first.outcome).toMatchObject({ kind: 'recorded' })
    const pondered = createEditTransaction(first.state, FLAT)
    const id = pondered.allocateId()
    pondered.addCard('Ponder', { set: 'lrw', collectorNumber: '79', cardId: id })
    const step = recordLatest(pondered.state, FLAT, (changes) =>
      consolidateSetNote(changes, 'Ponder', 'second', '', id),
    )

    expect(step.outcome).toMatchObject({ kind: 'recorded', refused: [] })
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['add', 'add', 'set-note'])
    expect(step.state.data.find((e) => e.cardId === id)?.note).toBe('second')
    expectConsistent(step.state, FLAT)
  })

  test('undo puts a replaced event back in front of its neighbour, after a category fold moved things', () => {
    // Pending: Brainstorm's categories, a pin of Sol Ring &5. Foil &5, re-pin
    // it, remove Brainstorm's last line (folding its categories onto that
    // undo entry), undo the removal (the categories come back at the end),
    // undo the re-pin: the first pin returns in front of the foil it allows.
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
    state = recordLatest(state, DECK, (changes) =>
      consolidateSetCategories(changes, 'Brainstorm', ['Draw'], undefined),
    ).state
    state = recordLatest(state, DECK, pin('c19')).state
    state = recordLatest(state, DECK, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 5),
    ).state
    state = recordLatest(state, DECK, pin('c20')).state
    const removed = recordEvent(state, DECK, {
      record: { action: 'remove', cardName: 'Brainstorm', cardId: 1 },
    })
    expect(removed.outcome).toMatchObject({ kind: 'recorded', goneCardNames: ['Brainstorm'] })
    state = undone(removed.state, DECK).state
    const { state: back, outcome } = undone(state, DECK)

    expect(outcome.refused).toEqual([])
    expect(withoutStamps(back.log.changes)).toMatchObject([
      { action: 'set-printing', set: 'c19' },
      { action: 'set-finish', finish: 'foil' },
      { action: 'set-categories', cardName: 'Brainstorm' },
    ])
    expect(DECK.findFinish(back.data, 'Sol Ring', 5)).toBe('foil')
    expectConsistent(back, DECK)
  })

  test('a change the replay after an undo refuses is dropped and reported', () => {
    let state = recordEvent(binderState(), FLAT, { record: BRAINSTORM }).state
    state = recordTags(state, FLAT, {
      cardName: 'Brainstorm',
      cardId: 3,
      tags: ['ramp'],
      currentTags: undefined,
    }).state
    state = recordLatest(state, FLAT, (changes) =>
      consolidateSetFinish(changes, 'Sol Ring', 'foil', 'nonfoil', 2),
    ).state
    // The undo's replay runs through a reducer that will not take the tag.
    const { state: back, outcome } = undone(state, refusingOps('add-tag', 'no-target'))

    expect(outcome.refused).toMatchObject([{ change: { action: 'add-tag' }, reason: 'no-target' }])
    expect(back.log.changes.map((c) => c.action)).toEqual(['add'])
  })

  test('puts a replaced event back where it stood', () => {
    // Sol Ring &3 nonfoil on disk: foil it, remove it, re-add it (a new line,
    // under &3), then foil the new line — which replaces the first set-finish.
    const deck = deckOf({
      Main: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 }],
    })
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(deck), DECK), DECK)
    tx.setFinish('Sol Ring', 'foil', 3)
    tx.removeCard('Sol Ring', { set: 'c21', collectorNumber: '263', finish: 'foil', cardId: 3 })
    tx.addCard('Sol Ring', { set: 'c21', collectorNumber: '263', cardId: tx.allocateId() })
    const before = tx.changes
    expect(tx.setFinish('Sol Ring', 'foil', 3)).toMatchObject({ kind: 'recorded' })
    tx.undo()

    expect(tx.changes).toEqual(before)
    expectConsistent(tx.state, DECK)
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
    expectConsistent(step.state, FLAT)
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
    expectConsistent(step.state, FLAT)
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
    expectConsistent(step.state, FLAT)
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
    expectConsistent(step.state, DECK)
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
      { kind: 'saved', contentHash: 'h1', effects: [saveEffect('added', 6)], prunedCategories: [] },
      NO_ART_FLUSH,
    ).state
    const step = importChanges(settled, FLAT, forest)

    expect(step.state.data.find((e) => e.name === 'Forest')?.cardId).not.toBe(6)
    expectConsistent(step.state, FLAT)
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
    expectConsistent(step.state, FLAT)
  })

  test('replaces a non-empty log', () => {
    const pending = removeEntry(binderState(), 2).state
    const step = restoreSession(pending, FLAT, [
      createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 }),
    ])

    expect(changeCardNames(step.state.log.changes)).toEqual(['Brainstorm'])
    expect(step.state.data.some((e) => e.name === 'Sol Ring')).toBe(true)
    expectConsistent(step.state, FLAT)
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
    expectConsistent(state, FLAT)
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
    expectConsistent(withLabels, FLAT)
  })

  test('new default labels replay the pending list, so the screen shows what the save writes', () => {
    // A proxy-default deck: the pending `[proxy]` add merges onto the line once
    // the default makes that line a proxy too.
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
      ],
    })
    const added = recordEvent(stateOf<DeckData>(deckLoad(deck), DECK), DECK, {
      record: {
        action: 'add',
        cardName: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        labels: ['proxy'],
        cardId: 2,
      },
    }).state
    expect(added.data.sections[0]?.cards).toHaveLength(2)
    const adopted = adoptMetadata(added, DECK, { contentHash: 'h2', labels: ['proxy'] }, true)

    expect(adopted.data).toEqual(replayOf(adopted, DECK))
    expect(adopted.data).not.toEqual(added.data)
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
  // Pending although the baseline cannot take it: what only an out-of-model write leaves.
  const allRefused = frozen({
    ...binderState(),
    log: loadChanges([createSetLanguageChange('Ghost Card', { language: 'ja', cardId: 9 })]),
  })
  const foiled = frozen(
    recordLatest(binderState(), FLAT, (c) =>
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
        recordLatest(s, FLAT, (c) => consolidateSetFinish(c, 'Sol Ring', 'foil', 'nonfoil', 2)),
    ],
    [
      'recordLatest cancelling',
      foiled,
      (s) =>
        recordLatest(s, FLAT, (c) => consolidateSetFinish(c, 'Sol Ring', 'nonfoil', 'nonfoil', 2)),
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
