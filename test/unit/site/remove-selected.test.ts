import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { ListRef, MoveFromChange } from '../../../src/changes/change-event'
import { PRINTING_PROMPT } from '../../../src/list-view/printing-prompt'
import type { BulkEditBundle } from '../../../src/list-view/selection-edit-actions'
import {
  selectionMoveCarry,
  withoutOneCopy,
  type SelectedCard,
} from '../../../src/list-view/useCardSelection'
import { moveAllSelectedPublic, removeAllSelectedPublic } from '../../../src/site/remove-selected'
import type { ActiveEditSession } from '../../../src/site/site-session'
import { clearEditSessions, sessionMemoryFor } from '../../../src/site/editor/edit-session-memory'
import { makeScryfallCard, makeSelectedCard } from '../../test-utils'
import { fakePromptHost, settlePrompts, type FakePromptHost } from '../../helpers/fake-prompt-host'

const BINDER: ListRef = { type: 'collection', name: 'Binder' }

/** No list is open in the editor. */
const noEditor = (): ActiveEditSession | null => null

/** A name-only `[de]` copy on the wanted list "Wants", bound for a collection. */
const germanWant = (name: string, cardId: number): SelectedCard =>
  makeSelectedCard({
    name,
    key: `wanted:${cardId}`,
    sourceKind: 'wanted',
    sourceSlug: 'wants',
    sourceName: 'Wants',
    cardIds: [cardId],
    language: 'de',
    condition: 'LP',
    finish: 'foil',
  })

/** A pinned copy on a list the selection has no slug for: it never takes a prompt. */
const unsaved = (): SelectedCard =>
  makeSelectedCard({
    name: 'Ponder',
    sourceKind: 'wanted',
    sourceName: 'Unsaved',
    cardIds: [1],
    set: 'lrw',
    collectorNumber: '79',
  })

/** The `move-from` events recorded for `kind`/`slug`. */
const recordedMoves = (kind: SelectedCard['sourceKind'], slug: string): MoveFromChange[] =>
  (sessionMemoryFor(kind, () => '').resume(slug)?.changes ?? []).filter(
    (c): c is MoveFromChange => c.action === 'move-from',
  )

/** The printing, line and destination a recorded move names. */
type MoveFields = Pick<
  MoveFromChange,
  'set' | 'collectorNumber' | 'finish' | 'condition' | 'language' | 'cardId' | 'to'
>
const moveFields = (m: MoveFromChange): MoveFields => ({
  set: m.set,
  collectorNumber: m.collectorNumber,
  finish: m.finish,
  condition: m.condition,
  language: m.language,
  cardId: m.cardId,
  to: m.to,
})

let prompts: FakePromptHost
beforeEach(() => {
  prompts = fakePromptHost([PRINTING_PROMPT])
})
afterEach(() => clearEditSessions())

describe('moveAllSelectedPublic', () => {
  test('a pick keeps the line’s condition and language, takes its own finish, and moves to the destination', async () => {
    const moving = moveAllSelectedPublic(prompts, noEditor, [germanWant('Counterspell', 3)], BINDER)
    await settlePrompts()
    const english = makeScryfallCard({ name: 'Counterspell', set: 'ice', collector_number: '64' })
    prompts.pending(PRINTING_PROMPT)!.onSelect(english, 'nonfoil')
    await moving
    expect(recordedMoves('wanted', 'wants').map(moveFields)).toEqual([
      {
        set: 'ice',
        collectorNumber: '64',
        finish: 'nonfoil',
        condition: 'LP',
        language: 'de',
        cardId: 3,
        to: BINDER,
      },
    ])
  })

  test('a picked printing that exists only in one language records that language', async () => {
    const moving = moveAllSelectedPublic(prompts, noEditor, [germanWant('Counterspell', 3)], BINDER)
    await settlePrompts()
    const japanese = makeScryfallCard({
      name: 'Counterspell',
      set: 'sta',
      collector_number: '13',
      lang: 'ja',
    })
    prompts.pending(PRINTING_PROMPT)!.onSelect(japanese, 'nonfoil')
    await moving
    expect(recordedMoves('wanted', 'wants').map((m) => m.language)).toEqual(['ja'])
  })

  test('a pinned line takes no prompt and records its own printing', async () => {
    const pinned = makeSelectedCard({
      name: 'Opt',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [4],
      set: 'xln',
      collectorNumber: '65',
      finish: 'foil',
      condition: 'MP',
      language: 'ja',
    })
    expect(await moveAllSelectedPublic(prompts, noEditor, [pinned], BINDER)).toEqual([pinned])
    expect(prompts.calls).toEqual([])
    expect(recordedMoves('deck', 'blue').map(moveFields)).toEqual([
      {
        set: 'xln',
        collectorNumber: '65',
        finish: 'foil',
        condition: 'MP',
        language: 'ja',
        cardId: 4,
        to: BINDER,
      },
    ])
  })

  test('a deck line moves every copy, each event on the line’s id', async () => {
    const triple = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [7],
      quantity: 3,
      groupSize: 3,
      set: 'lea',
      collectorNumber: '288',
    })
    await moveAllSelectedPublic(prompts, noEditor, [triple], BINDER)
    expect(recordedMoves('deck', 'blue').map((m) => m.cardId)).toEqual([7, 7, 7])
  })

  test('a deck line moves the copies the selection holds', async () => {
    const twoOfFour = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [7],
      quantity: 2,
      groupSize: 4,
      set: 'lea',
      collectorNumber: '288',
    })
    await moveAllSelectedPublic(prompts, noEditor, [twoOfFour], BINDER)
    expect(recordedMoves('deck', 'blue').map((m) => m.cardId)).toEqual([7, 7])
  })

  test('a row that held its whole deck line moves the copies it held when ticked', async () => {
    // Off the editor there is no live line: a copy added since is not seen.
    const fullAtTwo = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [7],
      quantity: 2,
      groupSize: 2,
      set: 'lea',
      collectorNumber: '288',
    })
    await moveAllSelectedPublic(prompts, noEditor, [fullAtTwo], BINDER)
    expect(recordedMoves('deck', 'blue').map((m) => m.cardId)).toEqual([7, 7])
  })

  test('a deck line with no id records no move and takes no prompt', async () => {
    const idless = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [],
      quantity: 2,
      groupSize: 2,
    })
    expect(await moveAllSelectedPublic(prompts, noEditor, [idless], BINDER)).toEqual([])
    expect(prompts.calls).toEqual([])
    expect(sessionMemoryFor('deck', () => '').resume('blue')).toBeUndefined()
  })

  test('each copy of a flat tile carries its own line’s note', async () => {
    const pair = makeSelectedCard({
      name: 'Brainstorm',
      sourceKind: 'collection',
      sourceSlug: 'trade',
      sourceName: 'Trade',
      cardIds: [1, 2],
      set: 'ice',
      collectorNumber: '61',
      moveCarry: selectionMoveCarry([
        { cardId: 1, note: 'signed' },
        { cardId: 2, note: 'altered' },
      ]),
    })
    await moveAllSelectedPublic(prompts, noEditor, [pair], BINDER)
    expect(recordedMoves('collection', 'trade').map((m) => [m.cardId, m.note])).toEqual([
      [1, 'signed'],
      [2, 'altered'],
    ])
  })

  test('resolves with only the cards whose move was recorded', async () => {
    const skipped = germanWant('Counterspell', 3)
    const moved = germanWant('Brainstorm', 4)
    const noIds = makeSelectedCard({
      name: 'Preordain',
      sourceKind: 'wanted',
      sourceSlug: 'wants',
      sourceName: 'Wants',
      cardIds: [],
      set: 'm11',
      collectorNumber: '70',
    })
    const onDest = makeSelectedCard({
      name: 'Opt',
      sourceKind: 'collection',
      sourceSlug: 'binder',
      sourceName: 'Binder',
      cardIds: [9],
      set: 'xln',
      collectorNumber: '65',
    })
    const moving = moveAllSelectedPublic(
      prompts,
      noEditor,
      [skipped, moved, noIds, unsaved(), onDest],
      BINDER,
    )
    await settlePrompts()
    prompts.pending(PRINTING_PROMPT)!.onSkip()
    await settlePrompts()
    prompts
      .pending(PRINTING_PROMPT)!
      .onSelect(
        makeScryfallCard({ name: 'Brainstorm', set: 'ice', collector_number: '61' }),
        'nonfoil',
      )
    expect(await moving).toEqual([moved])
    expect(recordedMoves('wanted', 'wants').map((m) => m.cardName)).toEqual(['Brainstorm'])
  })

  test('the open editor answers for its own list; the other lists are recorded', async () => {
    const inEditor = makeSelectedCard({
      name: 'Opt',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [1],
    })
    const refused = makeSelectedCard({
      name: 'Ponder',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [2],
    })
    const offEditor = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'mono',
      sourceName: 'Mono',
      cardIds: [5],
      set: 'lea',
      collectorNumber: '288',
    })
    const sent: (readonly SelectedCard[])[] = []
    const editor: ActiveEditSession = {
      kind: 'deck',
      slug: 'blue',
      bulkEdit: {
        moveToList: (cards: readonly SelectedCard[]) => {
          sent.push(cards)
          return Promise.resolve([inEditor])
        },
      } as Partial<BulkEditBundle> as BulkEditBundle,
    }
    const result = await moveAllSelectedPublic(
      prompts,
      () => editor,
      [inEditor, refused, offEditor],
      BINDER,
    )
    expect(sent).toEqual([[inEditor, refused]])
    expect(result).toEqual([inEditor, offEditor])
    expect(sessionMemoryFor('deck', () => '').resume('blue')).toBeUndefined()
    expect(recordedMoves('deck', 'mono').map((m) => m.cardName)).toEqual(['Island'])
  })
})

describe('removeAllSelectedPublic', () => {
  test('returns the cards it removed; one with no source slug or no ids is not among them', () => {
    const removed = germanWant('Counterspell', 3)
    const noIds = makeSelectedCard({
      name: 'Preordain',
      sourceKind: 'wanted',
      sourceSlug: 'wants',
      sourceName: 'Wants',
      cardIds: [],
    })
    expect(removeAllSelectedPublic(null, [removed, unsaved(), noIds])).toEqual([removed])
    expect(sessionMemoryFor('wanted', () => '').resume('wants')?.changes).toEqual([
      expect.objectContaining({ action: 'remove', cardName: 'Counterspell', cardId: 3 }),
    ])
  })

  test('a deck line loses the copies the selection holds, on its id', () => {
    const twoOfFour = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'mono',
      sourceName: 'Mono',
      cardIds: [5],
      quantity: 2,
      groupSize: 4,
    })
    removeAllSelectedPublic(null, [twoOfFour])
    expect(sessionMemoryFor('deck', () => '').resume('mono')?.changes).toEqual([
      expect.objectContaining({ action: 'remove', cardName: 'Island', cardId: 5 }),
      expect.objectContaining({ action: 'remove', cardName: 'Island', cardId: 5 }),
    ])
  })

  test('a row that held its whole deck line removes the copies it held when ticked', () => {
    // Off the editor there is no live line: a copy added since is not seen.
    const fullAtTwo = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'mono',
      sourceName: 'Mono',
      cardIds: [5],
      quantity: 2,
      groupSize: 2,
    })
    removeAllSelectedPublic(null, [fullAtTwo])
    expect(sessionMemoryFor('deck', () => '').resume('mono')?.changes).toHaveLength(2)
  })

  test('a deck line with no id records no removal and is not reported removed', () => {
    const idless = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'mono',
      sourceName: 'Mono',
      cardIds: [],
      quantity: 2,
      groupSize: 2,
    })
    expect(removeAllSelectedPublic(null, [idless])).toEqual([])
    expect(sessionMemoryFor('deck', () => '').resume('mono')?.changes ?? []).toEqual([])
  })

  test('a wanted row cut down in the dialog removes only the copies it still holds', () => {
    const [kept] = withoutOneCopy(
      [
        makeSelectedCard({
          name: 'Brainstorm',
          sourceKind: 'wanted',
          sourceSlug: 'wants',
          sourceName: 'Wants',
          cardIds: [4, 6],
          quantity: 2,
          groupSize: 2,
        }),
      ],
      'Brainstorm',
    )
    removeAllSelectedPublic(null, [kept!])
    expect(sessionMemoryFor('wanted', () => '').resume('wants')?.changes).toEqual([
      expect.objectContaining({ action: 'remove', cardId: 4 }),
    ])
  })

  test('a flat tile cut down by the dialog’s × then removed loses only the copies it still holds', () => {
    const [kept] = withoutOneCopy(
      [
        makeSelectedCard({
          name: 'Brainstorm',
          sourceKind: 'collection',
          sourceSlug: 'trade',
          sourceName: 'Trade',
          cardIds: [1, 2, 3],
          quantity: 3,
          groupSize: 3,
        }),
      ],
      'Brainstorm',
    )
    removeAllSelectedPublic(null, [kept!])
    expect(sessionMemoryFor('collection', () => '').resume('trade')?.changes).toEqual([
      expect.objectContaining({ action: 'remove', cardId: 1 }),
      expect.objectContaining({ action: 'remove', cardId: 2 }),
    ])
  })

  test('the open editor answers for its own list; the other lists are recorded', () => {
    const taken = makeSelectedCard({
      name: 'Opt',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [1],
    })
    const refused = makeSelectedCard({
      name: 'Ponder',
      sourceKind: 'deck',
      sourceSlug: 'blue',
      sourceName: 'Blue',
      cardIds: [],
    })
    const offEditor = makeSelectedCard({
      name: 'Island',
      sourceKind: 'deck',
      sourceSlug: 'mono',
      sourceName: 'Mono',
      cardIds: [5],
    })
    const sent: (readonly SelectedCard[])[] = []
    const editor: ActiveEditSession = {
      kind: 'deck',
      slug: 'blue',
      bulkEdit: {
        removeAll: (cards: readonly SelectedCard[]) => {
          sent.push(cards)
          return [taken]
        },
      } as Partial<BulkEditBundle> as BulkEditBundle,
    }
    expect(removeAllSelectedPublic(editor, [taken, refused, offEditor])).toEqual([taken, offEditor])
    expect(sent).toEqual([[taken, refused]])
    expect(sessionMemoryFor('deck', () => '').resume('blue')).toBeUndefined()
    expect(sessionMemoryFor('deck', () => '').resume('mono')?.changes).toEqual([
      expect.objectContaining({ action: 'remove', cardName: 'Island', cardId: 5 }),
    ])
  })
})
