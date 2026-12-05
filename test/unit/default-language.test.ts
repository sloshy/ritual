import { afterEach, describe, expect, test } from 'bun:test'
import {
  resolveDefaultLanguage,
  type DefaultLanguageOverride,
} from '../../src/editor/default-language'
import { DEFAULT_CARD_LANGUAGE } from '../../src/card/card-language'

const overrideHost = globalThis as unknown as DefaultLanguageOverride

describe('resolveDefaultLanguage', () => {
  afterEach(() => {
    delete overrideHost.__ritualDefaultLanguage__
  })

  test('falls back to en when nothing is configured', () => {
    expect(resolveDefaultLanguage(undefined)).toBe(DEFAULT_CARD_LANGUAGE)
  })

  test('answers the configured value', () => {
    expect(resolveDefaultLanguage('ja')).toBe('ja')
    expect(resolveDefaultLanguage('en')).toBe('en')
  })

  test('the global test-seam override beats the configured value', () => {
    // Mirrors the search-debounce seam: an e2e run pins the language before the
    // app boots, and a configured value must not change it.
    overrideHost.__ritualDefaultLanguage__ = 'de'
    expect(resolveDefaultLanguage('ja')).toBe('de')
    expect(resolveDefaultLanguage(undefined)).toBe('de')
  })

  test('an override that is not a known language code is ignored', () => {
    overrideHost.__ritualDefaultLanguage__ = 'klingon'
    expect(resolveDefaultLanguage(undefined)).toBe(DEFAULT_CARD_LANGUAGE)
    expect(resolveDefaultLanguage('ja')).toBe('ja')
  })
})
