/**
 * A plain {@link PromptHost} for unit tests: the requests in a map, answered at
 * once (no flush), and every `open` / `tryOpen` / `close` / `closeRequest`
 * recorded in order. It records the calls a prompt opener makes, which the
 * real host does not.
 */

import type { AnyPromptKey, PromptHost, PromptKey } from '../../src/ui/prompt-host'

/** One call the code under test made on the host, by key id. */
export type PromptCall = {
  op: Extract<keyof PromptHost, 'open' | 'tryOpen' | 'close' | 'closeRequest'>
  id: string
}

/** The host plus what was done to it. */
export type FakePromptHost = PromptHost & {
  /** Every `open`, `tryOpen`, `close` and `closeRequest`, in call order. */
  calls: PromptCall[]
}

/** A host offering `offered`. Opening a key it does not offer throws, as the real host does. */
export function fakePromptHost(offered: readonly AnyPromptKey[]): FakePromptHost {
  const keys: ReadonlySet<AnyPromptKey> = new Set(offered)
  const requests = new Map<AnyPromptKey, unknown>()
  const calls: PromptCall[] = []
  const assertOffered = (key: AnyPromptKey): void => {
    if (!keys.has(key)) throw new Error(`prompt ${key.id} is not offered`)
  }
  return {
    calls,
    offers: (key) => keys.has(key),
    pending: <T>(key: PromptKey<T>) => (requests.get(key) as T | undefined) ?? null,
    open: (key, prompt) => {
      assertOffered(key)
      calls.push({ op: 'open', id: key.id })
      requests.set(key, prompt)
    },
    tryOpen: (key, prompt) => {
      assertOffered(key)
      calls.push({ op: 'tryOpen', id: key.id })
      if (requests.has(key)) return false
      requests.set(key, prompt)
      return true
    },
    close: (key) => {
      calls.push({ op: 'close', id: key.id })
      requests.delete(key)
    },
    closeRequest: (key, prompt) => {
      calls.push({ op: 'closeRequest', id: key.id })
      if (requests.get(key) !== prompt) return false
      requests.delete(key)
      return true
    },
  }
}

/**
 * Let a prompt-driven async loop reach its next prompt (or its end): each
 * awaited prompt or card is one microtask hop, so a bounded drain settles it
 * without a macrotask timer.
 */
export async function settlePrompts(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}
