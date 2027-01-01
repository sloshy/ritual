import { describe, expect, test } from 'bun:test'
import { savedStatus } from '../../../src/editor/commit'

describe('savedStatus', () => {
  const landed = {
    kind: 'saved',
    contentHash: 'h',
    linesCombined: [],
    assignedIds: [],
    hasUnnamedLine: false,
    prunedCategories: [],
  } as const

  test('the plain success when the save had nothing more to say', () => {
    expect(savedStatus({ ...landed, notices: {} })).toEqual({
      kind: 'key',
      key: 'ui.editor.saveSuccess',
      params: undefined,
    })
  })

  test('the notices, held as data, when it did', () => {
    const notices = { prunedCategories: ['Sol Ring'] }
    expect(savedStatus({ ...landed, notices })).toEqual({ kind: 'saved', notices })
  })
})
