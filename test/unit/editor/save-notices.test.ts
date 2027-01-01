import { describe, expect, test } from 'bun:test'
import {
  joinSentences,
  prunedCategoriesMessage,
  prunedCategoriesSentence,
  saveNoticeSentences,
} from '../../../src/editor/save-notices'
import { en } from '../../../src/i18n/messages/en'
import { withSyntheticLocale } from '../../helpers/sync-text'

describe('prunedCategoriesSentence', () => {
  test('is null when the save pruned nothing', () => {
    expect(prunedCategoriesSentence([])).toBeNull()
  })

  // The caller must pass `count` as well as `items`: `t()` throws in strict mode
  // when the numeric plural parameter is missing, which no compiler catches.
  test('renders the singular for one name and the plural for two', () => {
    expect(prunedCategoriesSentence(['Sol Ring'])).toBe(
      'Categories dropped for a card the list no longer holds: Sol Ring.',
    )
    expect(prunedCategoriesSentence(['Sol Ring', 'Rhystic Study'])).toBe(
      'Categories dropped for cards the list no longer holds: Sol Ring, Rhystic Study.',
    )
  })

  test("lists the names the reader's way", () => {
    const names = ['Sol Ring', 'Rhystic Study', 'Mana Crypt']
    const german = withSyntheticLocale('de', {}, () => prunedCategoriesSentence(names))
    expect(german).toContain('Sol Ring, Rhystic Study und Mana Crypt')
  })
})

describe('prunedCategoriesMessage', () => {
  test('lists the names in English beside its English message, whatever the locale', () => {
    const names = ['Sol Ring', 'Rhystic Study', 'Mana Crypt']
    const message = withSyntheticLocale('de', {}, () => prunedCategoriesMessage(names))
    expect(message?.messageParams?.items).toBe('Sol Ring, Rhystic Study, Mana Crypt')
  })
})

describe('saveNoticeSentences', () => {
  test('says how many edits a combined line cost, and nothing for none', () => {
    expect(saveNoticeSentences({ droppedCombined: 0 })).toEqual([])
    expect(saveNoticeSentences({ droppedCombined: 2 })).toEqual([
      '2 changes made during the save were dropped, because the save combined their cards with identical lines.',
    ])
  })

  test('is empty for a save with nothing to report', () => {
    expect(saveNoticeSentences({})).toEqual([])
  })

  test('orders combined lines, pruned categories, then server warnings', () => {
    const sentences = saveNoticeSentences({
      linesCombined: [
        { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 2, quantity: 1 },
      ],
      prunedCategories: ['Rhystic Study'],
      categoryWarnings: ['Categories sidecar could not be read: bad JSON'],
    })
    expect(sentences).toEqual([
      'Combined 1 identical line into the line above it: Sol Ring.',
      'Categories dropped for a card the list no longer holds: Rhystic Study.',
      'Categories sidecar could not be read: bad JSON',
    ])
  })
})

describe('joinSentences', () => {
  test('runs sentences together with the catalog separator', () => {
    expect(joinSentences([])).toBe('')
    expect(joinSentences(['One.'])).toBe('One.')
    expect(joinSentences(['One.', 'Two.', 'Three.'])).toBe('One. Two. Three.')
  })

  test('takes its separator from the active locale', () => {
    const joined = withSyntheticLocale('ja', { 'ui.text.sentenceJoin': '{first}{second}' }, () =>
      joinSentences(['一。', '二。']),
    )
    expect(joined).toBe('一。二。')
    expect(en['ui.text.sentenceJoin']).toBe('{first} {second}')
  })
})
