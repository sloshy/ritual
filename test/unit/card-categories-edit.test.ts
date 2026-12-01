import { describe, expect, test } from 'bun:test'
import {
  categorySuggestions,
  categoryUsageCount,
  openCategoriesPrompt,
} from '../../src/editor/card-categories-edit'
import {
  categoryRenameError,
  recordWithoutCardNames,
  sameCategoriesRecord,
} from '../../src/editor/category-edits'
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

describe('sameCategoriesRecord', () => {
  const ORDER = ['Ramp', 'Draw']
  const CARDS = { 'Sol Ring': ['Ramp', 'Artifacts'], 'Rhystic Study': ['Draw'] }

  test('a record is the same as itself', () => {
    const rec = record(ORDER, CARDS)
    expect(sameCategoriesRecord(rec, rec)).toBe(true)
  })

  test('two records built with the same content are the same', () => {
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, CARDS))).toBe(true)
  })

  test('a different vocabulary order is not', () => {
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(['Draw', 'Ramp'], CARDS))).toBe(false)
  })

  test("a card's categories in another order is not", () => {
    const reordered = { ...CARDS, 'Sol Ring': ['Artifacts', 'Ramp'] }
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, reordered))).toBe(false)
  })

  test('a card added is not', () => {
    const added = { ...CARDS, Ponder: ['Draw'] }
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, added))).toBe(false)
  })

  test("a card's stored spelling changed is not", () => {
    const respelled = { 'SOL RING': ['Ramp', 'Artifacts'], 'Rhystic Study': ['Draw'] }
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, respelled))).toBe(false)
  })

  test('the same number of cards under another key is not', () => {
    const swapped = { 'Sol Ring': ['Ramp', 'Artifacts'], Ponder: ['Draw'] }
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, swapped))).toBe(false)
  })

  test('maps filled in another order are the same', () => {
    const reversed = Object.fromEntries(Object.entries(CARDS).reverse())
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, reversed))).toBe(true)
  })

  test('a category recased is not', () => {
    const recased = { ...CARDS, 'Rhystic Study': ['draw'] }
    expect(sameCategoriesRecord(record(ORDER, CARDS), record(ORDER, recased))).toBe(false)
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
