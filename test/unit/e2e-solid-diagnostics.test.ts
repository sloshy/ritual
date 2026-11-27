import { describe, expect, test } from 'bun:test'
import { STRUCTURED_DIAGNOSTIC_TAG as APP_TAG } from '../../src/ui/dev-attribution'
import {
  ADVISORY_CODES,
  STRUCTURED_DIAGNOSTIC_TAG,
  locationKey,
  parseAllowlist,
  parseStructuredEvent,
  solidCodeOf,
} from '../e2e/helpers/solid-diagnostics'

/**
 * The classification and parsing half of the e2e Solid diagnostics fixture
 * (`test/e2e/helpers/test.ts`). The fixture itself is exercised by every
 * Playwright run; what is pinned here is what a run cannot show by passing.
 */
describe('e2e Solid diagnostics', () => {
  test('the app and the fixture agree on the structured-channel tag', () => {
    expect(STRUCTURED_DIAGNOSTIC_TAG).toBe(APP_TAG)
  })

  test('a code opens a report; the once-per-code footer is not a finding', () => {
    expect(solidCodeOf('[STRICT_READ_UNTRACKED] Reactive value read …')).toBe(
      'STRICT_READ_UNTRACKED',
    )
    expect(solidCodeOf('[STRICT_READ_UNTRACKED] what it means and how to fix it: https://…')).toBe(
      undefined,
    )
    expect(solidCodeOf('[NOT_A_SOLID_CODE] something')).toBe(undefined)
  })

  test('an advisory code is refused by the allowlist; a structural one is kept', () => {
    expect(parseAllowlist('{"admin":{"SILENT_HOLD":3}}')).toContain('advisory')
    expect(parseAllowlist('{"admin":{"EFFECT_RELAY_TEAR":3}}')).toEqual({
      admin: { EFFECT_RELAY_TEAR: 3 },
    })
    expect(ADVISORY_CODES.has('EFFECT_RELAY_TEAR')).toBe(false)
  })

  test('a structured event renders like a console report and groups by its location', () => {
    const finding = parseStructuredEvent(
      JSON.stringify({
        code: 'ASYNC_WATERFALL',
        severity: 'info',
        message: 'Two flights ran in sequence.',
        ownerPath: ['<App>', '<DeckPage>'],
        loc: 'src/site/DeckPage.tsx:12:3',
      }),
    )
    if (typeof finding === 'string') throw new Error(finding)
    expect(finding.code).toBe('ASYNC_WATERFALL')
    expect(finding.text).toBe(
      '[ASYNC_WATERFALL] Two flights ran in sequence.\n  in <App> › <DeckPage>\n  at src/site/DeckPage.tsx:12:3',
    )
    expect(locationKey(finding.text)).toBe('at src/site/DeckPage.tsx:12:3')
    expect(parseStructuredEvent('{"code":"NOPE"}')).toBe('no Solid code')
    expect(parseStructuredEvent('not json')).toBe('not JSON')
  })
})
