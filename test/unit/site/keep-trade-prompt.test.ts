import { describe, test, expect, beforeEach } from 'bun:test'
import {
  acknowledgeKeepPrompt,
  confirmKeepAdd,
  keepPromptAcknowledged,
  KEEP_TRADE_PROMPT,
} from '../../../src/site/keep-trade-prompt'
import { addEntryToLeftGuarded, leftCards, setLeftCards } from '../../../src/site/useTradeState'
import type { TradeSearchEntry } from '../../../src/site/useTradeData'
import { normalizeCardName } from '../../../src/card/term-match'
import { denyLocalStorage, makeScryfallCard, stubLocalStorage } from '../../test-utils'
import { fakePromptHost, type FakePromptHost } from '../../helpers/fake-prompt-host'

stubLocalStorage()
let prompts: FakePromptHost
beforeEach(() => {
  setLeftCards([])
  prompts = fakePromptHost([KEEP_TRADE_PROMPT])
})

function makeEntry(overrides: Partial<TradeSearchEntry> = {}): TradeSearchEntry {
  const card = makeScryfallCard()
  return {
    name: card.name,
    nameKey: normalizeCardName(card.name),
    set: card.set,
    collectorNumber: card.collector_number,
    finish: 'nonfoil',
    scryfallCard: card,
    sourceName: 'My Collection',
    sourceKind: 'collection',
    maxQty: 1,
    cardIds: [1],
    ...overrides,
  }
}

describe('confirmKeepAdd', () => {
  test('resolves true immediately for unlabeled and non-keep entries', async () => {
    expect(await confirmKeepAdd(prompts, 'Sol Ring', undefined)).toBe(true)
    expect(await confirmKeepAdd(prompts, 'Sol Ring', ['sale', 'trade'])).toBe(true)
    expect(prompts.pending(KEEP_TRADE_PROMPT)).toBeNull()
  })

  test('a keep entry opens the dialog; confirming resolves true and sets the forever flag', async () => {
    const answer = confirmKeepAdd(prompts, 'Sol Ring', ['keep'])
    const prompt = prompts.pending(KEEP_TRADE_PROMPT)
    expect(prompt?.cardName).toBe('Sol Ring')
    prompt!.onConfirm()
    expect(await answer).toBe(true)
    expect(prompts.pending(KEEP_TRADE_PROMPT)).toBeNull()
    expect(keepPromptAcknowledged()).toBe(true)
    // Acknowledged: the next keep add never prompts again.
    expect(await confirmKeepAdd(prompts, 'Sol Ring', ['keep'])).toBe(true)
    expect(prompts.pending(KEEP_TRADE_PROMPT)).toBeNull()
  })

  test('cancelling resolves false without setting the flag', async () => {
    const answer = confirmKeepAdd(prompts, 'Sol Ring', ['keep'])
    prompts.pending(KEEP_TRADE_PROMPT)!.onCancel()
    expect(await answer).toBe(false)
    expect(prompts.pending(KEEP_TRADE_PROMPT)).toBeNull()
    expect(keepPromptAcknowledged()).toBe(false)
  })

  test('a storage failure degrades to asking, never to blocking', async () => {
    denyLocalStorage()
    expect(keepPromptAcknowledged()).toBe(false)
    acknowledgeKeepPrompt() // must not throw
    const answer = confirmKeepAdd(prompts, 'Sol Ring', ['keep'])
    prompts.pending(KEEP_TRADE_PROMPT)!.onConfirm()
    expect(await answer).toBe(true)
  })

  test('a second keep add while the dialog is open resolves false, not a clobber', async () => {
    const first = confirmKeepAdd(prompts, 'Sol Ring', ['keep'])
    const prompt = prompts.pending(KEEP_TRADE_PROMPT)
    // Overwriting the pending prompt would leave `first` unresolved forever.
    expect(await confirmKeepAdd(prompts, 'Mox Ruby', ['keep'])).toBe(false)
    expect(prompts.pending(KEEP_TRADE_PROMPT)).toBe(prompt)
    prompt!.onConfirm()
    expect(await first).toBe(true)
  })

  test('two keep adds started in the same frame open one dialog; the second resolves false', async () => {
    const first = confirmKeepAdd(prompts, 'Sol Ring', ['keep'])
    const second = confirmKeepAdd(prompts, 'Mox Ruby', ['keep'])
    expect(await second).toBe(false)
    expect(prompts.calls).toEqual([
      { op: 'tryOpen', id: KEEP_TRADE_PROMPT.id },
      { op: 'tryOpen', id: KEEP_TRADE_PROMPT.id },
    ])
    const prompt = prompts.pending(KEEP_TRADE_PROMPT)
    expect(prompt?.cardName).toBe('Sol Ring')
    prompt!.onConfirm()
    expect(await first).toBe(true)
  })
})

describe('addEntryToLeftGuarded', () => {
  test('adds an unlabeled entry without prompting', async () => {
    expect(await addEntryToLeftGuarded(prompts, makeEntry(), 'usd')).toBe(true)
    expect(leftCards()).toHaveLength(1)
  })

  test('a keep entry adds only after confirmation, and carries its labels onto the row', async () => {
    const adding = addEntryToLeftGuarded(prompts, makeEntry({ labels: ['keep'] }), 'usd')
    expect(leftCards()).toHaveLength(0)
    prompts.pending(KEEP_TRADE_PROMPT)!.onConfirm()
    expect(await adding).toBe(true)
    expect(leftCards()[0]!.labels).toEqual(['keep'])
  })

  test('declining leaves the trade untouched', async () => {
    const adding = addEntryToLeftGuarded(prompts, makeEntry({ labels: ['keep'] }), 'usd')
    prompts.pending(KEEP_TRADE_PROMPT)!.onCancel()
    expect(await adding).toBe(false)
    expect(leftCards()).toHaveLength(0)
  })
})
