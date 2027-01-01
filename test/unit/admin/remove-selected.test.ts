import { describe, expect, test } from 'bun:test'
import {
  selectionLists,
  selectionToMoveItems,
  selectionToRemoveItems,
} from '../../../src/admin/site/remove-selected'
import type { SelectedMoveItem } from '../../../src/admin/api/move'
import type { NamedListRef } from '../../../src/list-view/combined-list'
import { PRINTING_PROMPT } from '../../../src/list-view/printing-prompt'
import { makeScryfallCard, makeSelectedCard } from '../../test-utils'
import { fakePromptHost } from '../../helpers/fake-prompt-host'

describe('selectionToRemoveItems', () => {
  test('expands a multi-copy deck tile by copyIndex sharing one cardId', () => {
    const solRing = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      quantity: 3,
      groupSize: 3,
      cardIds: [5],
    })
    expect(selectionToRemoveItems([solRing])).toEqual({
      removes: [
        { listType: 'deck', listSlug: 'my-deck', name: 'Sol Ring', cardId: 5, copyIndex: 0 },
        { listType: 'deck', listSlug: 'my-deck', name: 'Sol Ring', cardId: 5, copyIndex: 1 },
        { listType: 'deck', listSlug: 'my-deck', name: 'Sol Ring', cardId: 5, copyIndex: 2 },
      ],
      sent: [solRing],
      unaddressed: 0,
    })
  })

  test('emits one item per cardId for flat lists at copyIndex 0', () => {
    const island = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      cardIds: [8, 9],
    })
    expect(selectionToRemoveItems([island])).toEqual({
      removes: [
        { listType: 'collection', listSlug: 'my-cards', name: 'Island', cardId: 8, copyIndex: 0 },
        { listType: 'collection', listSlug: 'my-cards', name: 'Island', cardId: 9, copyIndex: 0 },
      ],
      sent: [island],
      unaddressed: 0,
    })
  })

  test('a line its file had not numbered is sent with the version its number belongs to, and no other', () => {
    const deckTile = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      unnumbered: { contentHash: 'h1', cardIds: [5] },
      quantity: 2,
      groupSize: 2,
      cardIds: [5],
    })
    const flatTile = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      unnumbered: { contentHash: 'h2', cardIds: [9] },
      cardIds: [8, 9],
    })
    expect(
      selectionToRemoveItems([deckTile, flatTile]).removes.map((item) => item.contentHash),
    ).toEqual(['h1', 'h1', undefined, 'h2'])
  })

  test('a card without a sourceSlug or without ids produces no item and is not sent', () => {
    const island = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      cardIds: [8],
    })
    const unaddressed = makeSelectedCard({ name: 'Forest', sourceKind: 'wanted', cardIds: [3] })
    const idless = makeSelectedCard({
      name: 'Swamp',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      cardIds: [],
    })
    const plan = selectionToRemoveItems([unaddressed, island, idless])
    expect(plan.removes.map((item) => item.name)).toEqual(['Island'])
    expect(plan.sent).toEqual([island])
    // The id-less copy is counted; the card with no source slug is not.
    expect(plan.unaddressed).toBe(1)
  })

  test('copies with no id are counted and not sent', () => {
    const grouped = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      quantity: 3,
      groupSize: 3,
      cardIds: [8, 9],
    })
    const flat = selectionToRemoveItems([grouped])
    expect(flat.removes.map((item) => item.cardId)).toEqual([8, 9])
    expect(flat.sent).toEqual([grouped])
    expect(flat.unaddressed).toBe(1)

    const idlessDeck = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      quantity: 2,
      groupSize: 2,
      cardIds: [],
    })
    expect(selectionToRemoveItems([idlessDeck])).toEqual({
      removes: [],
      sent: [],
      unaddressed: 2,
    })
  })

  test('a deck tile with part of its line selected gives one item per selected copy', () => {
    const twoOfFour = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      quantity: 2,
      groupSize: 4,
      cardIds: [5],
    })
    expect(selectionToRemoveItems([twoOfFour]).removes).toEqual([
      { listType: 'deck', listSlug: 'my-deck', name: 'Sol Ring', cardId: 5, copyIndex: 0 },
      { listType: 'deck', listSlug: 'my-deck', name: 'Sol Ring', cardId: 5, copyIndex: 1 },
    ])
  })

  test('a deck tile that held its whole line gives the copies it held when ticked', () => {
    // The endpoint sees no live line: a copy added since is not addressed.
    const fullAtTwo = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      quantity: 2,
      groupSize: 2,
      cardIds: [5],
    })
    expect(selectionToRemoveItems([fullAtTwo]).removes.map((item) => item.copyIndex)).toEqual([
      0, 1,
    ])
  })

  test('a flat tile whose ids were trimmed to its selected copies leaves none unaddressed', () => {
    const trimmed = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'my-cards',
      quantity: 2,
      groupSize: 4,
      cardIds: [8, 9],
    })
    const plan = selectionToRemoveItems([trimmed])
    expect(plan.removes.map((item) => item.cardId)).toEqual([8, 9])
    expect(plan.unaddressed).toBe(0)
  })

  test('nothing addressable gives an empty plan', () => {
    expect(
      selectionToRemoveItems([
        makeSelectedCard({ name: 'Forest', sourceKind: 'wanted', cardIds: [3] }),
      ]),
    ).toEqual({ removes: [], sent: [], unaddressed: 0 })
  })
})

describe('selectionToMoveItems', () => {
  const BINDER: NamedListRef = { type: 'collection', slug: 'binder', name: 'Binder' }
  const PRINTED = makeSelectedCard({
    name: 'Sol Ring',
    sourceKind: 'deck',
    sourceSlug: 'my-deck',
    quantity: 2,
    groupSize: 2,
    cardIds: [5],
    set: 'c19',
    collectorNumber: '221',
  })
  const NAME_ONLY = makeSelectedCard({
    name: 'Lightning Bolt',
    sourceKind: 'deck',
    sourceSlug: 'my-deck',
    quantity: 2,
    groupSize: 2,
    cardIds: [6],
    condition: 'LP',
  })

  test('a card whose printing prompt is dismissed is neither moved nor sent, and is counted', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const plan = selectionToMoveItems(prompts, [NAME_ONLY, PRINTED], BINDER)
    prompts.pending(PRINTING_PROMPT)!.onSkip()
    const { moves, sent, declined } = await plan
    expect(declined).toBe(1)
    expect(sent).toEqual([PRINTED])
    const base: Omit<SelectedMoveItem, 'copyIndex'> = {
      listType: 'deck',
      listSlug: 'my-deck',
      name: 'Sol Ring',
      cardId: 5,
      toListType: 'collection',
      toSlug: 'binder',
    }
    expect(moves).toEqual([
      { ...base, copyIndex: 0 },
      { ...base, copyIndex: 1 },
    ])
  })

  test('a picked printing rides on every copy with no condition: the line keeps its own', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const plan = selectionToMoveItems(prompts, [NAME_ONLY], BINDER)
    const bolt = makeScryfallCard({ name: 'Lightning Bolt', set: 'LEA', collector_number: '161' })
    prompts.pending(PRINTING_PROMPT)!.onSelect(bolt, 'foil')
    const { moves, sent, declined } = await plan
    expect(declined).toBe(0)
    expect(sent).toEqual([NAME_ONLY])
    const item: Omit<SelectedMoveItem, 'copyIndex'> = {
      listType: 'deck',
      listSlug: 'my-deck',
      name: 'Lightning Bolt',
      cardId: 6,
      toListType: 'collection',
      toSlug: 'binder',
      set: 'lea',
      collectorNumber: '161',
      finish: 'foil',
      language: undefined,
    }
    expect(moves).toEqual([
      { ...item, copyIndex: 0 },
      { ...item, copyIndex: 1 },
    ])
  })

  test('a picked printing in another language carries that language', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const plan = selectionToMoveItems(prompts, [NAME_ONLY], BINDER)
    const boltJa = makeScryfallCard({
      name: 'Lightning Bolt',
      set: 'sta',
      collector_number: '42',
      lang: 'ja',
    })
    prompts.pending(PRINTING_PROMPT)!.onSelect(boltJa, 'nonfoil')
    const { moves } = await plan
    expect(moves.map((move) => move.language)).toEqual(['ja', 'ja'])
  })

  test('a card that produces no item is not sent', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    // Name-only: it would be prompted for a printing if it were addressed.
    const idless = makeSelectedCard({
      name: 'Swamp',
      sourceKind: 'wanted',
      sourceSlug: 'wishes',
      cardIds: [],
    })
    expect(await selectionToMoveItems(prompts, [idless], BINDER)).toEqual({
      moves: [],
      sent: [],
      declined: 0,
      unaddressed: 1,
    })
    expect(prompts.calls).toEqual([])
  })

  test('a dismissed prompt counts the card as declined only', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const grouped = makeSelectedCard({
      name: 'Island',
      sourceKind: 'wanted',
      sourceSlug: 'wishes',
      quantity: 3,
      groupSize: 3,
      cardIds: [8, 9],
    })
    const plan = selectionToMoveItems(prompts, [grouped], BINDER)
    prompts.pending(PRINTING_PROMPT)!.onSkip()
    expect(await plan).toEqual({ moves: [], sent: [], declined: 1, unaddressed: 0 })
  })

  test('copies with no id are counted and not sent', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const grouped = makeSelectedCard({
      name: 'Island',
      sourceKind: 'wanted',
      sourceSlug: 'wishes',
      quantity: 3,
      groupSize: 3,
      cardIds: [8, 9],
      set: 'lea',
      collectorNumber: '290',
    })
    const flat = await selectionToMoveItems(prompts, [grouped], BINDER)
    expect(flat.moves.map((item) => item.cardId)).toEqual([8, 9])
    expect(flat.sent).toEqual([grouped])
    expect(flat.unaddressed).toBe(1)

    // Name-only: it would be prompted for a printing if it were addressed.
    const idlessDeck = makeSelectedCard({
      name: 'Sol Ring',
      sourceKind: 'deck',
      sourceSlug: 'my-deck',
      quantity: 2,
      groupSize: 2,
      cardIds: [],
    })
    expect(await selectionToMoveItems(prompts, [idlessDeck], BINDER)).toEqual({
      moves: [],
      sent: [],
      declined: 0,
      unaddressed: 2,
    })
    expect(prompts.calls).toEqual([])
  })

  test('cards already on the destination or without a source slug are not sent', async () => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const onBinder = makeSelectedCard({
      name: 'Island',
      sourceKind: 'collection',
      sourceSlug: 'binder',
      cardIds: [1],
    })
    const unaddressed = makeSelectedCard({ name: 'Forest', sourceKind: 'wanted', cardIds: [2] })
    expect(await selectionToMoveItems(prompts, [onBinder, unaddressed], BINDER)).toEqual({
      moves: [],
      sent: [],
      declined: 0,
      unaddressed: 0,
    })
    expect(prompts.calls).toEqual([])
  })
})

describe('selectionLists', () => {
  test('the distinct lists of the cards that name one, then the destination', () => {
    const cards = [
      makeSelectedCard({ name: 'A', sourceKind: 'deck', sourceSlug: 'd' }),
      makeSelectedCard({ name: 'B', sourceKind: 'deck', sourceSlug: 'd' }),
      makeSelectedCard({ name: 'C', sourceKind: 'collection', sourceSlug: 'binder' }),
      makeSelectedCard({ name: 'D', sourceKind: 'wanted' }),
    ]
    expect(selectionLists(cards)).toEqual(['deck:d', 'collection:binder'])
    expect(selectionLists(cards, { type: 'wanted', slug: 'w', name: 'W' })).toEqual([
      'deck:d',
      'collection:binder',
      'wanted:w',
    ])
  })
})
