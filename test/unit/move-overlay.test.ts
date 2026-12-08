import { describe, test, expect } from 'bun:test'
import {
  removeChangeFor,
  addChangeFor,
  movesFrom,
  movesTo,
  overlayDeck,
  overlayCollection,
  overlayWanted,
  groupCards,
  needsPrintingFor,
  pendingMatchesTile,
  reconcilePendingMoves,
  tileCopies,
  indexCopies,
  backedMoves,
  ambiguousKeys,
  moveLineKey,
  type PendingMove,
  type MoveDestPrinting,
  type TileTarget,
  type IndexCopies,
} from '../../src/admin/site/move-overlay'
import type { MovePhysicalCard } from '../../src/card/card-index-types'
import { makeMovePhysicalCard } from '../fixtures/lists'
import { listIdentityKey, type ListInfo } from '../../src/list/list-identity'
import type { DeckData } from '../../src/list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../../src/list/site-data'
import { makeCollectionEntry } from '../test-utils'

const deckList: ListInfo = { listType: 'deck', slug: 'my-deck', name: 'My Deck' }
const collList: ListInfo = { listType: 'collection', slug: 'binder', name: 'Binder' }
const wantedList: ListInfo = { listType: 'wanted', slug: 'wishlist', name: 'Wishlist' }

/** An index of `cards` alone, naming no list. */
function cardIndex(cards: readonly MovePhysicalCard[]): IndexCopies {
  return indexCopies({ lists: [], cards: [...cards] })
}

function move(
  over: Partial<PendingMove> & Pick<PendingMove, 'from' | 'to' | 'source'>,
): PendingMove {
  return {
    id: over.id ?? 'm1',
    cardKey: over.cardKey ?? 'k1',
    lineCopies: over.lineCopies ?? 1,
    dest: over.dest ?? {
      set: over.source.set,
      collectorNumber: over.source.collectorNumber,
      finish: over.source.finish,
      condition: over.source.condition,
    },
    ...over,
  }
}

describe('change builders', () => {
  const m = move({
    from: deckList,
    to: collList,
    source: { name: 'Sol Ring', set: 'c19', collectorNumber: '221', finish: 'foil', cardId: 5 },
    dest: { set: 'lea', collectorNumber: '1', finish: 'nonfoil', condition: 'NM' },
  })

  test('removeChangeFor carries the source identity and card id', () => {
    const change = removeChangeFor(m)
    expect(change).toMatchObject({
      action: 'remove',
      cardName: 'Sol Ring',
      set: 'c19',
      collectorNumber: '221',
      finish: 'foil',
      cardId: 5,
    })
  })

  test('addChangeFor carries the destination printing and omits the card id', () => {
    const change = addChangeFor(m)
    expect(change).toMatchObject({
      action: 'add',
      cardName: 'Sol Ring',
      set: 'lea',
      collectorNumber: '1',
      finish: 'nonfoil',
      condition: 'NM',
    })
    expect('cardId' in change ? change.cardId : undefined).toBeUndefined()
  })
})

describe('movesFrom / movesTo', () => {
  const a = move({ id: 'a', from: deckList, to: collList, source: { name: 'A' } })
  const b = move({ id: 'b', from: collList, to: deckList, source: { name: 'B' } })
  const pending = [a, b]

  test('partitions by source and destination list', () => {
    expect(movesFrom(pending, listIdentityKey(deckList))).toEqual([a])
    expect(movesTo(pending, listIdentityKey(deckList))).toEqual([b])
  })
})

describe('overlayDeck', () => {
  const baseDeck = (): DeckData => ({
    name: 'My Deck',
    sections: [{ name: 'Main', cards: [{ quantity: 3, name: 'Sol Ring', cardId: 5 }] }],
  })

  test('a single outbound move decrements the matching entry by one', () => {
    const out = move({
      from: deckList,
      to: collList,
      source: { name: 'Sol Ring', cardId: 5 },
    })
    const result = overlayDeck(baseDeck(), [out], listIdentityKey(deckList))
    expect(result.sections[0]!.cards[0]!.quantity).toBe(2)
  })

  test('three outbound moves remove the entry entirely', () => {
    const outs = [0, 1, 2].map((i) =>
      move({ id: `o${i}`, from: deckList, to: collList, source: { name: 'Sol Ring', cardId: 5 } }),
    )
    const result = overlayDeck(baseDeck(), outs, listIdentityKey(deckList))
    expect(result.sections[0]!.cards).toHaveLength(0)
  })

  test('an inbound move adds the card to the deck with the destination printing', () => {
    const incoming = move({
      from: collList,
      to: deckList,
      source: { name: 'Lightning Bolt', set: 'old', collectorNumber: '1' },
      dest: { set: 'lea', collectorNumber: '161', finish: 'nonfoil' },
    })
    const result = overlayDeck(baseDeck(), [incoming], listIdentityKey(deckList))
    const added = result.sections.flatMap((s) => s.cards).find((c) => c.name === 'Lightning Bolt')
    expect(added).toBeDefined()
    // The added entry must carry the destination printing, not the source printing.
    expect(added!.set).toBe('lea')
    expect(added!.collectorNumber).toBe('161')
  })
})

describe('overlayCollection', () => {
  const baseEntries = (): CollectionCardEntry[] => [
    makeCollectionEntry({ name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }),
    makeCollectionEntry({
      name: 'Brainstorm',
      set: 'mh2',
      collectorNumber: '42',
      fileOrder: 1,
      cardId: 2,
    }),
  ]

  test('removes an outbound entry by card id', () => {
    const out = move({
      from: collList,
      to: deckList,
      source: { name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 },
    })
    const result = overlayCollection(baseEntries(), [out], listIdentityKey(collList))
    expect(result.map((e) => e.name)).toEqual(['Brainstorm'])
  })

  test('appends an inbound entry', () => {
    const incoming = move({
      from: deckList,
      to: collList,
      source: { name: 'Counterspell' },
      dest: { set: 'mh3', collectorNumber: '50', finish: 'nonfoil', condition: 'NM' },
    })
    const result = overlayCollection(baseEntries(), [incoming], listIdentityKey(collList))
    expect(result.map((e) => e.name)).toContain('Counterspell')
  })
})

describe('overlayWanted', () => {
  const baseEntries = (): WantedListCardEntry[] => [
    { name: 'Mana Crypt', price: 0, fileOrder: 0, section: 'Main', state: 'name-only', cardId: 1 },
  ]

  test('removes an outbound entry and adds an inbound one', () => {
    const out = move({ from: wantedList, to: deckList, source: { name: 'Mana Crypt', cardId: 1 } })
    const incoming = move({
      id: 'in',
      from: deckList,
      to: wantedList,
      source: { name: 'Sol Ring' },
    })
    const result = overlayWanted(baseEntries(), [out, incoming], listIdentityKey(wantedList))
    expect(result.map((e) => e.name)).toEqual(['Sol Ring'])
  })
})

describe('groupCards', () => {
  test('collapses identical deck copies into one group with shared id', () => {
    const cards = [0, 1, 2].map((i) =>
      makeMovePhysicalCard({
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
        cardId: 5,
        copyIndex: i,
      }),
    )
    const groups = groupCards(cards)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.keys).toHaveLength(3)
    expect(groups[0]!.cardIds).toEqual([5])
  })

  test('keeps distinct card ids for grouped collection lines', () => {
    const cards = [
      makeMovePhysicalCard({
        name: 'Sol Ring',
        listType: 'collection',
        listSlug: 'binder',
        set: 'c19',
        collectorNumber: '221',
        cardId: 1,
      }),
      makeMovePhysicalCard({
        name: 'Sol Ring',
        listType: 'collection',
        listSlug: 'binder',
        set: 'c19',
        collectorNumber: '221',
        cardId: 2,
      }),
    ]
    const groups = groupCards(cards)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.cardIds).toEqual([1, 2])
  })

  test('separates different printings and notes', () => {
    const cards = [
      makeMovePhysicalCard({ name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }),
      makeMovePhysicalCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '1', cardId: 2 }),
      makeMovePhysicalCard({
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
        note: 'signed',
        cardId: 3,
      }),
    ]
    expect(groupCards(cards)).toHaveLength(3)
  })
})

describe('needsPrintingFor', () => {
  test('a printing-less card needs one only for a collection', () => {
    expect(needsPrintingFor('collection', {})).toBe(true)
    expect(needsPrintingFor('collection', { set: 'lea', collectorNumber: '1' })).toBe(false)
    expect(needsPrintingFor('deck', {})).toBe(false)
    expect(needsPrintingFor('wanted', {})).toBe(false)
  })
})

describe('pendingMatchesTile', () => {
  test('matches a moved-in card by name and destination printing', () => {
    const m = move({
      from: collList,
      to: deckList,
      source: { name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 },
      dest: { set: 'c19', collectorNumber: '221' },
    })
    // A moved-in tile renders with the destination printing and no id.
    expect(
      pendingMatchesTile(m, {
        cardName: 'Sol Ring',
        cardIds: [],
        quantity: 1,
        queued: true,
        set: 'c19',
        collectorNumber: '221',
      }),
    ).toBe(true)
    expect(
      pendingMatchesTile(m, {
        cardName: 'Sol Ring',
        cardIds: [],
        quantity: 1,
        queued: true,
        set: 'lea',
        collectorNumber: '1',
      }),
    ).toBe(false)
    expect(
      pendingMatchesTile(m, { cardName: 'Brainstorm', cardIds: [], quantity: 1, queued: true }),
    ).toBe(false)
  })
})

describe('reconcilePendingMoves', () => {
  let idCounter = 0
  const newId = () => `id-${idCounter++}`

  const binderCard = () =>
    makeMovePhysicalCard({
      name: 'Sol Ring',
      listType: 'collection',
      listSlug: 'binder',
      set: 'c19',
      collectorNumber: '221',
      cardId: 1,
    })
  const binderTile: TileTarget = {
    cardName: 'Sol Ring',
    cardIds: [1],
    quantity: 1,
    queued: true,
    set: 'c19',
    collectorNumber: '221',
  }
  // The same card as it renders once moved into another list: no stable id, dest printing.
  const movedInTile: TileTarget = {
    cardName: 'Sol Ring',
    cardIds: [],
    quantity: 1,
    queued: true,
    set: 'c19',
    collectorNumber: '221',
  }

  test('queues a fresh move for a native card', () => {
    const card = binderCard()
    const result = reconcilePendingMoves({
      pending: [],
      copies: cardIndex([card]),
      sourceList: collList,
      target: binderTile,
      count: 1,
      dest: deckList,
      newId,
    })
    expect(result).toHaveLength(1)
    expect(result[0]!.cardKey).toBe(card.key)
    expect(result[0]!.from).toEqual(collList)
    expect(result[0]!.to).toEqual(deckList)
  })

  test('moving a queued card back to its origin cancels it (net no-op)', () => {
    const card = binderCard()
    const afterMove = reconcilePendingMoves({
      pending: [],
      copies: cardIndex([card]),
      sourceList: collList,
      target: binderTile,
      count: 1,
      dest: deckList,
      newId,
    })
    expect(afterMove).toHaveLength(1)
    // The card now lives (virtually) in the deck; move it back to the collection.
    const afterUndo = reconcilePendingMoves({
      pending: afterMove,
      copies: cardIndex([card]),
      sourceList: deckList,
      target: movedInTile,
      count: 1,
      dest: collList,
      newId,
    })
    expect(afterUndo).toHaveLength(0)
  })

  test('moving a queued card onward collapses the chain A→B→C into A→C', () => {
    const card = binderCard()
    const afterFirst = reconcilePendingMoves({
      pending: [],
      copies: cardIndex([card]),
      sourceList: collList,
      target: binderTile,
      count: 1,
      dest: deckList,
      newId,
    })
    const afterChain = reconcilePendingMoves({
      pending: afterFirst,
      copies: cardIndex([card]),
      sourceList: deckList,
      target: movedInTile,
      count: 1,
      dest: wantedList,
      newId,
    })
    expect(afterChain).toHaveLength(1)
    expect(afterChain[0]!.from).toEqual(collList) // origin preserved
    expect(afterChain[0]!.to).toEqual(wantedList) // final destination
  })

  test('a move to the card’s own list is a no-op (returns the same list)', () => {
    const pending: PendingMove[] = []
    const result = reconcilePendingMoves({
      pending,
      copies: cardIndex([binderCard()]),
      sourceList: collList,
      target: binderTile,
      count: 1,
      dest: collList,
      newId,
    })
    expect(result).toBe(pending)
  })

  test('queues only `count` of the available copies', () => {
    const cards = [0, 1, 2].map((i) =>
      makeMovePhysicalCard({
        name: 'Sol Ring',
        listType: 'deck',
        listSlug: 'my-deck',
        cardId: 5,
        copyIndex: i,
      }),
    )
    const result = reconcilePendingMoves({
      pending: [],
      copies: cardIndex(cards),
      sourceList: deckList,
      target: { cardName: 'Sol Ring', cardIds: [5], quantity: 3, queued: true },
      count: 2,
      dest: collList,
      newId,
    })
    expect(result).toHaveLength(2)
  })
})

describe('reconcilePendingMoves: what a move sends as its destination printing', () => {
  let idCounter = 0
  const newId = () => `dest-${idCounter++}`
  /** The tile a list view shows for a copy: no printing tokens of its own beyond set and number. */
  const tileFor = (card: MovePhysicalCard): TileTarget => ({
    cardName: card.name,
    cardIds: card.cardId === undefined ? [] : [card.cardId],
    quantity: 1,
    queued: true,
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish ?? 'nonfoil',
    condition: card.condition ?? 'NM',
  })
  const queueFresh = (card: MovePhysicalCard, dest: ListInfo, override?: MoveDestPrinting) =>
    reconcilePendingMoves({
      pending: [],
      copies: cardIndex([card]),
      sourceList: collList,
      target: tileFor(card),
      count: 1,
      dest,
      override,
      newId,
    })[0]!

  test.each([
    ['a bare line', {}],
    ['a foil line', { finish: 'foil' as const }],
    ['a line with a condition', { condition: 'LP' as const }],
  ])('a fresh move sends the copy’s own printing for %s', (_label, tokens) => {
    const card = makeMovePhysicalCard({
      name: 'Sol Ring',
      listType: 'collection',
      listSlug: 'binder',
      set: 'c19',
      collectorNumber: '221',
      cardId: 1,
      ...tokens,
    })
    // The tile shows the defaults resolved; the move still sends only the line's own tokens.
    expect(queueFresh(card, deckList).dest).toEqual({
      set: 'c19',
      collectorNumber: '221',
      finish: card.finish,
      condition: card.condition,
    })
  })

  test('an override wins for a fresh move', () => {
    const card = makeMovePhysicalCard({
      name: 'Sol Ring',
      listType: 'collection',
      listSlug: 'binder',
      cardId: 1,
    })
    const override: MoveDestPrinting = { set: 'pln', collectorNumber: '7', finish: 'foil' }
    expect(queueFresh(card, deckList, override).dest).toEqual(override)
  })

  /** A → B (a collection) → C, the onward move picked from B's overlaid tile. */
  const chainThroughCollection = (override?: MoveDestPrinting): PendingMove => {
    const card = makeMovePhysicalCard({
      name: 'Sol Ring',
      listType: 'wanted',
      listSlug: 'wishlist',
      set: 'c19',
      collectorNumber: '221',
      cardId: 3,
    })
    const first = reconcilePendingMoves({
      pending: [],
      copies: cardIndex([card]),
      sourceList: wantedList,
      target: {
        cardName: 'Sol Ring',
        cardIds: [3],
        quantity: 1,
        queued: true,
        set: 'c19',
        collectorNumber: '221',
      },
      count: 1,
      dest: collList,
      newId,
    })
    // The card as the collection's overlay renders it: the add fills in the defaults.
    const landed = overlayCollection([], first, listIdentityKey(collList))[0]!
    return reconcilePendingMoves({
      pending: first,
      copies: cardIndex([card]),
      sourceList: collList,
      target: {
        cardName: landed.name,
        cardIds: [],
        quantity: 1,
        queued: true,
        set: landed.set,
        collectorNumber: landed.collectorNumber,
        finish: landed.finish,
        condition: landed.condition,
      },
      count: 1,
      dest: deckList,
      override,
      newId,
    })[0]!
  }

  test('a retargeted chain move keeps the printing it was queued with', () => {
    expect(chainThroughCollection().dest).toEqual({
      set: 'c19',
      collectorNumber: '221',
      finish: undefined,
      condition: undefined,
    })
  })

  test('an override wins for a retargeted chain move', () => {
    const override: MoveDestPrinting = { set: 'pln', collectorNumber: '7', condition: 'LP' }
    expect(chainThroughCollection(override).dest).toEqual(override)
  })
})

describe('reconcilePendingMoves: a tile’s copies, by where they are', () => {
  const A: ListInfo = { listType: 'collection', slug: 'a', name: 'A' }
  const B: ListInfo = { listType: 'collection', slug: 'b', name: 'B' }
  const C: ListInfo = { listType: 'collection', slug: 'c', name: 'C' }
  const bolt = (list: ListInfo, cardId: number | undefined, over: Partial<MovePhysicalCard> = {}) =>
    makeMovePhysicalCard({
      name: 'Lightning Bolt',
      listType: list.listType,
      listSlug: list.slug,
      set: 'lea',
      collectorNumber: '161',
      cardId,
      ...over,
    })
  const boltTile = (over: Partial<TileTarget>): TileTarget => ({
    cardName: 'Lightning Bolt',
    cardIds: [],
    quantity: 1,
    queued: true,
    set: 'lea',
    collectorNumber: '161',
    ...over,
  })
  let n = 0
  const newId = () => `t${++n}`
  const describeMoves = (moves: readonly PendingMove[]): string[] =>
    moves.map((m) => `${m.cardKey} ${m.from.slug}->${m.to.slug}`)

  // B holds its own Bolt &6; A's identical Bolt &1 is queued into B.
  const allCards = [bolt(A, 1, { note: 'from A' }), bolt(B, 6, { note: 'B own' })]
  const queuedIntoB = (): PendingMove[] =>
    reconcilePendingMoves({
      pending: [],
      copies: cardIndex(allCards),
      sourceList: A,
      target: boltTile({ cardIds: [1] }),
      count: 1,
      dest: B,
      newId,
    })

  test('a tile that names its own copy leaves a queued copy of the same printing alone', () => {
    const pending = queuedIntoB()
    const nativeTile = boltTile({ cardIds: [6] })
    const copies = tileCopies({
      pending,
      copies: cardIndex(allCards),
      sourceList: B,
      target: nativeTile,
    })
    expect(copies.named.length + copies.chain.length + copies.unnumbered.length).toBe(1)
    const next = reconcilePendingMoves({
      pending,
      copies: cardIndex(allCards),
      sourceList: B,
      target: nativeTile,
      count: 1,
      dest: C,
      newId,
    })
    expect(describeMoves(next)).toEqual(['collection:a:1:0 a->b', 'collection:b:6:0 b->c'])
  })

  test('a moved-in tile takes its queued copy and never the list’s own numbered copy', () => {
    const pending = queuedIntoB()
    const movedIn = boltTile({ cardIds: [] })
    const copies = tileCopies({
      pending,
      copies: cardIndex(allCards),
      sourceList: B,
      target: movedIn,
    })
    expect(copies.named.length + copies.chain.length + copies.unnumbered.length).toBe(1)
    const next = reconcilePendingMoves({
      pending,
      copies: cardIndex(allCards),
      sourceList: B,
      target: movedIn,
      count: 2,
      dest: C,
      newId,
    })
    expect(describeMoves(next)).toEqual(['collection:a:1:0 a->c'])
  })

  test('a merged tile takes the queued copy first and cancels it on the way back', () => {
    const deck: ListInfo = { listType: 'deck', slug: 'd', name: 'D' }
    const cards = [
      bolt(A, 1),
      makeMovePhysicalCard({
        name: 'Lightning Bolt',
        listSlug: 'd',
        set: 'lea',
        collectorNumber: '161',
        cardId: 5,
      }),
    ]
    const intoDeck = reconcilePendingMoves({
      pending: [],
      copies: cardIndex(cards),
      sourceList: A,
      target: boltTile({ cardIds: [1] }),
      count: 1,
      dest: deck,
      newId,
    })
    // The deck merges the moved-in copy into its own line: one tile of 2, one id.
    const merged = boltTile({ cardIds: [5], quantity: 2 })
    expect(
      tileCopies({ pending: intoDeck, copies: cardIndex(cards), sourceList: deck, target: merged })
        .chain,
    ).toHaveLength(1)
    const back = reconcilePendingMoves({
      pending: intoDeck,
      copies: cardIndex(cards),
      sourceList: deck,
      target: merged,
      count: 1,
      dest: A,
      newId,
    })
    expect(back).toEqual([])
  })

  test('a search row takes no queued copy', () => {
    const pending = queuedIntoB()
    const row = boltTile({ cardIds: [], queued: false })
    const copies = tileCopies({ pending, copies: cardIndex(allCards), sourceList: B, target: row })
    expect(copies.chain).toEqual([])
    const next = reconcilePendingMoves({
      pending,
      copies: cardIndex(allCards),
      sourceList: B,
      target: row,
      count: 1,
      dest: C,
      newId,
    })
    expect(next).toBe(pending)
  })

  test('a fresh move records its line’s copy count', () => {
    const deck: ListInfo = { listType: 'deck', slug: 'd', name: 'D' }
    const deckCards = [0, 1, 2].map((copyIndex) =>
      makeMovePhysicalCard({ name: 'Sol Ring', listSlug: 'd', cardId: 5, copyIndex }),
    )
    const fromDeck = reconcilePendingMoves({
      pending: [],
      copies: cardIndex(deckCards),
      sourceList: deck,
      target: { cardName: 'Sol Ring', cardIds: [5], quantity: 3, queued: true },
      count: 1,
      dest: C,
      newId,
    })
    expect(fromDeck.map((m) => m.lineCopies)).toEqual([3])
    const fromFlat = reconcilePendingMoves({
      pending: [],
      copies: cardIndex(allCards),
      sourceList: B,
      target: boltTile({ cardIds: [6] }),
      count: 1,
      dest: C,
      newId,
    })
    expect(fromFlat.map((m) => m.lineCopies)).toEqual([1])
  })

  test('two id-less lines under one key are not offered and are counted', () => {
    // Hand-written lines with no id: both key as `collection:b:Lightning Bolt:0`.
    const twins = [bolt(B, undefined), bolt(B, undefined)]
    expect(twins[0]!.key).toBe(twins[1]!.key)
    const tile = boltTile({ quantity: 2 })
    const copies = tileCopies({
      pending: [],
      copies: cardIndex(twins),
      sourceList: B,
      target: tile,
    })
    expect(copies.unnumbered).toEqual([])
    expect(copies.ambiguous).toBe(2)
    const pending: PendingMove[] = []
    expect(
      reconcilePendingMoves({
        pending,
        copies: cardIndex(twins),
        sourceList: B,
        target: tile,
        count: 2,
        dest: C,
        newId,
      }),
    ).toBe(pending)
  })

  test('id-less deck lines of one name are ambiguous by line, not only by shared key', () => {
    // Lines of 1 and 2 copies with no id: their keys are `:0`, then `:0` and
    // `:1`. Only `:0` is shared, but `:1` names a copy of a line that is.
    const deck: ListInfo = { listType: 'deck', slug: 'd', name: 'D' }
    const sol = (copyIndex: number) =>
      makeMovePhysicalCard({ name: 'Sol Ring', listSlug: 'd', copyIndex })
    const cards = [sol(0), sol(0), sol(1)]
    const tile: TileTarget = { cardName: 'Sol Ring', cardIds: [], quantity: 3, queued: true }
    const copies = tileCopies({
      pending: [],
      copies: cardIndex(cards),
      sourceList: deck,
      target: tile,
    })
    expect(copies.named.length + copies.chain.length + copies.unnumbered.length).toBe(0)
    expect(copies.ambiguous).toBe(3)
  })

  test('a lone id-less line is offered', () => {
    const lone = [bolt(B, undefined)]
    const copies = tileCopies({
      pending: [],
      copies: cardIndex(lone),
      sourceList: B,
      target: boltTile({}),
    })
    expect(copies.unnumbered.map((c) => c.key)).toEqual([lone[0]!.key])
    expect(copies.ambiguous).toBe(0)
  })
})

describe('moveLineKey / ambiguousKeys', () => {
  test('a line is its list and id, or its name without one', () => {
    expect(moveLineKey(makeMovePhysicalCard({ name: 'Sol Ring', cardId: 5, copyIndex: 2 }))).toBe(
      'deck:my-deck:&5',
    )
    expect(moveLineKey(makeMovePhysicalCard({ name: 'Sol Ring' }))).toBe('deck:my-deck:Sol Ring')
  })

  test('only a key more than one copy carries is ambiguous', () => {
    const cards = [
      makeMovePhysicalCard({ name: 'Sol Ring' }),
      makeMovePhysicalCard({ name: 'Sol Ring', finish: 'foil' }),
      makeMovePhysicalCard({ name: 'Brainstorm', cardId: 1 }),
    ]
    expect([...ambiguousKeys(cards)]).toEqual(['deck:my-deck:Sol Ring:0'])
  })
})

describe('backedMoves', () => {
  const src: ListInfo = { listType: 'deck', slug: 'src', name: 'Src' }
  const dst: ListInfo = { listType: 'deck', slug: 'dst', name: 'Dst' }
  const lists = [src, dst]
  const growth = (copyIndex: number, over: Partial<MovePhysicalCard> = {}) =>
    makeMovePhysicalCard({ name: 'Giant Growth', listSlug: 'src', cardId: 5, copyIndex, ...over })
  const queued = (copyIndex: number): PendingMove =>
    move({
      id: `q${copyIndex}`,
      cardKey: `deck:src:5:${copyIndex}`,
      from: src,
      to: dst,
      source: { name: 'Giant Growth', cardId: 5 },
      lineCopies: 3,
    })

  test('a deck line of 3 with two queued copies drops both once the line holds 1', () => {
    // The first commit wrote, then answered an error: the line is down to one copy.
    const copies = indexCopies({ lists, cards: [growth(0)] })
    expect(backedMoves([queued(0), queued(1)], copies)).toEqual([])
  })

  test('a line that grew keeps its moves', () => {
    const copies = indexCopies({ lists, cards: [0, 1, 2, 3].map((i) => growth(i)) })
    const pending = [queued(0), queued(1)]
    expect(backedMoves(pending, copies)).toBe(pending)
  })

  test('a fully backed queue is returned as the same array', () => {
    const copies = indexCopies({ lists, cards: [0, 1, 2].map((i) => growth(i)) })
    const pending = [queued(0), queued(1)]
    expect(backedMoves(pending, copies)).toBe(pending)
  })

  test('a flat key the index no longer holds is dropped', () => {
    const coll: ListInfo = { listType: 'collection', slug: 'binder', name: 'Binder' }
    const flat = move({
      cardKey: 'collection:binder:1:0',
      from: coll,
      to: dst,
      source: { name: 'Sol Ring', cardId: 1 },
    })
    const copies = indexCopies({ lists: [coll, dst], cards: [] })
    expect(backedMoves([flat], copies)).toEqual([])
  })

  test('the key under another name is dropped', () => {
    const copies = indexCopies({
      lists,
      cards: [0, 1, 2].map((i) => growth(i, { name: 'Shock' })),
    })
    expect(backedMoves([queued(0)], copies)).toEqual([])
  })

  test('the key under another printing is dropped', () => {
    const copies = indexCopies({
      lists,
      cards: [0, 1, 2].map((i) => growth(i, { set: 'lea', collectorNumber: '1' })),
    })
    expect(backedMoves([queued(0)], copies)).toEqual([])
  })

  test('a destination list the index no longer lists is dropped', () => {
    const copies = indexCopies({ lists: [src], cards: [0, 1, 2].map((i) => growth(i)) })
    expect(backedMoves([queued(0)], copies)).toEqual([])
  })

  test('a shared key is dropped', () => {
    // One printing, so only the shared key can drop the move.
    const twins = [
      makeMovePhysicalCard({ name: 'Giant Growth', listSlug: 'src' }),
      makeMovePhysicalCard({ name: 'Giant Growth', listSlug: 'src' }),
    ]
    const shared = move({
      cardKey: twins[0]!.key,
      from: src,
      to: dst,
      source: { name: 'Giant Growth' },
    })
    expect(backedMoves([shared], indexCopies({ lists, cards: twins }))).toEqual([])
  })

  test('an unshared key on a line that holds a shared one is dropped', () => {
    // Id-less lines of 1 and 2 copies: `:1` is carried once, but its line is ambiguous.
    const cards = [0, 0, 1].map((copyIndex) =>
      makeMovePhysicalCard({ name: 'Giant Growth', listSlug: 'src', copyIndex }),
    )
    const second = move({
      cardKey: cards[2]!.key,
      from: src,
      to: dst,
      source: { name: 'Giant Growth' },
    })
    expect(backedMoves([second], indexCopies({ lists, cards }))).toEqual([])
  })
})
