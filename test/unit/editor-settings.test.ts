import { afterEach, describe, expect, test } from 'bun:test'
import {
  createEditorSettings,
  type ConfiguredEditorSettings,
} from '../../src/editor/editor-settings'
import { DEFAULT_CARD_LANGUAGE } from '../../src/card/card-language'
import type { DefaultLanguageOverride } from '../../src/editor/default-language'
import {
  DEFAULT_SEARCH_DEBOUNCE_MS,
  type SearchDebounceOverride,
} from '../../src/config/search-debounce'

const overrideHost = globalThis as unknown as DefaultLanguageOverride & SearchDebounceOverride

describe('createEditorSettings', () => {
  afterEach(() => {
    delete overrideHost.__ritualDefaultLanguage__
    delete overrideHost.__ritualSearchDebounceMs__
  })

  test('answers the shipped defaults before a config is in force', () => {
    const settings = createEditorSettings(() => undefined)
    expect(settings.defaultLanguage()).toBe(DEFAULT_CARD_LANGUAGE)
    expect(settings.searchDebounceMs()).toBe(DEFAULT_SEARCH_DEBOUNCE_MS)
    expect(settings.defaultCategories()).toEqual([])
  })

  test('answers what the config in force says, read at each call', () => {
    let configured: ConfiguredEditorSettings = {
      defaultLanguage: 'ja',
      searchDebounceMs: 0,
      defaultCategories: ['Ramp', 'Board Wipes'],
    }
    const settings = createEditorSettings(() => configured)
    expect(settings.defaultLanguage()).toBe('ja')
    expect(settings.searchDebounceMs()).toBe(0)
    expect(settings.defaultCategories()).toEqual(['Ramp', 'Board Wipes'])

    configured = { defaultLanguage: 'de', searchDebounceMs: 250, defaultCategories: ['Draw'] }
    expect(settings.defaultLanguage()).toBe('de')
    expect(settings.searchDebounceMs()).toBe(250)
    expect(settings.defaultCategories()).toEqual(['Draw'])
  })

  test('absent categories read as the same empty array each time', () => {
    const settings = createEditorSettings(() => ({ defaultLanguage: 'ja', searchDebounceMs: 250 }))
    const first = settings.defaultCategories()
    expect(first).toEqual([])
    expect(settings.defaultCategories()).toBe(first)
    expect(createEditorSettings(() => undefined).defaultCategories()).toBe(first)
  })
})
