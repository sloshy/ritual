import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Glob } from 'bun'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import solidV2 from 'eslint-plugin-solid/configs/v2'
import { ALLOWED_UPWARD_IMPORTS, LAYERS } from '../../../lint-rules/layers.js'
import { REPO_ROOT, runBunLint, type LintResult } from '../../helpers/bun-lint'
import { testRule } from './tester'
import upwardImport from '../../../lint-rules/no-upward-import.js'

/**
 * The repository's real lint configuration: the `[lint]` section of
 * `bunfig.toml`, the plugin it loads and the layer table.
 */

type RuleSettings = Record<string, unknown>
type LintOverride = { files: string[]; excludeFiles?: string[]; rules: RuleSettings }
type LintConfig = { ignorePatterns: string[]; rules: RuleSettings; overrides: LintOverride[] }
type Bunfig = { lint: LintConfig }

const { lint } = Bun.TOML.parse(
  await Bun.file(path.join(REPO_ROOT, 'bunfig.toml')).text(),
) as Bunfig

const WEB_DIRS = ['src/site', 'src/list-view', 'src/editor', 'src/ui', 'src/admin/site']

describe('the [lint] section', () => {
  /**
   * `lint-rules/plugin.js` hands each project rule its options; one set in
   * `bunfig.toml` would override them, quietly narrowing what the rule sees.
   */
  test('turns every project rule on, with no options', () => {
    const own = Object.entries(lint.rules).filter(([rule]) => rule.startsWith('ritual/'))
    const files = [...new Glob('no-*.js').scanSync(path.join(REPO_ROOT, 'lint-rules'))]
    expect(files.length).toBeGreaterThan(3)
    expect(Object.fromEntries(own)).toEqual(
      Object.fromEntries(files.map((file) => [`ritual/${path.basename(file, '.js')}`, 'error'])),
    )
  })

  test('no override touches a project rule in src/', () => {
    const touching = lint.overrides.filter(({ rules }) =>
      Object.keys(rules).some((rule) => rule.startsWith('ritual/')),
    )
    expect(touching.map(({ files }) => files)).toEqual([['test/**/*.{ts,tsx}']])
  })

  test('ignores nothing under src/', () => {
    expect(lint.ignorePatterns).toEqual(['/docs-site/', '/test/temp/'])
  })

  /** A plugin upgrade that adds a rule to the preset must add it here too. */
  test("runs every rule of eslint-plugin-solid's v2 preset over the web sources", () => {
    const severity = (setting: unknown): unknown => (Array.isArray(setting) ? setting[0] : setting)
    const preset = Object.entries(solidV2.rules)
      .filter(([, setting]) => ![0, 'off'].includes(severity(setting) as number | string))
      .map(([rule]): [string, string] => [rule, 'error'])
    const web = lint.overrides.find(({ files }) => files.some((file) => file.startsWith('src/')))
    expect(web?.files).toEqual(WEB_DIRS.map((dir) => `${dir}/**/*.{ts,tsx}`))
    expect(preset.length).toBeGreaterThan(20)
    expect(web?.rules).toEqual(Object.fromEntries(preset))
  })
})

/**
 * The options in `lint-rules/plugin.js` reach the rules through
 * `meta.defaultOptions`. Were they dropped, both rules would fall silent with
 * lint still green, so the plugin is loaded here as `bunfig.toml` loads it.
 */
describe('the plugin', () => {
  let dir = ''
  let results: LintResult[] = []
  const planted = `src/card/planted-${process.pid}.ts`

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ritual-lint-plugin-'))
    await mkdir(path.join(dir, 'lint-rules'))
    // The rules take the root from the plugin's own location, so the scratch
    // folder is a checkout in miniature.
    for (const file of new Glob('*.js').scanSync(path.join(REPO_ROOT, 'lint-rules'))) {
      await Bun.write(
        path.join(dir, 'lint-rules', file),
        Bun.file(path.join(REPO_ROOT, 'lint-rules', file)),
      )
    }
    await writeFile(
      path.join(dir, 'bunfig.toml'),
      '[lint]\nplugins = ["./lint-rules/plugin.js"]\n[lint.rules]\n' +
        '"ritual/no-upward-import" = "error"\n"ritual/no-untranslated-literal" = "error"\n',
    )
    await mkdir(path.join(dir, 'src/card'), { recursive: true })
    await writeFile(
      path.join(dir, planted),
      `export { a } from '../site/DeckPage'\nexport const s = 'Deck was saved.'\n`,
    )
    // From a subdirectory: the root must come from the plugin, not the cwd.
    results = await runBunLint({ cwd: path.join(dir, 'src') })
  }, 30_000)
  afterAll(() => rm(dir, { recursive: true, force: true }))

  test('gives the rules the repository root and the layer table', () => {
    const found = results.flatMap(({ messages }) =>
      messages.map(({ ruleId, line }) => [ruleId, line]),
    )
    expect(found).toEqual([
      ['ritual/no-upward-import', 1],
      ['ritual/no-untranslated-literal', 2],
    ])
  })
})

/**
 * Vacuity guard for the layer table. A fragment naming a path that no longer
 * exists is silently inert (the directory becomes unconstrained) and lint stays
 * green, so every fragment must resolve to something on disk.
 */
describe('the layer table', () => {
  test('the layers are the sub-layered table, bottom-up', () => {
    expect(LAYERS.map((layer) => layer.name)).toEqual([
      'core',
      'providers',
      'engines',
      'ui',
      'list-view',
      'editor',
      'site',
      'admin',
      'entry',
    ])
  })

  test('the allow list is empty and stays that way', () => {
    // The last two entries are closed. Each one was a hole in the layering
    // that lint could not see through, so re-adding one is a decision to take
    // deliberately, not a way past a lint failure.
    expect(ALLOWED_UPWARD_IMPORTS).toEqual([])
  })

  test('every layer fragment names a real path', () => {
    const fragments = LAYERS.flatMap((layer) => layer.dirs)
    const missing = fragments.filter(
      (fragment) =>
        !['', '.ts', '.tsx'].some((ext) => existsSync(path.join(REPO_ROOT, fragment + ext))),
    )
    expect(fragments.length).toBeGreaterThan(20)
    expect(missing).toEqual([])
  })

  /**
   * The converse: a directory the table does not name is unconstrained in both
   * directions, so a new `src/*` directory silently escapes the rule until
   * someone notices. Every top-level source directory must sit in some layer.
   */
  test('every directory directly under src/ is placed in a layer', () => {
    // Assets and generated output, not TypeScript modules: nothing imports
    // across them, so they have no place in the layer table.
    const UNLAYERED = ['src/css', 'src/generated']
    // An exemption for a directory that no longer exists is inert; pin it the
    // way the sibling test pins the layer fragments.
    for (const dir of UNLAYERED)
      expect({ dir, exists: existsSync(path.join(REPO_ROOT, dir)) }).toEqual({ dir, exists: true })
    const layered = new Set(LAYERS.flatMap((layer) => layer.dirs))
    const dirs = readdirSync(path.join(REPO_ROOT, 'src'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `src/${entry.name}`)
    expect(dirs.length).toBeGreaterThan(20)
    expect(dirs.filter((dir) => !layered.has(dir) && !UNLAYERED.includes(dir))).toEqual([])
  })
})

/**
 * Membership spot-checks: the sub-layered table places `src/scryfall` in
 * providers, `src/list` in core, and `src/importers` in engines, so each may
 * import downward and none upward.
 */
const importing = (filename: string, specifier: string): SpotCheck => ({
  code: `import { a } from '${specifier}'`,
  filename,
  options: [{ layers: LAYERS, allow: ALLOWED_UPWARD_IMPORTS }],
})
type SpotCheck = { code: string; filename: string; options: readonly unknown[] }

const UPWARD = [{ messageId: 'upwardImport' }]

testRule('no-upward-import', upwardImport, {
  valid: [
    importing('src/scryfall/x.ts', '../list/deck'),
    importing('src/list/x.ts', '../util/errors'),
    importing('src/importers/x.ts', '../scryfall/client'),
  ],
  invalid: [
    { ...importing('src/scryfall/x.ts', '../importers/csv-apply'), errors: UPWARD },
    { ...importing('src/list/x.ts', '../scryfall/client'), errors: UPWARD },
    { ...importing('src/importers/x.ts', '../admin/server'), errors: UPWARD },
    // The two edges once allow-listed, now enforced.
    { ...importing('src/api/x.ts', '../admin/api/save-helpers'), errors: UPWARD },
    { ...importing('src/cache/x.ts', '../cache-feed/host'), errors: UPWARD },
  ],
})
