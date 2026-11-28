import { describe, expect, test } from 'bun:test'
import {
  beginSave,
  settleSave,
  type SaveResult,
  type SaveTicket,
} from '../../../src/editor/editor-save'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import {
  NO_IN_FLIGHT_IDS,
  allocateCardId,
  categoriesRecordOf,
  createEditorState,
  discard,
  recordEvent,
  recordLatest,
  reloadDue,
  undo,
  type EditorState,
} from '../../../src/editor/editor-model'
import { NO_ART_FLUSH } from '../../../src/editor/editor-art'
import { recordChange } from '../../../src/editor/change-log'
import { consolidateSetCategories, type ChangeInput } from '../../../src/changes/change-event'
import type { SaveEffect } from '../../../src/changes/save-effects'
import {
  BRAINSTORM,
  FLAT,
  RING,
  binderEntries,
  binderState,
  expectArtFollowsLines,
  expectPoolCoversLines,
  flatLoad,
  flatOps,
  poolIds,
  saveEffect,
  stateOf,
  withoutStamps,
  type FlatData,
} from '../../helpers/editor-model'

/**
 * A save as the model sees it: what begin posts, and how settle adopts the
 * answer against whatever the session did while the request was out.
 */

type FlatState = EditorState<FlatData, FlatData[number]>

/** A set-language aimed at a card the list does not hold: what the engine refuses on replay. */
const GHOST_LANGUAGE: ChangeInput = {
  action: 'set-language',
  cardName: 'Ghost Card',
  language: 'ja',
  cardId: 9,
}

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

/** A begun save: the state marked saving, and its ticket. */
type Begun = { state: FlatState; ticket: SaveTicket<FlatData> }

/**
 * Begin, asserting there is something to post and that the state comes back
 * unchanged apart from `saving` (data, log, pool and art by identity).
 */
function begin(state: FlatState): Begun {
  const begun = beginSave(state, FLAT)
  if (begun.outcome.kind !== 'ready') throw new Error('expected a save to post')
  expect(begun.state.saving).toBe(true)
  expect(begun.state.data).toBe(state.data)
  expect(begun.state.log).toBe(state.log)
  expect(begun.state.pool).toBe(state.pool)
  expect(begun.state.art).toBe(state.art)
  return { state: begun.state, ticket: begun.outcome.ticket }
}

function saved(effects: SaveEffect[] = [], extra: Partial<SaveResult> = {}): SaveResult {
  return { kind: 'saved', contentHash: 'hash-1', effects, prunedCategories: [], ...extra }
}

const added = (cardId: number, extra: Partial<SaveEffect> = {}): SaveEffect =>
  saveEffect('added', cardId, extra)

/** Both line invariants. */
function expectInvariants(state: FlatState): void {
  expectPoolCoversLines(state, FLAT)
  expectArtFollowsLines(state, FLAT)
}

describe('beginSave', () => {
  test('nothing pending: nothing to save, same state', () => {
    const state = binderState()
    const begun = beginSave(state, FLAT)
    expect(begun.outcome).toEqual({ kind: 'nothing-to-save', refused: [] })
    expect(begun.state).toBe(state)
  })

  test('a list with no data saves nothing', () => {
    const state = record(binderState(flatOps({ hasData: () => false })), BRAINSTORM)
    const begun = beginSave(state, flatOps({ hasData: () => false }))
    expect(begun.outcome).toEqual({ kind: 'nothing-to-save', refused: [] })
    expect(begun.state).toBe(state)
  })

  test('a refusable pending change is left out of what is sent', () => {
    const state = withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE)
    const { ticket } = begin(state)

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
    expectInvariants(begun.state)
  })

  test('while a save is out, another does not begin', () => {
    const { state } = begin(record(binderState(), BRAINSTORM))
    const again = beginSave(record(state, SOL_RING_REMOVAL), FLAT)
    expect(again.outcome).toEqual({ kind: 'saving' })
  })
})

describe('settleSave — saved', () => {
  test('nothing in flight: the replay becomes the baseline and the data, the log empties', () => {
    let state = record(binderState(), BRAINSTORM)
    state = record(state, { action: 'add-section', section: 'Trades' })
    state = recordLatest(state, FLAT, (changes) =>
      consolidateSetCategories(changes, 'Brainstorm', ['Draw'], undefined),
    ).state
    state = recordLatest(state, FLAT, (changes) =>
      consolidateSetCategories(changes, 'Lightning Bolt', ['Burn'], undefined),
    ).state
    const begun = begin(state)
    const step = settleSave(
      begun.state,
      FLAT,
      begun.ticket,
      // The server pruned Bolt's entry.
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
    const categories = categoriesRecordOf(step.state)
    expect(categories.cards.get('brainstorm')?.categories).toEqual(['Draw'])
    expect(categories.cards.has('lightning bolt')).toBe(false)
    expectInvariants(step.state)
  })

  test('claims a line the server numbered, keeps removed ids free, and retires a flushed write', () => {
    const tx = createEditTransaction(record(binderState(), BRAINSTORM), FLAT)
    tx.stageArt(3, RING)
    tx.removeCard('Lightning Bolt', { set: 'lea', collectorNumber: '161', cardId: 1 })
    const begun = begin(tx.state)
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
    expectInvariants(step.state)
  })

  test('an edit made in flight stays pending over the new baseline, and is all the next save sends', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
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
    expect(step.state.log.undoStack).toEqual([])
    expectInvariants(step.state)

    const next = begin(step.state).ticket
    expect(next.continueSession).toBe(true)
    expect(next.contentHash).toBe('hash-1')
    expect(next.sent.map((c) => c.action)).toEqual(['remove'])
  })

  test('an in-flight edit that cancelled a sent change leaves the saved state (Q4)', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    // Removing the card the save is adding cancels the pending add.
    const inFlight = recordEvent(begun.state, FLAT, {
      record: { ...BRAINSTORM, action: 'remove' },
    })
    expect(inFlight.outcome.kind).toBe('cancelled')
    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.data).toBe(step.state.baseline)
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(true)
    expectInvariants(step.state)
  })

  test('undo is refused while the request is out, and a save is an undo boundary', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    const refused = undo(begun.state, FLAT)
    expect(refused.outcome).toEqual({ kind: 'refused', reason: 'saving' })
    expect(refused.state).toBe(begun.state)
    const step = settleSave(begun.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.data.some((e) => e.name === 'Brainstorm')).toBe(true)
    expectInvariants(step.state)
    // Nothing is left to take back.
    expect(undo(step.state, FLAT).outcome).toEqual({ kind: 'nothing-to-undo' })
  })

  test('an in-flight edit the new baseline refuses is dropped and reported', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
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
    expectInvariants(step.state)
  })

  test('the changes refused at begin are dropped and counted', () => {
    const begun = begin(withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE))
    const step = settleSave(begun.state, FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toMatchObject({ kind: 'saved', droppedRefused: 1, stillPending: 0 })
    expect(step.state.log.changes).toEqual([])
    expectInvariants(step.state)
  })
})

describe('settleSave — renumbering', () => {
  const renumbered = saved([added(4, { previousCardId: 3 })])

  test('with nothing pending, the list must be re-read', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    const step = settleSave(begun.state, FLAT, begun.ticket, renumbered, NO_ART_FLUSH)
    expect(step.outcome).toMatchObject({ needsReload: true })
    expect(step.state.reloadOwed).toBe(false)
  })

  test('with an edit in flight, the reload is owed to the settle that leaves nothing pending', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    const inFlight = record(begun.state, SOL_RING_REMOVAL)
    const first = settleSave(inFlight, FLAT, begun.ticket, renumbered, NO_ART_FLUSH)

    expect(first.outcome).toMatchObject({ needsReload: false, stillPending: 1 })
    expect(first.state.reloadOwed).toBe(true)
    // The client still holds the old number: the baseline is its own replay.
    expect(first.state.baseline.map((e) => e.cardId)).toEqual([1, 2, 3])
    expect(poolIds(first.state)).toEqual([1, 3, 4])
    expectInvariants(first.state)

    const next = begin(first.state)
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

  test('reloadDue: owed with edits pending is not due; emptied by a discard or an undo, it is', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    const owed = settleSave(
      record(begun.state, SOL_RING_REMOVAL),
      FLAT,
      begun.ticket,
      renumbered,
      NO_ART_FLUSH,
    ).state
    expect(owed.reloadOwed).toBe(true)
    expect(reloadDue(owed)).toBe(false)
    const discarded = discard(owed, FLAT)
    expect(reloadDue(discarded)).toBe(true)

    // A settle is an undo boundary, so the undo case takes back an edit of its own.
    const edited = record(discarded, { action: 'add-section', section: 'Trades' })
    expect(reloadDue(edited)).toBe(false)
    const back = undo(edited, FLAT)
    expect(back.outcome.kind).toBe('undone')
    expect(reloadDue(back.state)).toBe(true)
  })
})

describe('ids a save is sending', () => {
  /** The Brainstorm `&3` add posted, then taken back while the request is out (cancelling it). */
  function sentThenRemoved(): { begun: Begun; state: FlatState } {
    const begun = begin(record(binderState(), BRAINSTORM))
    expect([...begun.state.inFlightIds]).toEqual([3])
    const removed = recordEvent(begun.state, FLAT, {
      record: { ...BRAINSTORM, action: 'remove' },
    })
    expect(removed.outcome).toMatchObject({ kind: 'cancelled', releasedIds: [] })
    expectInvariants(removed.state)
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
    expectInvariants(next)
    return next
  }

  test('stay claimed until the settle, so an in-flight add cannot draw one', () => {
    const { begun, state } = sentThenRemoved()
    const step = settleSave(addPonder(state), FLAT, begun.ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.state.data.map((e) => [e.name, e.cardId])).toEqual([
      ['Lightning Bolt', 1],
      ['Sol Ring', 2],
      ['Brainstorm', 3],
      ['Ponder', 4],
    ])
    expect(step.state.inFlightIds.size).toBe(0)
    expectInvariants(step.state)
  })

  test('stay claimed through a discard made while the request is out', () => {
    const begun = begin(record(binderState(), BRAINSTORM))
    const discarded = discard(record(begun.state, SOL_RING_REMOVAL), FLAT)
    expect(discarded.pool.usedIds.has(3)).toBe(true)
    expectInvariants(discarded)
    const step = settleSave(
      addPonder(discarded),
      FLAT,
      begun.ticket,
      saved([added(3)]),
      NO_ART_FLUSH,
    )

    expect(step.state.data.filter((e) => e.cardId === 3).map((e) => e.name)).toEqual(['Brainstorm'])
    expect(step.state.inFlightIds.size).toBe(0)
    expectInvariants(step.state)
  })
})

describe('settleSave — failed and stale', () => {
  test('a failed save with nothing refused at begin leaves the state as it was, no longer saving', () => {
    const state = record(binderState(), BRAINSTORM)
    const begun = begin(state)
    const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 0 })
    expect(step.state).toEqual({ ...state, saving: false })
    expect(step.state.data).toBe(state.data)
    expect(step.state.log).toBe(state.log)
  })

  test('a failed save drops what begin refused, and keeps the hash, baseline and the rest', () => {
    const state = withUnappliedPending(record(binderState(), BRAINSTORM), GHOST_LANGUAGE)
    const begun = begin(state)
    const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 1 })
    expect(withoutStamps(step.state.log.changes)).toEqual([BRAINSTORM])
    expect(step.state.contentHash).toBe('hash-0')
    expect(step.state.baseline).toBe(state.baseline)
    expect(step.state.hasSavedThisSession).toBe(false)
    expect(step.state.saving).toBe(false)
    expect(step.state.inFlightIds).toBe(NO_IN_FLIGHT_IDS)
    expectInvariants(step.state)
  })

  test('an answer for a load that has been replaced is not adopted, even with the same data', () => {
    const load = flatLoad(binderEntries())
    const { ticket } = begin(record(stateOf(load, FLAT), BRAINSTORM))
    const reloaded = createEditorState<FlatData, FlatData[number]>(load, FLAT)
    const step = settleSave(reloaded, FLAT, ticket, saved([added(3)]), NO_ART_FLUSH)

    expect(step.outcome).toEqual({ kind: 'stale' })
    expect(step.state).toBe(reloaded)
  })
})
