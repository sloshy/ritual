#!/usr/bin/env bun
/**
 * Aggregate a Solid-diagnostics report run of the Playwright suite.
 *
 *   RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e   # fails nothing, writes the report
 *   bun run scripts/e2e-diagnostics.ts               # print per-project/per-code counts
 *   bun run scripts/e2e-diagnostics.ts --top 10      # … with the top locations per code
 *   bun run scripts/e2e-diagnostics.ts --check       # fail on any structural code or page error
 *
 * `--check` reads whatever the last report run covered, so its pass line says
 * how many tests and projects that was.
 *
 * The fixture in `test/e2e/helpers/test.ts` fails a test on any structural
 * code its own `allowDiagnostics` does not name; there is no project
 * allowlist. `--check` exits non-zero when the report run saw any structural
 * code or any uncaught page error (`PAGE_ERROR`) outside such a test.
 *
 * Codes a test allowed for itself with `allowDiagnostics` are left out. The
 * advisory codes (`ADVISORY_CODES`) are listed per project in two sections of
 * their own: the ones the console showed, and the `info` findings the
 * attribution engine reported on Solid's structured channel only. They are a
 * worklist and never fail `--check`.
 */
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import {
  checkPassed,
  checkReport,
  parseReport,
  type CodeTable,
  type ProjectSummary,
  summarize,
} from '../test/e2e/helpers/diagnostics-report'
import { REPORT_FILE } from '../test/e2e/helpers/solid-diagnostics'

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
    printTable('structural (enforced):', project.codes, top)
    printTable('uncaught page errors (enforced):', project.pageErrors, top)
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
type Flags = { top?: string; check?: boolean }

let values: Flags
try {
  values = parseArgs({
    options: {
      top: { type: 'string' },
      check: { type: 'boolean' },
    },
    strict: true,
    allowPositionals: false,
  }).values
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  console.error('Usage: bun run scripts/e2e-diagnostics.ts [--top N] [--check]')
  process.exit(2)
}
const top = values.top === undefined ? 0 : Number(values.top)
if ((values.top !== undefined && values.top.trim() === '') || !Number.isInteger(top) || top < 0) {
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

if (values.check === true) {
  const result = checkReport(projects)
  printList(
    'Structural codes seen (an enforcing run fails on them; fix the cause)',
    result.structural,
  )
  printList(
    'Uncaught page errors (fix them, or allow them in the test that provokes them)',
    result.pageErrors,
  )
  if (!checkPassed(result)) process.exit(1)
  console.log(
    `\nNo structural code and no page error in ${result.tests} tests across ${result.projects} projects.`,
  )
}
