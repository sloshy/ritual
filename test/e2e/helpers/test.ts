/**
 * The suite's `test` and `expect`. Every spec and helper under `test/e2e`
 * imports them from here, never from `@playwright/test` (lint enforces it), so
 * every test runs with the Solid diagnostics guard below. Types still come from
 * `@playwright/test`.
 *
 * The guard is an auto fixture. For every browser context the test uses — its
 * own `context`, and any it opens with `browser.newContext()`, popups and new
 * pages included — it collects the console lines that are Solid dev
 * diagnostics (`[CODE] …`, codes read from `solid-js/diagnostics.json`) and the
 * uncaught page errors, unhandled promise rejections among them, which count
 * under the pseudo-code `PAGE_ERROR`. At teardown it fails the test when a code
 * that is on neither the project's allowlist
 * (`test/e2e/solid-diagnostics-allowlist.json`, which only shrinks) nor the
 * test's own `allowDiagnostics` was reported.
 *
 * Every page also asks the dev bundle for Solid's attribution engine
 * (`src/ui/dev-attribution.ts`), which adds the attribution-only codes. Its
 * structural ones (`EFFECT_RELAY_TEAR`, `UNSTABLE_LIST_IDENTITY`, …) are
 * enforced like the rest; its timing verdicts (`ADVISORY_CODES` in
 * `./solid-diagnostics.ts`) are collected by report runs and never fail a test.
 *
 * A test that provokes a finding on purpose opts out of that one code:
 *
 *   test.use({ allowDiagnostics: ['PAGE_ERROR'] })
 *
 * `RITUAL_E2E_DIAGNOSTICS=report` fails nothing and appends what each test saw
 * to the report file instead; `scripts/e2e-diagnostics.ts` aggregates it. A
 * report run also collects the findings the engine reports on Solid's
 * structured channel only (`info` severity), apart from the console ones.
 */
import fs from 'node:fs'
import {
  test as base,
  expect,
  type BrowserContext,
  type ConsoleMessage,
  type TestInfo,
  type WebError,
} from '@playwright/test'
import {
  ALLOWLIST_FILE,
  ATTRIBUTION_ENV,
  ATTRIBUTION_FLAG,
  FindingCollector,
  PAGE_ERROR,
  REPORT_FILE,
  STRUCTURED_DIAGNOSTIC_TAG,
  attributionRequested,
  diagnosticsMode,
  isAdvisory,
  isKnownCode,
  parseStructuredEvent,
  readAllowlist,
  solidCodeOf,
  unexpectedFindings,
  type CodeFindings,
  type ReportRecord,
} from './solid-diagnostics'

export { expect }
export { FindingCollector }

export type DiagnosticsOptions = {
  /**
   * Codes this test may report (a structural Solid code or `PAGE_ERROR`),
   * beside the project's allowlist. Advisory codes never fail a test, so
   * naming one here is refused.
   */
  allowDiagnostics: readonly string[]
}

type DiagnosticsFixtures = {
  /** What the test's pages reported so far; a self-test asserts through it. */
  solidDiagnostics: FindingCollector
}

const MODE = diagnosticsMode()
const ALLOWLIST = readAllowlist()

/**
 * Whether pages ask for Solid's attribution engine: always in a report run,
 * and in an enforcing run unless `RITUAL_E2E_ATTRIBUTION=0`.
 */
const ATTRIBUTION: boolean = MODE === 'report' || attributionRequested()

/** The init script's argument (see `preparePage`). */
type PageRequest = { flag: string; structured: boolean; attribution: boolean }

/** Console types a Solid report can arrive as (`console.warn` / `console.error`). */
const REPORTED_TYPES: ReadonlySet<string> = new Set(['warning', 'error'])

/**
 * The one init script every page runs before its own: it sets the attribution
 * request (one script, so a context can never get one half without the
 * other), and tags reports the runtime could not locate. A report the runtime could not locate
 * (no `at` line: an effect callback runs with no owner, so neither an owner
 * path nor a location reaches it) gets a `via` line instead: the function
 * names on the stack of the `console.warn` / `console.error` call, innermost
 * first. The dev bundle is not minified, so they are the source's own names
 * (`DeckPage`, `useListPage`, …) beside Solid's internals.
 */
function preparePage({ flag, structured, attribution }: PageRequest): void {
  // Asks the dev bundle for Solid's attribution engine (see `src/ui/dev-attribution.ts`).
  if (attribution) (globalThis as Record<string, unknown>)[flag] = { structured }

  const frameName = /^\s*at (?:async )?([^\s(]+)/
  // Solid's own frames between the read and the app code, and its scheduler
  // frames below the app code: dropped, so the line names the app.
  const runtimeFrame =
    /^(?:(?:Object\.)?reportDiagnostic|emitFinding|devCheck|warnStrictReadUntracked|read|nodeValue|TargetShape\.\w+|Proxy\.\w+|Object\._effectFn|runEffect|runQueue|runTop|flush|GlobalQueue\.\w+|Queue\.\w+|finalizePureQueue|schedule|emitDiagnostic)$/
  for (const method of ['warn', 'error'] as const) {
    const original = console[method].bind(console)
    console[method] = (...args: unknown[]): void => {
      const [first] = args
      if (
        typeof first === 'string' &&
        /^\[[A-Z][A-Z0-9_]*\] /.test(first) &&
        !first.includes('\n  at ')
      ) {
        const names: string[] = []
        for (const line of (new Error().stack ?? '').split('\n').slice(2)) {
          const name = frameName.exec(line)?.[1]
          if (name === undefined || runtimeFrame.test(name)) continue
          if (name === names[names.length - 1]) continue
          names.push(name)
          if (names.length === 8) break
        }
        if (names.length > 0) args[0] = `${first}\n  via ${names.join(' ← ')}`
      }
      original(...args)
    }
  }
}

/** The teardown failure: each unexpected code with its count, its locations and first message. */
function describeUnexpected(
  project: string,
  unexpected: CodeFindings[],
  collector: FindingCollector,
): string {
  const lines = [
    `Solid dev diagnostics not on the allowlist for project "${project}" (${ALLOWLIST_FILE}).`,
    'Fix the cause (node_modules/solid-js/skills/reactivity-diagnostics/SKILL.md has one section per code);',
    "a test that provokes one on purpose opts out with test.use({ allowDiagnostics: ['CODE'] }).",
    `Attribution-only codes go away with ${ATTRIBUTION_ENV}=0, which helps tell them from the plain dev build's.`,
  ]
  for (const finding of unexpected) {
    lines.push('', `${finding.code} ×${finding.count}:`)
    const locations = [...finding.locations].sort((a, b) => b.count - a.count)
    for (const location of locations) lines.push(`  ${location.count}× ${location.key}`)
    lines.push('  first message:')
    const first = collector.first(finding.code) ?? ''
    for (const line of first.split('\n').slice(0, 12)) lines.push(`    ${line}`)
  }
  return lines.join('\n')
}

function checkAllowDiagnostics(allowDiagnostics: readonly string[]): void {
  for (const code of allowDiagnostics) {
    if (!isKnownCode(code)) throw new Error(`allowDiagnostics: unknown code ${code}`)
    if (isAdvisory(code)) {
      throw new Error(`allowDiagnostics: ${code} is advisory and never fails a test; drop it`)
    }
  }
}

function recordReport(
  testInfo: TestInfo,
  findings: CodeFindings[],
  structured: CodeFindings[],
  malformedStructured: number,
  allowDiagnostics: readonly string[],
): void {
  const record: ReportRecord = {
    project: testInfo.project.name,
    file: testInfo.titlePath[0] ?? testInfo.file,
    title: testInfo.titlePath.slice(1).join(' › '),
    codes: findings,
    structured,
    malformedStructured,
    allowed: allowDiagnostics,
  }
  fs.appendFileSync(REPORT_FILE, `${JSON.stringify(record)}\n`)
}

export const test = base.extend<DiagnosticsOptions & DiagnosticsFixtures>({
  allowDiagnostics: [[], { option: true }],

  solidDiagnostics: [
    async ({ browser, context, allowDiagnostics }, use, testInfo) => {
      checkAllowDiagnostics(allowDiagnostics)
      const collector = new FindingCollector()
      const structured = new FindingCollector()
      let malformedStructured = 0
      const onConsole = (message: ConsoleMessage): void => {
        if (message.type() === 'debug') {
          const text = message.text()
          if (!text.startsWith(`${STRUCTURED_DIAGNOSTIC_TAG} `)) return
          const finding = parseStructuredEvent(text.slice(STRUCTURED_DIAGNOSTIC_TAG.length + 1))
          if (typeof finding === 'string') malformedStructured++
          else structured.add(finding.code, finding.text)
          return
        }
        if (!REPORTED_TYPES.has(message.type())) return
        const text = message.text()
        const code = solidCodeOf(text)
        if (code !== undefined) collector.add(code, text)
      }
      const onWebError = (webError: WebError): void => {
        const error = webError.error()
        // A diagnostic the runtime throws instead of logging keeps its own code.
        collector.add(solidCodeOf(error.message) ?? PAGE_ERROR, error.stack ?? error.message)
      }
      const request: PageRequest = {
        flag: ATTRIBUTION_FLAG,
        structured: MODE === 'report',
        attribution: ATTRIBUTION,
      }
      const watched = new Set<BrowserContext>()
      // A context the test opens mid-test gets its init script asynchronously;
      // the promise is kept and awaited at teardown so a failure surfaces.
      const preparing: Promise<unknown>[] = []
      const watch = (watchedContext: BrowserContext): void => {
        if (watched.has(watchedContext)) return
        watched.add(watchedContext)
        watchedContext.on('console', onConsole)
        watchedContext.on('weberror', onWebError)
        if (watchedContext !== context) {
          preparing.push(watchedContext.addInitScript(preparePage, request))
        }
      }
      await context.addInitScript(preparePage, request)
      watch(context)
      browser.on('context', watch)
      try {
        await use(collector)
      } finally {
        browser.off('context', watch)
        await Promise.all(preparing.map((promise) => promise.catch(() => {})))
        // Console events are delivered asynchronously: one round trip per live
        // page lets the ones already sent arrive before the listeners go.
        await Promise.all(
          [...watched]
            .flatMap((watchedContext) => watchedContext.pages())
            .map((page) => page.evaluate(() => 0).catch(() => {})),
        )
        for (const watchedContext of watched) {
          watchedContext.off('console', onConsole)
          watchedContext.off('weberror', onWebError)
        }
      }

      if (testInfo.status === 'skipped') return
      const findings = collector.findings()
      if (MODE === 'report') {
        recordReport(
          testInfo,
          findings,
          structured.findings(),
          malformedStructured,
          allowDiagnostics,
        )
        return
      }
      const project = testInfo.project.name
      const unexpected = unexpectedFindings(findings, ALLOWLIST[project], allowDiagnostics)
      if (unexpected.length === 0) return
      const message = describeUnexpected(project, unexpected, collector)
      // A test that already failed keeps its own error as the headline.
      if (testInfo.errors.length > 0) {
        await testInfo.attach('solid-diagnostics', { body: message, contentType: 'text/plain' })
        return
      }
      throw new Error(message)
    },
    { auto: true },
  ],
})
