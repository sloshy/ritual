import { describe, expect, test } from 'bun:test'
import { createRoot } from 'solid-js'
import { createPromptHost, promptKey, type PromptHost } from '../../../src/ui/prompt-host'

type Request = { name: string }
const A = promptKey<Request>('a')
const B = promptKey<Request>('b')
const ELSEWHERE = promptKey<Request>('elsewhere')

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
