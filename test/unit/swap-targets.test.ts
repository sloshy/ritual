import { NO_LANDING_ART } from '../../src/changes/deck-changes'
import { describe, expect, test } from 'bun:test'
import type { DeckData } from '../../src/list/deck'
import type { ChangeInput } from '../../src/changes/change-event'
import { applyChangeToDeck } from '../../src/changes/deck-changes'
import type { CardLabel } from '../../src/card/card-labels'
import type { CardContextInfo } from '../../src/list-view/card-context'
import type { SwapMove, SwapTarget } from '../../src/editor/swap-printings'
import {
  buildSwapRequest,
  deckSwapMergeLine,
  deckSwapPinConvertsInPlace,
  deckSwapTargets,
  flatSwapTargets,
  preselectedKeysFor,
  swapMovesToChanges,
  type SwapApplyContext,
  type SwapTargetCardData,
} from '../../src/editor/swap-targets'
import { swapTargetKey } from '../../src/editor/components/SwapPrintingsWizard'
import type { SwapFlatLine } from '../../src/editor/swap-sources'
import { makeScryfallCard } from '../test-utils'
import {
  BINDER,
  CUBE,
  DECK,
  boltFoilOnly,
  boltLea,
  boltM10,
  makeCandidate,
} from './swap-printings/fixtures'
import { planMoves } from '../../src/editor/swap-printings'

/** A Sol Ring printing that only the `cards` map knows (not in the per-name printings). */
const solRingC21 = makeScryfallCard({
  id: 'sol-c21',
  name: 'Sol Ring',
  set: 'c21',
  collector_number: '263',
})
/** A different Sol Ring printing: the by-name representative in `cards`. */
const solRingCmr = makeScryfallCard({
  id: 'sol-cmr',
  name: 'Sol Ring',
  set: 'cmr',
  collector_number: '1',
})

const cardData: SwapTargetCardData = {
  cards: { 'Lightning Bolt': boltM10, 'Sol Ring': solRingCmr, 'c21:263': solRingC21 },
  printings: { 'Lightning Bolt': [boltLea, boltM10, boltFoilOnly] },
}

function deck(sections: DeckData['sections']): DeckData {
  return { name: 'Edited Deck', sections }
}

describe('deckSwapTargets', () => {
  test('every line becomes a target in section order; a name-only line pins no printing', () => {
    const targets = deckSwapTargets(
      deck([
        {
          name: 'Main',
          cards: [
            { quantity: 4, name: 'Lightning Bolt', set: 'M10', collectorNumber: '146', cardId: 1 },
            { quantity: 1, name: 'Counterspell', cardId: 2 },
          ],
        },
        {
          name: 'Sideboard',
          cards: [
            {
              quantity: 2,
              name: 'Lightning Bolt',
              set: 'lea',
              collectorNumber: '161',
              finish: 'foil',
              condition: 'LP',
              language: 'ja',
              cardId: 3,
            },
          ],
        },
      ]),
      cardData,
      undefined,
    )
    expect(targets).toEqual([
      {
        cardName: 'Lightning Bolt',
        cardIds: [1],
        sharedLine: true,
        quantity: 4,
        set: 'm10',
        collectorNumber: '146',
        section: 'Main',
        card: boltM10,
        payloads: [{}],
      },
      {
        cardName: 'Counterspell',
        cardIds: [2],
        sharedLine: true,
        quantity: 1,
        section: 'Main',
        card: null,
        payloads: [{}],
      },
      {
        cardName: 'Lightning Bolt',
        cardIds: [3],
        sharedLine: true,
        quantity: 2,
        set: 'lea',
        collectorNumber: '161',
        finish: 'foil',
        condition: 'LP',
        language: 'ja',
        section: 'Sideboard',
        card: boltLea,
        payloads: [{}],
      },
    ])
  })

  test('an uncached printing resolves to null', () => {
    const targets = deckSwapTargets(
      deck([
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Lightning Bolt', set: 'zzz', collectorNumber: '9', cardId: 1 },
          ],
        },
      ]),
      cardData,
      undefined,
    )
    expect(targets[0]?.card).toBeNull()
  })

  test('a line without an id is not a target; another line of the card with one is', () => {
    const targets = deckSwapTargets(
      deck([
        {
          name: 'Main',
          cards: [
            { quantity: 2, name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 1 },
            { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' },
          ],
        },
      ]),
      cardData,
      undefined,
    )
    expect(targets.map((t) => [t.cardIds, t.set])).toEqual([[[1], 'm10']])
  })

  test('falls back to the printing-keyed cards map, but never to a different printing', () => {
    const targets = deckSwapTargets(
      deck([
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
            { quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '5', cardId: 2 },
          ],
        },
      ]),
      cardData,
      undefined,
    )
    expect(targets[0]?.card).toBe(solRingC21)
    // `cards['Sol Ring']` is the CMR representative — not LTC:5.
    expect(targets[1]?.card).toBeNull()
  })
})

describe('flatSwapTargets', () => {
  const entries: SwapFlatLine[] = [
    {
      name: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      finish: 'nonfoil',
      condition: 'NM',
      section: 'Main',
      cardId: 1,
    },
    {
      name: 'Lightning Bolt',
      set: 'M10',
      collectorNumber: '146',
      finish: 'nonfoil',
      condition: 'NM',
      section: 'Main',
      cardId: 2,
    },
    {
      name: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      finish: 'foil',
      condition: 'NM',
      section: 'Main',
      cardId: 3,
    },
    {
      name: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      finish: 'nonfoil',
      condition: 'NM',
      section: 'Binder B',
      cardId: 4,
    },
    {
      name: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      finish: 'nonfoil',
      condition: 'NM',
      section: 'Main',
      cardId: 5,
    },
    { name: 'Counterspell', cardId: 6 },
    { name: 'Counterspell', cardId: 7 },
  ]

  test('identical copies fold into one target carrying every id; finish/section split them; name-only copies fold per name', () => {
    const targets = flatSwapTargets(entries, cardData, undefined)
    expect(targets.map((t) => [t.cardIds, t.quantity, t.finish, t.section])).toEqual([
      [[1, 2, 5], 3, 'nonfoil', 'Main'],
      [[3], 1, 'foil', 'Main'],
      [[4], 1, 'nonfoil', 'Binder B'],
      [[6, 7], 2, undefined, undefined],
    ])
    expect(targets[0]?.set).toBe('m10')
    expect(targets[0]?.card).toBe(boltM10)
    expect(targets[3]).toEqual({
      cardName: 'Counterspell',
      cardIds: [6, 7],
      sharedLine: false,
      quantity: 2,
      card: null,
      payloads: [{}, {}],
    })
  })

  test('a bare line pinning a foil-only printing and its explicit [foil] twin are one card', () => {
    // The grouping key resolves the display finish, as the candidate collector
    // does on the other side: the bare line IS the foil copy.
    const targets = flatSwapTargets(
      [
        { name: 'Lightning Bolt', set: 'plst', collectorNumber: 'M10-146', cardId: 1 },
        {
          name: 'Lightning Bolt',
          set: 'plst',
          collectorNumber: 'M10-146',
          finish: 'foil',
          cardId: 2,
        },
      ],
      cardData,
      undefined,
    )
    expect(targets.map((t) => [t.cardIds, t.card])).toEqual([[[1, 2], boltFoilOnly]])
  })

  test('a bare line and its explicit nonfoil/NM twin are one card', () => {
    const targets = flatSwapTargets(
      [
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 1 },
        {
          name: 'Lightning Bolt',
          set: 'm10',
          collectorNumber: '146',
          finish: 'nonfoil',
          condition: 'NM',
          cardId: 2,
        },
      ],
      cardData,
      undefined,
    )
    expect(targets.map((t) => t.cardIds)).toEqual([[1, 2]])
  })

  test('a language token is part of the copy identity', () => {
    const targets = flatSwapTargets(
      [
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 1 },
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', language: 'ja', cardId: 2 },
        { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', language: 'en', cardId: 3 },
      ],
      cardData,
      undefined,
    )
    expect(targets.map((t) => [t.cardIds, t.language])).toEqual([
      [[1, 3], undefined],
      [[2], 'ja'],
    ])
  })
})

describe('lines without an id are never swapped', () => {
  const entries: SwapFlatLine[] = [
    { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 5 },
    { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146' },
  ]

  test('a flat group of one copy with an id and one without has quantity 1', () => {
    const targets = flatSwapTargets(entries, cardData, undefined)
    expect(targets.map((t) => [t.cardIds, t.quantity])).toEqual([[[5], 1]])
  })

  test('a swap built from the targets records no event without a cardId', () => {
    const [target] = flatSwapTargets(entries, cardData, undefined)
    const lea = makeCandidate(BINDER, boltLea, 2, 400)
    const { moves } = planMoves(
      {
        target: target!,
        candidates: [lea],
        allocations: [{ candidate: lea, count: target!.quantity }],
        keep: 0,
        flags: [],
      },
      CUBE,
      { kind: 'swap' },
    )
    let next = 50
    const ops = [
      ...swapMovesToChanges(moves, {
        kind: 'flat',
        allocateId: () => next++,
        quantityOf: () => 1,
        mergeLine: () => null,
        pinConvertsInPlace: () => true,
      }),
    ]
    expect(ops.map((op) => [op.action, cardIdOf(op)])).toEqual([
      ['move-from', 5],
      ['move-to', 50],
    ])
  })
})

describe('preselectedKeysFor', () => {
  const targets: SwapTarget[] = [
    {
      cardName: 'Lightning Bolt',
      cardIds: [1, 2],
      sharedLine: true,
      quantity: 2,
      set: 'm10',
      collectorNumber: '146',
      card: boltM10,
    },
    {
      cardName: 'Lightning Bolt',
      cardIds: [3],
      sharedLine: true,
      quantity: 1,
      set: 'lea',
      collectorNumber: '161',
      card: boltLea,
    },
  ]
  const info = (overrides: Partial<CardContextInfo>): CardContextInfo => ({
    cardName: 'Lightning Bolt',
    card: null,
    cardIds: [],
    quantity: 1,
    ...overrides,
  })

  test('a target is pre-checked when any of its ids is selected', () => {
    const keys = preselectedKeysFor(targets, [info({ cardIds: [2] })])
    expect([...keys]).toEqual([swapTargetKey(targets[0]!)])
  })

  test('a printing match alone never pre-checks a target', () => {
    const keys = preselectedKeysFor(targets, [info({ set: 'm10', collectorNumber: '146' })])
    expect(keys.size).toBe(0)
  })
})

/** A change's line id — `ChangeInput` is a union, and its section variants carry none. */
function cardIdOf(change: ChangeInput): number | undefined {
  return 'cardId' in change ? change.cardId : undefined
}

describe('buildSwapRequest', () => {
  const targets: SwapTarget[] = [
    {
      cardName: 'Lightning Bolt',
      cardIds: [1],
      sharedLine: true,
      quantity: 1,
      set: 'm10',
      collectorNumber: '146',
      card: boltM10,
    },
    {
      cardName: 'Lightning Bolt',
      cardIds: [2],
      sharedLine: true,
      quantity: 1,
      set: 'lea',
      collectorNumber: '161',
      card: boltLea,
    },
  ]
  const info = (overrides: Partial<CardContextInfo>): CardContextInfo => ({
    cardName: 'Lightning Bolt',
    card: null,
    cardIds: [],
    quantity: 1,
    ...overrides,
  })

  test("'all' opens on the Cards step with nothing pre-checked and no single-card entry", () => {
    expect(buildSwapRequest(targets, 'all')).toEqual({ targets })
  })

  test('a selection resolving to exactly one target takes the single-card entry', () => {
    const request = buildSwapRequest(targets, [info({ cardIds: [2] })])
    expect([...request.preselected!]).toEqual([swapTargetKey(targets[1]!)])
    expect(request.singleCard).toBe(true)
  })

  test('a lone name-only tile is a target too and takes the single-card entry', () => {
    const nameOnly: SwapTarget = {
      cardName: 'Counterspell',
      cardIds: [9],
      sharedLine: true,
      quantity: 1,
      card: null,
    }
    const request = buildSwapRequest(
      [...targets, nameOnly],
      [info({ cardName: 'Counterspell', cardIds: [9] })],
    )
    expect([...request.preselected!]).toEqual([swapTargetKey(nameOnly)])
    expect(request.singleCard).toBe(true)
  })

  test('a selection covering several targets pre-checks them without the single-card entry', () => {
    const request = buildSwapRequest(targets, [info({ cardIds: [1, 2] })])
    expect(request.preselected?.size).toBe(2)
    expect(request.singleCard).toBeUndefined()
  })
})

describe('swapMovesToChanges', () => {
  const inMove = (overrides: Partial<SwapMove> = {}): SwapMove => ({
    direction: 'in',
    cardName: 'Lightning Bolt',
    count: 2,
    set: 'lea',
    collectorNumber: '161',
    finish: 'nonfoil',
    from: BINDER,
    to: DECK,
    sourceCardIds: [100, 101],
    section: 'Main',
    card: boltLea,
    ...overrides,
  })
  const outMove = (overrides: Partial<SwapMove> = {}): SwapMove => ({
    direction: 'out',
    cardName: 'Lightning Bolt',
    count: 2,
    set: 'm10',
    collectorNumber: '146',
    condition: 'NM',
    from: DECK,
    to: BINDER,
    sourceCardIds: [7, 7],
    card: boltM10,
    ...overrides,
  })

  /** The ops a move set produces, drained from the generator the controller pulls one at a time. */
  function opsOf(moves: readonly SwapMove[], ctx: SwapApplyContext): ChangeInput[] {
    return [...swapMovesToChanges(moves, ctx)]
  }

  /** An apply context with a counting allocator and fixed line quantities. */
  function context(
    kind: SwapApplyContext['kind'],
    quantities: Record<number, number>,
    mergeLine: SwapApplyContext['mergeLine'] = () => null,
    pinConvertsInPlace: SwapApplyContext['pinConvertsInPlace'] = () => true,
  ): SwapApplyContext {
    let next = 50
    return {
      kind,
      allocateId: () => next++,
      quantityOf: (id) => quantities[id] ?? 0,
      mergeLine,
      pinConvertsInPlace,
    }
  }

  test('deck: out moves come first, one move-from per copy, each carrying the line id', () => {
    const ops = opsOf([inMove(), outMove()], context('deck', {}))
    expect(ops.map((op) => op.action)).toEqual(['move-from', 'move-from', 'move-to', 'move-to'])
    const outs = ops.slice(0, 2)
    expect(outs[0]).toEqual({
      action: 'move-from',
      cardName: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      condition: 'NM',
      to: { type: 'collection', name: 'Binder' },
      cardId: 7,
    })
    expect(cardIdOf(outs[1]!)).toBe(7)
  })

  test('each copy carries its own payload: a displaced proxy leaves as a proxy, a real copy arrives real', () => {
    // Without the payload the move would read as "the source states no proxy",
    // landing a displaced [proxy] line as a real card.
    const ops = opsOf(
      [
        inMove({ payloads: [{ labels: ['no-proxy'] }, { tags: ['Ramp'], note: 'mint' }] }),
        outMove({ payloads: [{ labels: ['proxy'] }, { labels: ['proxy'] }] }),
      ],
      context('deck', {}),
    )
    expect(ops).toMatchObject([
      { action: 'move-from', labels: ['proxy'] },
      { action: 'move-from', labels: ['proxy'] },
      { action: 'move-to', labels: ['no-proxy'] },
      { action: 'move-to', tags: ['Ramp'], note: 'mint' },
    ])
    // A copy without a payload grows no `labels` key at all.
    const plain = opsOf([outMove()], context('deck', {}))
    expect(plain[0]).not.toHaveProperty('labels')
  })

  test('deck: a line drained by two destinations yields one move-from per destination, in order', () => {
    const ops = opsOf(
      [
        outMove({ count: 1, sourceCardIds: [7] }),
        outMove({ count: 1, sourceCardIds: [7], to: CUBE }),
      ],
      context('deck', {}),
    )
    expect(ops.map(cardIdOf)).toEqual([7, 7])
    expect(ops[1]).toMatchObject({ to: { type: 'deck', name: 'Cube' } })
  })

  /**
   * Drive the generator the way the controller does — each op applied to the
   * deck with the real reducer before the next is pulled, the merge and pin
   * probes reading that live deck — and return the ops and the final deck.
   */
  function runLive(
    start: DeckData,
    moves: readonly SwapMove[],
    listLabels: readonly CardLabel[] | undefined = undefined,
  ): { ops: ChangeInput[]; deck: DeckData } {
    let current = start
    let next = 50
    const ops: ChangeInput[] = []
    for (const op of swapMovesToChanges(moves, {
      kind: 'deck',
      allocateId: () => next++,
      quantityOf: (id) =>
        current.sections.flatMap((s) => s.cards).find((c) => c.cardId === id)?.quantity ?? 0,
      mergeLine: (move, i) =>
        deckSwapMergeLine(current, move, { listLabels, art: NO_LANDING_ART }, i),
      pinConvertsInPlace: (move, i, lineId) =>
        deckSwapPinConvertsInPlace(current, move, { listLabels }, i, lineId),
    })) {
      ops.push(op)
      current = applyChangeToDeck(current, op, { listLabels })
    }
    return { ops, deck: current }
  }

  const emptyDeck = (): DeckData => ({
    name: 'Edited Deck',
    sections: [
      { name: 'Main', cards: [] },
      { name: 'Sideboard', cards: [] },
    ],
  })

  test('deck: copies of one in move land on one fresh line, each carrying its source id', () => {
    const { ops, deck } = runLive(emptyDeck(), [inMove()])
    const expected: ChangeInput = {
      action: 'move-to',
      cardName: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      finish: 'nonfoil',
      from: { type: 'collection', name: 'Binder' },
      cardId: 50,
      section: 'Main',
      sourceCardId: 100,
    }
    expect(ops[0]).toEqual(expected)
    expect(ops[1]).toEqual({ ...expected, sourceCardId: 101 })
    expect(deck.sections[0]!.cards).toMatchObject([{ cardId: 50, quantity: 2 }])
  })

  test('deck: in moves the reducer would merge share one line, whatever their source; a different finish gets its own', () => {
    const { ops } = runLive(emptyDeck(), [
      inMove({ count: 1, sourceCardIds: [100] }),
      inMove({ count: 1, sourceCardIds: [300], from: CUBE }),
      inMove({ count: 1, sourceCardIds: [101], finish: undefined }),
      inMove({ count: 1, sourceCardIds: [102], finish: 'foil' }),
    ])
    // `mergesOntoCard` folds a bare finish to nonfoil and ignores the source list.
    expect(ops.map((op) => cardIdOf(op))).toEqual([50, 50, 50, 51])
  })

  test('deck: copies headed for different sections never share a line id', () => {
    // A Main and a Sideboard Bolt both swapped to the same printing: a move-to
    // merges only within its section, so each must keep its own line.
    const { ops, deck } = runLive(emptyDeck(), [
      inMove({ count: 1, sourceCardIds: [100], section: 'Main' }),
      inMove({ count: 1, sourceCardIds: [101], section: 'Sideboard' }),
    ])
    expect(ops.map((op) => cardIdOf(op))).toEqual([50, 51])
    expect(deck.sections.map((s) => s.cards.map((c) => [c.cardId, c.quantity]))).toEqual([
      [[50, 1]],
      [[51, 1]],
    ])
  })

  test('deck: copies with different landed labels never share a line id', () => {
    // A proxy and a real copy of the same printing, into a plain deck.
    const { deck } = runLive(emptyDeck(), [
      inMove({ count: 1, sourceCardIds: [100], payloads: [{ labels: ['proxy'] }] }),
      inMove({ count: 1, sourceCardIds: [101] }),
    ])
    expect(deck.sections[0]!.cards.map((c) => [c.cardId, c.labels])).toEqual([
      [50, ['proxy']],
      [51, undefined],
    ])
  })

  test('deck: a copy the deck already holds a line for lands on that line; nothing is allocated', () => {
    let allocated = 0
    const ctx: SwapApplyContext = {
      ...context('deck', {}),
      allocateId: () => {
        allocated += 1
        return 50
      },
      mergeLine: (move) => (move.set === 'lea' ? { cardId: 7 } : null),
    }
    const ops = opsOf([inMove()], ctx)
    expect(ops.map((op) => cardIdOf(op))).toEqual([7, 7])
    expect(allocated).toBe(0)
  })

  test('deck: a copy merging onto a line with no id yet carries none and draws nothing', () => {
    let allocated = 0
    const ctx: SwapApplyContext = {
      ...context('deck', {}),
      allocateId: () => {
        allocated += 1
        return 50
      },
      mergeLine: () => ({ cardId: undefined }),
    }
    const ops = opsOf([inMove()], ctx)
    expect(ops.map((op) => cardIdOf(op))).toEqual([undefined, undefined])
    expect(allocated).toBe(0)
  })

  test('deck: the merge probe is asked as each in op is produced, after the ops before it applied', () => {
    // The probe "sees" the first arriving copy's line once that op is pulled:
    // the second copy must land on the same id it reports, never a fresh one.
    const seen: number[] = []
    const ctx = context('deck', {}, () => (seen.length > 0 ? { cardId: seen[0] } : null))
    const ops: number[] = []
    for (const op of swapMovesToChanges([inMove()], ctx)) {
      const id = cardIdOf(op)!
      ops.push(id)
      seen.push(id)
    }
    expect(ops).toEqual([50, 50])
  })

  test("deckSwapMergeLine probes the add reducer's merge rule over live deck data", () => {
    const live = deck([
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 9 },
          { quantity: 1, name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 4 },
        ],
      },
    ])
    expect(
      deckSwapMergeLine(live, inMove(), { listLabels: undefined, art: NO_LANDING_ART })?.cardId,
    ).toBe(9)
    expect(
      deckSwapMergeLine(live, inMove({ finish: 'foil' }), {
        listLabels: undefined,
        art: NO_LANDING_ART,
      }),
    ).toBeNull()
    expect(
      deckSwapMergeLine(live, inMove({ set: 'sta', collectorNumber: '42' }), {
        listLabels: undefined,
        art: NO_LANDING_ART,
      }),
    ).toBeNull()
  })

  test('flat: every arriving copy gets its own fresh id; every leaving copy carries its own', () => {
    const ops = opsOf([inMove(), outMove({ sourceCardIds: [7, 8] })], context('flat', {}))
    expect(ops.map((op) => [op.action, cardIdOf(op)])).toEqual([
      ['move-from', 7],
      ['move-from', 8],
      ['move-to', 50],
      ['move-to', 51],
    ])
  })

  test('legacy lines without ids: the out copy carries no cardId, the in copy no sourceCardId', () => {
    const ops = opsOf(
      [
        inMove({ count: 1, sourceCardIds: [undefined] }),
        outMove({ count: 1, sourceCardIds: [undefined] }),
      ],
      context('flat', {}),
    )
    expect(ops[0]).not.toHaveProperty('cardId')
    expect(ops[1]).not.toHaveProperty('sourceCardId')
  })

  test('deck: a name-only line filled whole by one printing converts in place — cardId is the line', () => {
    const ops = opsOf(
      [inMove({ pinsCardIds: [4, 4], sourceCardIds: [100, 101] })],
      context('deck', { 4: 2 }),
    )
    expect(ops.map(cardIdOf)).toEqual([4, 4])
    expect(ops[0]).toMatchObject({
      action: 'move-to',
      replacesCardId: 4,
      sourceCardId: 100,
      section: 'Main',
    })
  })

  test('deck: a partial fill of a name-only line splits — the copy lands on a fresh id, the line keeps its id', () => {
    const ops = opsOf(
      [inMove({ count: 1, pinsCardIds: [4], sourceCardIds: [100] })],
      context('deck', { 4: 3 }),
    )
    expect(ops.map(cardIdOf)).toEqual([50])
    expect(ops[0]).toMatchObject({ replacesCardId: 4 })
  })

  test('deck: a name-only line filled from two printings splits both ways, each copy on a fresh id', () => {
    const ops = opsOf(
      [
        inMove({ count: 1, pinsCardIds: [4], sourceCardIds: [100] }),
        inMove({
          count: 1,
          set: 'm10',
          collectorNumber: '146',
          card: boltM10,
          pinsCardIds: [4],
          sourceCardIds: [200],
        }),
      ],
      context('deck', { 4: 2 }),
    )
    expect(ops.map(cardIdOf)).toEqual([50, 51])
    expect(ops.map((op) => 'replacesCardId' in op && op.replacesCardId)).toEqual([4, 4])
  })

  test('deck: once one copy of a name-only line splits, the copies after it split too', () => {
    const asked: number[] = []
    const ops = opsOf(
      [inMove({ pinsCardIds: [4, 4], sourceCardIds: [100, 101] })],
      // The first copy cannot convert in place (its labels differ); the second could.
      context(
        'deck',
        { 4: 2 },
        () => null,
        (_move, copyIndex) => {
          asked.push(copyIndex)
          return copyIndex === 1
        },
      ),
    )
    expect(ops.map((op) => [cardIdOf(op), 'replacesCardId' in op && op.replacesCardId])).toEqual([
      [50, 4],
      [51, 4],
    ])
    // Once the first copy split, the line can no longer be filled whole: the
    // probe is not asked about the second copy.
    expect(asked).toEqual([0])
  })

  test('deck: a split copy merges onto a standing line of its printing rather than allocating', () => {
    const ops = opsOf(
      [inMove({ count: 1, pinsCardIds: [4], sourceCardIds: [100] })],
      context('deck', { 4: 3 }, () => ({ cardId: 9 })),
    )
    expect(cardIdOf(ops[0]!)).toBe(9)
  })

  test('flat: every name-only copy converts in place under its own id', () => {
    const ops = opsOf(
      [inMove({ pinsCardIds: [6, 7], sourceCardIds: [100, 101] })],
      context('flat', { 6: 1, 7: 1 }),
    )
    expect(ops.map(cardIdOf)).toEqual([6, 7])
    expect(ops.map((op) => 'replacesCardId' in op && op.replacesCardId)).toEqual([6, 7])
  })

  test('a chosen replacement rides on every copy of the move, spelled for the event vocabulary', () => {
    const ops = opsOf(
      [
        inMove({
          pinsCardIds: [4, 4],
          replacement: {
            card: boltM10,
            set: 'M10',
            collectorNumber: '146',
            finish: 'foil',
            language: 'en',
          },
        }),
      ],
      context('deck', { 4: 2 }),
    )
    for (const op of ops) {
      expect(op).toMatchObject({
        replacement: { set: 'm10', collectorNumber: '146', finish: 'foil' },
      })
      expect('replacement' in op && op.replacement).not.toHaveProperty('language')
    }
  })

  // The replacement goes back in place of the pinned line; a copy that pins
  // none has no line to replace, and the decoder refuses one that claims to.
  test('only a copy that pins a line carries the replacement', () => {
    const ops = opsOf(
      [
        inMove({
          pinsCardIds: [4, undefined],
          replacement: { card: boltM10, set: 'M10', collectorNumber: '146', finish: 'nonfoil' },
        }),
      ],
      context('flat', { 4: 1 }),
    )
    expect(ops[0]).toMatchObject({
      replacesCardId: 4,
      replacement: { set: 'm10', collectorNumber: '146' },
    })
    expect(ops[1]).not.toHaveProperty('replacesCardId')
    expect(ops[1]).not.toHaveProperty('replacement')
  })

  test('a name-only line without an id cannot be pinned: the copy arrives as a plain move-to', () => {
    const ops = opsOf(
      [inMove({ count: 1, pinsCardIds: [undefined], sourceCardIds: [100] })],
      context('deck', {}),
    )
    expect(ops[0]).not.toHaveProperty('replacesCardId')
    expect(cardIdOf(ops[0]!)).toBe(50)
  })

  test('optional printing details are present only when set (no undefined keys)', () => {
    const ops = opsOf(
      [inMove({ finish: undefined, section: undefined, language: 'ja', condition: 'LP' })],
      context('deck', {}),
    )
    expect(Object.keys(ops[0]!).sort()).toEqual([
      'action',
      'cardId',
      'cardName',
      'collectorNumber',
      'condition',
      'from',
      'language',
      'set',
      'sourceCardId',
    ])
  })
})
