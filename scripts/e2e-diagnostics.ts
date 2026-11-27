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
 * `--check` and `--write` are only meaningful after a **full** report run: a
 * code a partial run never reached reads as stale. `--check` fails when the
 * allowlist holds a code the run did not see (the fix landed: delete the entry,
 * or `--write`) and when the run saw a code the allowlist lacks (it would fail
 * an enforcing run). `--write` drops what was fixed and records what was seen;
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
import {
  ALLOWLIST_FILE,
  REPORT_FILE,
  isAdvisory,
  readAllowlist,
  serializeAllowlist,
  type Allowlist,
  type CodeFindings,
  type LocationCount,
  type ReportRecord,
} from '../test/e2e/helpers/solid-diagnostics'

type CodeSummary = {
  count: number
  /** Tests that reported the code at least once. */
  tests: number
  locations: Map<string, LocationCount>
}

type CodeTable = Map<string, CodeSummary>

type ProjectSummary = {
  tests: number
  /** Structural console findings: what the allowlist holds and an enforcing run fails on. */
  codes: CodeTable
  /** Advisory console findings (`ADVISORY_CODES`): timing verdicts, never enforced. */
  advisory: CodeTable
  /** Findings the attribution engine reported on the structured channel only. */
  structured: CodeTable
}

function readReport(): ReportRecord[] {
  if (!fs.existsSync(REPORT_FILE)) {
    console.error(
      `No report at ${REPORT_FILE}. Run the suite with RITUAL_E2E_DIAGNOSTICS=report first.`,
    )
    process.exit(1)
  }
  return fs
    .readFileSync(REPORT_FILE, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as ReportRecord)
}

function addFinding(table: CodeTable, finding: CodeFindings): void {
  let code = table.get(finding.code)
  if (code === undefined) {
    code = { count: 0, tests: 0, locations: new Map() }
    table.set(finding.code, code)
  }
  code.count += finding.count
  code.tests++
  for (const location of finding.locations) {
    const existing = code.locations.get(location.key)
    if (existing !== undefined) existing.count += location.count
    else code.locations.set(location.key, { ...location })
  }
}

function summarize(records: ReportRecord[]): Map<string, ProjectSummary> {
  const projects = new Map<string, ProjectSummary>()
  for (const record of records) {
    let project = projects.get(record.project)
    if (project === undefined) {
      project = { tests: 0, codes: new Map(), advisory: new Map(), structured: new Map() }
      projects.set(record.project, project)
    }
    project.tests++
    const allowed = new Set(record.allowed)
    for (const finding of record.codes) {
      if (allowed.has(finding.code)) continue
      addFinding(isAdvisory(finding.code) ? project.advisory : project.codes, finding)
    }
    for (const finding of record.structured ?? []) addFinding(project.structured, finding)
  }
  return projects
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
    printTable('advisory (console, never enforced):', project.advisory, top)
    printTable('advisory (structured channel only, info):', project.structured, top)
  }
}

function observedAllowlist(projects: Map<string, ProjectSummary>): Allowlist {
  const allowlist: Allowlist = {}
  for (const [name, project] of projects) {
    if (project.codes.size === 0) continue
    allowlist[name] = Object.fromEntries(
      [...project.codes].map(([code, summary]) => [code, summary.count]),
    )
  }
  return allowlist
}

/** Allowlisted codes the run did not see, and seen codes the allowlist lacks. */
function check(projects: Map<string, ProjectSummary>): boolean {
  const allowlist = readAllowlist()
  const stale: string[] = []
  const missing: string[] = []
  for (const [project, codes] of Object.entries(allowlist)) {
    for (const code of Object.keys(codes)) {
      if (!projects.get(project)?.codes.has(code)) stale.push(`${project} ${code}`)
    }
  }
  for (const [project, summary] of projects) {
    for (const code of summary.codes.keys()) {
      if (allowlist[project]?.[code] === undefined) missing.push(`${project} ${code}`)
    }
  }
  if (stale.length > 0) {
    console.error(
      `\nStale allowlist entries (not seen in this run; delete them or run --write):\n  ${stale.join('\n  ')}`,
    )
  }
  if (missing.length > 0) {
    console.error(
      `\nCodes seen but not allowlisted (an enforcing run fails on them; fix the cause):\n  ${missing.join('\n  ')}`,
    )
  }
  return stale.length === 0 && missing.length === 0
}

const args = process.argv.slice(2)
const topIndex = args.indexOf('--top')
const top = topIndex === -1 ? 0 : Number(args[topIndex + 1] ?? '10')
if (!Number.isInteger(top) || top < 0) {
  console.error('--top takes a non-negative integer')
  process.exit(1)
}

const projects = summarize(readReport())
print(projects, top)

if (args.includes('--write')) {
  fs.writeFileSync(ALLOWLIST_FILE, serializeAllowlist(observedAllowlist(projects)))
  console.log(`\nWrote ${ALLOWLIST_FILE}`)
}
if (args.includes('--check')) {
  if (!check(projects)) process.exit(1)
  console.log('\nAllowlist matches the run.')
}
