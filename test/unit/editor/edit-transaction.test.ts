import { describe, expect, test } from 'bun:test'
import {
  createEditTransaction,
  runTransaction,
  type EditTransaction,
} from '../../../src/editor/edit-transaction'
import { stagedArtOf } from '../../../src/editor/editor-art'
import { createAddChange } from '../../../src/changes/change-event'
import { removeCategory } from '../../../src/editor/edit-gestures'
import type {
  AddCardOptions,
  LatestOutcome,
  LatestWinsAction,
} from '../../../src/editor/editor-model'
import type { LabelOverride } from '../../../src/card/card-labels'
import {
  BINDER,
  BOLT_PRINTING,
  FLAT,
  DECK,
  RING,
  SOL_PRINTING,
  WANTED,
  addBrainstorm,
  binderEntries,
  binderState,
  changeCardNames,
  deckLoad,
  deckOf,
  expectArtFollowsLines,
  expectDataIsReplay,
  expectPoolCoversLines,
  flatEntries,
  flatLoad,
  poolIds,
  stateOf,
  wantedLoad,
  type FlatData,
} from '../../helpers/editor-model'
import type { DeckData } from '../../../src/list/deck'
import type { CardTag } from '../../../src/card/card-tags'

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

  test('removeCard carries what the line was', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const bolt = tx.data[0]!
    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 }, { removedCardData: bolt })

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
      tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472' }),
      tx.setSection('Sol Ring', 'Trades'),
      tx.setLabel('Sol Ring', ['trade']),
    ].map((outcome) => (outcome.kind === 'recorded' ? outcome.change : null))

    expect(ids.map((change) => (change && 'cardId' in change ? change.cardId : null))).toEqual([
      2, 2, 2, 2,
    ])
  })
})

type FlatTx = EditTransaction<FlatData, FlatData[number]>

/** Both line invariants, and that the data is the replay of the log. */
function expectInvariants(state: FlatTx['state']): void {
  expectDataIsReplay(state, FLAT)
  expectPoolCoversLines(state, FLAT)
  expectArtFollowsLines(state, FLAT)
}

describe('latest-wins edits on a line this session made (B2)', () => {
  /** A transaction over the binder with Brainstorm `&3` added foil, in Japanese. */
  function addedBrainstorm(): FlatTx {
    const tx = createEditTransaction(binderState(), FLAT)
    addBrainstorm(tx, { finish: 'foil', language: 'ja' })
    return tx
  }

  test('un-foiling the copy is recorded, and the data and its replay agree', () => {
    const tx = addedBrainstorm()

    expect(tx.setFinish('Brainstorm', 'nonfoil', 3)).toMatchObject({
      kind: 'recorded',
      change: { action: 'set-finish', finish: 'nonfoil', cardId: 3 },
    })
    expect(tx.data.find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    expectInvariants(tx.state)
  })

  test('the value the copy was added with records nothing, and going back to it cancels', () => {
    const tx = addedBrainstorm()
    const before = tx.state
    expect(tx.setFinish('Brainstorm', 'foil', 3)).toEqual({ kind: 'unchanged' })
    expect(tx.state).toBe(before)

    tx.setFinish('Brainstorm', 'nonfoil', 3)
    expect(tx.setFinish('Brainstorm', 'foil', 3).kind).toBe('cancelled')
    expect(tx.changes.map((c) => c.action)).toEqual(['add'])
    expect(tx.data.find((e) => e.cardId === 3)?.finish).toBe('foil')
    expectInvariants(tx.state)
  })

  test('setting the copy to English is recorded, and back to Japanese cancels', () => {
    const tx = addedBrainstorm()

    expect(tx.setLanguage('Brainstorm', 'en', 3).kind).toBe('recorded')
    expect(tx.data.find((e) => e.cardId === 3)?.language).toBe('en')
    expectInvariants(tx.state)
    expect(tx.setLanguage('Brainstorm', 'ja', 3).kind).toBe('cancelled')
    expect(tx.changes.map((c) => c.action)).toEqual(['add'])
    expectInvariants(tx.state)
  })

  test('a recycled id on another card is not that card’s on-disk line', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 })
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', finish: 'foil', cardId: 2 })

    expect(tx.setFinish('Brainstorm', 'nonfoil', 2).kind).toBe('recorded')
    expect(tx.data.find((e) => e.cardId === 2)?.finish).toBe('nonfoil')
    expectInvariants(tx.state)
  })

  test('the earlier holder of a recycled id keeps its edit, and the new line’s own value records nothing', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setFinish('Sol Ring', 'foil', 2)
    const first = tx.changes[0]
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, finish: 'foil', cardId: 2 })
    tx.addCard('Sol Ring', { set: 'cmr', collectorNumber: '472', cardId: 2 })

    expect(tx.setFinish('Sol Ring', 'nonfoil', 2)).toEqual({ kind: 'unchanged' })
    expect(tx.changes[0]).toBe(first)
    expect(tx.changes.map((c) => c.action)).toEqual(['set-finish', 'remove', 'add'])
    expectInvariants(tx.state)
  })
})

describe('a field set and then set back to its original cancels', () => {
  type FieldEdit = (tx: FlatTx, cardName: string, cardId: number) => LatestOutcome
  /** An edit of the field and the edit that sets it back, on one kind of line. */
  type FieldMove = { change: FieldEdit; back: FieldEdit }
  type FieldRow = {
    field: string
    action: LatestWinsAction
    onDisk: FieldMove
    /** On a line the session added with `options`. */
    added: FieldMove & { options: AddCardOptions }
  }
  const printing = (set: string, collectorNumber: string): FieldEdit => {
    return (tx, name, id) => tx.setPrinting(name, { set, collectorNumber }, id)
  }
  const section = (to: string): FieldEdit => {
    return (tx, name, id) => tx.setSection(name, to, id)
  }
  const label = (labels: LabelOverride): FieldEdit => {
    return (tx, name, id) => tx.setLabel(name, labels, id)
  }
  const rows: FieldRow[] = [
    {
      field: 'printing',
      action: 'set-printing',
      onDisk: { change: printing('cmr', '472'), back: printing('c21', '263') },
      added: { options: {}, change: printing('cmr', '472'), back: printing('ice', '61') },
    },
    {
      field: 'section',
      action: 'set-section',
      onDisk: { change: section('Trades'), back: section('Main') },
      added: { options: { section: 'Trades' }, change: section('Main'), back: section('Trades') },
    },
    {
      field: 'label',
      action: 'set-label',
      onDisk: { change: label(['trade']), back: label([]) },
      added: { options: { labels: ['trade'] }, change: label([]), back: label(['trade']) },
    },
  ]

  for (const row of rows) {
    const cases: [string, FieldMove, () => FlatTx, string, number][] = [
      [
        'an on-disk line',
        row.onDisk,
        () => createEditTransaction(binderState(), FLAT),
        'Sol Ring',
        2,
      ],
      [
        'a line this session added',
        row.added,
        () => {
          const tx = createEditTransaction(binderState(), FLAT)
          addBrainstorm(tx, row.added.options)
          return tx
        },
        'Brainstorm',
        3,
      ],
    ]
    for (const [where, move, start, cardName, cardId] of cases) {
      test(`${row.field} set back to its original on ${where} cancels`, () => {
        const tx = start()
        const before = tx.data
        expect(move.change(tx, cardName, cardId).kind).toBe('recorded')
        expect(tx.changes.filter((c) => c.action === row.action)).toHaveLength(1)
        expect(tx.data).not.toEqual(before)

        expect(move.back(tx, cardName, cardId).kind).toBe('cancelled')
        expect(tx.changes.filter((c) => c.action === row.action)).toEqual([])
        expect(tx.data).toEqual(before)
        expectInvariants(tx.state)
      })
    }
  }
})

describe('a replacement put in place must take effect', () => {
  test('a foil in front of a later set-printing that rewrites the finish is appended instead', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setFinish('Sol Ring', 'foil', 2)
    tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472', finish: 'nonfoil' }, 2)
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('nonfoil')

    expect(tx.setFinish('Sol Ring', 'foil', 2).kind).toBe('recorded')
    expect(FLAT.findFinish(tx.data, 'Sol Ring', 2)).toBe('foil')
    expect(tx.changes.map((c) => c.action)).toEqual(['set-printing', 'set-finish'])
    expectInvariants(tx.state)
  })

  test('a re-picked printing in front of a later foil is appended instead', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472' }, 2)
    tx.setFinish('Sol Ring', 'foil', 2)

    expect(
      tx.setPrinting('Sol Ring', { set: 'm21', collectorNumber: '252', finish: 'nonfoil' }, 2).kind,
    ).toBe('recorded')
    expect(tx.data.find((e) => e.cardId === 2)).toMatchObject({ set: 'm21', finish: 'nonfoil' })
    expect(tx.changes.map((c) => c.action)).toEqual(['set-finish', 'set-printing'])
    expectInvariants(tx.state)
  })

  test('a category set in front of a later rename of it is appended instead', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setCategories('Sol Ring', ['Burn'])
    tx.addChange({ action: 'rename-category', category: 'Burn', newCategory: 'Fire' })

    expect(tx.setCategories('Sol Ring', ['Burn']).kind).toBe('recorded')
    expect(tx.liveCategories().cards.get('sol ring')?.categories).toEqual(['Burn'])
    expect(tx.changes.map((c) => c.action)).toEqual(['rename-category', 'set-categories'])
  })
})

describe('setPrinting compares the target as the reducer lands it', () => {
  const lines: [string, Partial<FlatData[number]>][] = [
    ['a Japanese line', { language: 'ja' }],
    ['a foil line', { finish: 'foil' }],
    ['an LP line', { condition: 'LP' }],
  ]
  for (const [where, fields] of lines) {
    test(`changing the printing of ${where} and back cancels`, () => {
      const data = flatEntries({ name: 'Sol Ring', ...SOL_PRINTING, cardId: 2, ...fields })
      const tx = createEditTransaction(
        stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT),
        FLAT,
      )
      const before = tx.data

      expect(tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472' }, 2).kind).toBe(
        'recorded',
      )
      expect(tx.setPrinting('Sol Ring', SOL_PRINTING, 2).kind).toBe('cancelled')
      expect(tx.changes).toEqual([])
      expect(tx.data).toEqual(before)
      expectInvariants(tx.state)
    })
  }
})

describe('setPrinting reads the printing as the user sees it land', () => {
  test('a partial target over a pending foil keeps the foil the line shows', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472', finish: 'foil' }, 2)

    expect(tx.setPrinting('Sol Ring', SOL_PRINTING, 2).kind).toBe('recorded')
    expect(tx.data.find((e) => e.cardId === 2)).toMatchObject({ set: 'c21', finish: 'foil' })
    expect(tx.changes).toMatchObject([{ action: 'set-printing', set: 'c21', finish: 'foil' }])
    expectInvariants(tx.state)
  })

  test('a partial target over a pending Japanese pick keeps the language on a deck', () => {
    const tx = createEditTransaction(
      stateOf(
        deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 }] })),
        DECK,
      ),
      DECK,
    )
    tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472', language: 'ja' }, 2)

    expect(tx.setPrinting('Sol Ring', SOL_PRINTING, 2).kind).toBe('recorded')
    expect(DECK.findPrinting(tx.data, 'Sol Ring', 2)).toMatchObject({ set: 'c21', language: 'ja' })
    expect(tx.changes.filter((c) => c.action === 'set-printing')).toHaveLength(1)
    expectDataIsReplay(tx.state, DECK)
  })

  test('picking the printing a Japanese line already holds records nothing', () => {
    const data = flatEntries({
      name: 'Lightning Bolt',
      ...BOLT_PRINTING,
      language: 'ja',
      cardId: 1,
    })
    const tx = createEditTransaction(
      stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT),
      FLAT,
    )

    expect(tx.setPrinting('Lightning Bolt', { set: 'lea', collectorNumber: '161' }, 1)).toEqual({
      kind: 'unchanged',
    })
    expect(tx.changes).toEqual([])
  })
})

describe('a number two cards share cannot be edited by id', () => {
  /** Brainstorm and Ponder both on `&3`: a file holding a number twice. */
  const sharedFlat = () =>
    stateOf<FlatData, FlatData[number]>(
      flatLoad(
        flatEntries(
          { name: 'Brainstorm', set: 'ice', collectorNumber: '61', cardId: 3 },
          { name: 'Ponder', set: 'm12', collectorNumber: '73', cardId: 3 },
        ),
      ),
      FLAT,
    )
  const refusedOn = (state: FlatTx['state'], run: (tx: FlatTx) => unknown): void => {
    const tx = createEditTransaction(state, FLAT)
    expect(run(tx)).toEqual({ kind: 'refused', reason: 'not-applicable' })
    expect(tx.state).toBe(state)
  }

  test('a latest-wins edit, a tag edit and an add are refused', () => {
    const state = sharedFlat()
    refusedOn(state, (tx) => tx.setFinish('Ponder', 'foil', 3))
    refusedOn(state, (tx) =>
      tx.setTags({ cardName: 'Ponder', cardId: 3, tags: ['cantrip'], currentTags: undefined }),
    )
    refusedOn(state, (tx) =>
      tx.addCard('Lightning Bolt', { set: 'lea', collectorNumber: '161', cardId: 3 }),
    )
  })

  test('on a deck too, and a copy joining a healthy line is not refused', () => {
    const shared = createEditTransaction(
      stateOf(
        deckLoad(
          deckOf({
            Main: [
              { quantity: 1, name: 'Brainstorm', cardId: 3 },
              { quantity: 1, name: 'Ponder', cardId: 3 },
            ],
          }),
        ),
        DECK,
      ),
      DECK,
    )
    const before = shared.state
    expect(shared.setLanguage('Ponder', 'ja', 3)).toEqual({
      kind: 'refused',
      reason: 'not-applicable',
    })
    expect(shared.state).toBe(before)

    const healthy = createEditTransaction(
      stateOf(
        deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 }] })),
        DECK,
      ),
      DECK,
    )
    expect(healthy.addCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 }).kind).toBe('recorded')
    expect(healthy.data.sections[0]?.cards).toMatchObject([{ quantity: 2, cardId: 2 }])
  })
})

describe('setSection reads the exact line', () => {
  test('a same-name line earlier in another section does not answer for the one an id names', () => {
    const data = flatEntries(
      { name: 'Sol Ring', ...SOL_PRINTING, cardId: 1, section: 'Main' },
      { name: 'Sol Ring', ...SOL_PRINTING, cardId: 2, section: 'Trades' },
    )
    const tx = createEditTransaction(
      stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT),
      FLAT,
    )

    expect(tx.setSection('Sol Ring', 'Main', 2).kind).toBe('recorded')
    expect(tx.data.map((e) => [e.cardId, e.section])).toEqual([
      [1, 'Main'],
      [2, 'Main'],
    ])
    expectInvariants(tx.state)
  })
})

describe('setCategories reads its original through pending renames', () => {
  test('the categories a pending rename gives the card are its original', () => {
    const load = flatLoad(binderEntries(), {
      categories: { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } },
    })
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    tx.addChange({ action: 'rename-category', category: 'Ramp', newCategory: 'Acceleration' })

    expect(tx.setCategories('Sol Ring', ['Acceleration'])).toEqual({ kind: 'unchanged' })
  })

  test('the original matches by folded name, so a sidecar spelling cancels back', () => {
    const load = flatLoad(binderEntries(), {
      categories: { order: ['Burn'], cards: { 'Lightning bolt': ['Burn'] } },
    })
    const tx = createEditTransaction(stateOf<FlatData, FlatData[number]>(load, FLAT), FLAT)
    expect(removeCategory(tx, 'Burn')).toMatchObject({ kind: 'done' })
    tx.undo()
    expect(tx.changes.map((c) => c.action)).toEqual(['set-categories'])

    expect(tx.setCategories('Lightning Bolt', ['Burn']).kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
  })
})

describe('an edit goes back to its original when the reducer says so', () => {
  /** A deck with Sol Ring `&5` in `## Creatures`, and two more sections. */
  const creaturesDeck = () =>
    createEditTransaction(
      stateOf(
        deckLoad(
          deckOf({
            Creatures: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 5 }],
            Lands: [],
            Sideboard: [],
          }),
        ),
        DECK,
      ),
      DECK,
    )
  const sectionOf = (tx: EditTransaction<DeckData, unknown>) =>
    DECK.findSection(tx.data, 'Sol Ring', 5)

  test('moving a deck card back by a section alias cancels its move', () => {
    const tx = creaturesDeck()
    expect(tx.setSection('Sol Ring', 'Sideboard', 5).kind).toBe('recorded')

    // `Main` names the main board, which this deck calls Creatures.
    expect(tx.setSection('Sol Ring', 'Main', 5).kind).toBe('cancelled')
    expect(sectionOf(tx)).toBe('Creatures')
    expect(tx.changes).toEqual([])
    expectDataIsReplay(tx.state, DECK)
    expectPoolCoversLines(tx.state, DECK)
  })

  test('a section alias is never refused on the replacement path', () => {
    const tx = creaturesDeck()
    tx.setSection('Sol Ring', 'Sideboard', 5)
    expect(tx.setSection('Sol Ring', 'Lands', 5).kind).toBe('recorded')

    expect(tx.setSection('Sol Ring', 'Main', 5).kind).toBe('cancelled')
    expect(sectionOf(tx)).toBe('Creatures')
    expectDataIsReplay(tx.state, DECK)
  })

  test('a wanted line changes printing and back, its language kept', () => {
    const tx = createEditTransaction(
      stateOf(
        wantedLoad([{ name: 'Sol Ring', ...SOL_PRINTING, language: 'ja', cardId: 2 }]),
        WANTED,
      ),
      WANTED,
    )
    expect(tx.setPrinting('Sol Ring', { set: 'cmr', collectorNumber: '472' }, 2).kind).toBe(
      'recorded',
    )
    expect(tx.setPrinting('Sol Ring', SOL_PRINTING, 2).kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
    expectDataIsReplay(tx.state, WANTED)
  })

  test('a wanted line given a condition is never refused', () => {
    const tx = createEditTransaction(
      stateOf(
        wantedLoad([{ name: 'Sol Ring', ...SOL_PRINTING, language: 'ja', cardId: 2 }]),
        WANTED,
      ),
      WANTED,
    )
    const outcome = tx.setPrinting('Sol Ring', { ...SOL_PRINTING, condition: 'LP' }, 2)
    expect(['recorded', 'cancelled', 'unchanged']).toContain(outcome.kind)
    expectDataIsReplay(tx.state, WANTED)
  })
})

describe('an edit of a line folds into that line’s own events only', () => {
  test('a deck copy joining the line does not make it a new line', () => {
    const tx = createEditTransaction(
      stateOf(
        deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 }] })),
        DECK,
      ),
      DECK,
    )
    tx.setFinish('Sol Ring', 'foil', 2)
    tx.addCard('Sol Ring', { ...SOL_PRINTING, finish: 'foil', cardId: 2 })
    expect(tx.data.sections[0]?.cards).toMatchObject([{ quantity: 2, cardId: 2 }])

    expect(tx.setFinish('Sol Ring', 'nonfoil', 2).kind).toBe('cancelled')
    expect(tx.changes.filter((c) => c.action === 'set-finish')).toEqual([])
    expectDataIsReplay(tx.state, DECK)
  })

  test('an in-place pin does not make the line a new one', () => {
    const tx = createEditTransaction(
      stateOf(deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }] })), DECK),
      DECK,
    )
    tx.setLanguage('Sol Ring', 'ja', 2)
    tx.addChange({
      action: 'move-to',
      cardName: 'Sol Ring',
      ...SOL_PRINTING,
      from: BINDER,
      cardId: 2,
      replacesCardId: 2,
    })
    expect(tx.changes.map((c) => c.action)).toEqual(['set-language', 'move-to'])

    expect(tx.setLanguage('Sol Ring', 'en', 2).kind).toBe('cancelled')
    expect(tx.changes.map((c) => c.action)).toEqual(['move-to'])
    expectDataIsReplay(tx.state, DECK)
  })

  test('a tag removed from a recycled id’s new line cancels its own add-tag, not the earlier holder’s', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    const tagsOf = () => tx.data.find((e) => e.cardId === 2)?.tags
    const tag = (tags: CardTag[]) =>
      tx.setTags({ cardName: 'Sol Ring', cardId: 2, tags, currentTags: tagsOf() })
    tag(['ramp'])
    const earlier = tx.changes[0]
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, tags: ['ramp'], cardId: 2 })
    tx.addCard('Sol Ring', { set: 'cmr', collectorNumber: '472', cardId: 2 })
    tag(['ramp'])

    expect(tag([])).toMatchObject({ kind: 'recorded', added: [] })
    expect(tx.changes[0]).toBe(earlier)
    expect(tx.changes.map((c) => c.action)).toEqual(['add-tag', 'remove', 'add'])
    expect(tagsOf()).toBeUndefined()
    expectInvariants(tx.state)
  })

  test('unsetting a recycled id’s new commander cancels its own set-commander, not the earlier holder’s', () => {
    const tx = createEditTransaction(
      stateOf(
        deckLoad(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', ...SOL_PRINTING, cardId: 2 }] })),
        DECK,
      ),
      DECK,
    )
    tx.addChange({ action: 'set-commander', cardName: 'Sol Ring', cardId: 2 })
    const earlier = tx.changes[0]
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 })
    tx.addCard('Sol Ring', { set: 'cmr', collectorNumber: '472', cardId: 2 })
    tx.addChange({ action: 'set-commander', cardName: 'Sol Ring', cardId: 2 })

    expect(tx.addChange({ action: 'unset-commander', cardName: 'Sol Ring', cardId: 2 }).kind).toBe(
      'cancelled',
    )
    expect(tx.changes[0]).toBe(earlier)
    expect(tx.changes.map((c) => c.action)).toEqual(['set-commander', 'remove', 'add'])
    expectDataIsReplay(tx.state, DECK)
  })

  test('re-adding the removed printing still cancels its removal', () => {
    const tx = createEditTransaction(binderState(), FLAT)
    tx.removeCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 })

    expect(tx.addCard('Sol Ring', { ...SOL_PRINTING, cardId: 2 }).kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
    expectInvariants(tx.state)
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
    // The on-disk printing in another case is no change at all.
    expect(tx.setPrinting('Sol Ring', { set: 'C21', collectorNumber: '263' }, 2)).toEqual({
      kind: 'unchanged',
    })
    expect(tx.setPrinting('Sol Ring', { set: 'CMR', collectorNumber: '472' }, 2)).toMatchObject({
      kind: 'recorded',
      change: { set: 'cmr' },
    })
    expect(tx.data.find((e) => e.cardId === 2)?.set).toBe('cmr')
  })
})

describe('runTransaction', () => {
  test('a kept run hands back the transaction’s state and the callback’s result', () => {
    const prev = binderState()
    const run = runTransaction(prev, FLAT, (tx) => addBrainstorm(tx).kind)
    expect(run.result).toBe('recorded')
    expect(run.next).not.toBe(prev)
    expect(changeCardNames(run.next.log.changes)).toEqual(['Brainstorm'])
  })

  test('keep answering false leaves the state identical', () => {
    const prev = binderState()
    const run = runTransaction(prev, FLAT, (tx) => addBrainstorm(tx).kind === 'recorded', {
      keep: () => false,
    })
    expect(run.result).toBe(true)
    expect(run.next).toBe(prev)
  })

  test('keep is given the callback’s result', () => {
    const seen: boolean[] = []
    runTransaction(binderState(), FLAT, () => true, {
      keep: (result) => {
        seen.push(result)
        return result
      },
    })
    expect(seen).toEqual([true])
  })

  test('a callback that changes nothing hands back the state itself', () => {
    const prev = binderState()
    expect(runTransaction(prev, FLAT, (tx) => tx.data.length).next).toBe(prev)
  })
})
