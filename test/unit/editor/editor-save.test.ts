import { describe, expect, test } from 'bun:test'
import {
  abandonSave,
  beginSave,
  carriesSave,
  planSaveArtFlush,
  settleSave,
  type SaveResult,
} from '../../../src/editor/editor-save'
import { createEditTransaction, type EditTransaction } from '../../../src/editor/edit-transaction'
import { addCopies, toggleFoil } from '../../../src/editor/edit-gestures'
import { decrementFlatCard, incrementFlatCard } from '../../../src/editor/flat-gestures'
import { incrementDeckCard, removeDeckLine } from '../../../src/editor/deck-gestures'
import { collectionPrintingOf } from '../../../src/editor/collection-config'
import type { Card } from '../../../src/card/card'
import type { DeckData } from '../../../src/list/deck'
import type { CardTag } from '../../../src/card/card-tags'
import {
  NO_IN_FLIGHT_IDS,
  allocateCardId,
  bindingIsCurrent,
  bindingOf,
  liveCategoriesOf,
  createEditorState,
  discard,
  isDirty,
  liveChangesOf,
  recordEvent,
  recordTags,
  reloadDue,
  undo,
  type EditorState,
} from '../../../src/editor/editor-model'
import { NO_ART_FLUSH, stagedArtOf } from '../../../src/editor/editor-art'
import { recordChange } from '../../../src/editor/change-log'
import { consolidateSetCategories, type ChangeInput } from '../../../src/changes/change-event'
import type { SaveEffect } from '../../../src/changes/save-effects'
import {
  BINDER,
  BOLT_ART,
  BOLT_PRINTING,
  BRAINSTORM,
  DECK,
  FLAT,
  RING,
  SOL_PRINTING,
  addBrainstorm,
  addInAnotherPrinting,
  binderEntries,
  begin,
  binderState,
  deckLoad,
  deckOf,
  expectModelInvariants,
  flatEntries,
  flatLoad,
  poolIds,
  refusingOps,
  saveEffect,
  saved,
  stateOf,
  withoutStamps,
  type Begun,
  type FlatData,
  recordLatestEdit,
} from '../../helpers/editor-model'

/**
 * A save as the model sees it: what begin posts, and how settle adopts the
 * answer against whatever the session did while the request was out.
 */

type FlatState = EditorState<FlatData, FlatData[number]>
type FlatTx = EditTransaction<FlatData, FlatData[number]>
type FlatBegun = Begun<FlatData, FlatData[number]>

/** A set-language aimed at a card the list does not hold: what the engine refuses on replay. */
const GHOST_LANGUAGE: ChangeInput = {
  action: 'set-language',
  cardName: 'Ghost Card',
  language: 'ja',
  cardId: 9,
}

/** The binder's lines (Bolt `&1`, Sol Ring `&2`) as the load's sources. */
const BINDER_SOURCES = [
  { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1, note: 'mint' },
  { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
] as const

const SOL_RING_REMOVAL: ChangeInput = {
  action: 'remove',
  cardName: 'Sol Ring',
  set: 'c21',
  collectorNumber: '263',
  cardId: 2,
}

const record = (state: FlatState, input: ChangeInput): FlatState =>
  recordEvent(state, FLAT, { record: input }).state

/**
 * `state` with `input` pending although its data never took it — a pending
 * list a replay will refuse, which only an out-of-model write can leave.
 */
const withUnappliedPending = (state: FlatState, input: ChangeInput): FlatState => ({
  ...state,
  log: recordChange(state.log, input).log,
})

/** The printing Ponder is added in. */
const PONDER = { set: 'm12', collectorNumber: '73' } as const

const added = (cardId: number, extra: Partial<SaveEffect> = {}): SaveEffect =>
  saveEffect('added', cardId, extra)

describe('beginSave', () => {
  test('nothing pending: nothing to save, same state', () => {
    const state = binderState()
    const begun = beginSave(state, FLAT)
    expect(begun.outcome).toEqual({ kind: 'nothing-to-save', refused: [] })
    expect(begun.state).toBe(state)
  })

  test('a list with every entry removed saves', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.removeCard('Lightning Bolt', { cardId: 1 })
    tx.removeCard('Sol Ring', { cardId: 2 })
    expect(tx.data).toEqual([])
    const { ticket } = begin(tx.state, FLAT)

    expect(ticket.sent.map((c) => c.action)).toEqual(['remove', 'remove'])
    expect(ticket.replayed).toEqual([])

    const step = settleSave(
      begin(tx.state, FLAT).state,
      FLAT,
      ticket,
      saved([saveEffect('removed', 1), saveEffect('removed', 2)]),
      NO_ART_FLUSH,
    )
    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.data).toEqual([])
    expectModelInvariants(step.state, FLAT)
  })

  test('a refusable pending change is left out of what is sent', () => {
    const state = withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE)
    const { ticket } = begin(state, FLAT)

    expect(withoutStamps(ticket.sent)).toEqual([BRAINSTORM])
    expect(ticket.refused).toMatchObject([{ change: GHOST_LANGUAGE, reason: 'no-target' }])
    expect(ticket.replayed.map((e) => e.name)).toEqual(['Lightning Bolt', 'Sol Ring', 'Brainstorm'])
    expect(ticket).toMatchObject({
      slug: 'test-list',
      contentHash: 'hash-0',
      continueSession: false,
    })
    expect(ticket.load).toBe(state.load)
  })

  test('everything refused: nothing to save, and the refused changes leave the state', () => {
    const begun = beginSave(withUnappliedPending(binderState(), GHOST_LANGUAGE), FLAT)

    expect(begun.outcome).toMatchObject({
      kind: 'nothing-to-save',
      refused: [{ change: GHOST_LANGUAGE }],
    })
    expect(begun.state.log.changes).toEqual([])
    expect(begun.state.log.undoStack).toEqual([])
    expect(begun.state.saving).toBe(false)
    expectModelInvariants(begun.state, FLAT)
  })

  test('while a save is out, another does not begin', () => {
    const { state } = begin(record(binderState(), BRAINSTORM), FLAT)
    const again = beginSave(record(state, SOL_RING_REMOVAL), FLAT)
    expect(again.outcome).toEqual({ kind: 'saving' })
  })
})

describe('settleSave — saved', () => {
  test('nothing in flight: the replay becomes the baseline and the data, the log empties', () => {
    let state = record(binderState(), BRAINSTORM)
    state = record(state, { action: 'add-section', section: 'Trades' })
    state = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetCategories(changes, 'Brainstorm', ['Draw'], undefined),
    ).state
    state = recordLatestEdit(state, FLAT, (changes) =>
      consolidateSetCategories(changes, 'Lightning Bolt', ['Burn'], undefined),
    ).state
    const begun = begin(state, FLAT)
    const step = settleSave(
      begun.state,
      FLAT,
      begun.ticket,
      // The answer names Bolt as pruned (another list's prune): this file
      // still holds Bolt, so its entry stays.
      saved([added(3)], { prunedCategories: ['Lightning Bolt'] }),
      NO_ART_FLUSH,
    )

    expect(step.outcome).toEqual({
      kind: 'saved',
      stillPending: 0,
      droppedRefused: 0,
      needsReload: false,
      refused: [],
    })
    expect(step.state.baseline).toBe(begun.ticket.replayed)
    expect(step.state.data).toBe(step.state.baseline)
    expect(step.state.log.changes).toEqual([])
    expect(step.state.log.undoStack).toEqual([])
    expect(step.state.contentHash).toBe('hash-1')
    expect(step.state.hasSavedThisSession).toBe(true)
    expect(step.state.saving).toBe(false)
    expect(step.state.inFlightIds).toBe(NO_IN_FLIGHT_IDS)
    expect(step.state.baselineSectionOrder).toEqual(['Main', 'Trades'])
    const categories = liveCategoriesOf(step.state, FLAT)
    expect(categories.cards.get('brainstorm')?.categories).toEqual(['Draw'])
    expect(categories.cards.get('lightning bolt')?.categories).toEqual(['Burn'])
    expectModelInvariants(step.state, FLAT)
  })

  test('claims a line the server numbered, keeps removed ids free, and retires a flushed write', () => {
    const tx = createEditTransaction(record(binderState(), BRAINSTORM), FLAT)
    tx.stageArt(3, RING)
    tx.removeCard('Lightning Bolt', { set: 'lea', collectorNumber: '161', cardId: 1 })
    const begun = begin(tx.state, FLAT)
    const write = { cardId: 3, stagedId: 3, art: RING }
    const step = settleSave(
      begun.state,
      FLAT,
      begun.ticket,
      // &42 is a line the server numbered itself (a hand-added line).
      saved([added(3), added(42), saveEffect('removed', 1)]),
      { writes: [write], landed: [write] },
    )

    expect(begun.state.pool.usedIds.has(42)).toBe(false)
    expect(step.state.pool).not.toBe(begun.state.pool)
    expect(poolIds(step.state)).toEqual([2, 3, 42])
    expect(allocateCardId(step.state).outcome).toBe(1)
    expect(step.state.art.staged.size).toBe(0)
    expect(step.state.art.saved.get(3)).toEqual(RING)
    expectModelInvariants(step.state, FLAT)
  })

  test('an edit made in flight stays pending over the new baseline, and is all the next save sends', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const step = settleSave(inFlight, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 1, needsReload: false })
    expect(step.state.baseline.map((e) => e.name)).toEqual([
      'Lightning Bolt',
      'Sol Ring',
      'Brainstorm',
    ])
    expect(step.state.data.map((e) => e.name)).toEqual(['Lightning Bolt', 'Brainstorm'])
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['remove'])
    expectModelInvariants(step.state, FLAT)

    const next = begin(step.state, FLAT).ticket
    expect(next.continueSession).toBe(true)
    expect(next.contentHash).toBe('hash-1')
    expect(next.sent.map((c) => c.action)).toEqual(['remove'])
  })

  test('an edit made in flight can be undone once the save has landed, back to the saved file', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const step = settleSave(inFlight, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    // The add the save sent is no longer undoable; the in-flight removal is,
    // as the very entry it pushed.
    expect(inFlight.log.undoStack).toHaveLength(2)
    expect(step.state.log.undoStack).toHaveLength(1)
    expect(step.state.log.undoStack[0]).toBe(inFlight.log.undoStack[1])

    const back = undo(step.state, FLAT)
    expect(back.outcome.kind).toBe('undone')
    expect(back.state.data).toEqual(step.state.baseline)
    expect(back.state.log).toEqual({ changes: [], undoStack: [] })
    expect(isDirty(back.state, FLAT)).toBe(false)
    expectModelInvariants(back.state, FLAT)
    expect(undo(back.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
  })

  test('a failed save leaves the undo stack as it was', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const step = settleSave(inFlight, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.state.log.undoStack).toBe(inFlight.log.undoStack)
  })

  test('a discard made in flight drops the entries of before it; one made after it survives the landing', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const discarded = discard(record(begun.state, SOL_RING_REMOVAL), FLAT)
    const after = record(discarded, { action: 'add-section', section: 'Trades' })
    const step = settleSave(after, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.log.undoStack).toHaveLength(1)
    expect(step.state.log.undoStack[0]).toBe(after.log.undoStack[0])
    const back = undo(step.state, FLAT)
    expect(back.outcome.kind).toBe('undone')
    expect(undo(back.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
    expectModelInvariants(back.state, FLAT)
  })

  test('an entry of before the save is dropped even when a step replaced it with a copy', () => {
    const before = record(binderState(), BRAINSTORM)
    const begun = begin(before, FLAT)
    const [entry] = begun.state.log.undoStack
    if (entry === undefined) throw new Error('expected an undo entry')
    // What `fileArtRestores` or `applyArtPlan` do to an entry: a copy with art filed on it.
    const copied: FlatState = {
      ...begun.state,
      log: { ...begun.state.log, undoStack: [{ ...entry, artRestores: [] }] },
    }
    const inFlight = record(copied, SOL_RING_REMOVAL)
    const step = settleSave(inFlight, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.log.undoStack).toHaveLength(1)
    expect(step.state.log.undoStack[0]).toBe(inFlight.log.undoStack[1])
  })

  test('an in-flight edit that cancelled a change begin refused cannot put it back', () => {
    // A removal no line answers is refused at begin and stays unfrozen; the
    // add of the same card in flight cancels it.
    const ghost: ChangeInput = {
      action: 'remove',
      cardName: 'Ponder',
      set: 'm12',
      collectorNumber: '73',
      cardId: 4,
    }
    const begun = begin(withUnappliedPending(record(binderState(), BRAINSTORM), ghost), FLAT)
    expect(begun.ticket.refused.map((item) => item.change)).toMatchObject([ghost])
    const inFlight = recordEvent(begun.state, FLAT, { record: { ...ghost, action: 'add' } })
    expect(inFlight.outcome.kind).toBe('cancelled')
    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.log.undoStack).toEqual([])
    expect(undo(step.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
  })

  test('a landing that moves an in-flight add off its number clears the stack; the add stays pending', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    addInAnotherPrinting(during, 'Ponder', PONDER)
    expect(during.data.find((e) => e.name === 'Ponder')?.cardId).toBe(4)
    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' })]),
      NO_ART_FLUSH,
    )

    expect(step.state.log.undoStack).toEqual([])
    expect(step.state.log.changes).toMatchObject([{ action: 'add', cardName: 'Ponder', cardId: 5 }])
    expect(undo(step.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
    expectModelInvariants(step.state, FLAT)
  })

  test('a landing that numbers an id-less line clears the stack', () => {
    const load = flatLoad([
      ...binderEntries(),
      ...flatEntries({ name: 'Ponder', set: 'm12', collectorNumber: '73' }),
    ])
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    tx.addChange({ action: 'add-section', section: 'Trades' })
    const begun = begin(tx.state, FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const step = settleSave(
      inFlight,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 3, { name: 'Ponder' })]),
      NO_ART_FLUSH,
    )

    expect(step.state.log.undoStack).toEqual([])
    expect(step.state.log.changes).toMatchObject([{ action: 'remove', cardName: 'Sol Ring' }])
    expectModelInvariants(step.state, FLAT)
  })

  test('a collection: copies made and one taken back while a save numbers an id-less line leave nothing to undo', () => {
    // Bolt &1 and an id-less Sol Ring. In flight, two copies of Bolt (&2, &3)
    // and the &3 copy taken back; the save numbers Sol Ring &2, so the &2 copy
    // moves to a fresh number. Kept, the entry of the taken-back copy would
    // bring a line back under &3 beside the moved copy.
    const load = flatLoad(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { name: 'Sol Ring', ...SOL_PRINTING },
      ),
    )
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    toggleFoil(tx, 'Lightning Bolt', 1)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    const bolt = { cardName: 'Lightning Bolt', cardId: 1 }
    incrementFlatCard(during, bolt, collectionPrintingOf)
    incrementFlatCard(during, bolt, collectionPrintingOf)
    decrementFlatCard(during, { cardName: 'Lightning Bolt', cardId: 3 }, collectionPrintingOf)
    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 2, { name: 'Sol Ring' })]),
      NO_ART_FLUSH,
    )

    expect(step.state.log.undoStack).toEqual([])
    expect(undo(step.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
    expectModelInvariants(step.state, FLAT)
  })

  test('a deck: a card added and removed while a save numbers an id-less line leaves nothing to undo', () => {
    // Sol Ring &1 and an id-less Opt. In flight, Bolt added under &2 and
    // removed; the save numbers Opt &2. Kept, the entry of the removal would
    // put back an add of Bolt under the number Opt now holds.
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 1 },
        { quantity: 1, name: 'Opt', set: 'xln', collectorNumber: '65' },
      ],
    })
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck), DECK), DECK)
    tx.setLanguage('Sol Ring', 'ja', 1)
    const begun = beginSave(tx.state, DECK)
    if (begun.outcome.kind !== 'ready') throw new Error('expected a save to post')
    const during = createEditTransaction(begun.state, DECK)
    const cardId = during.allocateId()
    expect(cardId).toBe(2)
    during.addCard('Lightning Bolt', { cardId })
    during.removeCard('Lightning Bolt', { cardId })
    const step = settleSave(
      during.state,
      DECK,
      begun.outcome.ticket,
      saved([saveEffect('updated', 2, { name: 'Opt' })]),
      NO_ART_FLUSH,
    )

    expect(step.state.log).toEqual({ changes: [], undoStack: [] })
    expect(undo(step.state, DECK).outcome).toEqual({ kind: 'nothing-to-undo' })
    expectModelInvariants(step.state, DECK)
  })

  test('an in-flight add with art files its restores on its own entry, not on one from before the save', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addChange({ action: 'add-section', section: 'Trades' })
    const before = tx.state.log.undoStack.at(-1)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    addCopies(during, { cardName: 'Ponder', printing: {}, art: RING, copies: 1 })

    const stack = during.state.log.undoStack
    expect(stack).toHaveLength(2)
    expect(stack[0]).toBe(before)
    expect(stack[1]?.artRestores).toMatchObject([{ after: RING }])
  })

  test('an in-flight removal of a card the save is adding is recorded, and outlives the save', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    // The add is out: removing its card records a removal of its own.
    const inFlight = recordEvent(begun.state, FLAT, {
      record: { ...BRAINSTORM, action: 'remove' },
    })
    expect(inFlight.outcome.kind).toBe('recorded')
    expect(inFlight.state.log.changes.map((c) => c.action)).toEqual(['add', 'remove'])
    expect(inFlight.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expectModelInvariants(inFlight.state, FLAT)

    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)
    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 1 })
    expect(withoutStamps(step.state.log.changes)).toEqual([{ ...BRAINSTORM, action: 'remove' }])
    expect(step.state.baseline.some((e) => e.name === 'Brainstorm')).toBe(true)
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expectModelInvariants(step.state, FLAT)

    expect(withoutStamps(begin(step.state, FLAT).ticket.sent)).toEqual([
      { ...BRAINSTORM, action: 'remove' },
    ])
  })

  test('an in-flight revert of a finish the save is setting is recorded; repeating the sent value is not', () => {
    const foiled = createEditTransaction(binderState(), FLAT)
    foiled.setFinish('Sol Ring', 'foil', 2)
    const begun = begin(foiled.state, FLAT)
    const tx = createEditTransaction(begun.state, FLAT)

    // The save is already setting foil: nothing to record.
    expect(tx.setFinish('Sol Ring', 'foil', 2)).toEqual({ kind: 'unchanged' })
    expect(tx.state).toBe(begun.state)

    expect(tx.setFinish('Sol Ring', 'nonfoil', 2)).toMatchObject({
      kind: 'recorded',
      replaced: null,
    })
    expect(tx.data.find((e) => e.cardId === 2)?.finish).toBe('nonfoil')
    expect(tx.changes.map((c) => c.action)).toEqual(['set-finish', 'set-finish'])
    expectModelInvariants(tx.state, FLAT)

    const step = settleSave(
      tx.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 2)]),
      NO_ART_FLUSH,
    )
    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 1 })
    expect(withoutStamps(step.state.log.changes)).toEqual([
      { action: 'set-finish', cardName: 'Sol Ring', finish: 'nonfoil', cardId: 2 },
    ])
    expect(step.state.baseline.find((e) => e.cardId === 2)?.finish).toBe('foil')
    expect(step.state.data.find((e) => e.cardId === 2)?.finish).toBe('nonfoil')
    expectModelInvariants(step.state, FLAT)
  })

  test('a second in-flight edit of a sent value cancels the first in-flight one, never the sent one', () => {
    const foiled = createEditTransaction(binderState(), FLAT)
    foiled.setFinish('Sol Ring', 'foil', 2)
    const begun = begin(foiled.state, FLAT)
    const tx = createEditTransaction(begun.state, FLAT)
    tx.setFinish('Sol Ring', 'nonfoil', 2)

    expect(tx.setFinish('Sol Ring', 'foil', 2).kind).toBe('cancelled')
    expect(tx.changes).toEqual(begun.state.log.changes)
    expect(tx.data.find((e) => e.cardId === 2)?.finish).toBe('foil')
    expectModelInvariants(tx.state, FLAT)
  })

  test('an in-flight edit of a card the save is adding compares with the line it sends', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', finish: 'foil', cardId: 3 })
    const begun = begin(tx.state, FLAT)
    const inFlight = createEditTransaction(begun.state, FLAT)

    expect(inFlight.setFinish('Brainstorm', 'nonfoil', 3).kind).toBe('recorded')
    expect(inFlight.data.find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    expectModelInvariants(inFlight.state, FLAT)

    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['set-finish'])
    expect(step.state.data.find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    expectModelInvariants(step.state, FLAT)
  })

  test('an in-flight untag of a tag the save is adding is recorded', () => {
    const tagged = recordTags(binderState(), FLAT, {
      cardName: 'Sol Ring',
      cardId: 2,
      tags: ['ramp'],
      currentTags: undefined,
    }).state
    const begun = begin(tagged, FLAT)
    const untagged = recordTags(begun.state, FLAT, {
      cardName: 'Sol Ring',
      cardId: 2,
      tags: [],
      currentTags: ['ramp'],
    })

    expect(untagged.outcome).toMatchObject({ kind: 'recorded', cancelled: [] })
    expect(untagged.state.log.changes.map((c) => c.action)).toEqual(['add-tag', 'remove-tag'])
    expect(untagged.state.data.find((e) => e.cardId === 2)?.tags).toBeUndefined()
    expectModelInvariants(untagged.state, FLAT)

    const step = settleSave(
      untagged.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 2)]),
      NO_ART_FLUSH,
    )
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['remove-tag'])
    expect(step.state.data.find((e) => e.cardId === 2)?.tags).toBeUndefined()
    expectModelInvariants(step.state, FLAT)
  })

  test('an in-flight category edit compares with the categories the save is setting', () => {
    const categorized = createEditTransaction(binderState(), FLAT)
    categorized.setCategories('Sol Ring', ['Ramp'])
    const begun = begin(categorized.state, FLAT)
    const tx = createEditTransaction(begun.state, FLAT)

    expect(tx.setCategories('Sol Ring', ['Ramp'])).toEqual({ kind: 'unchanged' })
    expect(tx.setCategories('Sol Ring', []).kind).toBe('recorded')
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'set-categories', cardName: 'Sol Ring', categories: ['Ramp'] },
      { action: 'set-categories', cardName: 'Sol Ring', categories: [] },
    ])

    const step = settleSave(tx.state, FLAT, begun.ticket, saved(), NO_ART_FLUSH)
    expect(withoutStamps(step.state.log.changes)).toEqual([
      { action: 'set-categories', cardName: 'Sol Ring', categories: [] },
    ])
    expect(liveCategoriesOf(step.state, FLAT).cards.has('sol ring')).toBe(false)
    expectModelInvariants(step.state, FLAT)
  })

  test('undo is refused while the request is out, and a save is an undo boundary', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const refused = undo(begun.state, FLAT)
    expect(refused.outcome).toEqual({ kind: 'refused', reason: 'saving' })
    expect(refused.state).toBe(begun.state)
    const step = settleSave(begun.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(true)
    expectModelInvariants(step.state, FLAT)
    // Nothing is left to take back.
    expect(undo(step.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
  })

  test('an in-flight edit the new baseline refuses is dropped and reported', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const step = settleSave(
      withUnappliedPending(begun.state, GHOST_LANGUAGE),
      FLAT,
      begun.ticket,
      saved([added(3)]),
      NO_ART_FLUSH,
    )

    expect(step.outcome).toMatchObject({
      kind: 'saved',
      stillPending: 0,
      refused: [{ change: GHOST_LANGUAGE }],
    })
    expect(step.state.log.changes).toEqual([])
    expectModelInvariants(step.state, FLAT)
  })

  test('the changes refused at begin are dropped and counted', () => {
    const begun = begin(
      withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE),
      FLAT,
    )
    const step = settleSave(begun.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', droppedRefused: 1, stillPending: 0 })
    expect(step.state.log.changes).toEqual([])
    expectModelInvariants(step.state, FLAT)
  })
})

describe('settleSave — an in-flight entry with art restores clears the undo stack', () => {
  // An art restore names a number whose line and sidecar entry the save may
  // just have changed, so a landing keeps no entry when one pushed since
  // begin carries one, even with no id moved.

  test('a card added with art and removed while the save that adds it is out', () => {
    // Ponder is added with art and sent; removed while the request is out,
    // which un-stages the art, so the save lands without it.
    const tx = createEditTransaction(binderState(), FLAT)
    addCopies(tx, { cardName: 'Ponder', printing: PONDER, art: RING, copies: 1 })
    expect(stagedArtOf(tx.state.art, 3)).toEqual(RING)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    during.removeCard('Ponder', { ...PONDER, cardId: 3 })
    expect(during.state.log.undoStack.at(-1)?.artRestores).toMatchObject([
      { cardId: 3, before: RING, after: undefined },
    ])
    const step = settleSave(during.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.log.undoStack).toEqual([])
    // The removal is still pending; nothing is staged for the saved line.
    expect(step.state.log.changes).toMatchObject([
      { action: 'remove', cardName: 'Ponder', cardId: 3 },
    ])
    expect(step.state.data.some((e) => e.name === 'Ponder')).toBe(false)
    expect(step.state.art.staged.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })

  test('an in-flight add of a new line without art is kept: its restore changes nothing', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    addCopies(during, { cardName: 'Ponder', printing: PONDER, art: null, copies: 1 })
    const pushed = during.state.log.undoStack.at(-1)
    if (pushed === undefined) throw new Error('expected an undo entry')
    expect(pushed.artRestores).toEqual([{ cardId: 4, before: undefined, after: undefined }])
    const step = settleSave(during.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.renumberings).toBe(0)
    expect(step.state.log.undoStack).toEqual([pushed])
    const back = undo(step.state, FLAT)
    expect(back.outcome.kind).toBe('undone')
    expect(back.state.log).toEqual({ changes: [], undoStack: [] })
    expect(back.state.data).toEqual(step.state.baseline)
    expect(back.state.art.staged.size).toBe(0)
    expectModelInvariants(back.state, FLAT)
  })

  test('a deck: a copy added with art keeps its own line and staged art through the landing', () => {
    const deck = deckOf({
      Main: [
        { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 },
      ],
    })
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck), DECK), DECK)
    expect(incrementDeckCard(tx, 'Sol Ring', 2).kind).toBe('recorded')
    const begun = beginSave(tx.state, DECK)
    if (begun.outcome.kind !== 'ready') throw new Error('expected a save to post')
    const during = createEditTransaction(begun.state, DECK)
    const started = addCopies(during, {
      cardName: 'Lightning Bolt',
      printing: { set: 'lea', collectorNumber: '161' },
      art: RING,
      copies: 1,
    })
    expect(started.copies).toEqual([{ kind: 'recorded', cardId: 3 }])
    expect(during.state.log.undoStack.at(-1)?.artRestores).toEqual([
      { cardId: 3, before: undefined, after: RING },
    ])
    const step = settleSave(
      during.state,
      DECK,
      begun.outcome.ticket,
      saved([saveEffect('updated', 2, { name: 'Sol Ring', quantity: 2 })]),
      NO_ART_FLUSH,
    )

    expect(step.state.renumberings).toBe(0)
    expect(step.state.log.undoStack).toEqual([])
    // The add is still pending, and its art still staged on the line.
    expect(step.state.log.changes).toMatchObject([
      { action: 'add', cardName: 'Lightning Bolt', cardId: 3 },
    ])
    expect(step.state.data.sections[0]?.cards.map((c) => [c.name, c.cardId, c.quantity])).toEqual([
      ['Lightning Bolt', 1, 1],
      ['Sol Ring', 2, 2],
      ['Lightning Bolt', 3, 1],
    ])
    expect(stagedArtOf(step.state.art, 3)).toEqual(RING)
    expectModelInvariants(step.state, DECK)
  })

  test('a collection: a card added on a freed number with saved art, and taken back', () => {
    const load = flatLoad(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 },
      ),
      { customArt: { '1': BOLT_ART } },
    )
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    const ring = { cardName: 'Sol Ring', cardId: 2 }
    incrementFlatCard(tx, ring, collectionPrintingOf)
    expect(tx.data.map((e) => e.cardId)).toEqual([1, 2, 3])
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    const bolt = { cardName: 'Lightning Bolt', cardId: 1 }
    expect(decrementFlatCard(during, bolt, collectionPrintingOf).kind).toBe('recorded')
    incrementFlatCard(during, ring, collectionPrintingOf)
    // The copy drew the number Bolt's removal freed, over the sidecar's art.
    expect(stagedArtOf(during.state.art, 1)).toBeNull()
    const copy = { cardName: 'Sol Ring', cardId: 1 }
    expect(decrementFlatCard(during, copy, collectionPrintingOf).kind).toBe('cancelled')
    const step = settleSave(during.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.renumberings).toBe(0)
    expect(step.state.log.undoStack).toEqual([])
    // Bolt's removal is still pending; nothing is staged.
    expect(step.state.log.changes).toMatchObject([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
    ])
    expect(step.state.data.map((e) => e.cardId)).toEqual([2, 3])
    expect(step.state.art.staged.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })

  test('a collection: a saved card removed in flight, and re-added with art', () => {
    const load = flatLoad(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 },
      ),
    )
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    tx.setLanguage('Sol Ring', 'ja', 2)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    const bolt = { cardName: 'Lightning Bolt', cardId: 1 }
    expect(decrementFlatCard(during, bolt, collectionPrintingOf).kind).toBe('recorded')
    const readded = addCopies(during, {
      cardName: 'Lightning Bolt',
      printing: BOLT_PRINTING,
      art: RING,
      copies: 1,
    })
    expect(readded.copies).toEqual([{ kind: 'cancelled', cardId: 1, survivorId: 1 }])
    expect(stagedArtOf(during.state.art, 1)).toEqual(RING)
    const flush = planSaveArtFlush(during.state, FLAT, begun.ticket, {
      effects: [saveEffect('updated', 2)],
      linesCombined: [],
    })
    expect(flush.writes).toEqual([{ cardId: 1, stagedId: 1, art: RING }])
    const step = settleSave(during.state, FLAT, begun.ticket, saved([saveEffect('updated', 2)]), {
      writes: flush.writes,
      landed: flush.writes,
    })

    expect(step.state.renumberings).toBe(0)
    // The flush wrote the art to Bolt's line: no undo could take that back.
    expect(step.state.log).toEqual({ changes: [], undoStack: [] })
    expect(step.state.art.saved.get(1)).toEqual(RING)
    expect(step.state.art.staged.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })
})

describe('a line added, edited and removed in one session', () => {
  // Today the removal of a session-added line cancels nothing once an edit
  // changed it (the removal names the edited finish, the add the added one):
  // three events stay pending and save to a net nothing. Pinned as it is.
  test('keeps its three events pending until a save, which leaves nothing pending and &3 reserved', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    addBrainstorm(tx, { finish: 'foil' })
    tx.setFinish('Brainstorm', 'nonfoil', 3)
    tx.removeCard('Brainstorm', { set: 'ice', collectorNumber: '61', finish: 'nonfoil', cardId: 3 })

    expect(tx.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expect(tx.changes.map((c) => c.action)).toEqual(['add', 'set-finish', 'remove'])
    // The pending add still carries &3.
    expect(tx.state.pool.usedIds.has(3)).toBe(true)
    expect(tx.state.art.staged.size).toBe(0)
    expectModelInvariants(tx.state, FLAT)

    const begun = begin(tx.state, FLAT)
    const step = settleSave(begun.state, FLAT, begun.ticket, saved(), NO_ART_FLUSH)
    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    // &3 names nothing now, but the settle does not give it back: it stays a
    // reserved gap, and the next card drawn gets &4.
    expect(allocateCardId(step.state).outcome).toBe(4)
    expectModelInvariants(step.state, FLAT)
  })
})

describe('settleSave — a save that combined identical deck lines', () => {
  const twoBolts = (): DeckData =>
    deckOf({
      Main: [
        { quantity: 1, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { quantity: 2, name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 2 },
        { quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 3 },
      ],
    })
  const combined: SaveResult = saved(
    [
      saveEffect('updated', 1, { name: 'Lightning Bolt', quantity: 3 }),
      saveEffect('removed', 2, { name: 'Lightning Bolt', quantity: 2 }),
    ],
    {
      linesCombined: [
        { cardName: 'Lightning Bolt', section: 'Main', survivorId: 1, foldedId: 2, quantity: 2 },
      ],
    },
  )
  const shown = (deck: DeckData): [number | undefined, number][] =>
    deck.sections.flatMap((section) =>
      section.cards.map((card): [number | undefined, number] => [card.cardId, card.quantity]),
    )

  /** A save of a Sol Ring increment is out; `during` edits the deck meanwhile. */
  function landed(during: (tx: EditTransaction<DeckData, Card>) => void) {
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(twoBolts()), DECK), DECK)
    incrementDeckCard(tx, 'Sol Ring', 3)
    const { state, ticket } = begin(tx.state, DECK)
    const meanwhile = createEditTransaction(state, DECK)
    during(meanwhile)
    return settleSave(meanwhile.state, DECK, ticket, combined, NO_ART_FLUSH)
  }

  test('the screen follows the file at once, a re-read is owed, and the folded id is free again', () => {
    const step = landed(() => {})
    expect(shown(step.state.data)).toEqual([
      [1, 3],
      [3, 2],
    ])
    expect(step.outcome).toMatchObject({ kind: 'saved', needsReload: true, stillPending: 0 })
    expect(allocateCardId(step.state).outcome).toBe(2)
    expectModelInvariants(step.state, DECK)
  })

  test('an edit made meanwhile to the folded line is an edit of the line that stayed', () => {
    const step = landed((tx) => {
      incrementDeckCard(tx, 'Lightning Bolt', 2)
    })
    expect(shown(step.state.data)).toEqual([
      [1, 4],
      [3, 2],
    ])
    expect(step.state.log.changes).toMatchObject([{ action: 'add', cardId: 1 }])
    // An undo entry of before the landing may name the line that is gone.
    expect(step.state.log.undoStack).toEqual([])
    expectModelInvariants(step.state, DECK)
  })

  test('art set meanwhile on the folded line is written to the line that stayed', () => {
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(twoBolts()), DECK), DECK)
    incrementDeckCard(tx, 'Sol Ring', 3)
    const { state, ticket } = begin(tx.state, DECK)
    const during = createEditTransaction(state, DECK)
    during.stageArt(2, RING)
    if (combined.kind !== 'saved') throw new Error('expected a landed save')
    expect(planSaveArtFlush(during.state, DECK, ticket, combined).writes).toEqual([
      { cardId: 1, stagedId: 2, art: RING },
    ])
    // Not written, it stays staged on the line that is still there.
    const step = settleSave(during.state, DECK, ticket, combined, NO_ART_FLUSH)
    expect([...step.state.art.staged]).toEqual([[1, RING]])
    // An image set on the line that stays wins over the folded line's.
    during.stageArt(1, BOLT_ART)
    expect(planSaveArtFlush(during.state, DECK, ticket, combined).writes).toEqual([
      { cardId: 1, stagedId: 1, art: BOLT_ART },
    ])
  })

  test('a card added meanwhile on the folded line’s freed number keeps it, art and all', () => {
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(twoBolts()), DECK), DECK)
    incrementDeckCard(tx, 'Sol Ring', 3)
    const { state, ticket } = begin(tx.state, DECK)
    const during = createEditTransaction(state, DECK)
    expect(removeDeckLine(during, 'Lightning Bolt', 2)).toBe(2)
    const added = addCopies(during, { cardName: 'Opt', printing: {}, art: RING, copies: 1 })
    expect(added.copies).toEqual([{ kind: 'recorded', cardId: 2 }])

    const step = settleSave(during.state, DECK, ticket, combined, NO_ART_FLUSH)

    expect(shown(step.state.data)).toEqual([
      [1, 1],
      [3, 2],
      [2, 1],
    ])
    expect([...step.state.art.staged]).toEqual([[2, RING]])
    expectModelInvariants(step.state, DECK)
  })

  test('a combine this copy cannot follow asks for a re-read', () => {
    const unknown = saved([], {
      linesCombined: [
        { cardName: 'Opt', section: 'Main', survivorId: 8, foldedId: 9, quantity: 1 },
      ],
    })
    const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(twoBolts()), DECK), DECK)
    incrementDeckCard(tx, 'Sol Ring', 3)
    const { state, ticket } = begin(tx.state, DECK)
    const step = settleSave(state, DECK, ticket, unknown, NO_ART_FLUSH)
    expect(step.outcome).toMatchObject({ kind: 'saved', needsReload: true })
  })
})

describe('settleSave — renumbering', () => {
  // The server renumbers the later claimant of a duplicated id with an
  // `updated` effect naming the line's card.
  const renumbered = saved([saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' })])

  test('with nothing pending, the list must be re-read', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const step = settleSave(begun.state, FLAT, begun.ticket, renumbered, NO_ART_FLUSH)
    expect(step.outcome).toMatchObject({ needsReload: true })
    expect(step.state.reloadOwed).toBe(false)
  })

  test('each renumbering save counts, whatever is left pending; one that renumbers nothing does not', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const once = settleSave(begun.state, FLAT, begun.ticket, renumbered, NO_ART_FLUSH).state
    expect(once.renumberings).toBe(1)
    const again = begin(record(once, SOL_RING_REMOVAL), FLAT)
    const plain = settleSave(
      again.state,
      FLAT,
      again.ticket,
      saved([saveEffect('removed', 2)]),
      NO_ART_FLUSH,
    )
    expect(plain.state.renumberings).toBe(1)
  })

  test('a settle that moves a still-pending line off the number the server gave another counts', () => {
    // The save sends Counterspell without an id; while it is out, Brainstorm
    // is added under &3. The server gives the id-less line &3, so the
    // pending add moves to a fresh id: an id held from before names another
    // line now.
    const begun = begin(
      record(binderState(), {
        action: 'add',
        cardName: 'Counterspell',
        set: 'ice',
        collectorNumber: '64',
      }),
      FLAT,
    )
    const inFlight = record(begun.state, BRAINSTORM)
    const binding = bindingOf(inFlight)
    const step = settleSave(
      inFlight,
      FLAT,
      begun.ticket,
      saved([added(3, { name: 'Counterspell' })]),
      NO_ART_FLUSH,
    )

    expect(step.state.data.find((e) => e.name === 'Brainstorm')?.cardId).not.toBe(3)
    expect(step.state.renumberings).toBe(1)
    expect(bindingIsCurrent(binding, step.state)).toBe(false)
    expectModelInvariants(step.state, FLAT)
  })

  describe('a list holding a line without an id', () => {
    /** The binder plus an id-less Counterspell. */
    const withIdlessLine = () =>
      stateOf<FlatData, FlatData[number]>(
        flatLoad(
          flatEntries(...BINDER_SOURCES, {
            name: 'Counterspell',
            set: 'ice',
            collectorNumber: '64',
          }),
        ),
        FLAT,
      )
    const numbered = saved([added(3, { name: 'Counterspell' })])

    test('a landed save with nothing pending answers needsReload, and counts as a renumbering', () => {
      const before = record(withIdlessLine(), SOL_RING_REMOVAL)
      const binding = bindingOf(before)
      const begun = begin(before, FLAT)
      const step = settleSave(begun.state, FLAT, begun.ticket, numbered, NO_ART_FLUSH)
      expect(step.outcome).toMatchObject({ kind: 'saved', needsReload: true, stillPending: 0 })
      expect(step.state.reloadOwed).toBe(false)
      expect(step.state.renumberings).toBe(1)
      expect(bindingIsCurrent(binding, step.state)).toBe(false)
    })

    test('with an edit pending, the re-read is owed', () => {
      const begun = begin(record(withIdlessLine(), SOL_RING_REMOVAL), FLAT)
      const inFlight = record(begun.state, BRAINSTORM)
      const step = settleSave(inFlight, FLAT, begun.ticket, numbered, NO_ART_FLUSH)
      expect(step.outcome).toMatchObject({ needsReload: false, stillPending: 1 })
      expect(step.state.reloadOwed).toBe(true)
    })

    test('a failed save owes nothing', () => {
      const begun = begin(record(withIdlessLine(), SOL_RING_REMOVAL), FLAT)
      const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)
      expect(step.state.reloadOwed).toBe(false)
      expect(step.state.renumberings).toBe(0)
    })

    test('a list whose lines all have ids owes nothing', () => {
      const begun = begin(record(binderState(), SOL_RING_REMOVAL), FLAT)
      const step = settleSave(
        begun.state,
        FLAT,
        begun.ticket,
        saved([saveEffect('removed', 2)]),
        NO_ART_FLUSH,
      )
      expect(step.outcome).toMatchObject({ needsReload: false })
      expect(step.state.reloadOwed).toBe(false)
      expect(step.state.renumberings).toBe(0)
    })
  })

  test('with an edit in flight, the reload is owed to the settle that leaves nothing pending', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const first = settleSave(inFlight, FLAT, begun.ticket, renumbered, NO_ART_FLUSH)

    expect(first.outcome).toMatchObject({ needsReload: false, stillPending: 1 })
    expect(first.state.reloadOwed).toBe(true)
    // The renumbered line carries its new number; the old one stays claimed.
    expect(first.state.baseline.map((e) => e.cardId)).toEqual([1, 2, 4])
    expect(poolIds(first.state)).toEqual([1, 3, 4])
    expectModelInvariants(first.state, FLAT)

    const next = begin(first.state, FLAT)
    expect(next.ticket.sent.map((c) => c.action)).toEqual(['remove'])
    const second = settleSave(
      next.state,
      FLAT,
      next.ticket,
      saved([saveEffect('removed', 2)]),
      NO_ART_FLUSH,
    )
    expect(second.outcome).toMatchObject({ needsReload: true, stillPending: 0 })
    expect(second.state.reloadOwed).toBe(false)
  })

  test('an in-flight edit of the renumbered line follows it to its new number', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    tx.stageArt(3, RING)
    const begun = begin(tx.state, FLAT)
    const inFlight = createEditTransaction(begun.state, FLAT)
    expect(inFlight.setFinish('Brainstorm', 'foil', 3).kind).toBe('recorded')
    const step = settleSave(inFlight.state, FLAT, begun.ticket, renumbered, NO_ART_FLUSH)

    expect(withoutStamps(step.state.log.changes)).toEqual([
      { action: 'set-finish', cardName: 'Brainstorm', finish: 'foil', cardId: 4 },
    ])
    expect(step.state.baseline.find((e) => e.name === 'Brainstorm')?.cardId).toBe(4)
    expect(step.state.data.find((e) => e.name === 'Brainstorm')).toMatchObject({
      cardId: 4,
      finish: 'foil',
    })
    expect(stagedArtOf(step.state.art, 4)).toEqual(RING)
    expect(step.state.pool.usedIds.has(3)).toBe(true)
    expect(step.state.pool.usedIds.has(4)).toBe(true)
    expect(step.state.reloadOwed).toBe(true)
    expectModelInvariants(step.state, FLAT)

    expect(withoutStamps(begin(step.state, FLAT).ticket.sent)).toEqual([
      { action: 'set-finish', cardName: 'Brainstorm', finish: 'foil', cardId: 4 },
    ])
  })

  test('reloadDue: owed with edits pending is not due; emptied by a discard or an undo, it is', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const owed = settleSave(
      record(begun.state, SOL_RING_REMOVAL),
      FLAT,
      begun.ticket,
      renumbered,
      NO_ART_FLUSH,
    ).state
    expect(owed.reloadOwed).toBe(true)
    expect(reloadDue(owed, FLAT)).toBe(false)
    const discarded = discard(owed, FLAT)
    expect(reloadDue(discarded, FLAT)).toBe(true)

    // A settle is an undo boundary, so the undo case takes back an edit of its own.
    const edited = record(discarded, { action: 'add-section', section: 'Trades' })
    expect(reloadDue(edited, FLAT)).toBe(false)
    const back = undo(edited, FLAT)
    expect(back.outcome.kind).toBe('undone')
    expect(reloadDue(back.state, FLAT)).toBe(true)
  })
})

describe('ids a save is sending', () => {
  /** The Brainstorm `&3` add posted, then removed while the request is out (a removal of its own). */
  function sentThenRemoved(): { begun: FlatBegun; state: FlatState } {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    expect([...begun.state.inFlightIds]).toEqual([3])
    const removed = recordEvent(begun.state, FLAT, {
      record: { ...BRAINSTORM, action: 'remove' },
    })
    expect(removed.outcome).toMatchObject({ kind: 'recorded', releasedIds: [] })
    expectModelInvariants(removed.state, FLAT)
    return { begun, state: removed.state }
  }

  /** Add Ponder under the next id the pool draws. */
  function addPonder(state: FlatState): FlatState {
    const drawn = allocateCardId(state)
    expect(drawn.outcome).not.toBe(3)
    const next = record(drawn.state, {
      action: 'add',
      cardName: 'Ponder',
      set: 'm12',
      collectorNumber: '73',
      cardId: drawn.outcome,
    })
    expectModelInvariants(next, FLAT)
    return next
  }

  test('stay claimed until the settle, so an in-flight add cannot draw one', () => {
    const { begun, state } = sentThenRemoved()
    const step = settleSave(addPonder(state), FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.data.map((e) => [e.name, e.cardId])).toEqual([
      ['Lightning Bolt', 1],
      ['Sol Ring', 2],
      ['Ponder', 4],
    ])
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['remove', 'add'])
    expect(step.state.inFlightIds.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })

  test('stay claimed through a discard made while the request is out', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const discarded = discard(record(begun.state, SOL_RING_REMOVAL), FLAT)
    expect(discarded.pool.usedIds.has(3)).toBe(true)
    expectModelInvariants(discarded, FLAT)
    const step = settleSave(
      addPonder(discarded),
      FLAT,
      begun.ticket,
      saved([added(3)]),
      NO_ART_FLUSH,
    )

    expect(step.state.data.filter((e) => e.cardId === 3).map((e) => e.name)).toEqual(['Brainstorm'])
    expect(step.state.inFlightIds.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
  })
})

describe('after a failed save, an edit folds into the later of two pending events', () => {
  /** Binder with Sol Ring foil on disk. */
  const foilSolState = () =>
    stateOf<FlatData, FlatData[number]>(
      flatLoad(
        flatEntries(
          { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
          { name: 'Sol Ring', ...SOL_PRINTING, finish: 'foil', cardId: 2 },
        ),
      ),
      FLAT,
    )

  /** Run `sent` on `start`, begin a save, run `inFlight`, and fail the save. */
  function failedWith(
    start: FlatState,
    sent: (tx: FlatTx) => void,
    inFlight: (tx: FlatTx) => void,
  ): FlatTx {
    const before = createEditTransaction(start, FLAT)
    sent(before)
    const begun = begin(before.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    inFlight(during)
    const step = settleSave(during.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)
    return createEditTransaction(step.state, FLAT)
  }

  test('a finish', () => {
    const tx = failedWith(
      foilSolState(),
      (t) => t.setFinish('Sol Ring', 'nonfoil', 2),
      (t) => t.setFinish('Sol Ring', 'foil', 2),
    )
    expect(tx.changes.map((c) => c.action)).toEqual(['set-finish', 'set-finish'])

    tx.setFinish('Sol Ring', 'nonfoil', 2)
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('nonfoil')
    expect(tx.changes.filter((c) => c.action === 'set-finish')).toHaveLength(1)
    expectModelInvariants(tx.state, FLAT)

    tx.setFinish('Sol Ring', 'foil', 2)
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('foil')
    expect(tx.changes).toEqual([])
    expectModelInvariants(tx.state, FLAT)
  })

  test('a card’s categories', () => {
    const start = stateOf<FlatData, FlatData[number]>(
      flatLoad(binderEntries(), {
        categories: { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } },
      }),
      FLAT,
    )
    const tx = failedWith(
      start,
      (t) => t.setCategories('Sol Ring', []),
      (t) => t.setCategories('Sol Ring', ['Ramp']),
    )
    expect(tx.changes.map((c) => c.action)).toEqual(['set-categories', 'set-categories'])
    const held = () => tx.liveCategories().cards.get('sol ring')?.categories

    tx.setCategories('Sol Ring', [])
    expect(held()).toBeUndefined()
    expect(tx.changes).toHaveLength(1)

    tx.setCategories('Sol Ring', ['Ramp'])
    expect(held()).toEqual(['Ramp'])
    expect(tx.changes).toEqual([])
    expectModelInvariants(tx.state, FLAT)
  })

  test('a tag', () => {
    const tagsOf = (t: FlatTx) => t.data.find((e) => e.cardId === 2)?.tags
    const tag = (t: FlatTx, tags: CardTag[]) =>
      t.setTags({ cardName: 'Sol Ring', cardId: 2, tags, currentTags: tagsOf(t) })
    const tx = failedWith(
      binderState(),
      (t) => tag(t, ['ramp']),
      (t) => tag(t, []),
    )
    expect(tx.changes.map((c) => c.action)).toEqual(['add-tag', 'remove-tag'])
    expect(tagsOf(tx)).toBeUndefined()

    tag(tx, ['ramp'])
    expect(tagsOf(tx)).toEqual(['ramp'])
    expectModelInvariants(tx.state, FLAT)
    tag(tx, [])
    expect(tagsOf(tx)).toBeUndefined()
    expect(tx.changes).toEqual([])
    expectModelInvariants(tx.state, FLAT)
  })

  test('undo takes back the in-flight removal, then the add it removed', () => {
    const tx = failedWith(
      binderState(),
      (t) => t.addChange(BRAINSTORM),
      (t) => t.removeCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 }),
    )
    expect(tx.changes.map((c) => c.action)).toEqual(['add', 'remove'])

    expect(tx.undo().kind).toBe('undone')
    expect(tx.changes.map((c) => c.action)).toEqual(['add'])
    expect(tx.data.some((e) => e.name === 'Brainstorm')).toBe(true)
    expectModelInvariants(tx.state, FLAT)

    expect(tx.undo().kind).toBe('undone')
    expect(tx.changes).toEqual([])
    expect(tx.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expectModelInvariants(tx.state, FLAT)
  })
})

describe('following a renumbering save (bug 6)', () => {
  /** The server's word that it gave the later `&from` line of `name` the number `to`. */
  const renumberedTo = (to: number, from: number, name: string): SaveResult =>
    saved([saveEffect('updated', to, { previousCardId: from, name })])

  test('a line made while the request was out moves off the number the save gave', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    addBrainstorm(tx)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    during.addCard('Ponder', { set: 'm12', collectorNumber: '73', cardId: during.allocateId() })
    expect(during.data.find((e) => e.name === 'Ponder')?.cardId).toBe(4)
    during.stageArt(4, RING)
    const result = renumberedTo(4, 3, 'Brainstorm')
    if (result.kind !== 'saved') throw new Error('expected a landed save')

    // The flush never writes the art of the line the save did not send.
    const flush = planSaveArtFlush(during.state, FLAT, begun.ticket, {
      effects: result.effects,
      linesCombined: [],
    })
    expect(flush.writes).toEqual([])

    const step = settleSave(during.state, FLAT, begun.ticket, result, NO_ART_FLUSH)
    expect(step.state.data.map((e) => [e.name, e.cardId])).toEqual([
      ['Lightning Bolt', 1],
      ['Sol Ring', 2],
      ['Brainstorm', 4],
      ['Ponder', 5],
    ])
    expect(withoutStamps(step.state.log.changes)).toMatchObject([
      { action: 'add', cardName: 'Ponder', cardId: 5 },
    ])
    expect(stagedArtOf(step.state.art, 5)).toEqual(RING)
    expect(stagedArtOf(step.state.art, 4)).toBeUndefined()
    expect(poolIds(step.state)).toEqual([1, 2, 3, 4, 5])
    expectModelInvariants(step.state, FLAT)
  })

  test('a number two lines carried is not followed, and an edit naming it is refused', () => {
    const load = flatLoad(
      flatEntries(
        { name: 'Brainstorm', set: 'ice', collectorNumber: '61', cardId: 3 },
        { name: 'Ponder', set: 'm12', collectorNumber: '73', cardId: 3 },
      ),
    )
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    tx.addChange({ action: 'add-section', section: 'Trades' })
    const begun = begin(tx.state, FLAT)
    // An edit by id is refused on a number two cards share, so the pending
    // event naming &3 is put in the log directly (as an import could leave it).
    const finish: ChangeInput = {
      action: 'set-finish',
      cardName: 'Brainstorm',
      finish: 'foil',
      cardId: 3,
    }
    const during = withUnappliedPending(begun.state, finish)
    const step = settleSave(during, FLAT, begun.ticket, renumberedTo(4, 3, 'Ponder'), NO_ART_FLUSH)

    expect(step.state.baseline.map((e) => e.cardId)).toEqual([3, 3])
    // &3 names Ponder too, so the replay over the saved file does not apply
    // the edit to it: dropped and reported, and with nothing left pending the
    // re-read the renumbering owes is due now.
    expect(step.outcome).toMatchObject({
      kind: 'saved',
      stillPending: 0,
      needsReload: true,
      refused: [{ change: finish, reason: 'not-applicable' }],
    })
    expect(step.state.log.changes).toEqual([])
    expect(step.state.data.map((e) => e.finish)).toEqual(['nonfoil', 'nonfoil'])
  })

  test('a number its only line holds under another name is not followed', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    addBrainstorm(tx)
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    during.setFinish('Brainstorm', 'foil', 3)
    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      renumberedTo(4, 3, 'Ponder'),
      NO_ART_FLUSH,
    )

    expect(step.state.baseline.find((e) => e.name === 'Brainstorm')?.cardId).toBe(3)
    expect(withoutStamps(step.state.log.changes)).toMatchObject([{ cardId: 3 }])
    expect(step.state.reloadOwed).toBe(true)
    expectModelInvariants(step.state, FLAT)
  })

  test('an in-flight pin of the renumbered line names its new number', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.addCard('Brainstorm', { cardId: 3 })
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    during.addChange({
      action: 'move-to',
      cardName: 'Brainstorm',
      set: 'ice',
      collectorNumber: '61',
      from: BINDER,
      replacesCardId: 3,
    })
    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      renumberedTo(4, 3, 'Brainstorm'),
      NO_ART_FLUSH,
    )

    expect(step.state.log.changes).toMatchObject([{ action: 'move-to', replacesCardId: 4 }])
    expect(step.state.data.find((e) => e.name === 'Brainstorm')).toMatchObject({
      cardId: 4,
      set: 'ice',
    })
    expectModelInvariants(step.state, FLAT)
  })
})

describe('one renumbering plan for the flush and the settle (bug 6)', () => {
  /** Bolt &1, Sol Ring &2 and Brainstorm &3 on disk. */
  const withBrainstorm = () =>
    stateOf<FlatData, FlatData[number]>(
      flatLoad([
        ...binderEntries(),
        ...flatEntries({ name: 'Brainstorm', set: 'ice', collectorNumber: '61', cardId: 3 }),
      ]),
      FLAT,
    )

  /** Begin a save of an unrelated edit on `state`. */
  const beginUnrelated = (state: FlatState): FlatBegun => {
    const tx = createEditTransaction(state, FLAT)
    tx.addChange({ action: 'add-section', section: 'Trades' })
    return begin(tx.state, FLAT)
  }

  test('a fresh id for a pending line is never a number the file may still hold', () => {
    const begun = beginUnrelated(withBrainstorm())
    const during = createEditTransaction(begun.state, FLAT)
    during.addCard('Ponder', { set: 'm12', collectorNumber: '73', cardId: during.allocateId() })
    during.removeCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3 })
    expect(during.data.find((e) => e.name === 'Ponder')?.cardId).toBe(4)

    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 4, { previousCardId: 3, name: 'Brainstorm' })]),
      NO_ART_FLUSH,
    )
    const ponder = step.state.data.find((e) => e.name === 'Ponder')?.cardId
    expect([1, 2, 3, 4]).not.toContain(ponder)
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expectModelInvariants(step.state, FLAT)
  })

  test('a fresh id is never the number of a line the saved file holds, even one freed in flight', () => {
    // Bolt &1 and two lines without an id. The save numbers those &3 and &4,
    // which takes the &3 an in-flight add drew; that add moves to a fresh id.
    // A removal of Bolt &1 recorded after it freed &1 in the pool, but the file
    // still holds &1, and the add stands before the removal.
    const load = flatLoad(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146' },
        { name: 'Sol Ring', ...SOL_PRINTING },
      ),
    )
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    addInAnotherPrinting(tx, 'Lightning Bolt', { set: 'm11', collectorNumber: '146' })
    const begun = begin(tx.state, FLAT)
    const during = createEditTransaction(begun.state, FLAT)
    addInAnotherPrinting(during, 'Ponder', { set: 'm12', collectorNumber: '73' })
    expect(during.data.find((e) => e.name === 'Ponder')?.cardId).toBe(3)
    during.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })

    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      saved([
        saveEffect('updated', 3, { name: 'Lightning Bolt' }),
        saveEffect('updated', 4, { name: 'Sol Ring' }),
      ]),
      NO_ART_FLUSH,
    )
    expect(step.state.data.find((e) => e.name === 'Ponder')?.cardId).toBe(5)
    expectModelInvariants(step.state, FLAT)

    // Re-adding the removed copy takes the removal back: Bolt &1 returns beside Ponder &5.
    const readded = recordEvent(step.state, FLAT, {
      record: { action: 'add', cardName: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 },
    })
    expect(readded.outcome.kind).toBe('cancelled')
    expect(readded.state.data.filter((e) => e.cardId === 1).map((e) => e.name)).toEqual([
      'Lightning Bolt',
    ])
    expectModelInvariants(readded.state, FLAT)
  })

  test('an unfollowed renumbering writes no art to the new number and keeps the old one saved', () => {
    const tx = createEditTransaction(withBrainstorm(), FLAT)
    tx.stageArt(3, RING)
    const begun = beginUnrelated(tx.state)
    const effects = [saveEffect('updated', 4, { previousCardId: 3, name: 'Ponder' })]

    const flush = planSaveArtFlush(begun.state, FLAT, begun.ticket, { effects, linesCombined: [] })
    expect(flush.writes).toEqual([])
    expect(flush.savedIds.has(3)).toBe(true)

    const step = settleSave(begun.state, FLAT, begun.ticket, saved(effects), NO_ART_FLUSH)
    expect(stagedArtOf(step.state.art, 3)).toEqual(RING)
    expectModelInvariants(step.state, FLAT)
  })

  test('a pending line on the number an unfollowed renumbering took moves off it, art unflushed', () => {
    const tx = createEditTransaction(withBrainstorm(), FLAT)
    tx.stageArt(3, RING)
    const begun = beginUnrelated(tx.state)
    const during = createEditTransaction(begun.state, FLAT)
    during.addCard('Black Lotus', {
      set: 'lea',
      collectorNumber: '232',
      cardId: during.allocateId(),
    })
    during.stageArt(4, BOLT_ART)
    const effects = [saveEffect('updated', 4, { previousCardId: 3, name: 'Ponder' })]

    const flush = planSaveArtFlush(during.state, FLAT, begun.ticket, { effects, linesCombined: [] })
    expect(flush.writes).toEqual([])

    const step = settleSave(during.state, FLAT, begun.ticket, saved(effects), NO_ART_FLUSH)
    const lotus = step.state.data.find((e) => e.name === 'Black Lotus')?.cardId
    expect(lotus).toBe(5)
    expect(stagedArtOf(step.state.art, 5)).toEqual(BOLT_ART)
    expect(stagedArtOf(step.state.art, 3)).toEqual(RING)
    expectModelInvariants(step.state, FLAT)
  })

  test('a pending line on the number the server gave a hand-added line moves off it', () => {
    const load = flatLoad([
      ...binderEntries(),
      ...flatEntries({ name: 'Ponder', set: 'm12', collectorNumber: '73' }),
    ])
    const begun = beginUnrelated(stateOf<FlatData, FlatData[number]>(load, FLAT))
    const during = createEditTransaction(begun.state, FLAT)
    during.addCard('Black Lotus', {
      set: 'lea',
      collectorNumber: '232',
      cardId: during.allocateId(),
    })
    expect(during.data.find((e) => e.name === 'Black Lotus')?.cardId).toBe(3)

    const step = settleSave(
      during.state,
      FLAT,
      begun.ticket,
      saved([saveEffect('updated', 3, { name: 'Ponder' })]),
      NO_ART_FLUSH,
    )
    expect(step.state.data.find((e) => e.name === 'Black Lotus')?.cardId).toBe(4)
    expect(step.state.log.changes).toMatchObject([{ action: 'add', cardId: 4 }])
    expect(step.state.pool.usedIds.has(3)).toBe(true)
    expectModelInvariants(step.state, FLAT)
  })
})

describe('settleSave — failed and stale', () => {
  test('a failed save with nothing refused at begin leaves the state as it was, no longer saving', () => {
    const state = record(binderState(), BRAINSTORM)
    const begun = begin(state, FLAT)
    const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 0 })
    expect(step.state).toEqual({ ...state, saving: false })
    expect(step.state.data).toBe(state.data)
    expect(step.state.log).toBe(state.log)
  })

  test('a failed save drops what begin refused, and keeps the hash, baseline and the rest', () => {
    const state = withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE)
    const begun = begin(state, FLAT)
    const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 1 })
    expect(withoutStamps(step.state.log.changes)).toEqual([BRAINSTORM])
    expect(step.state.contentHash).toBe('hash-0')
    expect(step.state.baseline).toBe(state.baseline)
    expect(step.state.hasSavedThisSession).toBe(false)
    expect(step.state.saving).toBe(false)
    expect(step.state.inFlightIds).toBe(NO_IN_FLIGHT_IDS)
    expectModelInvariants(step.state, FLAT)
  })

  test('a failed save leaves the sent events pending beside the in-flight ones, as recorded', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, { ...BRAINSTORM, action: 'remove' })
    const step = settleSave(inFlight, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 0 })
    expect(step.state.log).toBe(inFlight.log)
    expect(step.state.data).toBe(inFlight.data)
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expect(step.state.saving).toBe(false)
    expect(step.state.sentChangeIds.size).toBe(0)
    expectModelInvariants(step.state, FLAT)
    expect(begin(step.state, FLAT).ticket.sent.map((c) => c.action)).toEqual(['add', 'remove'])
  })

  test('a failed save whose refused add takes a card’s last line keeps its categories pending, dormant', () => {
    // No shipped reducer refuses an add; this one refuses every add. The
    // session is edited under FLAT, so Brainstorm's line exists while it is
    // edited, and the save is begun and settled under the refusing ops, so the
    // begin replay refuses the add and the settle drops it.
    const ops = refusingOps('add', 'not-applicable')
    const tx = createEditTransaction(record(binderState(), BRAINSTORM), FLAT)
    expectModelInvariants(tx.state, FLAT)
    expect(tx.setCategories('Brainstorm', ['Draw']).kind).toBe('recorded')
    expectModelInvariants(tx.state, FLAT)
    expect(tx.addChange({ action: 'add-section', section: 'Trades' }).kind).toBe('recorded')
    expectModelInvariants(tx.state, FLAT)
    const begun = begin(tx.state, ops)
    const step = settleSave(begun.state, ops, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)
    expectModelInvariants(step.state, ops)

    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(false)
    expect(step.state.log.changes.map((c) => c.action)).toEqual(['set-categories', 'add-section'])
    expect(liveChangesOf(step.state, ops).map((c) => c.action)).toEqual(['add-section'])
    const back = undo(step.state, ops)
    expectModelInvariants(back.state, ops)
    expect(back.state.log.changes.map((c) => c.action)).toEqual(['set-categories'])
    expect(isDirty(back.state, ops)).toBe(false)
  })

  test('an answer for a load that has been replaced is not adopted, even with the same data', () => {
    const load = flatLoad(binderEntries())
    const { ticket } = begin(record(stateOf(load, FLAT), BRAINSTORM), FLAT)
    const reloaded = createEditorState<FlatData, FlatData[number]>(load, FLAT)
    const step = settleSave(reloaded, FLAT, ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'stale' })
    expect(step.state).toBe(reloaded)
  })
})

describe('carriesSave', () => {
  test('holds through edits made while the request is out', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    expect(carriesSave(begun.state, begun.ticket)).toBe(true)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    expect(carriesSave(inFlight, begun.ticket)).toBe(true)
  })

  test('not after a discard dropped the sent changes', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    expect(carriesSave(discard(begun.state, FLAT), begun.ticket)).toBe(false)
  })

  test('not for another load of the same list, though it holds the sent changes', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const reloaded: FlatState = { ...begun.state, load: { slug: begun.state.load.slug } }
    expect(carriesSave(reloaded, begun.ticket)).toBe(false)
  })
})

describe('abandonSave', () => {
  test('clears the save and keeps the sent and in-flight changes pending, as recorded', () => {
    const begun = begin(record(binderState(), BRAINSTORM), FLAT)
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    expect(inFlight.inFlightIds.size).toBeGreaterThan(0)
    const abandoned = abandonSave(inFlight, begun.ticket)

    expect(abandoned.saving).toBe(false)
    expect(abandoned.inFlightIds.size).toBe(0)
    expect(abandoned.sentChangeIds.size).toBe(0)
    expect(abandoned.log).toBe(inFlight.log)
    expect(abandoned.data).toBe(inFlight.data)
    expect(abandoned.pool).toBe(inFlight.pool)
    expect(abandoned.art).toBe(inFlight.art)
    expectModelInvariants(abandoned, FLAT)
    // The next save begins and sends both, in the order they were recorded.
    expect(begin(abandoned, FLAT).ticket.sent.map((c) => c.action)).toEqual(['add', 'remove'])
  })

  test('hands back a state of another load by identity', () => {
    const load = flatLoad(binderEntries())
    const { ticket } = begin(record(stateOf(load, FLAT), BRAINSTORM), FLAT)
    const reloaded = createEditorState<FlatData, FlatData[number]>(load, FLAT)
    expect(abandonSave(reloaded, ticket)).toBe(reloaded)
  })
})
