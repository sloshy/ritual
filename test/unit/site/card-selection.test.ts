import { describe, expect, test } from 'bun:test'
import {
  deckLineCopies,
  groupSelectionsBySource,
  lineSelectKey,
  moveCarryFor,
  onList,
  selectedCopies,
  selectionKey,
  selectionMoveCarry,
  selectionStates,
  selectionValue,
  snapshotRemoval,
  tileLines,
  tileSelectionState,
  toggledSelection,
  withoutCards,
  withoutLines,
  withRenamedLines,
  withoutListLines,
  withoutOneCopy,
  type SelectedCard,
  type SelectionListId,
  type SelectionState,
} from '../../../src/list-view/useCardSelection'
import { makeScryfallCard, makeSelectedCard } from '../../test-utils'

const DECK: SelectionListId = { kind: 'deck', name: 'My Deck' }
const COLLECTION: SelectionListId = { kind: 'collection', name: 'My Cards' }

const card = (list: SelectionListId, key: string, over: Partial<SelectedCard> = {}): SelectedCard =>
  makeSelectedCard({ key, name: 'Card', sourceName: list.name, sourceKind: list.kind, ...over })

/** The selected copies of the tile `key`, or 0 when it is not selected. */
const copiesOf = (cards: readonly SelectedCard[], key: string): number =>
  cards.find((c) => c.key === key)?.quantity ?? 0

describe('selectionKey', () => {
  test('one list and one local key give one global key', () => {
    expect(selectionKey(DECK, 'a')).toBe(selectionKey({ kind: 'deck', name: 'My Deck' }, 'a'))
  })

  test('the same local key on two lists gives two global keys', () => {
    expect(selectionKey(DECK, 'a')).not.toBe(selectionKey(COLLECTION, 'a'))
  })

  test('two lists of one type are told apart by name', () => {
    expect(selectionKey(DECK, 'a')).not.toBe(selectionKey({ kind: 'deck', name: 'Other' }, 'a'))
  })

  test('two lists of one name are told apart by type', () => {
    expect(selectionKey(DECK, 'a')).not.toBe(selectionKey({ kind: 'wanted', name: 'My Deck' }, 'a'))
  })
})

describe('selectionStates', () => {
  test('a fully selected group is all, a partly selected one partial, the rest absent', () => {
    const states = selectionStates([
      card(DECK, 'full', { quantity: 4, groupSize: 4 }),
      card(DECK, 'part', { quantity: 2, groupSize: 4 }),
      card(DECK, 'single'),
    ])
    expect(states.get('full')).toBe('all')
    expect(states.get('part')).toBe('partial')
    expect(states.get('single')).toBe('all')
    expect(states.has('unselected')).toBe(false)
  })

  test('no cards, no states', () => {
    expect(selectionStates([]).size).toBe(0)
  })
})

describe('onList (a page clears only its own list)', () => {
  const sameNameWanted: SelectionListId = { kind: 'wanted', name: 'My Deck' }
  const cards = [card(DECK, 'a'), card(COLLECTION, 'b'), card(sameNameWanted, 'c')]

  test('matches by kind and name together', () => {
    expect(cards.filter((c) => onList(c, DECK)).map((c) => c.key)).toEqual(['a'])
  })

  test('clearing one list keeps every other list’s cards, in order', () => {
    expect(cards.filter((c) => !onList(c, DECK)).map((c) => c.key)).toEqual(['b', 'c'])
  })
})

describe('withoutCards (deselect)', () => {
  test('drops the given cards by global key, whatever list they came from', () => {
    const deckA = card(DECK, selectionKey(DECK, 'a'))
    const collectionA = card(COLLECTION, selectionKey(COLLECTION, 'a'))
    const deckB = card(DECK, selectionKey(DECK, 'b'))
    expect(withoutCards([deckA, collectionA, deckB], [collectionA, deckB])).toEqual([deckA])
  })

  test('a card not in the selection changes nothing', () => {
    const cards = [card(DECK, 'a')]
    expect(withoutCards(cards, [card(DECK, 'gone')])).toEqual(cards)
  })
})

describe('toggledSelection (tri-state)', () => {
  const bolt = card(DECK, 'bolt', { quantity: 1, groupSize: 4 })

  test('selecting a tile selects every copy of its group', () => {
    const next = toggledSelection([], bolt)
    expect(copiesOf(next, 'bolt')).toBe(4)
    expect(selectedCopies(next)).toBe(4)
  })

  test('toggling a fully selected group clears it', () => {
    expect(toggledSelection(toggledSelection([], bolt), bolt)).toEqual([])
  })

  test('toggling a partial group fills it back to full, in place', () => {
    const other = card(DECK, 'other')
    const partial = [card(DECK, 'bolt', { quantity: 2, groupSize: 4 }), other]
    const next = toggledSelection(partial, bolt)
    expect(next.map((c) => c.key)).toEqual(['bolt', 'other'])
    expect(copiesOf(next, 'bolt')).toBe(4)
  })

  test('a new tile goes after the ones already selected', () => {
    const next = toggledSelection([card(DECK, 'a')], card(DECK, 'b'))
    expect(next.map((c) => c.key)).toEqual(['a', 'b'])
  })
})

describe('withoutOneCopy', () => {
  test('drops a single copy, leaving the group partial', () => {
    const next = withoutOneCopy([card(DECK, 'bolt', { quantity: 4, groupSize: 4 })], 'bolt')
    expect(copiesOf(next, 'bolt')).toBe(3)
  })

  test('the last copy removes the tile, and only that tile', () => {
    const next = withoutOneCopy([card(DECK, 'a'), card(DECK, 'b')], 'a')
    expect(next.map((c) => c.key)).toEqual(['b'])
  })

  test('an unselected key changes nothing', () => {
    const cards = [card(DECK, 'a')]
    expect(withoutOneCopy(cards, 'missing')).toEqual(cards)
  })

  test('a flat row lets go of the last copy’s `&N`, so its ids are the copies it holds', () => {
    const row = card(COLLECTION, 'a', { quantity: 4, groupSize: 4, cardIds: [1, 2, 3, 4] })
    expect(withoutOneCopy([row], 'a')[0]!.cardIds).toEqual([1, 2, 3])
  })

  test('a deck row is one line, whose `&N` stays', () => {
    const row = card(DECK, 'a', { quantity: 4, groupSize: 4, cardIds: [7] })
    expect(withoutOneCopy([row], 'a')[0]!.cardIds).toEqual([7])
  })
})

// ----- Line-aware selection -----

const BOX: SelectionListId = { kind: 'collection', name: 'Box' }

/** A collection row (or tile) over the copies `ids` of Card A, keyed by its first line. */
const copies = (ids: number[], over: Partial<SelectedCard> = {}): SelectedCard =>
  card(BOX, selectionKey(BOX, lineSelectKey({ name: 'Card A', cardId: ids[0] }, 0)), {
    name: 'Card A',
    cardIds: ids,
    quantity: ids.length,
    groupSize: ids.length,
    ...over,
  })

/** The global key of Card A's line `&cardId` on {@link BOX}. */
const lineOf = (cardId: number): string =>
  selectionKey(BOX, lineSelectKey({ name: 'Card A', cardId }, 0))

/** How `tile` reads against `cards`, as the store answers it. */
const stateIn = (cards: readonly SelectedCard[], tile: SelectedCard): SelectionState => {
  const states = selectionStates(cards)
  return tileSelectionState(tileLines(tile).map((line) => states.get(line) ?? 'none'))
}

describe('lineSelectKey', () => {
  test('a line with an id is keyed by its id and card, whatever its position', () => {
    expect(lineSelectKey({ name: 'Card A', cardId: 3 }, 0)).toBe(
      lineSelectKey({ name: 'Card A', cardId: 3 }, 5),
    )
  })

  test('a freed id taken by another card is another line', () => {
    expect(lineSelectKey({ name: 'Card A', cardId: 3 }, 0)).not.toBe(
      lineSelectKey({ name: 'Card B', cardId: 3 }, 0),
    )
  })

  test('a line with no id is keyed by its position', () => {
    expect(lineSelectKey({ name: 'Card A' }, 2)).toBe('#2')
    expect(lineSelectKey({ name: 'Card A' }, 2)).not.toBe(lineSelectKey({ name: 'Card A' }, 3))
  })
})

describe('tileLines', () => {
  test('a deck line stands for its own line', () => {
    const tile = { key: lineSelectKey({ name: 'Bolt', cardId: 7 }, 0), name: 'Bolt', cardIds: [7] }
    expect(tileLines(tile)).toEqual([tile.key])
  })

  test('a duplicate group stands for each copy’s line, in the key space of its own key', () => {
    expect(tileLines(copies([2, 3]))).toEqual([lineOf(2), lineOf(3)])
  })

  test('a local key gives local lines', () => {
    const local = { key: lineSelectKey({ name: 'Card A', cardId: 2 }, 0), name: 'Card A' }
    expect(tileLines({ ...local, cardIds: [2, 3] })).toEqual([
      lineSelectKey({ name: 'Card A', cardId: 2 }, 0),
      lineSelectKey({ name: 'Card A', cardId: 3 }, 0),
    ])
  })

  test('a tile whose first line has no id keeps its own key beside its other lines', () => {
    const key = selectionKey(BOX, lineSelectKey({ name: 'Card A' }, 4))
    expect(tileLines({ key, name: 'Card A', cardIds: [9] })).toEqual([key, lineOf(9)])
    expect(tileLines({ key, name: 'Card A', cardIds: [] })).toEqual([key])
  })
})

describe('selectionStates (per line)', () => {
  test('a group row holds each of its lines whole', () => {
    const states = selectionStates([copies([2, 3])])
    expect(states.get(lineOf(2))).toBe('all')
    expect(states.get(lineOf(3))).toBe('all')
  })

  test('a deck row holding fewer copies than its line is partial', () => {
    const key = selectionKey(DECK, lineSelectKey({ name: 'Bolt', cardId: 7 }, 0))
    const row = card(DECK, key, { name: 'Bolt', cardIds: [7], quantity: 2, groupSize: 4 })
    expect(selectionStates([row]).get(key)).toBe('partial')
  })
})

describe('tileSelectionState', () => {
  test('no line held is none; every line whole is all; anything between is partial', () => {
    expect(tileSelectionState([])).toBe('none')
    expect(tileSelectionState(['none', 'none'])).toBe('none')
    expect(tileSelectionState(['all', 'all'])).toBe('all')
    expect(tileSelectionState(['all', 'none'])).toBe('partial')
    expect(tileSelectionState(['partial'])).toBe('partial')
  })
})

describe('toggledSelection across groupings', () => {
  test('a copy ticked ungrouped shows its group tile partial', () => {
    const sel = toggledSelection([], copies([3]))
    expect(stateIn(sel, copies([2, 3]))).toBe('partial')
  })

  test('a group ticked over one of its copies holds two copies, never three', () => {
    const sel = toggledSelection(toggledSelection([], copies([3])), copies([2, 3]))
    expect(sel).toHaveLength(1)
    expect(sel[0]!.cardIds).toEqual([2, 3])
    expect(selectedCopies(sel)).toBe(2)
    expect(stateIn(sel, copies([2]))).toBe('all')
    expect(stateIn(sel, copies([3]))).toBe('all')
  })

  test('a copy unticked ungrouped leaves the group row holding the other one', () => {
    const sel = toggledSelection(toggledSelection([], copies([2, 3])), copies([3]))
    expect(sel).toHaveLength(1)
    expect(sel[0]!.cardIds).toEqual([2])
    expect(sel[0]!.quantity).toBe(1)
    expect(stateIn(sel, copies([2, 3]))).toBe('partial')
  })

  test('a group row whose own line goes takes its next line’s key', () => {
    const sel = toggledSelection(toggledSelection([], copies([2, 3])), copies([2]))
    expect(sel.map((c) => c.key)).toEqual([lineOf(3)])
    expect(sel[0]!.cardIds).toEqual([3])
  })

  test('a group after the dialog’s × reads partial, and a tick refills it', () => {
    const group = copies([1, 2, 3, 4])
    const sel = withoutOneCopy(toggledSelection([], group), group.key)
    expect(sel[0]!.cardIds).toEqual([1, 2, 3])
    expect(stateIn(sel, group)).toBe('partial')
    const refilled = toggledSelection(sel, group)
    expect(refilled).toHaveLength(1)
    expect(refilled[0]!.cardIds).toEqual([1, 2, 3, 4])
    expect(refilled[0]!.quantity).toBe(4)
  })

  test('a group cut down to one copy in the dialog holds that copy whole', () => {
    const group = copies([1, 2])
    const sel = withoutOneCopy(toggledSelection([], group), group.key)
    expect(stateIn(sel, copies([1]))).toBe('all')
    expect(stateIn(sel, group)).toBe('partial')
  })

  test('a group let go three times holds its last copy whole, and one tick lets it go', () => {
    const group = copies([1, 2, 3, 4])
    let sel = toggledSelection([], group)
    for (let i = 0; i < 3; i++) sel = withoutOneCopy(sel, group.key)
    expect(stateIn(sel, copies([1]))).toBe('all')
    expect(toggledSelection(sel, copies([1]))).toEqual([])
  })

  test('a copy unticked from a group cut down in the dialog leaves the other copy whole', () => {
    const group = copies([1, 2, 3, 4])
    const sel = withoutOneCopy(withoutOneCopy(toggledSelection([], group), group.key), group.key)
    const after = toggledSelection(sel, copies([1]))
    expect(stateIn(after, copies([2]))).toBe('all')
  })

  test('a refill keeps the lines its old row held that the tile no longer stands for', () => {
    // A row ticked over copies 1 and 4; the group of copy 1 is now copies 1 to 3.
    const sel = toggledSelection([copies([1, 4])], copies([1, 2, 3]))
    expect(sel.map((c) => c.cardIds)).toEqual([[1, 2, 3], [4]])
    expect(selectedCopies(sel)).toBe(4)
    expect(stateIn(sel, copies([4]))).toBe('all')
  })
})

describe('deckLineCopies', () => {
  test('a row that held every copy when ticked takes the whole line, as it is then', () => {
    const full = card(DECK, 'a', { quantity: 1, groupSize: 1, cardIds: [7] })
    expect(deckLineCopies(full)).toBe(Number.POSITIVE_INFINITY)
  })

  test('a partial row takes the copies it holds', () => {
    const part = card(DECK, 'a', { quantity: 2, groupSize: 4, cardIds: [7] })
    expect(deckLineCopies(part)).toBe(2)
  })
})

describe('withoutLines', () => {
  test('drops a row all of whose lines go and keeps the rest untouched', () => {
    const other = card(DECK, 'other')
    expect(withoutLines([copies([2]), other], new Set([lineOf(2)]))).toEqual([other])
  })

  test('shrinks a group row to its kept lines, re-keyed when its own line went', () => {
    const [row] = withoutLines([copies([2, 3, 4])], new Set([lineOf(2)]))
    expect(row!.key).toBe(lineOf(3))
    expect(row!.cardIds).toEqual([3, 4])
    expect(row!.quantity).toBe(2)
    expect(row!.groupSize).toBe(2)
  })
})

describe('withoutListLines', () => {
  test("drops one ended line of a list's duplicate-group row, and nothing on another list", () => {
    const elsewhere = card(
      COLLECTION,
      selectionKey(COLLECTION, lineSelectKey({ name: 'Card A', cardId: 2 }, 0)),
    )
    const kept = withoutListLines([copies([2, 3]), elsewhere], BOX, [{ name: 'Card A', cardId: 2 }])
    expect(kept).toHaveLength(2)
    const [row, other] = kept
    expect(row!.cardIds).toEqual([3])
    expect(row!.quantity).toBe(1)
    expect(other).toEqual(elsewhere)
  })
})

describe('withRenamedLines', () => {
  const key = (list: SelectionListId, cardId: number): string =>
    selectionKey(list, lineSelectKey({ name: 'Card A', cardId }, 0))

  test('a row follows its lines to their new ids: its key, its ids and what each copy carries', () => {
    const row = card(BOX, key(BOX, -1), {
      name: 'Card A',
      cardIds: [-1, 4, -2],
      quantity: 3,
      moveCarry: { byCardId: new Map([[-1, { note: 'mint' }]]), fallback: {} },
    })
    const ids = new Map([
      [-1, 7],
      [-2, 8],
    ])
    expect(withRenamedLines([row], BOX, ids)).toEqual([
      {
        ...row,
        key: key(BOX, 7),
        cardIds: [7, 4, 8],
        moveCarry: { byCardId: new Map([[7, { note: 'mint' }]]), fallback: {} },
      },
    ])
  })

  test('leaves another list’s row, and a row none of whose lines moved, as they are', () => {
    const elsewhere = card(DECK, key(DECK, -1), { name: 'Card A', cardIds: [-1] })
    const still = card(BOX, key(BOX, 4), { name: 'Card A', cardIds: [4] })
    const [first, second] = withRenamedLines([elsewhere, still], BOX, new Map([[-1, 7]]))
    expect(first).toBe(elsewhere)
    expect(second).toBe(still)
  })
})

describe('selectedCopies', () => {
  test('sums copies, not tiles', () => {
    expect(selectedCopies([card(DECK, 'a', { quantity: 2 }), card(COLLECTION, 'b')])).toBe(3)
  })

  test('is 0 for no cards', () => {
    expect(selectedCopies([])).toBe(0)
  })
})

describe('snapshotRemoval', () => {
  test('counts copies, not tiles', () => {
    const cards = [card(DECK, 'a', { quantity: 3 }), card(DECK, 'b')]
    expect(snapshotRemoval(cards)).toEqual({ cards, count: 4 })
  })

  test('is null when there is nothing to remove', () => {
    expect(snapshotRemoval([])).toBeNull()
  })
})

describe('selectionValue', () => {
  const priced = makeScryfallCard({ name: 'Sol Ring', prices: { usd: '3.00', eur: '2.00' } })

  test('quantity-weights the resolved card’s price in the asked-for currency', () => {
    const cards = [card(DECK, 'sol', { quantity: 2, groupSize: 2, scryfallCard: priced })]
    expect(selectionValue(cards, 'usd')).toBe(6)
    expect(selectionValue(cards, 'eur')).toBe(4)
  })

  test('a proxy copy is worth nothing, whatever its printing sells for', () => {
    const cards = [
      card(DECK, 'sol', { quantity: 2, groupSize: 2, scryfallCard: priced, labels: ['proxy'] }),
    ]
    expect(selectionValue(cards, 'usd')).toBe(0)
  })

  test('a non-proxy label still prices normally', () => {
    const cards = [card(COLLECTION, 'sol', { scryfallCard: priced, labels: ['keep'] })]
    expect(selectionValue(cards, 'usd')).toBe(3)
  })

  test('a copy wearing custom art is worth nothing either', () => {
    const cards = [
      card(COLLECTION, 'sol', {
        quantity: 2,
        groupSize: 2,
        scryfallCard: priced,
        customArt: 'art/sol-ring.jpg',
      }),
    ]
    expect(selectionValue(cards, 'usd')).toBe(0)
  })

  test('a tile whose card never resolved falls back to its captured price', () => {
    expect(selectionValue([card(DECK, 'sol', { price: 3, quantity: 2 })], 'usd')).toBe(6)
  })

  test('a proxy tile whose card never resolved ignores its captured price too', () => {
    expect(selectionValue([card(DECK, 'sol', { price: 3, labels: ['proxy'] })], 'usd')).toBe(0)
  })
})

describe('groupSelectionsBySource', () => {
  test('groups cards by source list, preserving first-seen source order', () => {
    const groups = groupSelectionsBySource([
      card(DECK, 'a'),
      card(COLLECTION, 'a'),
      card(DECK, 'b'),
    ])
    expect(groups.map((g) => ({ kind: g.kind, name: g.name }))).toEqual([
      { kind: 'deck', name: 'My Deck' },
      { kind: 'collection', name: 'My Cards' },
    ])
    expect(groups[0]!.cards.map((c) => c.key)).toEqual(['a', 'b'])
    expect(groups[1]!.cards.map((c) => c.key)).toEqual(['a'])
  })

  test('returns an empty array for no cards', () => {
    expect(groupSelectionsBySource([])).toEqual([])
  })
})

describe('selectionMoveCarry / moveCarryFor', () => {
  test('each copy of a grouped tile carries its own line’s note and effective labels', () => {
    // Two binder copies grouped onto one tile (grouping ignores the note): the
    // first has its own override, the second inherits the list default.
    const moveCarry = selectionMoveCarry(
      [
        { cardId: 4, labels: ['keep'], note: 'first copy', tags: ['Ramp'] },
        { cardId: 9, note: 'second copy' },
      ],
      ['sale'],
    )
    const tile = card(COLLECTION, 'k', { cardIds: [4, 9], moveCarry })
    expect(moveCarryFor(tile, 4)).toEqual({ tags: ['Ramp'], labels: ['keep'], note: 'first copy' })
    expect(moveCarryFor(tile, 9)).toEqual({
      tags: undefined,
      labels: ['sale'],
      note: 'second copy',
    })
  })

  test('a copy with no `&N` (or an unknown one) carries the tile’s first line', () => {
    const tile = card(DECK, 'k', {
      moveCarry: selectionMoveCarry([{ note: 'only line' }], ['proxy']),
    })
    expect(moveCarryFor(tile, undefined)).toMatchObject({ labels: ['proxy'], note: 'only line' })
    expect(moveCarryFor(tile, 42)).toMatchObject({ labels: ['proxy'], note: 'only line' })
  })
})
