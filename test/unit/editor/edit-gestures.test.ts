import { describe, expect, test } from 'bun:test'
import {
  addCopies,
  addSection,
  moveCardsToSection,
  removeCategory,
  removeSection,
  renameCategory,
  renameSection,
  toggleFoil,
} from '../../../src/editor/edit-gestures'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { stagedArtOf } from '../../../src/editor/editor-art'
import type { CardContextInfo } from '../../../src/list-view/card-context'
import type { DeckData } from '../../../src/list/deck'
import type { ChangeEvent } from '../../../src/changes/change-event'
import {
  BOLT_ART,
  BOLT_PRINTING,
  DECK,
  FLAT,
  RING,
  binderEntries,
  binderState,
  categorizedBinderTx,
  deckLoad,
  deckOf,
  expectArtFollowsLines,
  expectPoolCoversLines,
  flatEntries,
  flatLoad,
  flatTx,
  poolIds,
  refusingOps,
  stateOf,
  type FlatData,
} from '../../helpers/editor-model'

/** Gestures over a transaction, decided from its own state and the outcomes it returns. */

const binderTx = (data: FlatData = binderEntries()) =>
  createEditTransaction(stateOf<FlatData, FlatData[number]>(flatLoad(data), FLAT), FLAT)

const deckTx = (deck: DeckData) => createEditTransaction(stateOf(deckLoad(deck), DECK), DECK)

const target = (cardName: string, cardId: number | undefined): CardContextInfo => ({
  cardName,
  card: null,
  cardIds: cardId === undefined ? [] : [cardId],
  quantity: 1,
})

/** Three copies of one Bolt printing, `&1` to `&3`, in Main. */
const threeBolts = (): FlatData => {
  const bolt = { name: 'Lightning Bolt', ...BOLT_PRINTING }
  return flatEntries({ ...bolt, cardId: 1 }, { ...bolt, cardId: 2 }, { ...bolt, cardId: 3 })
}

/** The grouped tile of {@link threeBolts}, with `quantity` of its copies selected. */
const boltTile = (quantity: number): CardContextInfo => ({
  cardName: 'Lightning Bolt',
  card: null,
  cardIds: [1, 2, 3],
  quantity,
})

/** Each change's action and the `&N` it names (none for a section event). */
const actionsWithIds = (changes: readonly ChangeEvent[]): [string, number | undefined][] =>
  changes.map((c) => [c.action, 'cardId' in c ? c.cardId : undefined])

/** A deck with one pinned Bolt line under `&N`. */
const boltDeck = (cardId: number, quantity = 1): DeckData =>
  deckOf({
    Main: [{ quantity, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId }],
  })

describe('addCopies', () => {
  test('deck: copies merging onto a line share its id and draw none', () => {
    const tx = deckTx(boltDeck(4))
    const nextBefore = tx.state.pool.nextSequential
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: { set: 'lea', collectorNumber: '161' },
      art: null,
      copies: 2,
    })

    expect(outcome.copies).toEqual([
      { kind: 'recorded', cardId: 4 },
      { kind: 'recorded', cardId: 4 },
    ])
    expect(tx.data.sections[0]?.cards).toMatchObject([{ quantity: 3, cardId: 4 }])
    expect(tx.state.pool.nextSequential).toBe(nextBefore)
    expect(poolIds(tx.state)).toEqual([4])
    expectPoolCoversLines(tx.state, DECK)
  })

  test('deck: copies added with art start a line beside a plain identical one, and undo takes both back', () => {
    const tx = deckTx(boltDeck(4))
    const add = {
      cardName: 'Lightning Bolt',
      printing: { set: 'lea', collectorNumber: '161' },
      art: RING,
      copies: 1,
    }
    const [first] = addCopies(tx, add).copies
    expect(first?.cardId).not.toBe(4)
    expect(stagedArtOf(tx.state.art, 4)).toBeUndefined()
    expect(stagedArtOf(tx.state.art, first!.cardId!)).toEqual(RING)
    // Another copy with the same art joins that line; one without joins the plain one.
    expect(addCopies(tx, add).copies[0]?.cardId).toBe(first?.cardId)
    expect(addCopies(tx, { ...add, art: null }).copies[0]?.cardId).toBe(4)

    for (let i = 0; i < 3; i++) tx.undo()
    expect(tx.data).toEqual(boltDeck(4))
    expect(tx.changes).toEqual([])
    expect(stagedArtOf(tx.state.art, first!.cardId!)).toBeUndefined()
    expectArtFollowsLines(tx.state, DECK)
  })

  test('deck: copies starting a line share one fresh id', () => {
    const tx = deckTx(deckOf({ Main: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }] }))
    const outcome = addCopies(tx, {
      cardName: 'Sol Ring',
      printing: { set: 'c21', collectorNumber: '263' },
      art: null,
      copies: 3,
    })

    expect(outcome.copies.map((copy) => copy.cardId)).toEqual([2, 2, 2])
    expect(tx.data.sections[0]?.cards).toMatchObject([
      { name: 'Lightning Bolt', quantity: 1 },
      { name: 'Sol Ring', quantity: 3, cardId: 2 },
    ])
    expect(tx.changes).toHaveLength(3)
    expectPoolCoversLines(tx.state, DECK)
  })

  test('deck: copies after one that restored an id-less line join it without the released id', () => {
    const tx = deckTx(
      deckOf({
        Main: [{ quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' }],
      }),
    )
    tx.removeCard('Lightning Bolt', { set: 'lea', collectorNumber: '161' })
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: { set: 'lea', collectorNumber: '161' },
      art: null,
      copies: 3,
    })

    expect(outcome.copies).toEqual([
      { kind: 'cancelled', cardId: 1, survivorId: undefined },
      { kind: 'recorded', cardId: undefined },
      { kind: 'recorded', cardId: undefined },
    ])
    expect(tx.data.sections[0]?.cards).toMatchObject([{ name: 'Lightning Bolt', quantity: 3 }])
    expectPoolCoversLines(tx.state, DECK)
  })

  test('flat: each copy is its own entry under its own id', () => {
    const tx = binderTx()
    const outcome = addCopies(tx, {
      cardName: 'Brainstorm',
      printing: { set: 'ice', collectorNumber: '61' },
      art: null,
      copies: 2,
    })

    expect(outcome.copies.map((copy) => copy.cardId)).toEqual([3, 4])
    expect(tx.data.map((e) => e.cardId)).toEqual([1, 2, 3, 4])
    expectPoolCoversLines(tx.state, FLAT)
  })

  test('tags ride every copy: on the events and on the entries they make', () => {
    const tx = binderTx()
    addCopies(tx, {
      cardName: 'Brainstorm',
      printing: { set: 'ice', collectorNumber: '61' },
      tags: ['Draw'],
      art: null,
      copies: 2,
    })

    expect(tx.changes.map((change) => ('tags' in change ? change.tags : null))).toEqual([
      ['Draw'],
      ['Draw'],
    ])
    expect(tx.data.filter((e) => e.name === 'Brainstorm').map((e) => e.tags)).toEqual([
      ['Draw'],
      ['Draw'],
    ])
  })

  test('deck: a tagged copy merges only onto the line with the same tags', () => {
    const tx = deckTx(
      deckOf({
        Main: [
          { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 4 },
          {
            quantity: 1,
            name: 'Lightning Bolt',
            set: 'lea',
            collectorNumber: '161',
            cardId: 5,
            tags: ['Burn'],
          },
        ],
      }),
    )
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: { set: 'lea', collectorNumber: '161' },
      tags: ['Burn'],
      art: null,
      copies: 1,
    })

    expect(outcome.copies).toEqual([{ kind: 'recorded', cardId: 5 }])
    expect(tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity])).toEqual([
      [4, 1],
      [5, 2],
    ])
  })

  test('flat: a run whose first copy cancels a removal restores that line, and the rest are new', () => {
    const tx = binderTx()
    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: BOLT_PRINTING,
      art: RING,
      copies: 3,
    })

    expect(outcome.copies).toEqual([
      { kind: 'cancelled', cardId: 1, survivorId: 1 },
      { kind: 'recorded', cardId: 3 },
      { kind: 'recorded', cardId: 4 },
    ])
    expect(tx.data.map((e) => e.cardId)).toEqual([1, 2, 3, 4])
    // Each entry is its own line: the restored one and both new ones get the art.
    expect([1, 3, 4].map((id) => stagedArtOf(tx.state.art, id))).toEqual([RING, RING, RING])
    expectPoolCoversLines(tx.state, FLAT)
    expectArtFollowsLines(tx.state, FLAT)
  })

  test('a copy that cancels a removal names the surviving line, and its art goes there', () => {
    const tx = binderTx()
    tx.removeCard('Lightning Bolt', { ...BOLT_PRINTING, cardId: 1 })
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: BOLT_PRINTING,
      art: RING,
      copies: 1,
    })

    expect(outcome.copies).toEqual([{ kind: 'cancelled', cardId: 1, survivorId: 1 }])
    expect(tx.changes).toEqual([])
    expect(stagedArtOf(tx.state.art, 1)).toEqual(RING)
    // The cancel's own undo takes the art back with the add.
    tx.undo()
    expect(stagedArtOf(tx.state.art, 1)).toBeUndefined()
  })

  test('a copy that restores a line under no id does not leak the id it drew', () => {
    const tx = binderTx(
      flatEntries(
        { name: 'Lightning Bolt', ...BOLT_PRINTING },
        { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
      ),
    )
    tx.removeCard('Lightning Bolt', BOLT_PRINTING)
    const outcome = addCopies(tx, {
      cardName: 'Lightning Bolt',
      printing: BOLT_PRINTING,
      art: RING,
      copies: 1,
    })

    expect(outcome.copies).toEqual([{ kind: 'cancelled', cardId: 1, survivorId: undefined }])
    expect(tx.changes).toEqual([])
    // The id drawn for the add names no line now: it is free again, and no art was staged.
    expect(poolIds(tx.state)).toEqual([2])
    expect(tx.state.art.staged.size).toBe(0)
  })

  test('a refused first copy ends the run: no copies, no changes, the drawn id a gap', () => {
    // No shipped reducer refuses an add; this one refuses the first.
    const ops = refusingOps('add', 'not-applicable', { times: 1 })
    const tx = createEditTransaction(binderState(ops), ops)
    const outcome = addCopies(tx, {
      cardName: 'Brainstorm',
      printing: { set: 'ice', collectorNumber: '61' },
      art: null,
      copies: 2,
    })

    expect(outcome.copies).toEqual([])
    expect(tx.changes).toEqual([])
    expect(poolIds(tx.state)).toEqual([1, 2, 3])
    expectPoolCoversLines(tx.state, ops)
  })

  test('stages the add’s art, and undo takes back exactly that', () => {
    const tx = binderTx()
    addCopies(tx, {
      cardName: 'Brainstorm',
      printing: { set: 'ice', collectorNumber: '61' },
      art: RING,
      copies: 1,
    })
    expect(stagedArtOf(tx.state.art, 3)).toEqual(RING)
    expect(tx.state.log.undoStack.at(-1)?.artRestores).toEqual([
      { cardId: 3, before: undefined, after: RING },
    ])

    tx.undo()
    expect(stagedArtOf(tx.state.art, 3)).toBeUndefined()
    expect(tx.changes).toEqual([])
    expectPoolCoversLines(tx.state, FLAT)
  })
})

describe('toggleFoil', () => {
  test('B2: un-foiling a card added foil this session is recorded', () => {
    const tx = binderTx()
    tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', finish: 'foil', cardId: 3 })

    expect(toggleFoil(tx, 'Brainstorm', 3)).toMatchObject({
      kind: 'recorded',
      change: { action: 'set-finish', finish: 'nonfoil' },
    })
    expect(tx.data.find((e) => e.cardId === 3)?.finish).toBe('nonfoil')
    expect(tx.changes.map((c) => c.action)).toEqual(['add', 'set-finish'])
    expectPoolCoversLines(tx.state, FLAT)
    expectArtFollowsLines(tx.state, FLAT)
  })

  test('an etched card toggles to nonfoil', () => {
    const tx = binderTx(
      flatEntries({
        name: 'Sol Ring',
        set: 'c21',
        collectorNumber: '263',
        finish: 'etched',
        cardId: 2,
      }),
    )
    expect(toggleFoil(tx, 'Sol Ring', 2)).toMatchObject({
      kind: 'recorded',
      change: { action: 'set-finish', finish: 'nonfoil' },
    })
  })

  test('foils a nonfoil card, and toggling back cancels the pending change', () => {
    const tx = binderTx()

    expect(toggleFoil(tx, 'Sol Ring', 2).kind).toBe('recorded')
    expect(tx.data.find((e) => e.cardId === 2)?.finish).toBe('foil')

    expect(toggleFoil(tx, 'Sol Ring', 2).kind).toBe('cancelled')
    expect(tx.data.find((e) => e.cardId === 2)?.finish).toBe('nonfoil')
    expect(tx.changes).toEqual([])
  })

  test('a tile without an id is refused', () => {
    expect(toggleFoil(binderTx(), 'Sol Ring', undefined)).toEqual({
      kind: 'refused',
      reason: 'no-target',
    })
  })
})

describe('section gestures', () => {
  test('a new section may not clash with an existing one, case-insensitively', () => {
    const tx = binderTx()
    expect(addSection(tx, 'main')).toEqual({
      kind: 'refused',
      error: { kind: 'exists', clash: 'Main' },
    })
    expect(addSection(tx, 'Trades')).toEqual({ kind: 'done', section: 'Trades' })
    expect(tx.sectionOrder()).toEqual(['Main', 'Trades'])
  })

  test('a rename moves the cards; to the same heading or onto another section is refused', () => {
    const tx = binderTx()
    addSection(tx, 'Trades')
    expect(renameSection(tx, 'Main', 'Main')).toEqual({
      kind: 'refused',
      error: { kind: 'unchanged' },
    })
    expect(renameSection(tx, 'Main', 'trades')).toEqual({
      kind: 'refused',
      error: { kind: 'exists', clash: 'Trades' },
    })
    expect(renameSection(tx, 'Main', 'Binder')).toEqual({ kind: 'done', section: 'Binder' })
    expect(tx.sectionOrder()).toEqual(['Binder', 'Trades'])
    expect(tx.data.map((e) => e.section)).toEqual(['Binder', 'Binder'])
  })

  test('remove counts from the transaction’s own data, so a section emptied in the same gesture goes', () => {
    const tx = binderTx()
    addSection(tx, 'Trades')
    moveCardsToSection(tx, [target('Sol Ring', 2)], 'Trades')

    expect(removeSection(tx, 'Trades')).toEqual({ kind: 'refused', error: { kind: 'not-empty' } })
    expect(removeSection(tx, 'Nowhere')).toEqual({
      kind: 'refused',
      error: { kind: 'no-such-section' },
    })

    moveCardsToSection(tx, [target('Sol Ring', 2)], 'Main')
    expect(removeSection(tx, 'Trades')).toEqual({ kind: 'done', section: 'Trades' })
    // Moving back cancelled the move, and removing the section cancelled its creation.
    expect(tx.changes).toEqual([])
  })

  test('a deck’s sections come from its data', () => {
    const tx = deckTx(deckOf({ Main: [{ quantity: 1, name: 'Bolt', cardId: 1 }], Side: [] }))
    expect(removeSection(tx, 'Main')).toEqual({ kind: 'refused', error: { kind: 'not-empty' } })
    expect(renameSection(tx, 'Side', 'Sideboard')).toEqual({ kind: 'done', section: 'Sideboard' })
    expect(removeSection(tx, 'Sideboard')).toEqual({ kind: 'done', section: 'Sideboard' })
    expect(tx.sectionOrder()).toEqual(['Main'])
  })

  test('a move to a new section creates it once, then moves every target', () => {
    const tx = binderTx()
    const outcome = moveCardsToSection(
      tx,
      [target('Lightning Bolt', 1), target('Sol Ring', 2)],
      '  Binder ',
    )

    expect(outcome).toEqual({ kind: 'done', section: 'Binder', refusedMoves: 0 })
    expect(tx.changes.map((c) => c.action)).toEqual(['add-section', 'set-section', 'set-section'])
    expect(tx.data.map((e) => e.section)).toEqual(['Binder', 'Binder'])
  })

  test('a move to a section typed in another case lands in the existing one', () => {
    const tx = binderTx()
    addSection(tx, 'Trades')
    expect(moveCardsToSection(tx, [target('Sol Ring', 2)], 'trades')).toEqual({
      kind: 'done',
      section: 'Trades',
      refusedMoves: 0,
    })
    expect(tx.changes.map((c) => c.action)).toEqual(['add-section', 'set-section'])
  })

  test('a move with a blank name or no targets is refused; a move the engine refuses is counted', () => {
    const tx = binderTx()
    expect(moveCardsToSection(tx, [target('Sol Ring', 2)], '  ')).toEqual({
      kind: 'refused',
      error: { kind: 'required' },
    })
    expect(moveCardsToSection(tx, [], 'Trades')).toEqual({
      kind: 'refused',
      error: { kind: 'unchanged' },
    })
    expect(moveCardsToSection(tx, [target('Ghost Card', 9)], 'Binder')).toEqual({
      kind: 'done',
      section: 'Binder',
      refusedMoves: 1,
    })
    expect(tx.changes.map((c) => c.action)).toEqual(['add-section'])
  })

  test('a grouped tile’s move takes every copy it names', () => {
    const tx = flatTx(threeBolts())

    expect(moveCardsToSection(tx, [boltTile(3)], 'Trades')).toEqual({
      kind: 'done',
      section: 'Trades',
      refusedMoves: 0,
    })
    expect(actionsWithIds(tx.changes)).toEqual([
      ['add-section', undefined],
      ['set-section', 1],
      ['set-section', 2],
      ['set-section', 3],
    ])
    expect(tx.data.map((e) => `&${e.cardId} ${e.section}`)).toEqual([
      '&1 Trades',
      '&2 Trades',
      '&3 Trades',
    ])
  })

  test('a tile with fewer copies selected than it names moves that many, its first', () => {
    const tx = flatTx(threeBolts())

    expect(moveCardsToSection(tx, [boltTile(2)], 'Trades')).toEqual({
      kind: 'done',
      section: 'Trades',
      refusedMoves: 0,
    })
    expect(actionsWithIds(tx.changes)).toEqual([
      ['add-section', undefined],
      ['set-section', 1],
      ['set-section', 2],
    ])
    expect(tx.data.map((e) => `&${e.cardId} ${e.section}`)).toEqual([
      '&1 Trades',
      '&2 Trades',
      '&3 Main',
    ])
  })

  test('a tile without an id beside one with an id is counted, and the other moves', () => {
    const tx = binderTx()

    expect(
      moveCardsToSection(
        tx,
        [target('Lightning Bolt', undefined), target('Sol Ring', 2)],
        'Trades',
      ),
    ).toEqual({ kind: 'done', section: 'Trades', refusedMoves: 1 })
    expect(actionsWithIds(tx.changes)).toEqual([
      ['add-section', undefined],
      ['set-section', 2],
    ])
  })

  test('a section edit the engine refuses says so', () => {
    const ops = refusingOps('add-section', 'not-applicable')
    const tx = createEditTransaction(binderState(ops), ops)
    expect(addSection(tx, 'Trades')).toEqual({
      kind: 'refused',
      error: { kind: 'engine', reason: 'not-applicable' },
    })
  })
})

describe('category gestures', () => {
  const categorized = categorizedBinderTx

  test('removeCategory takes it off every card that held it and out of the order', () => {
    const tx = categorized()
    expect(removeCategory(tx, 'Burn')).toEqual({ kind: 'done', refusedEdits: 0 })

    expect(tx.changes.map((c) => c.action)).toEqual([
      'set-categories',
      'set-categories',
      'set-category-order',
    ])
    const record = tx.liveCategories()
    expect(record.order).toEqual(['Ramp'])
    expect(record.cards.get('sol ring')?.categories).toEqual(['Ramp'])
    expect(record.cards.has('lightning bolt')).toBe(false)
  })

  test('renameCategory refuses a name another category already holds', () => {
    const tx = categorized()
    expect(renameCategory(tx, 'Burn', 'ramp')).toMatchObject({
      kind: 'refused',
      error: { kind: 'invalid-category' },
    })
    expect(tx.changes).toEqual([])
    expect(renameCategory(tx, 'Burn', 'Removal')).toEqual({ kind: 'done', refusedEdits: 0 })
    expect(tx.liveCategories().order).toEqual(['Ramp', 'Removal'])
  })
})

describe('staged art after gestures', () => {
  test('a removal of a line with art and its undo keep I3', () => {
    const tx = binderTx()
    tx.stageArt(2, BOLT_ART)
    tx.removeCard('Sol Ring', { set: 'c21', collectorNumber: '263', cardId: 2 })
    expectArtFollowsLines(tx.state, FLAT)
    tx.undo()
    expect(stagedArtOf(tx.state.art, 2)).toEqual(BOLT_ART)
  })
})
