import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The editor model is plain TypeScript: none of its modules, nor anything
 * they reach by runtime imports, may load Solid or the latest-signal helper.
 * Type-only imports are erased and do not count.
 */

const ROOT = path.resolve(import.meta.dir, '../../..')

const MODEL_MODULES = [
  'src/editor/change-log.ts',
  'src/editor/editor-model.ts',
  'src/editor/editor-save.ts',
  'src/editor/editor-art.ts',
  'src/editor/edit-transaction.ts',
  'src/editor/edit-gestures.ts',
  'src/editor/flat-gestures.ts',
  'src/editor/deck-gestures.ts',
]

/** Package and module specifiers the model may not reach. */
const FORBIDDEN = [/^solid-js(\/|$)/, /^@solidjs\/web(\/|$)/, /(^|\/)ui\/latest-signal(\.ts)?$/]

/** One scanner per loader: `.ts` generics such as `<T>(` do not parse as TSX. */
const SCANNERS = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
}

/** A relative specifier as a repo path to a source file, or null for a package. */
function resolveRelative(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const stem = path.posix
    .normalize(path.posix.join(path.posix.dirname(from), specifier))
    .replace(/\.(?:[cm]?[jt]sx?)$/, '')
  for (const candidate of [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`]) {
    if (existsSync(path.join(ROOT, candidate))) return candidate
  }
  throw new Error(`${from}: cannot resolve the relative import "${specifier}"`)
}

/** Each forbidden specifier the walk from `entries` reaches, as `importer → specifier`. */
function forbiddenReaches(entries: readonly string[]): string[] {
  const found: string[] = []
  const seen = new Set(entries)
  const queue = [...entries]
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const source = readFileSync(path.join(ROOT, file), 'utf-8')
    const scanner = file.endsWith('.tsx') ? SCANNERS.tsx : SCANNERS.ts
    for (const { path: specifier } of scanner.scanImports(source)) {
      if (FORBIDDEN.some((pattern) => pattern.test(specifier))) {
        found.push(`${file} → ${specifier}`)
        continue
      }
      const target = resolveRelative(file, specifier)
      if (target !== null && !seen.has(target)) {
        seen.add(target)
        queue.push(target)
      }
    }
  }
  return found
}

describe('the editor model’s import graph', () => {
  test('reaches no Solid module and no latest signal', () => {
    expect(forbiddenReaches(MODEL_MODULES)).toEqual([])
  })

  test('the walk sees a forbidden import when there is one', () => {
    expect(forbiddenReaches(['src/editor/useEditor.ts'])).not.toEqual([])
  })

  test('the walk follows relative imports to a forbidden one', () => {
    // `card-tags-edit.ts` imports no Solid module itself: it reaches one
    // through `tags-prompt.ts`, which imports the prompt host.
    expect(forbiddenReaches(['src/editor/card-tags-edit.ts'])).toContain(
      'src/ui/prompt-host.ts → solid-js',
    )
  })
})
