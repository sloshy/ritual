import { describe, expect, test } from 'bun:test'
import { cappedCandidateLines, MAX_LISTED_CANDIDATES } from '../../src/util/capped-list'

describe('cappedCandidateLines', () => {
  const items = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1)

  test('shows every item when there are exactly as many as the cap', () => {
    expect(MAX_LISTED_CANDIDATES).toBe(10)
    const lines = cappedCandidateLines(items(10), (n) => `item ${n}`)
    expect(lines).toHaveLength(10)
    expect(lines.at(-1)).toBe('item 10')
  })

  test('one past the cap shows the cap, then counts the rest', () => {
    const lines = cappedCandidateLines(items(11), (n) => `item ${n}`)
    expect(lines).toHaveLength(11)
    expect(lines[9]).toBe('item 10')
    expect(lines[10]).toBe('  ... and 1 more')
  })
})
