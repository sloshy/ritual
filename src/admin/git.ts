import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { RitualConfig } from '../config/ritual-config'
import { getBaseDir } from '../config/base-dir'
import { getErrorMessage } from '../util/errors'
import { isRecord } from '../util/json'

/**
 * Run git in `dir` and return its output.
 *
 * Arguments go as an argv array, never through a shell: a commit message carries
 * user-chosen list names (`Create deck: <name>`), and a shell would expand
 * `$(...)` or backticks in them. Paths are literal too, so a file named like a
 * git pathspec (`[a].md`) is only ever itself. GIT_DIR and GIT_WORK_TREE are
 * cleared so the repository is `dir`'s and not one inherited from an ambient git
 * environment (e.g. a commit hook).
 */
function git(dir: string, args: readonly string[], timeout?: number): string {
  const { GIT_DIR: _gitDir, GIT_WORK_TREE: _gitWorkTree, ...env } = process.env
  return execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd: dir,
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    // The server has no one at its terminal to answer a password prompt.
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
    timeout,
  })
}

export function isGitRepo(dir: string): boolean {
  try {
    git(dir, ['rev-parse', '--is-inside-work-tree'])
    return true
  } catch {
    return false
  }
}

/**
 * Stage `files` and commit them with `message`. Answers whether a commit was
 * made: files that hold no change leave nothing to commit, which is not a
 * failure. Throws when git refuses; {@link gitFailureReason} words why.
 */
export function commitFiles(files: string[], message: string, cwd?: string): boolean {
  const workDir = cwd ?? getBaseDir()
  // A deleted file git never tracked has nothing to record, and naming it would
  // make `git add` refuse the whole commit.
  const paths = files
    .map((file) => path.relative(workDir, file))
    .filter(
      (file) =>
        existsSync(path.join(workDir, file)) || git(workDir, ['ls-files', '--', file]) !== '',
    )
  // With no path, `git commit` would take whatever the user has staged.
  if (paths.length === 0) return false

  // `--` ends option parsing, so a path that starts with `-` is still a path.
  git(workDir, ['add', '--', ...paths])
  // What that staged, which can be fewer files: one without a change, or one that
  // was staged, never committed and is now gone, which `git commit` would refuse
  // to be named. Listed, and so committed, from the top of the repository.
  const staged = git(workDir, [
    'diff',
    '--cached',
    '--name-only',
    '--no-renames',
    '-z',
    '--',
    ...paths,
  ])
    .split('\0')
    .filter((file) => file !== '')
  if (staged.length === 0) return false

  // The pathspec keeps the commit to these files: anything else the user had
  // staged stays staged rather than riding along in an admin auto-commit.
  const top = git(workDir, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, '')
  git(top, ['commit', '-m', message, '--', ...staged])
  return true
}

/** How long a push may take. The server answers nothing else meanwhile. */
const PUSH_TIMEOUT_MS = 60_000

export function pushChanges(cwd?: string): void {
  git(cwd ?? getBaseDir(), ['push'], PUSH_TIMEOUT_MS)
}

/** What a failed git process left behind, as `execFileSync` throws it. */
type GitFailure = { stderr?: unknown; stdout?: unknown }

/**
 * Why a git call failed, in git's own words: what it (or a commit hook) printed,
 * else the error's message. A password in a remote's address is left out.
 */
export function gitFailureReason(error: unknown): string {
  const { stderr, stdout } = (isRecord(error) ? error : {}) as GitFailure
  const printed = [stderr, stdout]
    .map((output) => (typeof output === 'string' ? output.trim() : ''))
    .find((output) => output !== '')
  return (printed ?? getErrorMessage(error)).replace(/:\/\/[^\s/]+@/g, '://')
}

/**
 * When set, {@link shouldAutoCommit} and {@link shouldAutoPush} both report
 * false regardless of the `admin.git*` config keys. See {@link suppressAutoCommit}.
 */
let autoCommitSuppressed = false

/**
 * Run `fn` with git auto-commit and auto-push disabled, regardless of the
 * `admin.git*` config keys. Those keys govern the admin surfaces — the admin
 * web UI and the MCP server (which reuses the admin handlers) — while CLI
 * commands never auto-commit. A CLI command that replays admin save handlers
 * in-process (`ritual import-changes`) wraps the apply in this so the shared
 * handlers stay commit-free on the CLI path. The suppression is restored even
 * when `fn` throws.
 */
export async function suppressAutoCommit<T>(fn: () => Promise<T>): Promise<T> {
  autoCommitSuppressed = true
  try {
    return await fn()
  } finally {
    autoCommitSuppressed = false
  }
}

export function shouldAutoCommit(config: RitualConfig, dir: string): boolean {
  if (autoCommitSuppressed) return false
  return config.admin.gitEnabled && config.admin.gitAutoCommit && isGitRepo(dir)
}

export function shouldAutoPush(config: RitualConfig, dir: string): boolean {
  if (autoCommitSuppressed) return false
  return config.admin.gitEnabled && config.admin.gitAutoPush && isGitRepo(dir)
}
