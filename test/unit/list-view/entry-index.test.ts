import { describe, test, expect } from 'bun:test'
import { entryAtModalKey, entryCardKey } from '../../../src/list-view/entry-index'
import { makeCardData } from '../../test-utils'

describe('entryCardKey', () => {
  test("a flat page's row key is the position of the entry the tile shows", () => {
    // Two copies of one printing share name, set and (after a removal and an
    // add) even file order; only the position tells their tiles apart.
    const line = { name: 'Sol Ring' }
    const first = {
      ...makeCardData({ name: 'Sol Ring', fileOrder: 1 }),
      entryIndex: 0,
      entry: line,
      cardIds: [],
    }
    const second = {
      ...makeCardData({ name: 'Sol Ring', fileOrder: 1 }),
      entryIndex: 1,
      entry: line,
      cardIds: [],
    }
    expect(entryCardKey(first)).toBe(0)
    expect(entryCardKey(second)).toBe(1)
  })
})

describe('entryAtModalKey', () => {
  const list = ['a', 'b', 'c']

  test('the key is the entry position in the page list', () => {
    expect(entryAtModalKey(list, '1')).toBe('b')
  })

  test('a closed modal names no entry', () => {
    expect(entryAtModalKey(list, null)).toBeUndefined()
  })

  test('a key that is not a position at all answers undefined, not the wrong line', () => {
    expect(entryAtModalKey(list, 'abc')).toBeUndefined()
    expect(entryAtModalKey(list, '')).toBeUndefined()
  })

  test('a position that is no longer there answers undefined', () => {
    expect(entryAtModalKey(list, '9')).toBeUndefined()
    expect(entryAtModalKey([], '0')).toBeUndefined()
  })
})
