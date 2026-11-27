#!/usr/bin/env bun
/**
 * Aggregate a Solid-diagnostics report run of the Playwright suite and keep
 * `test/e2e/solid-diagnostics-allowlist.json` (the shrink-only allowlist the
 * fixture in `test/e2e/helpers/test.ts` enforces) honest.
 *
 *   RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e   # fails nothing, writes the report
 *   bun run scripts/e2e-diagnostics.ts               # print per-project/per-code counts
 *   bun run scripts/e2e-diagnostics.ts --top 10      # … with the top locations per code
 *   bun run scripts/e2e-diagnostics.ts --check       # fail on stale or missing entries
 *   bun run scripts/e2e-diagnostics.ts --write       # rewrite the allowlist to what was seen
 *
 * `--check` and `--write` are meant for a **full** report run. After a
 * partial one (`--project admin`), `--write` keeps the allowlist entries of
 * the projects the report has no records for, and `--check` fails naming them. `--check` fails when the
 * allowlist holds a code the run did not see (the fix landed: delete the entry,
 * or `--write`) and when the run saw a code the allowlist lacks (it would fail
 * an enforcing run), and whenever any uncaught page error (`PAGE_ERROR`) was
 * seen: no allowlist can hold one. It always compares against the allowlist
 * as it was before a `--write` in the same call. `--write` drops what was fixed and records what was seen;
 * `scripts/shrink-guard.ts` (run by every precommit mode) refuses a
 * committed allowlist that grew against `HEAD`.
 *
 * Codes a test allowed for itself with `allowDiagnostics` are left out of the
 * allowlist: they are that test's business, not the project's. So are the
 * advisory codes (`ADVISORY_CODES`): the output lists them per project in two
 * sections of their own — the ones the console showed, and the `info`
 * findings the attribution engine reported on Solid's structured channel
 * only — as the worklist they are, never as allowlist entries.
 */
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import {
  checkAllowlist,
  checkPassed,
  observedAllowlist,
  parseReport,
  type CodeTable,
  type ProjectSummary,
  summarize,
} from '../test/e2e/helpers/diagnostics-report'
import {
  ALLOWLIST_FILE,
  REPORT_FILE,
  readAllowlist,
  serializeAllowlist,
} from '../test/e2e/helpers/solid-diagnostics'

function readReportFile(): string {
  if (!fs.existsSync(REPORT_FILE)) {
    console.error(
      `No report at ${REPORT_FILE}. Run the suite with RITUAL_E2E_DIAGNOSTICS=report first.`,
    )
    process.exit(1)
  }
  return fs.readFileSync(REPORT_FILE, 'utf8')
}

function printTable(heading: string, table: CodeTable, top: number): void {
  console.log(`  ${heading}`)
  if (table.size === 0) console.log('    (none)')
  const codes = [...table].sort(([, a], [, b]) => b.count - a.count)
  for (const [code, summary] of codes) {
    console.log(
      `    ${code}: ${summary.count} in ${summary.tests} tests, ${summary.locations.size} locations`,
    )
    if (top === 0) continue
    const locations = [...summary.locations.values()].sort((a, b) => b.count - a.count)
    for (const location of locations.slice(0, top)) {
      const headline = (location.example.split('\n')[0] ?? '').slice(0, 160)
      console.log(`      ${String(location.count).padStart(5)}  ${location.key}`)
      if (headline !== location.key) console.log(`             ${headline}`)
    }
  }
}

function print(projects: Map<string, ProjectSummary>, top: number): void {
  for (const [name, project] of [...projects].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    console.log(`\n${name} (${project.tests} tests)`)
    printTable('structural (allowlisted, enforced):', project.codes, top)
    printTable('uncaught page errors (never allowlisted):', project.pageErrors, top)
    printTable('advisory (console, never enforced):', project.advisory, top)
    printTable('advisory (structured channel only, info):', project.structured, top)
    if (project.malformedStructured > 0) {
      console.log(`  unreadable structured-channel events: ${project.malformedStructured}`)
    }
  }
}

function printList(heading: string, items: string[]): void {
  if (items.length > 0) console.error(`\n${heading}:\n  ${items.join('\n  ')}`)
}

/** The flags `parseArgs` reads. */
type Flags = { top?: string; check?: boolean; write?: boolean }

let values: Flags
try {
  values = parseArgs({
    options: {
      top: { type: 'string' },
      check: { type: 'boolean' },
      write: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  }).values
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  console.error('Usage: bun run scripts/e2e-diagnostics.ts [--top N] [--check] [--write]')
  process.exit(2)
}
const top = values.top === undefined ? 0 : Number(values.top)
if (!Number.isInteger(top) || top < 0) {
  console.error('--top takes a non-negative integer')
  process.exit(2)
}

const { records, problems } = parseReport(readReportFile())
if (problems.length > 0) {
  console.error(`${REPORT_FILE} has unreadable lines:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
const projects = summarize(records)
print(projects, top)

// Read once, before any write: `--check` judges the allowlist the run was enforced against.
const allowlist = readAllowlist()
if (values.write === true) {
  fs.writeFileSync(ALLOWLIST_FILE, serializeAllowlist(observedAllowlist(projects, allowlist)))
  console.log(`\nWrote ${ALLOWLIST_FILE}`)
}
if (values.check === true) {
  const result = checkAllowlist(projects, allowlist)
  printList(
    'Stale allowlist entries (not seen in this run; delete them or run --write)',
    result.stale,
  )
  printList(
    'Codes seen but not allowlisted (an enforcing run fails on them; fix the cause)',
    result.missing,
  )
  printList('Allowlisted projects this report has no records for (a partial run?)', result.unrun)
  printList(
    'Uncaught page errors (never allowlisted; fix them or allow them per test)',
    result.pageErrors,
  )
  if (!checkPassed(result)) process.exit(1)
  console.log('\nAllowlist matches the run.')
}
