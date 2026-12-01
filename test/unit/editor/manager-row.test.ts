import { describe, expect, test } from 'bun:test'
import { sameManagerRow } from '../../../src/editor/manager-row'

describe('sameManagerRow', () => {
  test('rows with the same name and count are the same', () => {
    expect(sameManagerRow({ name: 'Main', count: 3 }, { name: 'Main', count: 3 })).toBe(true)
  })

  test('a different count or name is not', () => {
    expect(sameManagerRow({ name: 'Main', count: 3 }, { name: 'Main', count: 4 })).toBe(false)
    expect(sameManagerRow({ name: 'Main', count: 3 }, { name: 'Side', count: 3 })).toBe(false)
  })
})
