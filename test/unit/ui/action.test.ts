import { describe, expect, test } from 'bun:test'
import { call } from '../../../src/ui/action'

describe('call', () => {
  test('yields the promise it is given, unchanged', () => {
    const promise = Promise.resolve(7)
    const step = call(promise).next()
    expect(step.done).toBe(false)
    expect(step.value).toBe(promise)
  })

  test('returns the value the runner sends back for the yielded promise', () => {
    function* body(): Generator<Promise<number>, string, number> {
      const value = yield* call(Promise.resolve(0))
      return `got ${value}`
    }
    const run = body()
    run.next()
    expect(run.next(41)).toEqual({ done: true, value: 'got 41' })
  })

  test('a failure the runner throws in surfaces at the `yield*`', () => {
    function* body(): Generator<Promise<number>, string, number> {
      try {
        yield* call(Promise.resolve(0))
        return 'no error'
      } catch (error) {
        return error instanceof Error ? error.message : 'not an error'
      }
    }
    const run = body()
    run.next()
    expect(run.throw(new Error('save failed'))).toEqual({ done: true, value: 'save failed' })
  })
})
