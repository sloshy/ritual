import { describe, expect, test } from 'bun:test'
import { createEditTransaction, type EditTransaction } from '../../../src/editor/edit-transaction'
import { removeCategory, renameCategory } from '../../../src/editor/edit-gestures'
import { categoryManagerOrder } from '../../../src/editor/category-edits'
import {
  type EventOutcome,
  isDirty,
  liveCategoriesOf,
  liveChangesOf,
  reloadDue,
  replayedCategoriesOf,
  restoreSession,
  type AddCardOptions,
  type EditorState,
} from '../../../src/editor/editor-model'
import { beginSave, settleSave, type SaveTicket } from '../../../src/editor/editor-save'
import { NO_ART_FLUSH } from '../../../src/editor/editor-art'
import { recordChange } from '../../../src/editor/change-log'
import {
  cardCategoriesOf,
  type CardCategoriesRecord,
} from '../../../src/list/card-categories-record'
import type { ChangeEvent } from '../../../src/changes/change-event'
import type { DeckData } from '../../../src/list/deck'
import {
  BINDER,
  BOLT_PRINTING,
  DECK,
  FLAT,
  SOL_PRINTING,
  addInAnotherPrinting,
  begin,
  binderEntries,
  binderState,
  categorizedBinderTx,
  changeCardNames,
  deckLoad,
  deckOf,
  expectModelInvariants,
  flatEntries,
  flatTx,
  saved,
  serverLanding,
  stateOf,
  withoutStamps,
  type FlatData,
} from '../../helpers/editor-model'

/**
 * A `set-categories` whose card has no line in the data stays pending where it
 * was recorded, dormant: it is not one of the pending changes, and it counts
 * again as soon as a line of that name is back, however the line came back.
 */

type FlatTx = EditTransaction<FlatData, FlatData[number]>
type DeckTx = EditTransaction<DeckData, unknown>

/** The model invariants of the transaction's state. */
function expectConsistent<TData extends FlatData | DeckData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
): void {
  expectModelInvariants(tx.state, tx.ops)
}

/** The categories `record` gives `cardName`; `[]` for none. */
function categoriesIn(record: CardCategoriesRecord, cardName: string): readonly string[] {
  return cardCategoriesOf(record, cardName) ?? []
}

/** The categories the record the list shows gives `cardName`. */
function heldBy<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  cardName: string,
): readonly string[] {
  return categoriesIn(tx.liveCategories(), cardName)
}

/** The actions of the pending changes (dormant events left out). */
function liveActions<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
): ChangeEvent['action'][] {
  return tx.liveChanges.map((change) => change.action)
}

const M11_BOLT = { set: 'm11', collectorNumber: '146' } satisfies AddCardOptions
const CMR_SOL = { set: 'cmr', collectorNumber: '472' } satisfies AddCardOptions
const BOLT_1 = { ...BOLT_PRINTING, cardId: 1 } satisfies AddCardOptions
const SOL_2 = { ...SOL_PRINTING, cardId: 2 } satisfies AddCardOptions

/** Remove Bolt `&1`, asserting it is recorded. */
function removeBolt(tx: FlatTx): void {
  expect(tx.removeCard('Lightning Bolt', BOLT_1).kind).toBe('recorded')
  expectConsistent(tx)
}

/** Add a removed card again as the editor does: under a placeholder, which the removal's line replaces. */
function readd<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  cardName: string,
  printing: AddCardOptions,
): EventOutcome {
  return tx.addCard(cardName, { ...printing, cardId: tx.allocateId() })
}

describe('a removed category stays off a card whose line comes back', () => {
  test('removeCategory, remove the last line, re-add in another printing', () => {
    const tx = categorizedBinderTx()
    expect(removeCategory(tx, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(tx)
    removeBolt(tx)
    addInAnotherPrinting(tx, 'Lightning Bolt', M11_BOLT)
    expectConsistent(tx)

    expect(heldBy(tx, 'Lightning Bolt')).toEqual([])
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])
  })

  test('remove, removeCategory, re-add in another printing, remove that copy, re-add', () => {
    const tx = categorizedBinderTx()
    removeBolt(tx)
    expect(removeCategory(tx, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(tx)
    addInAnotherPrinting(tx, 'Lightning Bolt', M11_BOLT)
    expectConsistent(tx)
    expect(heldBy(tx, 'Lightning Bolt')).toEqual([])
    const m11 = tx.data.find((e) => e.name === 'Lightning Bolt')!
    expect(tx.removeCard('Lightning Bolt', { ...M11_BOLT, cardId: m11.cardId }).kind).toBe(
      'cancelled',
    )
    expectConsistent(tx)
    expect(tx.data.some((e) => e.name === 'Lightning Bolt')).toBe(false)
    // The original printing again: it cancels the first removal.
    expect(readd(tx, 'Lightning Bolt', BOLT_1).kind).toBe('cancelled')
    expectConsistent(tx)

    expect(tx.data.some((e) => e.name === 'Lightning Bolt')).toBe(true)
    expect(heldBy(tx, 'Lightning Bolt')).toEqual([])
  })

  /** Bolt's only line removed, then the category Burn removed while Bolt is gone. */
  const burnRemovedWhileBoltGone = (): FlatTx => {
    const tx = categorizedBinderTx()
    removeBolt(tx)
    expect(removeCategory(tx, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(tx)
    expect(categoryManagerOrder(tx.liveCategories())).not.toContain('Burn')
    return tx
  }

  test('removeCategory records the card whose line is gone too, after its removal', () => {
    const tx = burnRemovedWhileBoltGone()

    expect(tx.changes.map((c) => [c.action, 'cardName' in c ? c.cardName : null])).toEqual([
      ['remove', 'Lightning Bolt'],
      ['set-categories', 'Lightning Bolt'],
      ['set-categories', 'Sol Ring'],
      ['set-category-order', null],
    ])
    expect(liveActions(tx)).toEqual(['remove', 'set-categories', 'set-category-order'])
  })

  test('undo takes back the re-add, the category removal and the line removal, step by step', () => {
    const tx = burnRemovedWhileBoltGone()
    expect(readd(tx, 'Lightning Bolt', BOLT_1).kind).toBe('cancelled')
    expectConsistent(tx)

    expect(tx.undo().kind).toBe('undone')
    expectConsistent(tx)
    expect(tx.data.some((e) => e.name === 'Lightning Bolt')).toBe(false)
    expect(categoryManagerOrder(tx.liveCategories())).not.toContain('Burn')
    // The category removal's three events, the order first.
    for (let step = 0; step < 3; step++) {
      expect(tx.undo().kind).toBe('undone')
      expectConsistent(tx)
    }
    expect(tx.changes.map((c) => c.action)).toEqual(['remove'])
    expect(categoryManagerOrder(tx.liveCategories())).toContain('Burn')
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp', 'Burn'])
    expect(tx.undo().kind).toBe('undone')
    expectConsistent(tx)
    expect(tx.changes).toEqual([])
    expect(tx.data.some((e) => e.name === 'Lightning Bolt')).toBe(true)
    expect(heldBy(tx, 'Lightning Bolt')).toEqual(['Burn'])
  })
})

describe('a gone card’s category edit replays where it was recorded, before a later rename', () => {
  /** Sol Ring set to Burn, Burn renamed to Fire, then Sol Ring's only line removed. */
  function burnRenamedThenSolRemoved(): FlatTx {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(tx.setCategories('Sol Ring', ['Burn']).kind).toBe('recorded')
    expectConsistent(tx)
    expect(renameCategory(tx, 'Burn', 'Fire')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(tx)
    expect(tx.removeCard('Sol Ring', SOL_2).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.data.some((e) => e.name === 'Sol Ring')).toBe(false)
    return tx
  }

  const backAgain: [how: string, back: (tx: FlatTx) => void][] = [
    [
      'a re-add that cancels the removal',
      (tx) => expect(readd(tx, 'Sol Ring', SOL_2).kind).toBe('cancelled'),
    ],
    ['a re-add in another printing', (tx) => addInAnotherPrinting(tx, 'Sol Ring', CMR_SOL)],
    ['an undo of the removal', (tx) => expect(tx.undo().kind).toBe('undone')],
  ]
  for (const [how, back] of backAgain) {
    test(`${how}: the card holds Fire`, () => {
      const tx = burnRenamedThenSolRemoved()
      back(tx)
      expectConsistent(tx)

      expect(tx.data.some((e) => e.name === 'Sol Ring')).toBe(true)
      expect(heldBy(tx, 'Sol Ring')).toEqual(['Fire'])
      expect(categoryManagerOrder(tx.liveCategories())).not.toContain('Burn')
    })
  }
})

describe('two lines of one name: the edits go dormant with the last', () => {
  const twoSolRings = (): FlatTx =>
    flatTx(
      flatEntries(
        { name: 'Sol Ring', ...SOL_PRINTING, cardId: 1 },
        { name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 },
      ),
    )
  test('a flat list: one removal keeps them live, both make them dormant, re-adding the card revives them', () => {
    const tx = twoSolRings()
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 }).kind).toBe('recorded')
    expectConsistent(tx)
    expect(liveActions(tx)).toEqual(['set-categories', 'remove'])
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])

    expect(tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 1 }).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.data).toEqual([])
    expect(tx.changes.map((c) => c.action)).toEqual(['set-categories', 'remove', 'remove'])
    expect(liveActions(tx)).toEqual(['remove', 'remove'])
    expect(heldBy(tx, 'Sol Ring')).toEqual([])

    expect(readd(tx, 'Sol Ring', SOL_PRINTING).kind).toBe('cancelled')
    expectConsistent(tx)
    expect(liveActions(tx)).toEqual(['set-categories', 'remove'])
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])
  })

  const twoLines = deckOf({
    Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    Sideboard: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
  })
  for (const cancelled of [1, 2]) {
    test(`a deck: the same across two sections’ lines, cancelling &${cancelled}`, () => {
      const tx: DeckTx = createEditTransaction(stateOf(deckLoad(twoLines)), DECK)
      expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
      expectConsistent(tx)
      expect(tx.removeCard('Sol Ring', { cardId: 2 }).kind).toBe('recorded')
      expectConsistent(tx)
      expect(liveActions(tx)).toEqual(['set-categories', 'remove'])

      expect(tx.removeCard('Sol Ring', { cardId: 1 }).kind).toBe('recorded')
      expectConsistent(tx)
      expect(liveActions(tx)).toEqual(['remove', 'remove'])
      expect(heldBy(tx, 'Sol Ring')).toEqual([])

      expect(readd(tx, 'Sol Ring', { section: cancelled === 1 ? 'Main' : 'Sideboard' }).kind).toBe(
        'cancelled',
      )
      expectConsistent(tx)
      expect(liveActions(tx)).toEqual(['set-categories', 'remove'])
      expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])
    })
  }
})

const NEW_BRAINSTORM = { set: 'ice', collectorNumber: '61', cardId: -1 } satisfies AddCardOptions

/** Brainstorm added, categorized and removed again (the removal cancels the add). */
function addedCategorizedRemoved(): FlatTx {
  const tx = createEditTransaction(binderState(), FLAT)
  expect(tx.addCard('Brainstorm', NEW_BRAINSTORM).kind).toBe('recorded')
  expectConsistent(tx)
  expect(tx.setCategories('Brainstorm', ['Draw']).kind).toBe('recorded')
  expectConsistent(tx)
  expect(tx.removeCard('Brainstorm', NEW_BRAINSTORM).kind).toBe('cancelled')
  expectConsistent(tx)
  return tx
}

describe('a card added, categorized and removed', () => {
  test('leaves nothing to save, and undo brings the card back with its category', () => {
    const tx = addedCategorizedRemoved()

    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'set-categories', cardName: 'Brainstorm', categories: ['Draw'] },
    ])
    expect(tx.liveChanges).toEqual([])
    expect(isDirty(tx.state, FLAT)).toBe(false)
    const begun = beginSave(tx.state, FLAT)
    expect(begun.outcome).toEqual({ kind: 'nothing-to-save', refused: [] })
    expect(begun.state).toBe(tx.state)

    expect(tx.undo().kind).toBe('undone')
    expectConsistent(tx)
    expect(tx.data.some((e) => e.name === 'Brainstorm')).toBe(true)
    expect(liveActions(tx)).toEqual(['add', 'set-categories'])
    expect(heldBy(tx, 'Brainstorm')).toEqual(['Draw'])
  })

  test('reloadDue: an owed reload is due when only dormant events are pending', () => {
    const state = addedCategorizedRemoved().state
    expect(reloadDue({ ...state, reloadOwed: true }, FLAT)).toBe(true)
    expect(reloadDue(state, FLAT)).toBe(false)
  })
})

describe('the pending changes', () => {
  test('liveChangesOf is the pending list itself when nothing is dormant', () => {
    const tx = categorizedBinderTx()
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    expect(liveChangesOf(tx.state, FLAT)).toBe(tx.state.log.changes)
  })

  test('an event or stored key spelled in another case than the line is live', () => {
    const tx = flatTx(binderEntries(), { order: ['Burn'], cards: { 'SOL RING': ['Burn'] } })
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Burn'])
    expect(tx.setCategories('LIGHTNING BOLT', ['Burn']).kind).toBe('recorded')
    expectConsistent(tx)

    expect(liveActions(tx)).toEqual(['set-categories'])
    expect(isDirty(tx.state, FLAT)).toBe(true)
    expect(changeCardNames(begin(tx.state, FLAT).ticket.sent)).toEqual(['LIGHTNING BOLT'])
  })
})

/**
 * Bolt set to Burn and Draw, then its only line removed (its edit dormant);
 * Sol Ring set to Ramp alone (live).
 */
function liveAndDormant(): FlatTx {
  const tx = categorizedBinderTx()
  expect(tx.setCategories('Lightning Bolt', ['Burn', 'Draw']).kind).toBe('recorded')
  expectConsistent(tx)
  removeBolt(tx)
  expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
  expectConsistent(tx)
  expect(changeCardNames(tx.changes)).toEqual(['Lightning Bolt', 'Lightning Bolt', 'Sol Ring'])
  expect(liveActions(tx)).toEqual(['remove', 'set-categories'])
  return tx
}

describe('beginSave leaves the dormant events out', () => {
  test('neither sent nor frozen; an in-flight removeCategory folds into the dormant event', () => {
    const tx = liveAndDormant()
    const dormant = tx.changes[0]!
    const begun = begin(tx.state, FLAT)
    expectModelInvariants(begun.state, FLAT)

    expect(withoutStamps(begun.ticket.sent)).toMatchObject([
      { action: 'remove', cardName: 'Lightning Bolt' },
      { action: 'set-categories', cardName: 'Sol Ring' },
    ])
    expect([...begun.state.sentChangeIds]).toEqual(begun.ticket.sent.map((c) => c.id))

    const inFlight = createEditTransaction(begun.state, FLAT)
    expect(removeCategory(inFlight, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(inFlight)
    // Bolt's dormant event was replaced (appended: a later removal names its
    // card); Sol Ring's sent one (Ramp alone) does not hold Burn and stays.
    expect(inFlight.changes.some((c) => c.id === dormant.id)).toBe(false)
    expect(withoutStamps(inFlight.changes)).toMatchObject([
      { action: 'remove', cardName: 'Lightning Bolt' },
      { action: 'set-categories', cardName: 'Sol Ring', categories: ['Ramp'] },
      { action: 'set-categories', cardName: 'Lightning Bolt', categories: ['Draw'] },
      { action: 'set-category-order', order: ['Ramp'] },
    ])
    expect(liveActions(inFlight)).toEqual(['remove', 'set-categories', 'set-category-order'])
    expect(categoriesIn(inFlight.replayedCategories(), 'Lightning Bolt')).toEqual(['Draw'])
  })

  test('nothing to send but a refused change: it is dropped, the dormant events stay', () => {
    const dormantOnly = addedCategorizedRemoved().state
    const ghost = recordChange(dormantOnly.log, {
      action: 'set-language',
      cardName: 'Ghost Card',
      language: 'ja',
      cardId: 9,
    }).log
    const begun = beginSave({ ...dormantOnly, log: ghost }, FLAT)
    expectModelInvariants(begun.state, FLAT)

    expect(begun.outcome).toMatchObject({
      kind: 'nothing-to-save',
      refused: [{ change: { cardName: 'Ghost Card' } }],
    })
    expect(begun.state.log.changes).toEqual(dormantOnly.log.changes)
    expect(begun.state.saving).toBe(false)
  })
})

describe('a landed save leaves what every on-screen card holds as it was', () => {
  test('dormant against the saved file and the replay: dropped', () => {
    const begun = begin(liveAndDormant().state, FLAT)
    const step = settleSave(
      begun.state,
      FLAT,
      begun.ticket,
      saved([], {
        prunedCategories: ['Lightning Bolt'],
      }),
      NO_ART_FLUSH,
    )
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.log.changes).toEqual([])
    expect(categoriesIn(replayedCategoriesOf(step.state), 'Lightning Bolt')).toEqual([])
  })

  test('of two gone cards, the one re-added while the save was out gets one appended event, the other loses its own', () => {
    const tx = categorizedBinderTx()
    expect(tx.setCategories('Lightning Bolt', ['Burn', 'Draw']).kind).toBe('recorded')
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    removeBolt(tx)
    expect(tx.removeCard('Sol Ring', SOL_2).kind).toBe('recorded')
    expectConsistent(tx)
    const begun = begin(tx.state, FLAT)
    expectModelInvariants(begun.state, FLAT)
    expect(begun.ticket.sent.map((c) => c.action)).toEqual(['remove', 'remove'])

    const inFlight = createEditTransaction(begun.state, FLAT)
    addInAnotherPrinting(inFlight, 'Lightning Bolt', M11_BOLT)
    expectConsistent(inFlight)
    const step = settleSave(
      inFlight.state,
      FLAT,
      begun.ticket,
      saved([], {
        prunedCategories: ['Lightning Bolt', 'Sol Ring'],
      }),
      NO_ART_FLUSH,
    )
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 2 })
    // To the server Bolt is a new card holding nothing: what it shows rides
    // one new event after its add; Sol Ring, gone from both, keeps nothing.
    expect(withoutStamps(step.state.log.changes)).toMatchObject([
      { action: 'add', cardName: 'Lightning Bolt' },
      { action: 'set-categories', cardName: 'Lightning Bolt', categories: ['Burn', 'Draw'] },
    ])
    expect(tx.changes.map((c) => c.id)).not.toContain(step.state.log.changes[1]!.id)
    expect(heldBy(createEditTransaction(step.state, FLAT), 'Lightning Bolt')).toEqual([
      'Burn',
      'Draw',
    ])
    expect(begin(step.state, FLAT).ticket.sent.map((c) => c.id)).toEqual(
      step.state.log.changes.map((c) => c.id),
    )
  })

  /**
   * A save of an unrelated section is out; meanwhile `edit` runs on Bolt
   * (which holds Draw on disk) and Bolt's only line is removed, neither sent.
   * The save lands.
   */
  function editedAndRemovedWhileOut(edit: (tx: FlatTx) => void): FlatTx {
    const start = flatTx(binderEntries(), {
      order: ['Draw'],
      cards: { 'Lightning Bolt': ['Draw'] },
    })
    expect(start.addChange({ action: 'add-section', section: 'Trades' }).kind).toBe('recorded')
    const begun = begin(start.state, FLAT)
    const inFlight = createEditTransaction(begun.state, FLAT)
    edit(inFlight)
    expectConsistent(inFlight)
    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved(), NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)
    expect(step.outcome).toMatchObject({ kind: 'saved' })
    return createEditTransaction(step.state, FLAT)
  }

  const reAdds: [how: string, readd: (tx: FlatTx) => void][] = [
    [
      'by cancelling the removal',
      (tx) => expect(readd(tx, 'Lightning Bolt', BOLT_1).kind).toBe('cancelled'),
    ],
    ['in another printing', (tx) => addInAnotherPrinting(tx, 'Lightning Bolt', M11_BOLT)],
  ]
  for (const [how, readd] of reAdds) {
    test(`a card still in the saved file keeps its in-flight edit; re-added ${how}, it holds it`, () => {
      const tx = editedAndRemovedWhileOut((t) => {
        expect(t.setCategories('Lightning Bolt', ['Ramp']).kind).toBe('recorded')
        removeBolt(t)
      })
      expect(tx.changes.map((c) => c.action)).toEqual(['set-categories', 'remove'])
      expect(liveActions(tx)).toEqual(['remove'])

      readd(tx)
      expectConsistent(tx)
      expect(heldBy(tx, 'Lightning Bolt')).toEqual(['Ramp'])
    })

    test(`a removeCategory made while the save was out stays; re-added ${how}, the card holds nothing`, () => {
      const tx = editedAndRemovedWhileOut((t) => {
        removeBolt(t)
        expect(removeCategory(t, 'Draw')).toEqual({ kind: 'done', refusedEdits: 0 })
      })
      expect(liveActions(tx)).toEqual(['remove', 'set-category-order'])

      readd(tx)
      expectConsistent(tx)
      expect(heldBy(tx, 'Lightning Bolt')).toEqual([])
    })
  }

  test('the settle counts only the live changes as still pending', () => {
    const begunFrom = flatTx(binderEntries(), {
      order: ['Draw'],
      cards: { 'Lightning Bolt': ['Draw'] },
    })
    expect(begunFrom.addChange({ action: 'add-section', section: 'Trades' }).kind).toBe('recorded')
    const begun = begin(begunFrom.state, FLAT)
    const inFlight = createEditTransaction(begun.state, FLAT)
    expect(inFlight.setCategories('Lightning Bolt', ['Ramp']).kind).toBe('recorded')
    removeBolt(inFlight)
    const step = settleSave(inFlight.state, FLAT, begun.ticket, saved(), NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 1, needsReload: false })
  })

  test('an event recorded while the save was out for a card gone from the saved file and the replay is dropped', () => {
    const tx = categorizedBinderTx()
    removeBolt(tx)
    const begun = begin(tx.state, FLAT)
    const inFlight = createEditTransaction(begun.state, FLAT)
    expect(inFlight.setCategories('Lightning Bolt', ['Draw']).kind).toBe('recorded')
    expectConsistent(inFlight)
    const step = settleSave(
      inFlight.state,
      FLAT,
      begun.ticket,
      saved([], { prunedCategories: ['Lightning Bolt'] }),
      NO_ART_FLUSH,
    )
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0 })
    expect(step.state.log.changes).toEqual([])
  })

  test('a save it cannot follow whose only leftovers are dropped dormant events needs a reload', () => {
    const begun = begin(liveAndDormant().state, FLAT)
    const step = settleSave(
      begun.state,
      FLAT,
      begun.ticket,
      saved([], {
        prunedCategories: ['Lightning Bolt'],
        linesCombined: [
          { cardName: 'Ghost Card', section: 'Main', survivorId: 7, foldedId: 5, quantity: 1 },
        ],
      }),
      NO_ART_FLUSH,
    )
    expectModelInvariants(step.state, FLAT)

    expect(step.state.log.changes).toEqual([])
    expect(step.outcome).toMatchObject({ kind: 'saved', stillPending: 0, needsReload: true })
  })

  test('a failed save drops nothing', () => {
    const state = liveAndDormant().state
    const begun = begin(state, FLAT)
    const step = settleSave(begun.state, FLAT, begun.ticket, { kind: 'failed' }, NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toEqual({ kind: 'failed', droppedRefused: 0 })
    expect(step.state.log).toBe(state.log)
    expect(liveChangesOf(step.state, FLAT).map((c) => c.action)).toEqual([
      'remove',
      'set-categories',
    ])
  })
})

describe('the record the list shows and the replayed record', () => {
  test('leave out and keep a gone card’s entries; a dormant event’s category stays out of the order', () => {
    const tx = flatTx(binderEntries(), {
      order: ['Ramp', 'Burn'],
      cards: { 'Sol Ring': ['Ramp'], 'Lightning Bolt': ['Burn'], 'Ghost Card': ['Burn'] },
    })
    removeBolt(tx)
    expect(tx.setCategories('Lightning Bolt', ['Burn', 'Fresh']).kind).toBe('recorded')
    expectConsistent(tx)

    const live = liveCategoriesOf(tx.state, FLAT)
    expect([...live.cards.keys()]).toEqual(['sol ring'])
    expect(live.order).toEqual(['Ramp', 'Burn'])

    const replayed = replayedCategoriesOf(tx.state)
    expect(categoriesIn(replayed, 'Lightning Bolt')).toEqual(['Burn', 'Fresh'])
    expect(categoriesIn(replayed, 'Ghost Card')).toEqual(['Burn'])
    expect(replayed.order).toEqual(['Ramp', 'Burn', 'Fresh'])
  })

  test('a gone card’s setCategories back to its on-disk value cancels the dormant event', () => {
    const tx = categorizedBinderTx()
    removeBolt(tx)
    expect(tx.setCategories('Lightning Bolt', ['Draw']).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.setCategories('Lightning Bolt', ['Burn']).kind).toBe('cancelled')
    expectConsistent(tx)

    expect(tx.changes.map((c) => c.action)).toEqual(['remove'])
  })
})

describe('the rename guard sees what a gone card holds', () => {
  test('a category held only by a dormant event refuses a rename onto it', () => {
    const tx = categorizedBinderTx()
    expect(tx.setCategories('Lightning Bolt', ['Fresh']).kind).toBe('recorded')
    removeBolt(tx)

    expect(renameCategory(tx, 'Ramp', 'Fresh')).toMatchObject({
      kind: 'refused',
      error: { kind: 'invalid-category' },
    })
    expect(liveActions(tx)).toEqual(['remove'])
  })

  test('a category held only by a stored name with no line refuses a rename onto it', () => {
    const tx = flatTx(binderEntries(), {
      order: ['Ramp'],
      cards: { 'Sol Ring': ['Ramp'], 'Ghost Card': ['Spooky'] },
    })

    expect(renameCategory(tx, 'Ramp', 'Spooky')).toMatchObject({
      kind: 'refused',
      error: { kind: 'invalid-category' },
    })
    expect(tx.changes).toEqual([])
  })
})

describe('restoreSession', () => {
  test('counts the live changes it restored, not the dormant ones', () => {
    const recorded = categorizedBinderTx()
    removeBolt(recorded)
    expect(recorded.setCategories('Lightning Bolt', ['Draw']).kind).toBe('recorded')
    expect(recorded.addChange({ action: 'add-section', section: 'Trades' }).kind).toBe('recorded')
    const fresh: EditorState<FlatData, FlatData[number]> = categorizedBinderTx().state
    const step = restoreSession(fresh, FLAT, recorded.changes)
    expectModelInvariants(step.state, FLAT)

    expect(step.outcome).toMatchObject({ kind: 'restored', restored: 2 })
    expect(step.state.log.changes).toHaveLength(3)
  })
})

describe('a move to another list that takes the last line', () => {
  test('a flat list: the edits go dormant where they were recorded, and undo revives them', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    expectConsistent(tx)
    const [event] = tx.changes
    expect(tx.moveCardToList('Sol Ring', BINDER, SOL_2).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.data.some((e) => e.name === 'Sol Ring')).toBe(false)
    expect(tx.changes[0]).toBe(event)
    expect(tx.liveChanges).not.toContain(event)
    expect(liveActions(tx)).toEqual(['move-from'])
    expect(heldBy(tx, 'Sol Ring')).toEqual([])

    expect(tx.undo().kind).toBe('undone')
    expectConsistent(tx)
    expect(liveActions(tx)).toEqual(['set-categories'])
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])
  })

  test('a flat list: a category renamed before the move is the one the card holds after an undo', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    expect(tx.setCategories('Sol Ring', ['Burn']).kind).toBe('recorded')
    expectConsistent(tx)
    expect(renameCategory(tx, 'Burn', 'Fire')).toEqual({ kind: 'done', refusedEdits: 0 })
    expectConsistent(tx)
    expect(tx.moveCardToList('Sol Ring', BINDER, SOL_2).kind).toBe('recorded')
    expectConsistent(tx)
    expect(tx.liveChanges.some((c) => c.action === 'set-categories')).toBe(false)

    expect(tx.undo().kind).toBe('undone')
    expectConsistent(tx)
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Fire'])
    expect(categoryManagerOrder(tx.liveCategories())).not.toContain('Burn')
  })

  test('a deck: moving one of a line’s two copies keeps them live, the second makes them dormant', () => {
    const deck = deckOf({ Main: [{ quantity: 2, name: 'Sol Ring', cardId: 1 }] })
    const tx: DeckTx = createEditTransaction(stateOf(deckLoad(deck)), DECK)
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    expectConsistent(tx)
    const [event] = tx.changes
    expect(tx.moveCardToList('Sol Ring', BINDER, { cardId: 1 }).kind).toBe('recorded')
    expectConsistent(tx)
    expect(liveActions(tx)).toEqual(['set-categories', 'move-from'])
    expect(heldBy(tx, 'Sol Ring')).toEqual(['Ramp'])

    expect(tx.moveCardToList('Sol Ring', BINDER, { cardId: 1 }).kind).toBe('recorded')
    expectConsistent(tx)
    expect(DECK.cardNames(tx.data)).toEqual([])
    expect(tx.changes[0]).toBe(event)
    expect(tx.liveChanges).not.toContain(event)
    expect(liveActions(tx)).toEqual(['move-from', 'move-from'])
    expect(heldBy(tx, 'Sol Ring')).toEqual([])
    expect(isDirty(tx.state, DECK)).toBe(true)
  })
})

describe('a card gone from the saved file but back on screen keeps what it shows', () => {
  /**
   * The two ways to re-add while the removal is out: another printing, or the
   * same one (recorded, not cancelling: the sent removal is frozen).
   */
  const reAddWays = (
    other: AddCardOptions,
    same: AddCardOptions,
  ): [how: string, printing: AddCardOptions][] => [
    ['in another printing', other],
    ['in the same printing', same],
  ]

  /** Land the save as the server would, from the state's on-disk categories. */
  function land(
    state: EditorState<FlatData, FlatData[number]>,
    ticket: SaveTicket<FlatData>,
  ): FlatTx {
    const { disk, result } = serverLanding(state.baselineCategories, FLAT, ticket)
    const step = settleSave(state, FLAT, ticket, result, NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)
    expect([...step.state.baselineCategories.cards.entries()]).toEqual([...disk.cards.entries()])
    return createEditTransaction(step.state, FLAT)
  }

  for (const [how, printing] of reAddWays(CMR_SOL, SOL_PRINTING)) {
    test(`a rename sent before the card's re-add ${how}: it still holds the renamed category`, () => {
      const tx = createEditTransaction(binderState(), FLAT)
      expect(tx.setCategories('Sol Ring', ['Burn']).kind).toBe('recorded')
      expect(renameCategory(tx, 'Burn', 'Fire')).toEqual({ kind: 'done', refusedEdits: 0 })
      expect(tx.removeCard('Sol Ring', SOL_2).kind).toBe('recorded')
      expectConsistent(tx)
      const begun = begin(tx.state, FLAT)
      expect(begun.ticket.sent.map((c) => c.action)).toEqual(['rename-category', 'remove'])
      const inFlight = createEditTransaction(begun.state, FLAT)
      addInAnotherPrinting(inFlight, 'Sol Ring', printing)
      expectConsistent(inFlight)
      expect(heldBy(inFlight, 'Sol Ring')).toEqual(['Fire'])

      const after = land(inFlight.state, begun.ticket)
      expect(heldBy(after, 'Sol Ring')).toEqual(['Fire'])
      expect(withoutStamps(begin(after.state, FLAT).ticket.sent)).toMatchObject([
        { action: 'add', cardName: 'Sol Ring' },
        { action: 'set-categories', cardName: 'Sol Ring', categories: ['Fire'] },
      ])
      expect(after.changes).toHaveLength(2)
    })
  }

  for (const [how, printing] of reAddWays(M11_BOLT, BOLT_PRINTING)) {
    test(`a card re-added ${how} and set back to its on-disk categories keeps them`, () => {
      const tx = categorizedBinderTx()
      removeBolt(tx)
      expect(tx.setCategories('Lightning Bolt', ['Draw']).kind).toBe('recorded')
      const begun = begin(tx.state, FLAT)
      expect(begun.ticket.sent.map((c) => c.action)).toEqual(['remove'])
      const inFlight = createEditTransaction(begun.state, FLAT)
      addInAnotherPrinting(inFlight, 'Lightning Bolt', printing)
      expect(inFlight.setCategories('Lightning Bolt', ['Burn']).kind).toBe('cancelled')
      expectConsistent(inFlight)
      expect(heldBy(inFlight, 'Lightning Bolt')).toEqual(['Burn'])

      const after = land(inFlight.state, begun.ticket)
      expect(heldBy(after, 'Lightning Bolt')).toEqual(['Burn'])
      expect(withoutStamps(begin(after.state, FLAT).ticket.sent)).toMatchObject([
        { action: 'add', cardName: 'Lightning Bolt' },
        { action: 'set-categories', cardName: 'Lightning Bolt', categories: ['Burn'] },
      ])
      expect(after.changes).toHaveLength(2)
    })

    test(`a category removed from a card re-added ${how} leaves nothing pending for it`, () => {
      const tx = categorizedBinderTx()
      removeBolt(tx)
      expect(removeCategory(tx, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })
      const begun = begin(tx.state, FLAT)
      const inFlight = createEditTransaction(begun.state, FLAT)
      addInAnotherPrinting(inFlight, 'Lightning Bolt', printing)
      expectConsistent(inFlight)
      expect(heldBy(inFlight, 'Lightning Bolt')).toEqual([])

      const after = land(inFlight.state, begun.ticket)
      expect(heldBy(after, 'Lightning Bolt')).toEqual([])
      expect(after.changes.map((c) => c.action)).toEqual(['add'])
      expect(withoutStamps(begin(after.state, FLAT).ticket.sent)).toMatchObject([
        { action: 'add', cardName: 'Lightning Bolt' },
      ])
    })
  }
})

describe('another list’s prunes in the save answer leave this list’s categories alone', () => {
  const SOURCE = { type: 'collection', name: 'Source' } as const

  /** Record an arriving Sol Ring (`move-to` from the source list), asserting it is recorded. */
  function arriveSolRing(tx: FlatTx): void {
    const outcome = tx.addChange({
      action: 'move-to',
      cardName: 'Sol Ring',
      ...SOL_PRINTING,
      cardId: tx.allocateId(),
      from: SOURCE,
    })
    expect(outcome.kind).toBe('recorded')
    expectConsistent(tx)
  }

  /** Land the save as the server would, its answer also naming the source list's prune of Sol Ring. */
  function landWithSourcePrune(tx: FlatTx): FlatTx {
    const begun = begin(tx.state, FLAT)
    const { disk, result } = serverLanding(tx.state.baselineCategories, FLAT, begun.ticket, [
      'Sol Ring',
    ])
    const step = settleSave(begun.state, FLAT, begun.ticket, result, NO_ART_FLUSH)
    expectModelInvariants(step.state, FLAT)
    expect([...step.state.baselineCategories.cards.entries()]).toEqual([...disk.cards.entries()])
    return createEditTransaction(step.state, FLAT)
  }

  /** After the landing Sol Ring holds Ramp, and clearing it records an edit the next save sends. */
  function expectRampKeptAndClearable(after: FlatTx): void {
    expect(heldBy(after, 'Sol Ring')).toEqual(['Ramp'])
    expect(categoriesIn(after.state.baselineCategories, 'Sol Ring')).toEqual(['Ramp'])
    expect(after.setCategories('Sol Ring', []).kind).toBe('recorded')
    expectConsistent(after)
    expect(withoutStamps(begin(after.state, FLAT).ticket.sent)).toEqual([
      { action: 'set-categories', cardName: 'Sol Ring', categories: [] },
    ])
  }

  test('a card held on disk, with another copy arriving', () => {
    const tx = flatTx(binderEntries(), { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } })
    arriveSolRing(tx)
    expectRampKeptAndClearable(landWithSourcePrune(tx))
  })

  test('an arriving card with no stored entry, categorized in the same save', () => {
    const tx = flatTx(flatEntries({ name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1 }))
    arriveSolRing(tx)
    expect(tx.setCategories('Sol Ring', ['Ramp']).kind).toBe('recorded')
    expectConsistent(tx)
    expectRampKeptAndClearable(landWithSourcePrune(tx))
  })
})
