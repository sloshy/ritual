import { describe, expect, test, beforeEach } from 'bun:test'
import type { CollectionCardEntry } from '../../src/list/site-data'
import type { SelectedCard } from '../../src/list-view/useCardSelection'
import { collectionTradeMaxQty, collectionTradeQtyMap } from '../../src/list-view/trade-qty'
import { canAddSelectedCardToTrade, tradeEntryFor } from '../../src/site/useSelectionTrade'
import { createTradeBoard, type TradeBoard } from '../../src/site/trade-store'
import { fakePromptHost } from '../helpers/fake-prompt-host'
import { makeCollectionEntry, makeSelectedCard } from '../test-utils'

/**
 * The trade-side rules behind the per-tile "Add to Trade" button: which column a
 * source kind lands on, and how many copies a tile may hand over. Pinned here
 * rather than through the UI, against a board store created per test.
 */

const SOL_RING = { name: 'Sol Ring', set: 'c19', collectorNumber: '221' } as const

const collectionEntry = (over: Partial<CollectionCardEntry> = {}): CollectionCardEntry =>
  makeCollectionEntry({ ...SOL_RING, price: 3, ...over })

const selected = (over: Partial<SelectedCard> = {}): SelectedCard =>
  makeSelectedCard({
    ...SOL_RING,
    finish: 'nonfoil',
    condition: 'NM',
    sourceName: 'Box',
    sourceKind: 'collection',
    ...over,
  })

let board: TradeBoard
beforeEach(() => {
  board = createTradeBoard(fakePromptHost([]))
})

describe('collection trade quantities', () => {
  test('counts duplicate lines as one tradable group', () => {
    const map = collectionTradeQtyMap([
      collectionEntry({ cardId: 1 }),
      collectionEntry({ cardId: 2 }),
      collectionEntry({ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 3 }),
    ])
    expect(collectionTradeMaxQty(collectionEntry({ cardId: 1 }), map)).toBe(2)
    expect(
      collectionTradeMaxQty(
        collectionEntry({ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' }),
        map,
      ),
    ).toBe(1)
  })

  test('splits a group by printing variant, so a foil never caps its nonfoil twin', () => {
    const map = collectionTradeQtyMap([
      collectionEntry({ cardId: 1 }),
      collectionEntry({ finish: 'foil', cardId: 2 }),
      collectionEntry({ condition: 'LP', cardId: 3 }),
      collectionEntry({ language: 'ja', cardId: 4 }),
    ])
    for (const entry of [
      collectionEntry(),
      collectionEntry({ finish: 'foil' }),
      collectionEntry({ condition: 'LP' }),
      collectionEntry({ language: 'ja' }),
    ]) {
      expect(collectionTradeMaxQty(entry, map)).toBe(1)
    }
  })

  test('a noted line is its own unit and neither joins nor swells a group', () => {
    const map = collectionTradeQtyMap([
      collectionEntry({ cardId: 1 }),
      collectionEntry({ cardId: 2 }),
      collectionEntry({ note: 'signed', cardId: 3 }),
    ])
    expect(collectionTradeMaxQty(collectionEntry(), map)).toBe(2)
    expect(collectionTradeMaxQty(collectionEntry({ note: 'signed' }), map)).toBe(1)
  })

  test('a set code cased differently by the source still counts into one group', () => {
    const map = collectionTradeQtyMap([
      collectionEntry({ set: 'C19', cardId: 1 }),
      collectionEntry({ set: 'c19', cardId: 2 }),
    ])
    expect(collectionTradeMaxQty(collectionEntry(), map)).toBe(2)
  })
})

describe('canAddSelectedCardToTrade', () => {
  test('stops at the tile cap and counts copies already on the board', () => {
    const card = selected({ maxQty: 2, cardIds: [1] })
    expect(canAddSelectedCardToTrade(board, card)).toBe(true)

    board.left.add(tradeEntryFor(card))
    expect(canAddSelectedCardToTrade(board, card)).toBe(true)

    board.left.add(tradeEntryFor(card))
    expect(canAddSelectedCardToTrade(board, card)).toBe(false)
  })

  test('two duplicate tiles share one group cap rather than capping each other at one', () => {
    // What the combined view renders for two owned copies: separate tiles, own
    // card IDs, both carrying the group's count.
    const first = selected({ key: 'a', maxQty: 2, cardIds: [1] })
    const second = selected({ key: 'b', maxQty: 2, cardIds: [2] })

    board.left.add(tradeEntryFor(first))
    expect(canAddSelectedCardToTrade(board, second)).toBe(true)

    board.left.add(tradeEntryFor(second))
    expect(canAddSelectedCardToTrade(board, first)).toBe(false)
    expect(board.left.cards()).toHaveLength(1)
    expect(board.left.cards()[0]?.qty).toBe(2)
  })

  test('a wanted card is asked about the receiving side, not the offering one', () => {
    const wanted = selected({ sourceKind: 'wanted', sourceName: 'Want', maxQty: 1, cardIds: [9] })

    board.right.add(tradeEntryFor(wanted))
    expect(board.right.cards()).toHaveLength(1)
    expect(board.left.cards()).toHaveLength(0)
    // The receiving side is uncapped — the point of the side split.
    expect(canAddSelectedCardToTrade(board, wanted)).toBe(true)
  })

  test('a deck copy of a card already offered from a collection is judged separately', () => {
    const fromCollection = selected({ maxQty: 1, cardIds: [1] })
    const fromDeck = selected({
      key: 'd',
      sourceKind: 'deck',
      sourceName: 'Deck',
      maxQty: 1,
      cardIds: [1],
    })

    board.left.add(tradeEntryFor(fromCollection))
    expect(canAddSelectedCardToTrade(board, fromCollection)).toBe(false)
    // Different source list: its own row, its own cap.
    expect(canAddSelectedCardToTrade(board, fromDeck)).toBe(true)
  })
})

test('a card no save has written yet goes into a trade without its placeholder', () => {
  const card = makeSelectedCard({ name: 'Opt', sourceKind: 'collection', cardIds: [-1, 4] })
  expect(tradeEntryFor(card).cardIds).toEqual([4])
})
