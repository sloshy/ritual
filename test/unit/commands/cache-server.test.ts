import { describe, expect, test } from 'bun:test'
import {
  cadenceToMs,
  parseRefreshCadence,
  scheduleRecurringTask,
} from '../../../src/cache-server/cadence'
import {
  accessLogFields,
  decodePathSegment,
  getInitialPriceRefreshAt,
  isOlderThan,
  runStaggeredTasksInCompletionOrder,
  shouldForcePriceRefresh,
} from '../../../src/cache-server/helpers'

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const MONTH_MS = 30 * DAY_MS
const STAGGER_MS = 200

describe('cache-server staleness checks', () => {
  test('treats missing timestamp as stale', () => {
    expect(isOlderThan(null, 1000, 5000)).toBeTrue()
  })

  test('treats old timestamp as stale', () => {
    expect(isOlderThan(1000, 2000, 5001)).toBeTrue()
  })

  test('treats recent timestamp as fresh', () => {
    expect(isOlderThan(3000, 3000, 5000)).toBeFalse()
  })

  test('parses supported refresh cadence values', () => {
    expect(parseRefreshCadence('daily')).toBe('daily')
    expect(parseRefreshCadence('weekly')).toBe('weekly')
    expect(parseRefreshCadence('monthly')).toBe('monthly')
  })

  test('maps cadence to expected milliseconds', () => {
    expect(cadenceToMs('daily')).toBe(DAY_MS)
    expect(cadenceToMs('weekly')).toBe(WEEK_MS)
    expect(cadenceToMs('monthly')).toBe(MONTH_MS)
  })

  test('forces weekly/monthly price refresh after one day before scheduled run', () => {
    const now = 20 * DAY_MS
    const lastUpdatedAt = now - 2 * DAY_MS
    const scheduledAt = now + 3 * DAY_MS
    expect(shouldForcePriceRefresh(WEEK_MS, lastUpdatedAt, scheduledAt, now)).toBeTrue()
  })

  test('does not force daily price refresh before scheduled run', () => {
    const now = 20 * DAY_MS
    const twoDays = 2 * DAY_MS
    const tenMinutes = 10 * 60 * 1000
    const lastUpdatedAt = now - twoDays
    const scheduledAt = now + tenMinutes
    expect(shouldForcePriceRefresh(DAY_MS, lastUpdatedAt, scheduledAt, now)).toBeFalse()
  })

  test('stages startup refreshes for stale daily prices by 200ms', () => {
    const now = 10 * DAY_MS
    const twoDays = 2 * DAY_MS
    const staleTimestamp = now - twoDays
    expect(getInitialPriceRefreshAt(DAY_MS, staleTimestamp, now, 0)).toBe(now)
    expect(getInitialPriceRefreshAt(DAY_MS, staleTimestamp, now, 1)).toBe(now + STAGGER_MS)
    expect(getInitialPriceRefreshAt(DAY_MS, staleTimestamp, now, 2)).toBe(now + 2 * STAGGER_MS)
  })

  test('keeps normal cadence timing for fresh prices', () => {
    const now = 40 * DAY_MS
    const freshTimestamp = now - 60 * 60 * 1000
    expect(getInitialPriceRefreshAt(DAY_MS, freshTimestamp, now, 0)).toBe(freshTimestamp + DAY_MS)
  })

  /** A task the test starts watching and settles itself, so no real timer decides an order. */
  type HeldTask = {
    name: string
    /** Resolves when the helper calls the task. */
    began: PromiseWithResolvers<void>
    /** The task's own promise: the test resolves or rejects it. */
    done: PromiseWithResolvers<string>
    run: () => Promise<string>
  }
  /** A stagger delay the helper asked for, and the function that ends it. */
  type HeldSleep = { ms: number; wake: () => void }

  function holdTasks(names: string[]): HeldTask[] {
    return names.map((name): HeldTask => {
      const began = Promise.withResolvers<void>()
      const done = Promise.withResolvers<string>()
      return {
        name,
        began,
        done,
        run: () => {
          began.resolve()
          return done.promise
        },
      }
    })
  }

  test('runs staggered refresh tasks and emits completion order', async () => {
    // Every delay and every task is settled by the test, so the asserted order
    // never rests on real timers (a stalled event loop once let the slow task
    // win the race).
    const held = holdTasks(['first', 'second', 'third'])
    const sleeps: HeldSleep[] = []
    const started: string[] = []
    const reported: string[] = []
    let report = Promise.withResolvers<void>()

    const run = runStaggeredTasksInCompletionOrder(
      held.map((task) => () => {
        started.push(task.name)
        return task.run()
      }),
      20,
      (result, index) => {
        reported.push(`${index}:${result}`)
        report.resolve()
      },
      (error, index) => {
        reported.push(`${index}:error ${String(error)}`)
        report.resolve()
      },
      (ms) => {
        const sleep = Promise.withResolvers<void>()
        sleeps.push({ ms, wake: sleep.resolve })
        return sleep.promise
      },
    )

    // The first task starts at once; the others wait out `index * staggerMs`.
    expect(started).toEqual(['first'])
    expect(sleeps.map((sleep) => sleep.ms)).toEqual([20, 40])
    for (const sleep of sleeps) sleep.wake()
    await Promise.all(held.map((task) => task.began.promise))
    expect(started).toEqual(['first', 'second', 'third'])

    for (const index of [1, 2, 0]) {
      const task = held[index]!
      task.done.resolve(task.name)
      await report.promise
      report = Promise.withResolvers<void>()
    }
    await run

    expect(reported).toEqual(['1:second', '2:third', '0:first'])
  })

  test('reports a failed staggered task and keeps running the others', async () => {
    const held = holdTasks(['first', 'second', 'third'])
    const succeeded: string[] = []
    const failed: string[] = []
    let report = Promise.withResolvers<void>()
    const failure = new Error('refresh failed')

    const run = runStaggeredTasksInCompletionOrder(
      held.map((task) => task.run),
      20,
      (result, index) => {
        succeeded.push(`${index}:${result}`)
        report.resolve()
      },
      (error, index) => {
        failed.push(`${index}:${error === failure ? 'the failure' : String(error)}`)
        report.resolve()
      },
      async () => {},
    )
    await Promise.all(held.map((task) => task.began.promise))

    held[1]!.done.reject(failure)
    await report.promise
    report = Promise.withResolvers<void>()
    for (const index of [0, 2]) {
      const task = held[index]!
      task.done.resolve(task.name)
      await report.promise
      report = Promise.withResolvers<void>()
    }
    await run

    expect(failed).toEqual(['1:the failure'])
    expect(succeeded).toEqual(['0:first', '2:third'])
  })
})

describe('scheduleRecurringTask', () => {
  test('keeps firing after both success and failure', async () => {
    let runs = 0
    const errors: unknown[] = []
    const timer = scheduleRecurringTask(
      5,
      async () => {
        runs++
        if (runs === 1) throw new Error('first run fails')
      },
      (error) => errors.push(error),
    )
    try {
      // Wait for the second tick rather than a fixed delay: a loaded runner can
      // fire the 5ms interval only once in 40ms.
      const deadline = Date.now() + 2000
      while (runs < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      // The first tick rejected, was routed to onError, and did not stop the timer.
      expect(errors).toHaveLength(1)
      expect(runs).toBeGreaterThanOrEqual(2)
    } finally {
      clearInterval(timer)
    }
  })
})

describe('accessLogFields', () => {
  test.each([
    ['GET', 'http://h/feed.json', 200, 3, 'method=GET path=/feed.json status=200 durationMs=3'],
    [
      'HEAD',
      'http://h/files/a.jsonl.gz',
      404,
      0,
      'method=HEAD path=/files/a.jsonl.gz status=404 durationMs=0',
    ],
    [
      'GET',
      'http://h/cache/cards/Sol Ring',
      200,
      12,
      'method=GET path=/cache/cards/Sol%20Ring status=200 durationMs=12',
    ],
    [
      'GET',
      'http://h/cache/prices?keys=a=b&x',
      200,
      1,
      'method=GET path=/cache/prices?keys=a=b&x status=200 durationMs=1',
    ],
  ])('%s %s → one space-free token per field', (method, url, status, durationMs, expected) => {
    const line = accessLogFields(new Request(url, { method }), status, durationMs)
    expect(line).toBe(expected)
    // Split on the first `=` only: the path may hold more.
    const fields = Object.fromEntries(
      line
        .split(' ')
        .map((token) => [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)]),
    )
    expect(Object.keys(fields)).toEqual(['method', 'path', 'status', 'durationMs'])
    expect(fields['method']).toBe(method)
  })
})

describe('decodePathSegment', () => {
  test('decodes valid escapes and refuses broken ones', () => {
    expect(decodePathSegment('Sol%20Ring')).toBe('Sol Ring')
    expect(decodePathSegment('%E0%A4%A')).toBeUndefined()
  })
})
