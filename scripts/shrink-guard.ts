#!/usr/bin/env bun
/**
 * Two ratchets that only shrink, checked against `HEAD`:
 *
 * - `eslint-suppressions.json` — ESLint's bulk suppressions for the
 *   `eslint-plugin-solid` rules. ESLint itself fails on a suppression that no
 *   longer matches (so a fix must prune it), but `--suppress-rule` would
 *   happily record new debt; this fails when any rule's total suppressed count
 *   rose. Totals per rule, not per file, so moving or renaming a file is not
 *   growth.
 * - `test/e2e/solid-diagnostics-allowlist.json` — the Solid dev diagnostics the
 *   e2e suite tolerates; fails when a project gained a code.
 *
 *   bun run scripts/shrink-guard.ts            # working copy vs HEAD
 *   bun run scripts/shrink-guard.ts --staged   # index vs HEAD
 *
 * Run by `scripts/precommit.ts` in every mode. `RITUAL_ADMIT_RATCHET_GROWTH=1`
 * lets growth through, for the one commit that brings in a dependency upgrade
 * (`solid-js` or `eslint-plugin-solid` with new codes or rules) or a newly
 * enabled diagnostics source (such as turning on Solid's attribution engine,
 * which reports codes the plain dev build cannot) — never to land new debt
 * from a code change.
 */
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { parseAllowlist, type Allowlist } from '../test/e2e/helpers/solid-diagnostics'

const ROOT = path.resolve(import.meta.dir, '..')
const SUPPRESSIONS_FILE = 'eslint-suppressions.json'
const ALLOWLIST_FILE = 'test/e2e/solid-diagnostics-allowlist.json'
const ADMIT_GROWTH_ENV = 'RITUAL_ADMIT_RATCHET_GROWTH'

type RuleCount = { count: number }
type Suppressions = Record<string, Record<string, RuleCount>>

/** Run git in the repo; null when it fails (no `HEAD` yet, file absent at a revision). */
function git(args: string[]): string | null {
  const result = Bun.spawnSync(['git', ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
  return result.exitCode === 0 ? result.stdout.toString() : null
}

/** The file at `HEAD`, in the index (`staged`) or in the working copy; null when absent. */
async function versions(file: string, staged: boolean): Promise<[string | null, string | null]> {
  const committed = git(['show', `HEAD:${file}`])
  if (staged) return [committed, git(['show', `:${file}`])]
  try {
    return [committed, await readFile(path.join(ROOT, file), 'utf8')]
  } catch {
    return [committed, null]
  }
}

function ruleTotals(raw: string | null, label: string): Map<string, number> | string {
  const totals = new Map<string, number>()
  if (raw === null) return totals
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return `${label} is not JSON`
  }
  if (typeof parsed !== 'object' || parsed === null) return `${label} is not an object`
  for (const rules of Object.values(parsed as Suppressions)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      if (typeof count !== 'number') return `${label}: ${rule} has no count`
      totals.set(rule, (totals.get(rule) ?? 0) + count)
    }
  }
  return totals
}

function allowlistOf(raw: string | null, label: string): Allowlist | string {
  if (raw === null) return {}
  const parsed = parseAllowlist(raw)
  return typeof parsed === 'string' ? `${label} is malformed: ${parsed}` : parsed
}

async function suppressionGrowth(staged: boolean): Promise<string[]> {
  const [committed, current] = await versions(SUPPRESSIONS_FILE, staged)
  const before = ruleTotals(committed, `HEAD:${SUPPRESSIONS_FILE}`)
  const after = ruleTotals(current, SUPPRESSIONS_FILE)
  if (typeof before === 'string') return [before]
  if (typeof after === 'string') return [after]
  // No file at HEAD means the ratchet is being introduced.
  if (committed === null) return []
  const grown: string[] = []
  for (const [rule, count] of after) {
    const previous = before.get(rule) ?? 0
    if (count > previous) grown.push(`${SUPPRESSIONS_FILE}: ${rule} ${previous} → ${count}`)
  }
  return grown
}

async function allowlistGrowth(staged: boolean): Promise<string[]> {
  const [committed, current] = await versions(ALLOWLIST_FILE, staged)
  const before = allowlistOf(committed, `HEAD:${ALLOWLIST_FILE}`)
  const after = allowlistOf(current, ALLOWLIST_FILE)
  if (typeof before === 'string') return [before]
  if (typeof after === 'string') return [after]
  // No allowlist at HEAD means the ratchet is being introduced.
  if (committed === null) return []
  const grown: string[] = []
  for (const [project, codes] of Object.entries(after)) {
    for (const code of Object.keys(codes)) {
      if (before[project]?.[code] === undefined) grown.push(`${ALLOWLIST_FILE}: ${project} ${code}`)
    }
  }
  return grown
}

const staged = process.argv.includes('--staged')
const grown = [...(await suppressionGrowth(staged)), ...(await allowlistGrowth(staged))]
if (grown.length > 0) {
  const admitted = process.env[ADMIT_GROWTH_ENV] === '1'
  console[admitted ? 'warn' : 'error'](
    `Shrink-only ratchets grew against HEAD${admitted ? ` (admitted by ${ADMIT_GROWTH_ENV}=1)` : ''}:\n  ${grown.join('\n  ')}`,
  )
  if (!admitted) {
    console.error(
      'Fix the new violation instead. Suppressions shrink with `bun run lint --prune-suppressions`; the allowlist with `bun run scripts/e2e-diagnostics.ts --write` after a full report run.',
    )
    process.exit(1)
  }
}
