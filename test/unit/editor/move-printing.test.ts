import { describe, expect, test } from 'bun:test'
import { moveStepOf } from '../../../src/editor/move-printing'

describe('moveStepOf', () => {
  test('a transaction that did not run is stale: the list changed since the move began', () => {
    expect(moveStepOf({ kind: 'not-run' })).toBe('stale')
  })

  test('a transaction that moved no copy is skipped', () => {
    expect(moveStepOf({ kind: 'ran', result: 0, published: false })).toBe('skipped')
  })

  test('a transaction that moved any copy is moved, part of a flat tile included', () => {
    expect(moveStepOf({ kind: 'ran', result: 1, published: true })).toBe('moved')
    expect(moveStepOf({ kind: 'ran', result: 3, published: true })).toBe('moved')
  })
})
