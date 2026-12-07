import { beforeEach, describe, expect, test } from 'bun:test'
import {
  bulkMoveToList,
  PRINTING_PROMPT,
  printingForMove,
  promptForPrinting,
  type BulkMoveStep,
  type MovePrinting,
} from '../../src/list-view/printing-prompt'
import { printingOf } from '../../src/list-view/printing-of'
import { startingFinishFor } from '../../src/site/trade-finish'
import { addSelectionToTrade } from '../../src/site/useSelectionTrade'
import { createTradeBoard } from '../../src/site/trade-store'
import type { ScryfallCard } from '../../src/scryfall/types'
import type { ListRef, PrintingTuple } from '../../src/changes/change-event'
import { makeScryfallCard, makeSelectedCard } from '../test-utils'
import { fakePromptHost, settlePrompts, type FakePromptHost } from '../helpers/fake-prompt-host'

const DECK: ListRef = { type: 'deck', name: 'Goblins' }
const BINDER: ListRef = { type: 'collection', name: 'Binder' }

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

  test('hands the picker the line’s own finish to start on (#49)', () => {
    // Left pending on purpose: only the prompt's payload is observed.
    void printingForMove(prompts, 'Sol Ring', BINDER, { finish: 'foil' }, [])
    expect(prompts.pending(PRINTING_PROMPT)?.preferredFinish).toBe('foil')
  })
})

describe('addSelectionToTrade', () => {
  test('hands the picker a name-only card’s own finish to start on (#49)', async () => {
    const card = makeSelectedCard({ name: 'Sol Ring', finish: 'foil' })
    // Left pending on purpose: only the prompt's payload is observed.
    void addSelectionToTrade(createTradeBoard(prompts), prompts, [card], {
      useScryfallImgUrls: false,
    })
    await settlePrompts()
    expect(prompts.pending(PRINTING_PROMPT)?.preferredFinish).toBe('foil')
  })
})

describe('startingFinishFor', () => {
  const printing = (finishes: string[]): ScryfallCard =>
    makeScryfallCard({ name: 'Sol Ring', set: 'lea', collector_number: '161', finishes })

  test('starts on the line’s finish where the printing offers it', () => {
    expect(startingFinishFor(printing(['nonfoil', 'foil']), 'foil')).toBe('foil')
    expect(startingFinishFor(printing(['foil', 'etched']), 'etched')).toBe('etched')
  })

  test('falls back to the printing’s default where it does not, or with no finish to keep', () => {
    expect(startingFinishFor(printing(['nonfoil']), 'foil')).toBe('nonfoil')
    expect(startingFinishFor(printing(['foil', 'etched']), 'nonfoil')).toBe('foil')
    expect(startingFinishFor(printing(['nonfoil', 'foil']), undefined)).toBe('nonfoil')
    expect(startingFinishFor(printing([]), 'foil')).toBe('nonfoil')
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
    const moved = bulkMoveToList(prompts, [a, b], DECK, printingOf, (c, dest, printing) => {
      emitted.push([c.name, dest, printing])
      return 'moved'
    })
    expect(await moved).toEqual([a, b])
    expect(emitted).toEqual([
      ['Sol Ring', DECK, { kind: 'own' }],
      ['Counterspell', DECK, { kind: 'own' }],
    ])
  })

  test('a card the snapshot shows pinned but `currentOf` reads name-only is asked for a printing', async () => {
    const stale = makeSelectedCard({ name: 'Counterspell', set: 'ice', collectorNumber: '64' })
    // Left pending on purpose: the prompt is never answered, only observed.
    void bulkMoveToList(
      prompts,
      [stale],
      BINDER,
      () => ({ set: undefined, collectorNumber: undefined }),
      () => 'moved',
    )
    await settlePrompts()
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
  })

  test('a name-only card bound for a collection is prompted, and a skipped prompt drops only that card', async () => {
    const emitted: string[] = []
    const nameOnly = makeSelectedCard({ name: 'Counterspell', printings: [] })
    const pinned = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    const moved = bulkMoveToList(prompts, [nameOnly, pinned], BINDER, printingOf, (c) => {
      emitted.push(c.name)
      return 'moved'
    })
    await settlePrompts()
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
    expect(emitted).toEqual([])
    prompts.pending(PRINTING_PROMPT)?.onSkip()
    await settlePrompts()
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(emitted).toEqual(['Sol Ring'])
    expect(await moved).toEqual([pinned])
  })

  test('a moved step keeps the card, a skipped step goes on, a stale step stops the run', async () => {
    const emitted: string[] = []
    const pinnedA = makeSelectedCard({ name: 'Sol Ring', set: 'lea', collectorNumber: '161' })
    const pinnedB = makeSelectedCard({ name: 'Brainstorm', set: 'ice', collectorNumber: '61' })
    const pinnedC = makeSelectedCard({ name: 'Opt', set: 'xln', collectorNumber: '65' })
    const nameOnly = makeSelectedCard({ name: 'Counterspell', printings: [] })
    const steps: Record<string, BulkMoveStep> = {
      'Sol Ring': 'moved',
      Brainstorm: 'skipped',
      Opt: 'stale',
    }
    const moved = bulkMoveToList(
      prompts,
      [pinnedA, pinnedB, pinnedC, nameOnly],
      BINDER,
      printingOf,
      (c) => {
        emitted.push(c.name)
        return steps[c.name] ?? 'moved'
      },
    )
    expect(await moved).toEqual([pinnedA])
    expect(emitted).toEqual(['Sol Ring', 'Brainstorm', 'Opt'])
    expect(prompts.pending(PRINTING_PROMPT)).toBeNull()
    expect(prompts.calls).toEqual([])
  })
})
