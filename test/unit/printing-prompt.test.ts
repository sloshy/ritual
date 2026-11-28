import { beforeEach, describe, expect, test } from 'bun:test'
import {
  bulkMoveToList,
  PRINTING_PROMPT,
  printingForMove,
  printingOf,
  promptForPrinting,
} from '../../src/list-view/printing-prompt'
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
  test('keeps the current printing, without asking, for a non-collection destination', async () => {
    const current: PrintingTuple = { set: undefined, collectorNumber: undefined }
    expect(await printingForMove(prompts, 'Sol Ring', DECK, current, [])).toBe(current)
    expect(prompts.calls).toEqual([])
  })

  test('asks for a name-only card bound for a collection, and lowercases the picked set', async () => {
    const printing = makeScryfallCard({ name: 'Sol Ring', set: 'LEA', collector_number: '161' })
    const moving = printingForMove(prompts, 'Sol Ring', BINDER, { condition: 'LP' }, [printing])
    prompts.pending(PRINTING_PROMPT)!.onSelect(printing, 'nonfoil')
    expect(await moving).toEqual({
      set: 'lea',
      collectorNumber: '161',
      finish: 'nonfoil',
      condition: 'LP',
      language: undefined,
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
  test('emits each card in order with its current printing when no prompt is needed', async () => {
    const emitted: [string, ListRef, PrintingTuple][] = []
    const a = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    const b = makeSelectedCard({ name: 'Counterspell' })
    bulkMoveToList(prompts, [a, b], DECK, (c, dest, printing) =>
      emitted.push([c.name, dest, printing]),
    )
    await settle()
    expect(emitted).toEqual([
      [
        'Sol Ring',
        DECK,
        { set: 'lea', collectorNumber: '161', finish: undefined, condition: undefined },
      ],
      [
        'Counterspell',
        DECK,
        { set: undefined, collectorNumber: undefined, finish: undefined, condition: undefined },
      ],
    ])
  })

  test('a name-only card bound for a collection is prompted, and a skipped prompt drops only that card', async () => {
    const emitted: string[] = []
    const nameOnly = makeSelectedCard({ name: 'Counterspell', printings: [] })
    const pinned = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    bulkMoveToList(prompts, [nameOnly, pinned], BINDER, (c) => emitted.push(c.name))
    await settle()
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
    expect(emitted).toEqual([])
    prompts.pending(PRINTING_PROMPT)?.onSkip()
    await settle()
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(emitted).toEqual(['Sol Ring'])
  })
})
