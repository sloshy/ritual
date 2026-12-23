import { describe, expect, test } from 'bun:test'
import { createRoot } from 'solid-js'
import {
  createPromptHost,
  createPromptScope,
  promptKey,
  type PromptHost,
} from '../../../src/ui/prompt-host'
import {
  PRINTING_PROMPT,
  bulkMoveToList,
  promptForPrinting,
  type PickedPrinting,
} from '../../../src/list-view/printing-prompt'
import { printingOf } from '../../../src/list-view/printing-of'
import type { ListRef } from '../../../src/changes/change-event'
import { makeSelectedCard } from '../../test-utils'
import { fakePromptHost, settlePrompts } from '../../helpers/fake-prompt-host'

type Request = { name: string }
const A = promptKey<Request>('a')
const B = promptKey<Request>('b')
const ELSEWHERE = promptKey<Request>('elsewhere')
const BINDER: ListRef = { type: 'collection', name: 'Binder' }

/** Run `body` against a real host offering A and B, inside an owner. */
function withHost(body: (host: PromptHost) => void): void {
  createRoot((dispose) => {
    body(createPromptHost([A, B]))
    dispose()
  })
}

describe('createPromptHost', () => {
  test('offers exactly the key objects it was created with', () => {
    withHost((host) => {
      expect(host.offers(A)).toBe(true)
      expect(host.offers(ELSEWHERE)).toBe(false)
      // A second key with the same id is a different key.
      expect(host.offers(promptKey<Request>('a'))).toBe(false)
    })
  })

  test('opening a key the app does not offer throws, naming the key', () => {
    withHost((host) => {
      expect(() => host.open(ELSEWHERE, { name: 'x' })).toThrow('"elsewhere"')
      expect(() => host.tryOpen(ELSEWHERE, { name: 'x' })).toThrow('"elsewhere"')
    })
  })

  test('open replaces a request for the same key; close dismisses only its own key', () => {
    withHost((host) => {
      const first = { name: 'first' }
      const second = { name: 'second' }
      const other = { name: 'other' }
      host.open(A, first)
      host.open(A, second)
      host.open(B, other)
      expect(host.pending(A)).toBe(second)
      host.close(A)
      expect(host.pending(A)).toBeNull()
      expect(host.pending(B)).toBe(other)
    })
  })

  test('tryOpen keeps a pending request, and opens again once it is closed', () => {
    withHost((host) => {
      const first = { name: 'first' }
      const second = { name: 'second' }
      expect(host.tryOpen(A, first)).toBe(true)
      expect(host.tryOpen(A, second)).toBe(false)
      expect(host.pending(A)).toBe(first)
      host.close(A)
      expect(host.tryOpen(A, second)).toBe(true)
      expect(host.pending(A)).toBe(second)
    })
  })

  test('close on a key with no request leaves the others alone', () => {
    withHost((host) => {
      const request = { name: 'b' }
      host.open(B, request)
      host.close(A)
      expect(host.pending(A)).toBeNull()
      expect(host.pending(B)).toBe(request)
    })
  })

  test('a payload of the wrong type does not compile', () => {
    withHost((host) => {
      // @ts-expect-error: the payload is not the key's request type.
      expect(() => host.open(ELSEWHERE, {})).toThrow()
      // @ts-expect-error: null is never a request.
      expect(() => host.open(ELSEWHERE, null)).toThrow()
      // @ts-expect-error: nor for tryOpen.
      expect(() => host.tryOpen(ELSEWHERE, { title: 'x' })).toThrow()
      // @ts-expect-error: an object literal is not a key.
      expect(host.pending({ id: 'a' })).toBeNull()
    })
  })
})

describe('closeRequest', () => {
  test('closes the request it is given and leaves one that replaced it', () => {
    withHost((host) => {
      const first = { name: 'first' }
      const second = { name: 'second' }
      host.open(A, first)
      expect(host.closeRequest(A, first)).toBe(true)
      expect(host.pending(A)).toBeNull()
      host.open(A, first)
      host.open(A, second)
      expect(host.closeRequest(A, first)).toBe(false)
      expect(host.pending(A)).toBe(second)
    })
  })
})

describe('createPromptScope', () => {
  test('dismiss closes what the scope opened and runs each onDismiss once', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'a' }, () => dropped.push('a'))
      expect(scope.prompts.tryOpen(B, { name: 'b' }, () => dropped.push('b'))).toBe(true)
      scope.dismiss()
      expect(host.pending(A)).toBeNull()
      expect(host.pending(B)).toBeNull()
      expect(dropped.sort()).toEqual(['a', 'b'])
    })
  })

  test('a second dismiss asks the host about nothing', () => {
    const host = fakePromptHost([A, B])
    const scope = createPromptScope(host)
    scope.prompts.open(A, { name: 'a' })
    scope.dismiss()
    const asked = host.calls.length
    scope.dismiss()
    expect(host.calls.slice(asked)).toEqual([])
  })

  test('a request answered, or replaced by another opener, before dismiss is left alone', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'answered' }, () => dropped.push('answered'))
      scope.prompts.close(A)
      scope.prompts.open(B, { name: 'replaced' }, () => dropped.push('replaced'))
      const other = { name: 'other' }
      host.open(B, other)
      scope.dismiss()
      expect(dropped).toEqual([])
      expect(host.pending(B)).toBe(other)
    })
  })

  test('a request the host refused is not the scope’s: dismiss does not ask about it', () => {
    const host = fakePromptHost([A, B])
    const held = { name: 'held' }
    host.open(A, held)
    const scope = createPromptScope(host)
    const dropped: string[] = []
    const took = scope.prompts.tryOpen(A, { name: 'refused' }, () => dropped.push('refused'))
    expect(took).toBe(false)
    scope.dismiss()
    expect(dropped).toEqual([])
    expect(host.calls.filter((call) => call.op === 'closeRequest')).toEqual([])
    expect(host.pending(A)).toBe(held)
  })

  test('a request the scope replaces with its own next one is dropped, once', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'first' }, () => dropped.push('first'))
      const second = { name: 'second' }
      scope.prompts.open(A, second, () => dropped.push('second'))
      expect(dropped).toEqual(['first'])
      expect(host.pending(A)).toBe(second)
      scope.dismiss()
      expect(dropped).toEqual(['first', 'second'])
    })
  })

  test('a request answered before the scope opens the next one is not dropped', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'first' }, () => dropped.push('first'))
      scope.prompts.close(A)
      scope.prompts.open(A, { name: 'second' })
      expect(dropped).toEqual([])
    })
  })

  test('a key the app does not offer throws, and the scope records nothing for it', () => {
    const host = fakePromptHost([A])
    const scope = createPromptScope(host)
    expect(() => scope.prompts.open(ELSEWHERE, { name: 'x' })).toThrow()
    scope.dismiss()
    expect(host.calls.filter((call) => call.op === 'closeRequest')).toEqual([])
  })

  test('after dismiss nothing opens, and each refused request is dropped at once', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      scope.dismiss()
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'late' }, () => dropped.push('open'))
      const took = scope.prompts.tryOpen(B, { name: 'late' }, () => dropped.push('tryOpen'))
      expect(took).toBe(false)
      expect(host.pending(A)).toBeNull()
      expect(host.pending(B)).toBeNull()
      expect(dropped).toEqual(['open', 'tryOpen'])
    })
  })

  test('a retired scope refuses new requests and leaves the pending one to its dismissal', () => {
    withHost((host) => {
      const scope = createPromptScope(host)
      const dropped: string[] = []
      scope.prompts.open(A, { name: 'first' }, () => dropped.push('first'))
      scope.retire()
      scope.prompts.open(B, { name: 'late' }, () => dropped.push('late'))
      expect(host.pending(A)).toEqual({ name: 'first' })
      expect(host.pending(B)).toBeNull()
      expect(dropped).toEqual(['late'])
      scope.dismiss()
      expect(host.pending(A)).toBeNull()
      expect(dropped).toEqual(['late', 'first'])
    })
  })

  test('a bulk move whose scope is dismissed runs to its end, asking for nothing more', async () => {
    const host = fakePromptHost([PRINTING_PROMPT])
    const scope = createPromptScope(host)
    const emitted: string[] = []
    const cards = [
      makeSelectedCard({ name: 'Counterspell', printings: [] }),
      makeSelectedCard({ name: 'Brainstorm', printings: [] }),
    ]
    const moved = bulkMoveToList(scope.prompts, cards, BINDER, printingOf, (c) => {
      emitted.push(c.name)
      return 'moved'
    })
    await settlePrompts()
    expect(host.pending(PRINTING_PROMPT)?.cardName).toBe('Counterspell')
    scope.dismiss()
    expect(await moved).toEqual([])
    expect(emitted).toEqual([])
    expect(host.pending(PRINTING_PROMPT)).toBeNull()
    // The second card's prompt was refused by the dismissed scope: it never reached the host.
    expect(host.calls.filter((call) => call.op === 'open')).toHaveLength(1)
  })

  test('a printing prompt dropped with its opener resolves with no printing', async () => {
    let answer: Promise<PickedPrinting | null> | undefined
    createRoot((dispose) => {
      const host = createPromptHost([PRINTING_PROMPT])
      const scope = createPromptScope(host)
      answer = promptForPrinting(scope.prompts, 'Sol Ring', [])
      expect(host.pending(PRINTING_PROMPT)?.cardName).toBe('Sol Ring')
      scope.dismiss()
      expect(host.pending(PRINTING_PROMPT)).toBeNull()
      dispose()
    })
    expect(await answer).toBeNull()
  })
})
