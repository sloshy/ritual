import { describe, expect, test } from 'bun:test'
import { sameFields, sameItems } from '../../../src/ui/equals'

describe('sameItems', () => {
  test('two fresh arrays with the same elements in the same order are equal', () => {
    const card = { name: 'Sol Ring' }
    expect(sameItems(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameItems([card], [card])).toBe(true)
    expect(sameItems([], [])).toBe(true)
  })

  test('a different length, order or element is a change', () => {
    expect(sameItems(['a', 'b'], ['a'])).toBe(false)
    expect(sameItems(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameItems(['a', 'b'], ['a', 'c'])).toBe(false)
  })

  test('objects compare by identity, not by fields', () => {
    expect(sameItems([{ name: 'Sol Ring' }], [{ name: 'Sol Ring' }])).toBe(false)
  })

  test('elements compare with Object.is', () => {
    expect(sameItems([Number.NaN], [Number.NaN])).toBe(true)
    expect(sameItems([0], [-0])).toBe(false)
  })
})

describe('sameItems with a comparator', () => {
  type Row = { slug: string; count: number }
  const sameRow = (x: Row, y: Row): boolean => x.slug === y.slug && x.count === y.count

  test('rebuilt objects with equal fields are equal under the comparator', () => {
    expect(sameItems([{ slug: 'a', count: 1 }], [{ slug: 'a', count: 1 }], sameRow)).toBe(true)
  })

  test('a field the comparator reads, or the length, is a change', () => {
    expect(sameItems([{ slug: 'a', count: 1 }], [{ slug: 'a', count: 2 }], sameRow)).toBe(false)
    expect(sameItems([{ slug: 'a', count: 1 }], [], sameRow)).toBe(false)
  })
})

describe('sameFields', () => {
  type Row = { slug: string; tags: readonly string[] }
  const sameRow = sameFields<Row>({ slug: Object.is, tags: (a, b) => sameItems(a, b) })

  test('the same object is equal without comparing a field', () => {
    let compared = 0
    const counted = sameFields<Row>({
      slug: (a, b) => (compared++, a === b),
      tags: (a, b) => (compared++, a === b),
    })
    const row: Row = { slug: 'a', tags: [] }
    expect(counted(row, row)).toBe(true)
    expect(compared).toBe(0)
  })

  test('two objects are equal when every field’s comparison holds', () => {
    expect(sameRow({ slug: 'a', tags: ['x'] }, { slug: 'a', tags: ['x'] })).toBe(true)
  })

  test('one field that differs is a change', () => {
    expect(sameRow({ slug: 'a', tags: ['x'] }, { slug: 'b', tags: ['x'] })).toBe(false)
    expect(sameRow({ slug: 'a', tags: ['x'] }, { slug: 'a', tags: ['y'] })).toBe(false)
  })
})
