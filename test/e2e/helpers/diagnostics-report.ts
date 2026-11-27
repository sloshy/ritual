/**
 * The pure half of `scripts/e2e-diagnostics.ts`: reading a report run's lines,
 * folding them into per-project tables, and deriving or checking the
 * allowlist from them. The script does the I/O and the printing; this module
 * is what the unit tests pin.
 */
import {
  PAGE_ERROR,
  isAdvisory,
  type Allowlist,
  type CodeFindings,
  type LocationCount,
  type ReportRecord,
} from './solid-diagnostics'

export type CodeSummary = {
  count: number
  /** Tests that reported the code at least once. */
  tests: number
  locations: Map<string, LocationCount>
}

export type CodeTable = Map<string, CodeSummary>

export type ProjectSummary = {
  tests: number
  /** Structural console findings: what the allowlist holds and an enforcing run fails on. */
  codes: CodeTable
  /** Uncaught page errors: never allowlisted, so any one fails `--check`. */
  pageErrors: CodeTable
  /** Advisory console findings (`ADVISORY_CODES`): timing verdicts, never enforced. */
  advisory: CodeTable
  /** Findings the attribution engine reported on the structured channel only. */
  structured: CodeTable
  /** Forwarded structured-channel events the fixture could not read. */
  malformedStructured: number
}

function isFindingList(value: unknown): value is CodeFindings[] {
  return (
    Array.isArray(value) &&
    value.every(
      (finding) =>
        typeof finding === 'object' &&
        finding !== null &&
        typeof (finding as Record<string, unknown>).code === 'string' &&
        typeof (finding as Record<string, unknown>).count === 'number' &&
        Array.isArray((finding as Record<string, unknown>).locations),
    )
  )
}

/** One report line as a record, or the reason it is not one (a torn write, a foreign line). */
export function parseReportLine(line: string): ReportRecord | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch (error) {
    return `not JSON (${error instanceof Error ? error.message : String(error)})`
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'not an object'
  }
  const record = parsed as Record<string, unknown>
  for (const field of ['project', 'file', 'title'] as const) {
    if (typeof record[field] !== 'string') return `no ${field}`
  }
  if (!isFindingList(record.codes)) return 'no codes list'
  if (!isFindingList(record.structured)) return 'no structured list'
  if (typeof record.malformedStructured !== 'number') return 'no malformedStructured count'
  const allowed = record.allowed
  if (!Array.isArray(allowed) || !allowed.every((code) => typeof code === 'string')) {
    return 'no allowed list'
  }
  return record as ReportRecord
}

/** A report file's records, and a `report:<line>: <reason>` problem for every unreadable line. */
export type ParsedReport = { records: ReportRecord[]; problems: string[] }

export function parseReport(text: string): ParsedReport {
  const records: ReportRecord[] = []
  const problems: string[] = []
  text.split('\n').forEach((line, index) => {
    if (line.trim() === '') return
    const record = parseReportLine(line)
    if (typeof record === 'string') problems.push(`report:${index + 1}: ${record}`)
    else records.push(record)
  })
  return { records, problems }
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

/**
 * Fold the records per project. Codes a test allowed for itself are left out
 * everywhere; page errors, advisory codes and structured-channel findings each
 * get their own table, apart from the structural codes the allowlist holds.
 */
export function summarize(records: readonly ReportRecord[]): Map<string, ProjectSummary> {
  const projects = new Map<string, ProjectSummary>()
  for (const record of records) {
    let project = projects.get(record.project)
    if (project === undefined) {
      project = {
        tests: 0,
        codes: new Map(),
        pageErrors: new Map(),
        advisory: new Map(),
        structured: new Map(),
        malformedStructured: 0,
      }
      projects.set(record.project, project)
    }
    project.tests++
    project.malformedStructured += record.malformedStructured
    const allowed = new Set(record.allowed)
    for (const finding of record.codes) {
      if (allowed.has(finding.code)) continue
      const table =
        finding.code === PAGE_ERROR
          ? project.pageErrors
          : isAdvisory(finding.code)
            ? project.advisory
            : project.codes
      addFinding(table, finding)
    }
    for (const finding of record.structured) addFinding(project.structured, finding)
  }
  return projects
}

/**
 * The allowlist a report implies: each project's structural codes with their
 * counts. A project the report has no records for (a `--project` run) keeps
 * its `previous` entry, so a partial run never drops another project's list.
 * Page errors and advisory codes are never written.
 */
export function observedAllowlist(
  projects: ReadonlyMap<string, ProjectSummary>,
  previous: Allowlist,
): Allowlist {
  const allowlist: Allowlist = {}
  for (const [name, codes] of Object.entries(previous)) {
    if (!projects.has(name)) allowlist[name] = { ...codes }
  }
  for (const [name, project] of projects) {
    if (project.codes.size === 0) continue
    allowlist[name] = Object.fromEntries(
      [...project.codes].map(([code, summary]) => [code, summary.count]),
    )
  }
  return allowlist
}

/** What `--check` found wrong; every list empty means the allowlist matches the run. */
export type AllowlistCheck = {
  /** `project code` entries the run did not see: the fix landed. */
  stale: string[]
  /** `project code` the run saw that the allowlist lacks: an enforcing run fails on them. */
  missing: string[]
  /** Projects with allowlist entries but no records: the run did not cover them. */
  unrun: string[]
  /** `project ×count` of uncaught page errors, which no allowlist can hold. */
  pageErrors: string[]
}

export function checkAllowlist(
  projects: ReadonlyMap<string, ProjectSummary>,
  allowlist: Allowlist,
): AllowlistCheck {
  const result: AllowlistCheck = { stale: [], missing: [], unrun: [], pageErrors: [] }
  for (const [project, codes] of Object.entries(allowlist)) {
    const summary = projects.get(project)
    if (summary === undefined) {
      result.unrun.push(project)
      continue
    }
    for (const code of Object.keys(codes)) {
      if (!summary.codes.has(code)) result.stale.push(`${project} ${code}`)
    }
  }
  for (const [project, summary] of projects) {
    for (const code of summary.codes.keys()) {
      if (allowlist[project]?.[code] === undefined) result.missing.push(`${project} ${code}`)
    }
    const pageErrors = summary.pageErrors.get(PAGE_ERROR)
    if (pageErrors !== undefined) result.pageErrors.push(`${project} ×${pageErrors.count}`)
  }
  return result
}

export function checkPassed(check: AllowlistCheck): boolean {
  return (
    check.stale.length === 0 &&
    check.missing.length === 0 &&
    check.unrun.length === 0 &&
    check.pageErrors.length === 0
  )
}
