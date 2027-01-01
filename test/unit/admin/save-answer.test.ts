import { describe, expect, it } from 'bun:test'
import { isListSaveAnswer } from '../../../src/admin/site/save-answer'

describe('isListSaveAnswer', () => {
  const assigned = { placeholder: -1, cardId: 3 }
  const combine = { cardName: 'Bolt', section: 'Main', survivorId: 1, foldedId: 2, quantity: 1 }
  /** A landed answer with nothing optional: each row below varies one field of it. */
  const landed = { success: true, contentHash: 'h' }

  it('accepts a landed answer', () => {
    expect(
      isListSaveAnswer({
        ...landed,
        assignedIds: [assigned],
        linesCombined: [combine],
        categoryWarnings: ['Sidecar unreadable.'],
        prunedCategories: ['X'],
      }),
    ).toBe(true)
  })

  it.each([
    ['its lists absent: only what is sent is checked', landed],
    ['effects', { ...landed, effects: [{ action: 'added', cardId: 3, name: 'Opt', quantity: 1 }] }],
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
    ['an effect with a string cardId', { ...landed, effects: [{ action: 'added', cardId: '3' }] }],
    ['a copy apart without its line', { ...landed, copiesApart: [{ named: 1 }] }],
    ['assigned ids that are not a list', { ...landed, assignedIds: {} }],
    ['an assigned id that is a string', { ...landed, assignedIds: [{ ...assigned, cardId: '3' }] }],
    ['an assigned id that is not an &N', { ...landed, assignedIds: [{ ...assigned, cardId: -3 }] }],
    [
      'a placeholder that could be an &N',
      { ...landed, assignedIds: [{ ...assigned, placeholder: 1 }] },
    ],
    [
      'a combined line with a fractional foldedId',
      { ...landed, linesCombined: [{ ...combine, foldedId: 2.5 }] },
    ],
    ['a pruned category that is not a string', { ...landed, prunedCategories: [1] }],
    ['category warnings that are not a list', { ...landed, categoryWarnings: 'bad' }],
    ['a category warning that is not a string', { ...landed, categoryWarnings: [1] }],
  ])('refuses a body the editor could not follow: %s', (_label, raw) => {
    expect(isListSaveAnswer(raw)).toBe(false)
  })
})
