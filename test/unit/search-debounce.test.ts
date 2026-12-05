import { afterEach, describe, expect, test } from 'bun:test'
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  resolveSearchDebounceMs,
  searchDebounceOverride,
  type SearchDebounceOverride,
} from '../../src/config/search-debounce'

const overrideHost = globalThis as unknown as SearchDebounceOverride

describe('resolveSearchDebounceMs', () => {
  afterEach(() => {
    delete overrideHost.__ritualSearchDebounceMs__
  })

  test('falls back to the built-in default when nothing is configured', () => {
    expect(resolveSearchDebounceMs(undefined)).toBe(DEFAULT_SEARCH_DEBOUNCE_MS)
  })

  test('answers the configured value, including 0', () => {
    expect(resolveSearchDebounceMs(250)).toBe(250)
    expect(resolveSearchDebounceMs(0)).toBe(0)
  })

  test('the global test-seam override beats the configured value', () => {
    // This is what keeps e2e runs deterministic: disableSearchDebounce injects
    // 0 before the app boots, and a configured value must not re-arm the timer.
    overrideHost.__ritualSearchDebounceMs__ = 0
    expect(resolveSearchDebounceMs(250)).toBe(0)
  })

  test('a non-finite override is ignored', () => {
    overrideHost.__ritualSearchDebounceMs__ = Number.NaN
    expect(resolveSearchDebounceMs(undefined)).toBe(DEFAULT_SEARCH_DEBOUNCE_MS)
    expect(resolveSearchDebounceMs(250)).toBe(250)
  })
})

describe('searchDebounceOverride', () => {
  afterEach(() => {
    delete overrideHost.__ritualSearchDebounceMs__
  })

  test('is undefined when unset, and answers only a finite number', () => {
    expect(searchDebounceOverride()).toBeUndefined()
    overrideHost.__ritualSearchDebounceMs__ = 0
    expect(searchDebounceOverride()).toBe(0)
    overrideHost.__ritualSearchDebounceMs__ = '0' as unknown as number
    expect(searchDebounceOverride()).toBeUndefined()
  })
})
