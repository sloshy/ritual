import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  ATTRIBUTION_FLAG as APP_FLAG,
  STRUCTURED_DIAGNOSTIC_TAG as APP_TAG,
} from '../../src/ui/dev-attribution'
import {
  ADVISORY_CODES,
  ALLOWLIST_COMMENT,
  ATTRIBUTION_FLAG,
  FOOTER_PHRASES,
  FindingCollector,
  PAGE_ERROR,
  STRUCTURED_DIAGNOSTIC_TAG,
  attributionRequested,
  diagnosticsMode,
  locationKey,
  normalizeText,
  parseAllowlist,
  parseStructuredEvent,
  serializeAllowlist,
  solidCodeOf,
  unexpectedFindings,
  type CodeFindings,
  type ReportRecord,
} from '../e2e/helpers/solid-diagnostics'
import {
  checkAllowlist,
  checkPassed,
  observedAllowlist,
  parseReport,
  parseReportLine,
  summarize,
} from '../e2e/helpers/diagnostics-report'

/**
 * The classification and parsing half of the e2e Solid diagnostics fixture
 * (`test/e2e/helpers/test.ts`) and of `scripts/e2e-diagnostics.ts`. That the
 * fixture really collects from every page is the e2e self-test's job
 * (`test/e2e/public-site/diagnostics-fixture.spec.ts`).
 */

/** A one-location finding of `code`, `count` times. */
function finding(code: string, count = 1, key = `at src/x.ts:${count}:1`): CodeFindings {
  return { code, count, locations: [{ key, count, example: `[${code}] x` }] }
}

/** A report line's record for `project` with `codes`, and `allowed` for the test itself. */
function record(
  project: string,
  codes: CodeFindings[],
  allowed: string[] = [],
  structured: CodeFindings[] = [],
): ReportRecord {
  return {
    project,
    file: 'a.spec.ts',
    title: 't',
    codes,
    structured,
    malformedStructured: 0,
    allowed,
  }
}

describe('the app and the fixture agree', () => {
  test('on the structured-channel tag and the attribution flag', () => {
    expect(STRUCTURED_DIAGNOSTIC_TAG).toBe(APP_TAG)
    expect(ATTRIBUTION_FLAG).toBe(APP_FLAG)
  })
})

describe('environment readers', () => {
  test('diagnosticsMode reads enforce/report and refuses anything else', () => {
    const previous = process.env.RITUAL_E2E_DIAGNOSTICS
    try {
      process.env.RITUAL_E2E_DIAGNOSTICS = 'report'
      expect(diagnosticsMode()).toBe('report')
      process.env.RITUAL_E2E_DIAGNOSTICS = ''
      expect(diagnosticsMode()).toBe('enforce')
      process.env.RITUAL_E2E_DIAGNOSTICS = 'loud'
      expect(() => diagnosticsMode()).toThrow('RITUAL_E2E_DIAGNOSTICS')
    } finally {
      if (previous === undefined) delete process.env.RITUAL_E2E_DIAGNOSTICS
      else process.env.RITUAL_E2E_DIAGNOSTICS = previous
    }
  })

  test.each([
    [undefined, true],
    ['', true],
    ['1', true],
    ['TRUE', true],
    ['0', false],
    ['false', false],
  ])('RITUAL_E2E_ATTRIBUTION=%p reads as %p', (raw, expected) => {
    expect(attributionRequested(raw)).toBe(expected)
  })

  test('RITUAL_E2E_ATTRIBUTION refuses a value it cannot read', () => {
    expect(() => attributionRequested('off')).toThrow('RITUAL_E2E_ATTRIBUTION')
  })
})

describe('console text', () => {
  test('a code opens a report; footer lines are not findings', () => {
    expect(solidCodeOf('[STRICT_READ_UNTRACKED] Reactive value read …')).toBe(
      'STRICT_READ_UNTRACKED',
    )
    for (const phrase of FOOTER_PHRASES) {
      expect(solidCodeOf(`[EFFECT_RELAY_TEAR] ${phrase} https://…`)).toBe(undefined)
    }
    expect(solidCodeOf('[NOT_A_SOLID_CODE] something')).toBe(undefined)
  })

  test('every footer phrase is one the installed runtime prints', () => {
    const require = createRequire(import.meta.url)
    const devBuild = path.join(
      path.dirname(require.resolve('solid-js/package.json')),
      'dist/solid.dev.js',
    )
    const source = fs.readFileSync(devBuild, 'utf8')
    for (const phrase of FOOTER_PHRASES) expect(source).toContain(`] ${phrase}`)
  })

  test('normalizeText drops the page origin, whatever the port or loopback host', () => {
    expect(normalizeText('x\n  at http://localhost:3456/src/a.tsx:1:2')).toBe(
      'x\n  at src/a.tsx:1:2',
    )
    expect(normalizeText('x\n  at http://127.0.0.1:8461/src/a.tsx:1:2')).toBe(
      'x\n  at src/a.tsx:1:2',
    )
  })

  test('normalizeText removes embedded footer lines', () => {
    const text = '[CODE_X] m\n  at src/a.ts:1:1\n[CODE_X] agent repair guide: node_modules/…'
    expect(normalizeText(text)).toBe('[CODE_X] m\n  at src/a.ts:1:1')
  })

  test('locationKey prefers at, then in, then the via frames, then the first line', () => {
    expect(locationKey('[A] m\n  in <App> › <Row>\n  at src/a.ts:1:1')).toBe('at src/a.ts:1:1')
    expect(locationKey('[A] m\n  in <App> › <Row>')).toBe('in <App> › <Row>')
    expect(locationKey('[A] m\n  via one ← two ← three ← four ← five')).toBe(
      '[A] m via one ← two ← three',
    )
    const long = `[A] ${'x'.repeat(300)}`
    expect(locationKey(long)).toBe(long.slice(0, 200))
  })
})

describe('FindingCollector', () => {
  test('groups by location, counts each, and keeps the first message unnormalised', () => {
    const collector = new FindingCollector()
    const first = '[STRICT_READ_UNTRACKED] a\n  at http://localhost:3456/src/a.ts:1:1'
    collector.add('STRICT_READ_UNTRACKED', first)
    collector.add(
      'STRICT_READ_UNTRACKED',
      '[STRICT_READ_UNTRACKED] b\n  at http://localhost:9/src/a.ts:1:1',
    )
    collector.add('STRICT_READ_UNTRACKED', '[STRICT_READ_UNTRACKED] c\n  at src/b.ts:2:2')
    const [only] = collector.findings()
    expect(only?.count).toBe(3)
    expect(only?.locations.map((location) => [location.key, location.count])).toEqual([
      ['at src/a.ts:1:1', 2],
      ['at src/b.ts:2:2', 1],
    ])
    expect(collector.first('STRICT_READ_UNTRACKED')).toBe(first)
  })

  test('keys a page error by its message, not its bundle stack', () => {
    const collector = new FindingCollector()
    collector.add(PAGE_ERROR, 'TypeError: boom\n    at f (http://localhost:3456/app.js:1:2)')
    collector.add(PAGE_ERROR, 'TypeError: boom\n    at g (http://localhost:3456/app.js:9:9)')
    expect(collector.findings()[0]?.locations.map((location) => location.key)).toEqual([
      'TypeError: boom',
    ])
  })
})

describe('the allowlist', () => {
  test.each([
    ['not json', 'not JSON'],
    ['[]', 'expected an object keyed by Playwright project'],
    ['{"admin":[]}', 'expected an object keyed by code'],
    ['{"admin":{"NOT_A_CODE":1}}', 'unknown code NOT_A_CODE'],
    ['{"admin":{"SILENT_HOLD":3}}', 'advisory'],
    ['{"admin":{"PAGE_ERROR":1}}', 'PAGE_ERROR is never allowlisted'],
    ['{"admin":{"EFFECT_RELAY_TEAR":-1}}', 'expected a count'],
    ['{"admin":{"EFFECT_RELAY_TEAR":1.5}}', 'expected a count'],
    ['{"admin":{"EFFECT_RELAY_TEAR":"3"}}', 'expected a count'],
  ])('refuses %p', (raw, reason) => {
    const parsed = parseAllowlist(raw)
    expect(typeof parsed).toBe('string')
    expect(parsed).toContain(reason)
  })

  test('skips $comment and keeps structural entries', () => {
    expect(parseAllowlist('{"$comment":"x","admin":{"EFFECT_RELAY_TEAR":3}}')).toEqual({
      admin: { EFFECT_RELAY_TEAR: 3 },
    })
  })

  test('serializes sorted, with the note first and a trailing newline, and parses back', () => {
    const allowlist = {
      zeta: { UNSTABLE_MEMO_OUTPUT: 2, EFFECT_RELAY_TEAR: 1 },
      admin: { STRICT_READ_UNTRACKED: 5 },
    }
    const text = serializeAllowlist(allowlist)
    expect(text.endsWith('}\n')).toBe(true)
    expect(Object.keys(JSON.parse(text) as object)).toEqual(['$comment', 'admin', 'zeta'])
    expect(Object.keys((JSON.parse(text) as Record<string, object>).zeta ?? {})).toEqual([
      'EFFECT_RELAY_TEAR',
      'UNSTABLE_MEMO_OUTPUT',
    ])
    expect((JSON.parse(text) as Record<string, string>).$comment).toBe(ALLOWLIST_COMMENT)
    expect(parseAllowlist(text)).toEqual(allowlist)
  })
})

describe('unexpectedFindings: what fails a test', () => {
  const entry = { STRICT_READ_UNTRACKED: 10 }

  test('an advisory code never fails, even unlisted', () => {
    expect(unexpectedFindings([finding('HOT_SCOPE_TIME')], undefined, [])).toEqual([])
  })

  test('a project-allowlisted code passes; an unlisted structural code fails', () => {
    const unexpected = unexpectedFindings(
      [finding('STRICT_READ_UNTRACKED'), finding('EFFECT_RELAY_TEAR')],
      entry,
      [],
    )
    expect(unexpected.map((found) => found.code)).toEqual(['EFFECT_RELAY_TEAR'])
  })

  test('a code the test allowed for itself passes', () => {
    expect(
      unexpectedFindings([finding('EFFECT_RELAY_TEAR')], entry, ['EFFECT_RELAY_TEAR']),
    ).toEqual([])
  })

  test('a page error fails unless the test allowed it, whatever the project entry says', () => {
    const pageError = [finding(PAGE_ERROR)]
    expect(unexpectedFindings(pageError, { [PAGE_ERROR]: 1 }, [])).toHaveLength(1)
    expect(unexpectedFindings(pageError, entry, [PAGE_ERROR])).toEqual([])
  })

  test('every advisory code is a real Solid code and none is structural', () => {
    expect(ADVISORY_CODES.size).toBe(16)
    expect(ADVISORY_CODES.has('EFFECT_RELAY_TEAR')).toBe(false)
  })
})

describe('structured-channel events', () => {
  test('render like a console report and group by their location', () => {
    const parsed = parseStructuredEvent(
      JSON.stringify({
        code: 'ASYNC_WATERFALL',
        severity: 'info',
        message: 'Two flights ran in sequence.',
        ownerPath: ['<App>', '<DeckPage>'],
        loc: 'src/site/DeckPage.tsx:12:3',
      }),
    )
    if (typeof parsed === 'string') throw new Error(parsed)
    expect(parsed.code).toBe('ASYNC_WATERFALL')
    expect(parsed.text).toBe(
      '[ASYNC_WATERFALL] Two flights ran in sequence.\n  in <App> › <DeckPage>\n  at src/site/DeckPage.tsx:12:3',
    )
    expect(locationKey(parsed.text)).toBe('at src/site/DeckPage.tsx:12:3')
  })

  test('keep a message that already opens with its code, and tolerate odd fields', () => {
    const tagged = parseStructuredEvent(
      '{"code":"EFFECT_RELAY_TEAR","message":"[EFFECT_RELAY_TEAR] m"}',
    )
    expect(typeof tagged !== 'string' && tagged.text).toBe('[EFFECT_RELAY_TEAR] m')
    const bare = parseStructuredEvent(
      '{"code":"EFFECT_RELAY_TEAR","message":3,"ownerPath":"<App>"}',
    )
    expect(typeof bare !== 'string' && bare.text).toBe('[EFFECT_RELAY_TEAR] ')
  })

  test.each([
    ['not json', 'not JSON'],
    ['null', 'not an object'],
    ['[1]', 'not an object'],
    ['"text"', 'not an object'],
    ['{"code":"NOPE"}', 'no Solid code'],
  ])('refuse %p', (json, reason) => {
    expect(parseStructuredEvent(json)).toBe(reason)
  })
})

describe('report aggregation', () => {
  test('a report line must be a whole record; a torn one is named by line number', () => {
    expect(parseReportLine('{"project":"admin"')).toContain('not JSON')
    expect(parseReportLine('{"project":"admin"}')).toBe('no file')
    const good = JSON.stringify(record('admin', [finding('EFFECT_RELAY_TEAR')]))
    const { records, problems } = parseReport(`${good}\n{"torn\n\n${good}\n`)
    expect(records).toHaveLength(2)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^report:2: not JSON/)
  })

  test('summarize splits structural, page errors, advisory and structured, minus test-allowed', () => {
    const projects = summarize([
      record(
        'admin',
        [
          finding('EFFECT_RELAY_TEAR', 2),
          finding(PAGE_ERROR),
          finding('HOT_SCOPE_TIME'),
          finding('UNSTABLE_MEMO_OUTPUT'),
        ],
        ['UNSTABLE_MEMO_OUTPUT'],
        [finding('EFFECT_RELAY_TEAR', 3)],
      ),
      record('admin', [finding('EFFECT_RELAY_TEAR', 1, 'at src/y.ts:1:1')]),
    ])
    const admin = projects.get('admin')
    expect(admin?.tests).toBe(2)
    expect([...(admin?.codes.keys() ?? [])]).toEqual(['EFFECT_RELAY_TEAR'])
    expect(admin?.codes.get('EFFECT_RELAY_TEAR')?.count).toBe(3)
    expect(admin?.codes.get('EFFECT_RELAY_TEAR')?.tests).toBe(2)
    expect(admin?.codes.get('EFFECT_RELAY_TEAR')?.locations.size).toBe(2)
    expect([...(admin?.pageErrors.keys() ?? [])]).toEqual([PAGE_ERROR])
    expect([...(admin?.advisory.keys() ?? [])]).toEqual(['HOT_SCOPE_TIME'])
    expect(admin?.structured.get('EFFECT_RELAY_TEAR')?.count).toBe(3)
  })

  test('the observed allowlist writes structural codes only and keeps unrun projects', () => {
    const projects = summarize([
      record('admin', [
        finding('EFFECT_RELAY_TEAR', 2),
        finding(PAGE_ERROR),
        finding('HOT_SCOPE_TIME'),
      ]),
    ])
    const previous = {
      admin: { STRICT_READ_UNTRACKED: 9 },
      'public-site': { EFFECT_RELAY_TEAR: 4 },
    }
    expect(observedAllowlist(projects, previous)).toEqual({
      admin: { EFFECT_RELAY_TEAR: 2 },
      'public-site': { EFFECT_RELAY_TEAR: 4 },
    })
  })

  test('check reports stale, missing, unrun projects and any page error', () => {
    const projects = summarize([
      record('admin', [finding('EFFECT_RELAY_TEAR'), finding(PAGE_ERROR, 2)]),
    ])
    const result = checkAllowlist(projects, {
      admin: { STRICT_READ_UNTRACKED: 1 },
      'public-site': { EFFECT_RELAY_TEAR: 1 },
    })
    expect(result).toEqual({
      stale: ['admin STRICT_READ_UNTRACKED'],
      missing: ['admin EFFECT_RELAY_TEAR'],
      unrun: ['public-site'],
      pageErrors: ['admin ×2'],
    })
    expect(checkPassed(result)).toBe(false)
  })

  test('check passes when the allowlist matches and nothing else was seen', () => {
    const projects = summarize([
      record('admin', [finding('EFFECT_RELAY_TEAR'), finding('HOT_SCOPE_TIME')]),
      record('mcp-oauth', []),
    ])
    expect(checkPassed(checkAllowlist(projects, { admin: { EFFECT_RELAY_TEAR: 1 } }))).toBe(true)
  })
})
