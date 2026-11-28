import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { debounce } from '../../../src/ui/debounce'

/** A timer `debounce` asked for: what to run, and after how long. */
type PendingTimer = { fire: () => void; delay: number }

/**
 * The timers `debounce` set, in order (a timer's handle is its position here,
 * from 1), and the handles it cleared. The tests fire a timer themselves, so
 * nothing depends on the clock.
 */
let timers: PendingTimer[] = []
let cleared: number[] = []

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

beforeEach(() => {
  timers = []
  cleared = []
  globalThis.setTimeout = ((fire: () => void, delay: number) => {
    timers.push({ fire, delay })
    return timers.length
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((handle: number) => {
    cleared.push(handle)
  }) as unknown as typeof clearTimeout
})

afterEach(() => {
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
})

/** Fire the timer with this handle, unless `debounce` cleared it. */
function fire(handle: number): void {
  if (!cleared.includes(handle)) timers[handle - 1]?.fire()
}

describe('debounce', () => {
  test('each call restarts the delay; only the last call’s arguments run', () => {
    const calls: string[] = []
    const debounced = debounce(
      (term: string) => calls.push(term),
      () => 5,
    )
    debounced('s')
    debounced('so')
    debounced('sol')
    expect(calls).toEqual([])
    expect(timers.map((timer) => timer.delay)).toEqual([5, 5, 5])
    expect(cleared).toEqual([1, 2])
    fire(1)
    fire(2)
    expect(calls).toEqual([])
    fire(3)
    expect(calls).toEqual(['sol'])
  })

  test('a delay of 0 or less runs synchronously, with no timer', () => {
    const calls: number[] = []
    let delay = 0
    const debounced = debounce(
      (n: number) => calls.push(n),
      () => delay,
    )
    debounced(1)
    expect(calls).toEqual([1])
    delay = -1
    debounced(2)
    expect(calls).toEqual([1, 2])
    expect(timers).toEqual([])
  })

  test('reads the delay at call time, and a synchronous call replaces a pending one', () => {
    const calls: number[] = []
    let delay = 5
    const debounced = debounce(
      (n: number) => calls.push(n),
      () => delay,
    )
    debounced(1)
    delay = 0
    debounced(2)
    expect(calls).toEqual([2])
    expect(cleared).toEqual([1])
    fire(1)
    expect(calls).toEqual([2])
  })

  test('cancel drops the pending call, and a later call is scheduled again', () => {
    const calls: number[] = []
    const debounced = debounce(
      (n: number) => calls.push(n),
      () => 5,
    )
    debounced(1)
    debounced.cancel()
    expect(cleared).toEqual([1])
    fire(1)
    expect(calls).toEqual([])
    debounced(2)
    fire(2)
    expect(calls).toEqual([2])
  })

  test('cancel with nothing pending clears nothing', () => {
    const debounced = debounce(
      () => {},
      () => 5,
    )
    debounced.cancel()
    expect(cleared).toEqual([])
  })

  test('runs again for a call made after the previous one fired, clearing nothing', () => {
    const calls: number[] = []
    const debounced = debounce(
      (n: number) => calls.push(n),
      () => 5,
    )
    debounced(1)
    fire(1)
    debounced(2)
    fire(2)
    expect(calls).toEqual([1, 2])
    expect(cleared).toEqual([])
  })
})
