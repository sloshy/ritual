import { beforeEach, describe, expect, test } from 'bun:test'
import {
  bulkMoveToList,
  PRINTING_PROMPT,
  printingForMove,
  promptForPrinting,
  type MovePrinting,
} from '../../src/list-view/printing-prompt'
import { printingOf } from '../../src/list-view/printing-of'
import type { ListRef, PrintingTuple } from '../../src/changes/change-event'
import { makeScryfallCard, makeSelectedCard } from '../test-utils'
import { fakePromptHost, type FakePromptHost } from '../helpers/fake-prompt-host'

const DECK: ListRef = { type: 'deck', name: 'Goblins' }
const BINDER: ListRef = { type: 'collection', name: 'Binder' }

/**
 * Let the queued microtasks of a fire-and-forget loop run: each awaited card
 * is one hop, so a bounded drain settles the loop without a macrotask timer.
 */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

let prompts: FakePromptHost
beforeEach(() => {
  prompts = fakePromptHost([PRINTING_PROMPT])
})

describe('promptForPrinting', () => {
  test('resolves with the picked printing and finish, closing the picker first', async () => {
    const printing = makeScryfallCard({ name: 'Sol Ring', set: 'lea', collector_number: '161' })
    const answer = promptForPrinting(prompts, 'Sol Ring', [printing])
    const prompt = prompts.pending(PRINTING_PROMPT)
    expect(prompt?.cardName).toBe('Sol Ring')
    expect(prompt?.printings).toEqual([printing])
    prompt!.onSelect(printing, 'foil')
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(await answer).toEqual({ printing, finish: 'foil' })
    expect(prompts.calls).toEqual([
      { op: 'open', id: PRINTING_PROMPT.id },
      { op: 'close', id: PRINTING_PROMPT.id },
    ])
  })

  test('resolves null when the card is skipped', async () => {
    const answer = promptForPrinting(prompts, 'Sol Ring', [])
    prompts.pending(PRINTING_PROMPT)!.onSkip()
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(await answer).toBeNull()
  })
})

describe('printingForMove', () => {
  test('takes the line’s own printing, without asking, for a non-collection destination', async () => {
    const current: PrintingTuple = { set: undefined, collectorNumber: undefined }
    expect(await printingForMove(prompts, 'Sol Ring', DECK, current, [])).toEqual({ kind: 'own' })
    expect(prompts.calls).toEqual([])
  })

  test('takes a pinned line’s own printing, without asking, for a collection', async () => {
    const current: PrintingTuple = { set: 'lea', collectorNumber: '161' }
    expect(await printingForMove(prompts, 'Sol Ring', BINDER, current, [])).toEqual({ kind: 'own' })
    expect(prompts.calls).toEqual([])
  })

  test('asks for a name-only card bound for a collection, and lowercases the picked set', async () => {
    const printing = makeScryfallCard({ name: 'Sol Ring', set: 'LEA', collector_number: '161' })
    const moving = printingForMove(prompts, 'Sol Ring', BINDER, { condition: 'LP' }, [printing])
    prompts.pending(PRINTING_PROMPT)!.onSelect(printing, 'nonfoil')
    expect(await moving).toEqual({
      kind: 'picked',
      tuple: {
        set: 'lea',
        collectorNumber: '161',
        finish: 'nonfoil',
        condition: 'LP',
        language: undefined,
      },
    })
  })
})

describe('printingOf', () => {
  test('keeps the four printing fields and drops everything else, language included', () => {
    const card = makeSelectedCard({
      name: 'Sol Ring',
      set: 'lea',
      collectorNumber: '161',
      finish: 'foil',
      condition: 'LP',
      language: 'ja',
      note: 'signed',
    })
    expect(printingOf(card)).toEqual({
      set: 'lea',
      collectorNumber: '161',
      finish: 'foil',
      condition: 'LP',
    })
  })
})

describe('bulkMoveToList', () => {
  test('emits each card in order, deciding from what `currentOf` reads for it', async () => {
    const emitted: [string, ListRef, MovePrinting][] = []
    const a = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    const b = makeSelectedCard({ name: 'Counterspell' })
    bulkMoveToList(prompts, [a, b], DECK, printingOf, (c, dest, printing) => {
      emitted.push([c.name, dest, printing])
      return true
    })
    await settle()
    expect(emitted).toEqual([
      ['Sol Ring', DECK, { kind: 'own' }],
      ['Counterspell', DECK, { kind: 'own' }],
    ])
  })

  test('a card the snapshot shows pinned but `currentOf` reads name-only is asked for a printing', async () => {
    const stale = makeSelectedCard({ name: 'Counterspell', set: 'ice', collectorNumber: '64' })
    bulkMoveToList(
      prompts,
      [stale],
      BINDER,
      () => ({ set: undefined, collectorNumber: undefined }),
      () => true,
    )
    await settle()
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
  })

  test('a name-only card bound for a collection is prompted, and a skipped prompt drops only that card', async () => {
    const emitted: string[] = []
    const nameOnly = makeSelectedCard({ name: 'Counterspell', printings: [] })
    const pinned = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    bulkMoveToList(prompts, [nameOnly, pinned], BINDER, printingOf, (c) => {
      emitted.push(c.name)
      return true
    })
    await settle()
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
    expect(emitted).toEqual([])
    prompts.pending(PRINTING_PROMPT)?.onSkip()
    await settle()
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(emitted).toEqual(['Sol Ring'])
  })

  test('an emit that answers false stops the run: no further card is asked for or emitted', async () => {
    const emitted: string[] = []
    const pinned = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    const nameOnly = makeSelectedCard({ name: 'Counterspell', printings: [] })
    bulkMoveToList(prompts, [pinned, nameOnly], BINDER, printingOf, (c) => {
      emitted.push(c.name)
      return false
    })
    await settle()
    expect(emitted).toEqual(['Sol Ring'])
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
  })
})
