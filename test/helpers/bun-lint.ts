import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dir, '../..')

/** One problem, as `bun lint -f json` prints it. `ruleId` is null for a parse error. */
export type LintMessage = {
  ruleId: string | null
  messageId?: string
  message: string
  line: number
  column: number
}

/** One linted file and its problems. */
export type LintResult = { filePath: string; messages: LintMessage[] }

export type LintRun = {
  /** Where lint runs; paths in `args` are relative to it. */
  cwd: string
  /** The bunfig to lint with, in place of the one nearest `cwd`. */
  config?: string
  args?: readonly string[]
}

/**
 * Run `bun lint` and return its report. Throws when lint could not run (exit
 * code 2: a bad config, or a rule that threw), so a broken rule never reads as
 * a clean file. Spawned asynchronously: `spawnSync` can hang a `--parallel`
 * test worker (see `test/preload.ts`).
 */
export async function runBunLint({ cwd, config, args = [] }: LintRun): Promise<LintResult[]> {
  const proc = Bun.spawn(
    [
      process.execPath,
      ...(config === undefined ? [] : [`--config=${config}`]),
      'lint',
      '--no-script',
      '-f',
      'json',
      ...args,
    ],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(`bun lint exited with ${exitCode}:\n${stderr || stdout}`)
  }
  return JSON.parse(stdout) as LintResult[]
}
