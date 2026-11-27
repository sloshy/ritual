/**
 * Solid dev diagnostics in the Playwright suite: what counts as one, the
 * shrink-only allowlist, and the report file a `report`-mode run writes.
 *
 * The e2e servers bundle both SPAs from source with Solid's development build,
 * which prints each finding to the browser console as `[CODE] message`, then
 * an `in <App> › …` owner line and an `at src/…:line:col` source line. The
 * fixture in `./test.ts` collects them per test; `scripts/e2e-diagnostics.ts`
 * aggregates a report run and maintains the allowlist.
 *
 * Shared by the fixture (run by Playwright) and the script (run by Bun), so it
 * stays free of Playwright imports.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url))

/** The checked-in allowlist: project → code → the count the baseline run saw. */
export const ALLOWLIST_FILE = path.resolve(HELPERS_DIR, '../solid-diagnostics-allowlist.json')

/** Where a `report`-mode run's workers append what they saw (gitignored). */
export const REPORT_FILE = path.resolve(HELPERS_DIR, '../.solid-diagnostics-report.ndjson')

/** `RITUAL_E2E_DIAGNOSTICS=report`: fail nothing, append every finding to `REPORT_FILE`. */
export const DIAGNOSTICS_MODE_ENV = 'RITUAL_E2E_DIAGNOSTICS'

/** Pseudo-code for an uncaught page error (`weberror`), which includes unhandled rejections. */
export const PAGE_ERROR = 'PAGE_ERROR'

export type DiagnosticsMode = 'enforce' | 'report'

export function diagnosticsMode(): DiagnosticsMode {
  const raw = process.env[DIAGNOSTICS_MODE_ENV]
  if (raw === undefined || raw === '' || raw === 'enforce') return 'enforce'
  if (raw === 'report') return 'report'
  throw new Error(
    `${DIAGNOSTICS_MODE_ENV} must be "report" or "enforce", got ${JSON.stringify(raw)}`,
  )
}

type DiagnosticDefinition = { code: string }

/** Every code Solid's dev runtime can report, read from the installed `solid-js`. */
function loadSolidCodes(): ReadonlySet<string> {
  const require = createRequire(import.meta.url)
  const packageJson = require.resolve('solid-js/package.json')
  const file = path.join(path.dirname(packageJson), 'diagnostics.json')
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(parsed)) throw new Error(`${file}: expected an array of diagnostics`)
  const codes = new Set<string>()
  for (const entry of parsed as DiagnosticDefinition[]) {
    if (typeof entry.code !== 'string') throw new Error(`${file}: an entry has no code`)
    codes.add(entry.code)
  }
  return codes
}

export const SOLID_CODES: ReadonlySet<string> = loadSolidCodes()

/** Every code the fixture can report: Solid's own plus the pseudo-codes. */
export function isKnownCode(code: string): boolean {
  return code === PAGE_ERROR || SOLID_CODES.has(code)
}

/**
 * The attribution engine's codes that never fail a test and are never
 * allowlisted. Each is a verdict over a time threshold (a hold, a flight, a
 * fallback, a re-run window, a compute budget) or over a graph size the
 * suite's own data and pacing decide — so with 600 tests sharing a machine
 * they appear and vanish with load, and enforcing them would flake. A report
 * run still collects them, and `scripts/e2e-diagnostics.ts` lists them in a
 * section of their own: they are the worklist for the data-loading and
 * mutation work, not a regression gate. Every other code is structural (it
 * says what the code *is*) and is enforced like the rest.
 */
export const ADVISORY_CODES: ReadonlySet<string> = new Set([
  'SILENT_HOLD',
  'LONG_HOLD',
  'UNTRACKED_ASYNC_HANDLER',
  'ABANDONED_FLIGHTS',
  'FALLBACK_FLASH',
  'STACKED_HOLDS',
  'OPTIMISTIC_REVERTED',
  'ASYNC_WATERFALL',
  'HOT_SCOPE_RERUNS',
  'HOT_SCOPE_FANOUT',
  'HOT_SCOPE_TIME',
  'HUGE_FAN_OUT',
  'HUGE_FAN_IN',
  'WIDE_SCOPE_DEPS',
  'GRAPH_GROWTH',
  'WASTED_RECOMPUTE',
])

for (const code of ADVISORY_CODES) {
  // A renamed or retired code would otherwise silently become structural.
  if (!SOLID_CODES.has(code)) throw new Error(`ADVISORY_CODES: ${code} is not a Solid diagnostic`)
}

export function isAdvisory(code: string): boolean {
  return ADVISORY_CODES.has(code)
}

/**
 * The tag `src/ui/dev-attribution.ts` puts on a structured-channel finding it
 * forwards as `console.debug(tag, json)` (the same string; a unit test pins
 * them together, since importing that module here would evaluate it).
 */
export const STRUCTURED_DIAGNOSTIC_TAG = '[ritual:solid-structured]'

/** The global a page sets to ask a development bundle for the attribution engine. */
export const ATTRIBUTION_FLAG = '__ritualSolidAttribution__'

/** `RITUAL_E2E_ATTRIBUTION=0` turns the attribution engine off for an enforcing run. */
export const ATTRIBUTION_ENV = 'RITUAL_E2E_ATTRIBUTION'

/** A structured-channel finding, rendered like a console report. */
export type StructuredFinding = { code: string; text: string }

/** The structured event fields the fixture renders back into a console-shaped text. */
type StructuredEvent = {
  code?: unknown
  message?: unknown
  ownerPath?: unknown
  loc?: unknown
}

/**
 * A forwarded structured-channel event as `[CODE] message` text with the same
 * `in` / `at` lines a console report carries, so it groups the same way — or
 * the reason it is not one.
 */
export function parseStructuredEvent(json: string): StructuredFinding | string {
  let event: StructuredEvent
  try {
    event = JSON.parse(json) as StructuredEvent
  } catch {
    return 'not JSON'
  }
  if (typeof event.code !== 'string' || !SOLID_CODES.has(event.code)) return 'no Solid code'
  const message = typeof event.message === 'string' ? event.message : ''
  let text = message.startsWith(`[${event.code}]`) ? message : `[${event.code}] ${message}`
  if (Array.isArray(event.ownerPath)) text += `\n  in ${event.ownerPath.join(' › ')}`
  if (typeof event.loc === 'string') text += `\n  at ${event.loc}`
  return { code: event.code, text }
}

const CODE_PREFIX = /^\[([A-Z][A-Z0-9_]*)\]/

/**
 * The two-line footer the runtime appends to the first report of each code
 * (the docs page, then the repair guide). For a code the runtime throws
 * instead of logging, it arrives as a console entry of its own.
 */
const FOOTER_LINE = /^\[[A-Z][A-Z0-9_]*\] (?:what it means and how to fix it:|agent repair guide:)/

/**
 * The Solid code a console line or thrown message opens with, or undefined
 * when it is not one — a standalone footer included, which is guidance about
 * a finding already counted, not a finding.
 */
export function solidCodeOf(text: string): string | undefined {
  const trimmed = text.trimStart()
  if (FOOTER_LINE.test(trimmed)) return undefined
  const code = CODE_PREFIX.exec(trimmed)?.[1]
  return code !== undefined && SOLID_CODES.has(code) ? code : undefined
}

/**
 * The text with the page origin dropped from its `at` line, so a report from
 * one port groups with a report from another: the runtime prints the
 * location as `http://localhost:3456/src/…` in a browser. The footer lines go
 * too: they are the same for every finding of a code.
 */
export function normalizeText(text: string): string {
  return text
    .replace(/\bhttps?:\/\/(?:localhost|127\.0\.0\.1):\d+\//g, '')
    .split('\n')
    .filter((line) => !FOOTER_LINE.test(line.trimStart()))
    .join('\n')
}

/**
 * What a finding is grouped by: its `at` location when the build wrote one,
 * else its owner path, else its first line with the fixture's `via` stack
 * names, else its first line alone. Each falls back to the next so a
 * finding with no attribution still groups by message.
 */
export function locationKey(text: string): string {
  const lines = normalizeText(text).split('\n')
  const at = lines.find((line) => line.trimStart().startsWith('at '))
  if (at !== undefined) return at.trim()
  const owner = lines.find((line) => line.trimStart().startsWith('in '))
  if (owner !== undefined) return owner.trim()
  // The fixture's stand-in for an unlocated report: the stack's function names.
  const via = lines.find((line) => line.trimStart().startsWith('via '))
  if (via !== undefined) {
    // The innermost three app frames: deeper callers split one site into many.
    const frames = via.trim().slice('via '.length).split(' ← ').slice(0, 3)
    return `${(lines[0] ?? '').slice(0, 120)} via ${frames.join(' ← ')}`
  }
  return (lines[0] ?? '').slice(0, 200)
}

/** One location's findings within one test. */
export type LocationCount = {
  key: string
  count: number
  /** The first finding's text at this location, normalised and truncated. */
  example: string
}

/** One code's findings within one test. */
export type CodeFindings = {
  code: string
  count: number
  locations: LocationCount[]
}

/** One report-file line: a test and what it saw (an empty `codes` still counts the test). */
export type ReportRecord = {
  project: string
  file: string
  title: string
  codes: CodeFindings[]
  /**
   * Findings the attribution engine reported on Solid's structured channel
   * only (`info` severity, below the console thresholds). Report runs only;
   * kept apart from `codes`, which is what the console showed.
   */
  structured: CodeFindings[]
  /** Codes the test allowed for itself with `allowDiagnostics`; excluded from the allowlist. */
  allowed: string[]
}

/** Per-test collector: counts findings by code and location, keeping one example of each. */
export class FindingCollector {
  private readonly byCode = new Map<string, Map<string, LocationCount>>()
  private readonly firstText = new Map<string, string>()

  add(code: string, text: string): void {
    let locations = this.byCode.get(code)
    if (locations === undefined) {
      locations = new Map()
      this.byCode.set(code, locations)
      this.firstText.set(code, text)
    }
    // A page error's stack points into the bundle; its message is what names it.
    const key =
      code === PAGE_ERROR
        ? (normalizeText(text).split('\n')[0] ?? '').slice(0, 200)
        : locationKey(text)
    const existing = locations.get(key)
    if (existing !== undefined) existing.count++
    else locations.set(key, { key, count: 1, example: normalizeText(text).slice(0, 1_200) })
  }

  findings(): CodeFindings[] {
    return [...this.byCode].map(([code, locations]) => ({
      code,
      count: [...locations.values()].reduce((sum, location) => sum + location.count, 0),
      locations: [...locations.values()],
    }))
  }

  /** The first message seen for `code`, unnormalised (its `at` line stays clickable). */
  first(code: string): string | undefined {
    return this.firstText.get(code)
  }
}

/** Project → code → the count the baseline run saw. Only the keys are enforced. */
export type Allowlist = Record<string, Record<string, number>>

/** The allowlist as parsed, or the reason it is malformed. */
export function parseAllowlist(raw: string): Allowlist | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return `not JSON (${error instanceof Error ? error.message : String(error)})`
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'expected an object keyed by Playwright project'
  }
  const allowlist: Allowlist = {}
  for (const [project, codes] of Object.entries(parsed as Record<string, unknown>)) {
    if (project.startsWith('$')) continue
    if (typeof codes !== 'object' || codes === null || Array.isArray(codes)) {
      return `project ${JSON.stringify(project)}: expected an object keyed by code`
    }
    const entry: Record<string, number> = {}
    for (const [code, count] of Object.entries(codes as Record<string, unknown>)) {
      if (!isKnownCode(code)) return `project ${JSON.stringify(project)}: unknown code ${code}`
      if (isAdvisory(code)) {
        return `project ${JSON.stringify(project)}: ${code} is advisory and is never allowlisted`
      }
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        return `project ${JSON.stringify(project)}, code ${code}: expected a count`
      }
      entry[code] = count
    }
    allowlist[project] = entry
  }
  return allowlist
}

/** Read the checked-in allowlist; a missing file is an empty one, a malformed one throws. */
export function readAllowlist(file: string = ALLOWLIST_FILE): Allowlist {
  if (!fs.existsSync(file)) return {}
  const parsed = parseAllowlist(fs.readFileSync(file, 'utf8'))
  if (typeof parsed === 'string') throw new Error(`${file} is malformed: ${parsed}`)
  return parsed
}

/** The note kept at the top of the allowlist file. */
export const ALLOWLIST_COMMENT =
  'Solid dev diagnostics the e2e suite tolerates, per Playwright project. Only the keys are enforced (the numbers are what the last baseline run counted). It only shrinks; regenerate with `bun run scripts/e2e-diagnostics.ts --write` after a report run (RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e).'

/** The allowlist file's text: sorted, with the note first. */
export function serializeAllowlist(allowlist: Allowlist): string {
  const sorted: Record<string, unknown> = { $comment: ALLOWLIST_COMMENT }
  for (const project of Object.keys(allowlist).sort()) {
    const codes = allowlist[project] ?? {}
    const entry: Record<string, number> = {}
    for (const code of Object.keys(codes).sort()) entry[code] = codes[code] ?? 0
    sorted[project] = entry
  }
  return `${JSON.stringify(sorted, null, 2)}\n`
}
