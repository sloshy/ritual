import { describe, expect, test } from 'bun:test'
import {
  groupSelectionsBySource,
  moveCarryFor,
  onList,
  selectedCopies,
  selectionKey,
  selectionMoveCarry,
  selectionStates,
  selectionValue,
  snapshotRemoval,
  toggledSelection,
  withoutCards,
  withoutOneCopy,
  type SelectedCard,
  type SelectionListId,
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
