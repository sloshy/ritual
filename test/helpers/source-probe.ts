import path from 'node:path'
import { REPO_ROOT, runBunLint, type LintResult } from './bun-lint'

const CONFIG = path.join(import.meta.dir, 'source-probe/bunfig.toml')

/** Where a probe found something, repo-relative with POSIX separators. */
type Located = { file: string; line: number }

/** A `commandLine(COMMAND.<command>, FLAG.<flag> …)` call. */
export type CommandLineCall = Located & { command: string; flags: string[] }

/** A comment that mentions `eslint` or `oxlint`, without its delimiters. */
export type LintComment = Located & { text: string }

/** What the probes found under `src/`. */
export type SourceFacts = { commandLines: CommandLineCall[]; lintComments: LintComment[] }

function reports(results: readonly LintResult[], ruleId: string): (Located & { json: string })[] {
  return results.flatMap((result) =>
    result.messages
      .filter((message) => message.ruleId === ruleId)
      .map((message) => ({
        file: path.relative(REPO_ROOT, result.filePath).split(path.sep).join('/'),
        line: message.line,
        json: message.message,
      })),
  )
}

/**
 * Read `src/` through Bun's own parser. `--no-inline-config`, so no disable
 * comment can hide itself, or a call, from the probes.
 */
export async function probeSources(): Promise<SourceFacts> {
  const results = await runBunLint({
    cwd: REPO_ROOT,
    config: CONFIG,
    args: ['--no-inline-config', 'src'],
  })
  const broken = results.find((result) => result.messages.some(({ ruleId }) => ruleId === null))
  if (broken) throw new Error(`${broken.filePath} does not parse`)
  return {
    commandLines: reports(results, 'probe/command-lines').map(({ file, line, json }) => ({
      file,
      line,
      ...(JSON.parse(json) as Pick<CommandLineCall, 'command' | 'flags'>),
    })),
    lintComments: reports(results, 'probe/lint-comments').map(({ file, line, json }) => ({
      file,
      line,
      text: JSON.parse(json) as string,
    })),
  }
}
