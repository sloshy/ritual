import { describe, expect, test } from 'bun:test'
import {
  categorySuggestions,
  categoryUsageCount,
  openCategoriesPrompt,
} from '../../src/editor/card-categories-edit'
import { categoryRenameError, recordWithoutCardNames } from '../../src/editor/category-edits'
import { CATEGORIES_PROMPT } from '../../src/editor/categories-prompt'
import { fakePromptHost } from '../helpers/fake-prompt-host'
import { categorizedBinderTx, type FlatData } from '../helpers/editor-model'
import { cardCategoriesOf } from '../../src/list/card-categories-record'
import { categoriesOf, categoriesRecord as record } from '../helpers/card-categories'

describe('categorySuggestions', () => {
  test("offers the list's own vocabulary first, then the configured defaults", () => {
    const rec = record(['Ramp'], { 'Sol Ring': ['Ramp', 'Artifacts'] })
    expect(categorySuggestions(rec, ['Draw', 'Ramp'])).toEqual(['Ramp', 'Artifacts', 'Draw'])
  })

  test('dedupes across the two sources by fold', () => {
    const rec = record([], { 'Sol Ring': ['Ramp'] })
    expect(categorySuggestions(rec, ['ramp'])).toEqual(['Ramp'])
  })

  test('a list with none falls back to the configured defaults alone', () => {
    expect(categorySuggestions(record([], {}), ['Ramp', 'Draw'])).toEqual(['Ramp', 'Draw'])
  })
})

describe('categoryRenameError', () => {
  test('refuses an empty name', () => {
    expect(categoryRenameError(['Ramp'], '   ')).not.toBeNull()
  })

  test('refuses a malformed name with the shared shape explanation', () => {
    expect(categoryRenameError(['Ramp'], 'Ra\u0001mp')).toContain('control character')
  })

  test('refuses a case-insensitive duplicate of another category', () => {
    expect(categoryRenameError(['Ramp', 'Draw'], 'ramp', 'Draw')).toContain('Ramp')
  })

  test('allows a pure case change of the category being renamed', () => {
    expect(categoryRenameError(['Ramp', 'Draw'], 'RAMP', 'Ramp')).toBeNull()
  })

  test('allows a free name', () => {
    expect(categoryRenameError(['Ramp'], 'Board Wipes')).toBeNull()
  })
})

describe('categoryUsageCount', () => {
  test('counts the cards holding a category, folding both sides', () => {
    const rec = record([], {
      'Sol Ring': ['Ramp', 'Artifacts'],
      'Arcane Signet': ['ramp'],
      'Rhystic Study': ['Draw'],
    })
    expect(categoryUsageCount(rec, 'Ramp')).toBe(2)
    expect(categoryUsageCount(rec, 'Combo')).toBe(0)
  })
})

describe('recordWithoutCardNames', () => {
  test("drops the pruned names' entries and leaves the vocabulary alone", () => {
    const rec = record(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'], 'Rhystic Study': ['Draw'] })
    const pruned = recordWithoutCardNames(rec, ['SOL RING'])
    expect(categoriesOf(pruned)).toEqual({ 'Rhystic Study': ['Draw'] })
    expect(pruned.order).toEqual(['Ramp', 'Draw'])
  })

  test('an empty prune list returns the record untouched', () => {
    const rec = record([], { 'Sol Ring': ['Ramp'] })
    expect(recordWithoutCardNames(rec, [])).toBe(rec)
  })
})

describe('openCategoriesPrompt', () => {
  test('seeds from the session’s live record and saves through the binding it took at open', () => {
    const prompts = fakePromptHost([CATEGORIES_PROMPT])
    const tx = categorizedBinderTx()
    let bound = 0
    openCategoriesPrompt<FlatData, FlatData[number]>(
      prompts,
      {
        read: (fn) => fn(tx.state, tx.ops),
        // Bound when the dialog opens; the save runs through it.
        boundTransact: () => {
          bound++
          return (fn) => ({ kind: 'ran', result: fn(tx), published: true })
        },
      },
      'sol ring',
      ['Removal'],
    )
    expect(bound).toBe(1)
    const prompt = prompts.pending(CATEGORIES_PROMPT)
    // The binder's own sidecar: Sol Ring in Ramp and Burn; order Ramp, Burn.
    expect(prompt?.current).toEqual(['Ramp', 'Burn'])
    expect(prompt?.suggestions).toEqual(['Ramp', 'Burn', 'Removal'])
    prompt?.onSave(['Burn'])
    expect(cardCategoriesOf(tx.liveCategories(), 'Sol Ring')).toEqual(['Burn'])
  })
})
