import { describe, expect, test } from 'bun:test'
import {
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
    })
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
  })

  test('nothing addressable gives an empty plan', () => {
    expect(
      selectionToRemoveItems([
        makeSelectedCard({ name: 'Forest', sourceKind: 'wanted', cardIds: [3] }),
      ]),
    ).toEqual({ removes: [], sent: [] })
  })
})

describe('selectionToMoveItems', () => {
  const BINDER: NamedListRef = { type: 'collection', slug: 'binder', name: 'Binder' }
  const PRINTED = makeSelectedCard({
    name: 'Sol Ring',
    sourceKind: 'deck',
    sourceSlug: 'my-deck',
    groupSize: 2,
    cardIds: [5],
    set: 'c19',
    collectorNumber: '221',
  })
  const NAME_ONLY = makeSelectedCard({
    name: 'Lightning Bolt',
    sourceKind: 'deck',
    sourceSlug: 'my-deck',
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

  test('a picked printing rides on every copy with the card’s condition, the set lowercased', async () => {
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
      condition: 'LP',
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
    const idless = makeSelectedCard({
      name: 'Swamp',
      sourceKind: 'wanted',
      sourceSlug: 'wishes',
      cardIds: [],
      set: 'lea',
      collectorNumber: '280',
    })
    expect(await selectionToMoveItems(prompts, [idless], BINDER)).toEqual({
      moves: [],
      sent: [],
      declined: 0,
    })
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
    })
    expect(prompts.calls).toEqual([])
  })
})
