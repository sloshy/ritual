import { describe, expect, test } from 'bun:test'
import { OWN_PRINTING, movePrintingOf, moveStepOf } from '../../../src/editor/move-printing'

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

describe('movePrintingOf', () => {
  // A collection line with no language token holds `en` once loaded; the
  // move records it as the line was written: no language.
  const bareLine = {
    set: 'lea',
    collectorNumber: '161',
    finish: 'nonfoil',
    condition: 'NM',
    language: 'en',
  } as const

  test('the line’s own printing records English as no language', () => {
    expect(movePrintingOf(bareLine, OWN_PRINTING)).toEqual({
      set: 'lea',
      collectorNumber: '161',
      finish: 'nonfoil',
      condition: 'NM',
      language: undefined,
    })
  })

  test('a pick with no language of its own takes the line’s, English as none', () => {
    const picked = movePrintingOf(bareLine, {
      kind: 'picked',
      tuple: { set: 'm10', collectorNumber: '146', finish: 'foil' },
    })
    expect(picked).toEqual({
      set: 'm10',
      collectorNumber: '146',
      finish: 'foil',
      condition: 'NM',
      language: undefined,
    })
  })

  test('a line in another language keeps it, and a pick’s own language wins', () => {
    const japanese = { ...bareLine, language: 'ja' } as const
    expect(movePrintingOf(japanese, OWN_PRINTING).language).toBe('ja')
    const picked = movePrintingOf(japanese, {
      kind: 'picked',
      tuple: { set: 'war', collectorNumber: '1', finish: 'nonfoil', language: 'de' },
    })
    expect(picked.language).toBe('de')
  })
})
