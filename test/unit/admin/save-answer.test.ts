import { describe, expect, it } from 'bun:test'
import { isListSaveAnswer } from '../../../src/admin/site/save-answer'
import type { SaveEffect } from '../../../src/changes/save-effects'

describe('isListSaveAnswer', () => {
  const effect: SaveEffect = { action: 'updated', cardId: 3, name: 'Sol Ring', quantity: 1 }
  /** A landed answer with nothing optional: each row below varies one field of it. */
  const landed = { success: true, contentHash: 'h' }

  it('accepts a landed answer', () => {
    expect(
      isListSaveAnswer({
        ...landed,
        effects: [effect],
        droppedNotes: [{ cardName: 'Sol Ring', cardId: 3, note: 'from trade' }],
        categoryWarnings: ['Sidecar unreadable.'],
        prunedCategories: ['X'],
      }),
    ).toBe(true)
  })

  it.each([
    ['its lists absent: only what is sent is checked', landed],
    [
      'an effect with an integer previousCardId',
      { ...landed, effects: [{ ...effect, previousCardId: 2 }] },
    ],
    [
      'a dropped note without a cardId',
      { ...landed, droppedNotes: [{ cardName: 'X', note: 'n' }] },
    ],
  ])('accepts a landed answer with %s', (_label, raw) => {
    expect(isListSaveAnswer(raw)).toBe(true)
  })

  it.each([
    ['null', null],
    ['a string', 'saved'],
    ['an array', []],
    ['an empty object', {}],
    ['a hash without success', { contentHash: 'h' }],
    ['success that is not true', { success: 'yes', contentHash: 'h' }],
    ['a refusal', { success: false, contentHash: 'h', message: 'No.' }],
    ['no hash', { success: true }],
    ['an empty hash', { success: true, contentHash: '' }],
    ['a hash that is not a string', { success: true, contentHash: 7 }],
    ['effects that are not a list', { ...landed, effects: {} }],
    ['an effect with a string cardId', { ...landed, effects: [{ ...effect, cardId: '3' }] }],
    [
      'an effect with a fractional previousCardId',
      { ...landed, effects: [{ ...effect, previousCardId: 2.5 }] },
    ],
    ['an effect with an unknown action', { ...landed, effects: [{ ...effect, action: 'moved' }] }],
    ['an effect whose name is not a string', { ...landed, effects: [{ ...effect, name: 3 }] }],
    ['a pruned category that is not a string', { ...landed, prunedCategories: [1] }],
    ['category warnings that are not a list', { ...landed, categoryWarnings: 'bad' }],
    ['a category warning that is not a string', { ...landed, categoryWarnings: [1] }],
    ['a dropped note without its note', { ...landed, droppedNotes: [{ cardName: 'X' }] }],
    ['a dropped note without its cardName', { ...landed, droppedNotes: [{ note: 'n' }] }],
    [
      'a dropped note with a fractional cardId',
      { ...landed, droppedNotes: [{ cardName: 'X', note: 'n', cardId: 1.5 }] },
    ],
  ])('refuses a body the editor could not follow: %s', (_label, raw) => {
    expect(isListSaveAnswer(raw)).toBe(false)
  })
})
