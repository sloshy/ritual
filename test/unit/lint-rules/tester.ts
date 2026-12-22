import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { REPO_ROOT, runBunLint, type LintMessage } from '../../helpers/bun-lint'

/** A report a case expects. Fields left out are not compared. */
type ExpectedReport = {
  messageId: string
  data?: Record<string, string>
  line?: number
  column?: number
}

type RuleCase = {
  code: string
  /** The path the rule sees; the file itself is written to a scratch folder. */
  filename?: string
  /** The working directory the rule sees. */
  cwd?: string
  options?: readonly unknown[]
}

type InvalidCase = RuleCase & { errors: readonly ExpectedReport[] }

type RuleSuite = { valid: readonly (string | RuleCase)[]; invalid: readonly InvalidCase[] }

type RuleModule = { meta: { messages: Record<string, string> } }

type SuiteOptions = {
  /** Parse cases without a `filename` as TSX. */
  jsx?: boolean
}

const RULE_ID = 'subject/rule'

/** Spawning `bun lint` beside a busy `--parallel` run on a CI machine. */
const LINT_TIMEOUT_MS = 30_000

/**
 * A plugin whose one rule is the rule under test, shown each case's own
 * filename, working directory and options. Which case a file is comes from its
 * name, so a whole suite is one `bun lint` run.
 */
function pluginSource(name: string): string {
  const module = path.join(REPO_ROOT, 'lint-rules', `${name}.js`)
  return `
import { readFileSync } from 'node:fs'
import path from 'node:path'
import rule from ${JSON.stringify(module)}
const cases = JSON.parse(readFileSync(path.join(import.meta.dirname, 'cases.json'), 'utf8'))
export default {
  meta: { name: 'subject' },
  rules: {
    rule: {
      ...rule,
      meta: { ...rule.meta, schema: false },
      create(context) {
        const { filename, cwd, options = [] } = cases[parseInt(path.basename(context.filename), 10)]
        const shown = { options, ...(filename && { filename }), ...(cwd && { cwd }) }
        return rule.create(new Proxy({}, {
          get(_, key) {
            if (key in shown) return shown[key]
            const value = context[key]
            return typeof value === 'function' ? value.bind(context) : value
          },
        }))
      },
    },
  },
}
`
}

const CONFIG = `[lint]
plugins = ["../plugin.mjs"]
[lint.rules]
"${RULE_ID}" = "error"
`

function extensionOf(entry: RuleCase, jsx: boolean): string {
  if (entry.filename !== undefined) return path.extname(entry.filename)
  return jsx ? '.tsx' : '.ts'
}

/** Lint every case in one run: each case's reports, by its index. */
async function lintCases(
  name: string,
  cases: readonly RuleCase[],
  jsx: boolean,
): Promise<Map<number, LintMessage[]>> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ritual-lint-rule-'))
  try {
    const caseDir = path.join(dir, 'cases')
    await mkdir(caseDir)
    await writeFile(path.join(dir, 'plugin.mjs'), pluginSource(name))
    await writeFile(path.join(dir, 'cases.json'), JSON.stringify(cases))
    await writeFile(path.join(caseDir, 'bunfig.toml'), CONFIG)
    await Promise.all(
      cases.map((entry, index) =>
        writeFile(path.join(caseDir, `${index}${extensionOf(entry, jsx)}`), entry.code),
      ),
    )
    const reports = new Map<number, LintMessage[]>()
    for (const { filePath, messages } of await runBunLint({ cwd: caseDir })) {
      const index = Number.parseInt(path.basename(filePath), 10)
      const broken = messages.find((message) => message.ruleId === null)
      if (broken) throw new Error(`Case ${index}: ${broken.message}\n${cases[index]?.code}`)
      reports.set(
        index,
        messages.filter((message) => message.ruleId === RULE_ID),
      )
    }
    return reports
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

type ExpectedShape = Partial<Pick<LintMessage, 'messageId' | 'message' | 'line' | 'column'>>

function renderMessage(rule: RuleModule, { messageId, data = {} }: ExpectedReport): string {
  const template = rule.meta.messages[messageId]
  if (template === undefined) throw new Error(`The rule has no message "${messageId}"`)
  return template.replace(/\{\{(\w+)\}\}/g, (slot, key: string) => data[key] ?? slot)
}

/** What a report must equal: the fields `expected` gives, and nothing about the rest. */
function shape(actual: LintMessage, expected: ExpectedReport): ExpectedShape {
  return {
    messageId: actual.messageId,
    ...(expected.data && { message: actual.message }),
    ...(expected.line !== undefined && { line: actual.line }),
    ...(expected.column !== undefined && { column: actual.column }),
  }
}

/**
 * Check `lint-rules/<name>.js` through `bun lint` itself: a `valid` case
 * reports nothing, and an `invalid` one reports exactly its `errors`, in source
 * order. A case is one test, named by its code.
 */
export function testRule(
  name: string,
  rule: RuleModule,
  suite: RuleSuite,
  { jsx = false }: SuiteOptions = {},
): void {
  const valid = suite.valid.map((entry): InvalidCase => ({
    ...(typeof entry === 'string' ? { code: entry } : entry),
    errors: [],
  }))
  const cases = [...valid, ...suite.invalid]

  describe(name, () => {
    let reports = new Map<number, LintMessage[]>()
    beforeAll(async () => {
      reports = await lintCases(name, cases, jsx)
    }, LINT_TIMEOUT_MS)

    test.each(cases.map((entry, index) => [entry.code, index, entry.errors] as const))(
      '%s',
      (_code, index, errors) => {
        const actual = reports.get(index)
        if (actual === undefined) throw new Error(`bun lint did not lint case ${index}`)
        const expected = errors.map((error): ExpectedShape => ({
          messageId: error.messageId,
          ...(error.data && { message: renderMessage(rule, error) }),
          ...(error.line !== undefined && { line: error.line }),
          ...(error.column !== undefined && { column: error.column }),
        }))
        expect(
          actual.map((message, at) => shape(message, errors[at] ?? { messageId: '' })),
        ).toEqual(expected)
      },
    )
  })
}
