/**
 * The pure half of `scripts/e2e-diagnostics.ts`: reading a report run's lines,
 * folding them into per-project tables, and checking that a run saw no
 * structural code and no page error. The script does the I/O and the printing; this module
 * is what the unit tests pin.
 */
import {
  PAGE_ERROR,
  isAdvisory,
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
  /** Structural console findings: an enforcing run fails on each. */
  codes: CodeTable
  /** Uncaught page errors: any one fails `--check`. */
  pageErrors: CodeTable
  /** Advisory console findings (`ADVISORY_CODES`): timing verdicts, never enforced. */
  advisory: CodeTable
  /** Findings the attribution engine reported on the structured channel only. */
  structured: CodeTable
  /** Forwarded structured-channel events the fixture could not read. */
  malformedStructured: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A location as `--top` prints it: its key, its count and its example text. */
function isLocation(value: unknown): value is LocationCount {
  return (
    isRecord(value) &&
    typeof value.key === 'string' &&
    typeof value.count === 'number' &&
    typeof value.example === 'string'
  )
}

function isFindingList(value: unknown): value is CodeFindings[] {
  return (
    Array.isArray(value) &&
    value.every(
      (finding) =>
        isRecord(finding) &&
        typeof finding.code === 'string' &&
        typeof finding.count === 'number' &&
        Array.isArray(finding.locations) &&
        finding.locations.every(isLocation),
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
  if (!isRecord(parsed)) return 'not an object'
  const record = parsed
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
 * get their own table, apart from the structural codes.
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

/** What `--check` found; both lists empty means the run saw nothing that fails a test. */
export type ReportCheck = {
  /** `project code ×count` of structural codes, sorted: an enforcing run fails on each. */
  structural: string[]
  /** `project ×count` of uncaught page errors no test allowed for itself, sorted. */
  pageErrors: string[]
  /** Tests the report covers, across every project. */
  tests: number
  /** Projects the report covers. */
  projects: number
}

export function checkReport(projects: ReadonlyMap<string, ProjectSummary>): ReportCheck {
  const structural: string[] = []
  const pageErrors: string[] = []
  let tests = 0
  for (const [project, summary] of projects) {
    tests += summary.tests
    for (const [code, codeSummary] of summary.codes) {
      structural.push(`${project} ${code} ×${codeSummary.count}`)
    }
    const errors = summary.pageErrors.get(PAGE_ERROR)
    if (errors !== undefined) pageErrors.push(`${project} ×${errors.count}`)
  }
  return {
    structural: structural.sort(compareText),
    pageErrors: pageErrors.sort(compareText),
    tests,
    projects: projects.size,
  }
}

/** Code-point order, so the lists read the same on every machine. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function checkPassed(check: ReportCheck): boolean {
  return check.structural.length === 0 && check.pageErrors.length === 0
}
