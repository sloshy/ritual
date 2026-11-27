import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'
import solidV2 from 'eslint-plugin-solid/configs/v2'
import noAnonymousObjectTypes from './eslint-rules/no-anonymous-object-types.js'
import noBareIntlLocale from './eslint-rules/no-bare-intl-locale.js'
import noInlinePlural from './eslint-rules/no-inline-plural.js'
import noUntranslatedLiteral from './eslint-rules/no-untranslated-literal.js'
import noUpwardImport from './eslint-rules/no-upward-import.js'
import { loadUntranslatedBaseline } from './eslint-rules/untranslated-baseline.js'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The web UIs' sources: both SPAs and the layers they are built from. */
const WEB_SOURCES = [
  'src/site/**/*.{ts,tsx}',
  'src/list-view/**/*.{ts,tsx}',
  'src/editor/**/*.{ts,tsx}',
  'src/ui/**/*.{ts,tsx}',
  'src/admin/site/**/*.{ts,tsx}',
]

/** A rule's severity raised to `error`, its options kept; `off` stays off. */
function raiseToError(entry) {
  const [level, ...options] = Array.isArray(entry) ? entry : [entry]
  if (level === 0 || level === 'off') return 'off'
  return options.length > 0 ? ['error', ...options] : 'error'
}

/**
 * `eslint-plugin-solid`'s `v2` preset, every rule it turns on raised to
 * `error`: a warning neither fails the run nor can be bulk-suppressed, and the
 * violations that predate the preset are bulk-suppressed in
 * `eslint-suppressions.json` (ESLint's native suppressions). That file only
 * shrinks: lint fails on a suppression that no longer matches anything, so a
 * fix is followed by `bun run lint --prune-suppressions`.
 */
const SOLID_RULES = Object.fromEntries(
  Object.entries(solidV2.rules).map(([rule, entry]) => [rule, raiseToError(entry)]),
)

const RULES_DIR = path.join(import.meta.dirname, 'eslint-rules')

/**
 * A hash of the rule sources. ESLint's `--cache` keys results on the config,
 * and a plugin enters the config only as `name@version` — so without a version
 * that changes with the code, editing a rule would keep serving cached passes.
 */
const RULES_VERSION = createHash('sha256')
  .update(
    readdirSync(RULES_DIR)
      .filter((file) => file.endsWith('.js'))
      .sort()
      .map((file) => readFileSync(path.join(RULES_DIR, file), 'utf8'))
      .join('\0'),
  )
  .digest('hex')
  .slice(0, 16)

// Project-local plugin housing custom rules that enforce AGENTS.md guidelines.
const ritualPlugin = {
  meta: { name: 'ritual', version: RULES_VERSION },
  rules: {
    'no-anonymous-object-types': noAnonymousObjectTypes,
    'no-upward-import': noUpwardImport,
    'no-bare-intl-locale': noBareIntlLocale,
    'no-inline-plural': noInlinePlural,
    'no-untranslated-literal': noUntranslatedLiteral,
  },
}

// Focused ruleset: rules picked to catch the kinds of issues code review has
// flagged in this codebase, plus a small set of clear-bug rules. The
// broader `recommendedTypeChecked` preset is deliberately NOT extended — it
// surfaces hundreds of stylistic violations across this codebase that would
// need a separate cleanup pass.
export default [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'out/**',
      'coverage/**',
      'docs-site/**',
      'research/**',
      // Agent worktrees: whole other checkouts, linted from their own root.
      '.claude/worktrees/**',
      // Scratch folders unit tests create and delete; lint runs beside them.
      'test/temp/**',
      '.admin-dist/**',
      'src/generated/**',
      'src/site/app.compiled.js',
      'src/site/styles.compiled.css',
      'src/admin/site/app.compiled.js',
      'src/admin/site/styles.compiled.css',
      'app.svg',
      'ritual',
      '**/*.d.ts',
    ],
  },
  js.configs.recommended,
  {
    // A disable comment that suppresses nothing is an error, so an escape hatch
    // cannot outlive the text it was written for.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: {
        ...globals.node,
        ...globals.browser,
        Bun: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      ritual: ritualPlugin,
    },
    rules: {
      // TypeScript already resolves type names — `no-undef` only knows about
      // values and produces false positives for built-in TS types like
      // `BufferEncoding`, `NodeJS`, etc.
      'no-undef': 'off',

      // ── Targeted: catches review issue #3 (parseInt without radix) ────
      radix: 'error',

      // ── Targeted: catches review issue #1 (missing return types on the
      // module boundary, e.g. exported functions). Narrower than
      // `explicit-function-return-type`, which would flag every inline arrow.
      '@typescript-eslint/explicit-module-boundary-types': 'error',

      // ── Targeted: enforces AGENTS.md #2 (no anonymous object types
      // outside named declarations). Catches the kind of inline `{ … }`
      // shape that once turned up in `watchedDirs`.
      'ritual/no-anonymous-object-types': 'error',

      // ── i18n framework.
      // All three landed at `warn` and flipped to `error` per directory as
      // each surface converted, which is what made a ~2,000-message
      // migration reviewable instead of a big bang. Each rule carries its own
      // scope/carve-out defaults — see the rule files.
      //
      // The ratchet is now fully closed: all three are `error` everywhere,
      // with the site, admin and CLI strings routed through the catalog. The
      // remaining English-by-contract surfaces (see AGENTS.md) are excluded by
      // path in `eslint-rules/no-untranslated-literal.js` rather than downgraded
      // here, so a new violation in a converted directory fails the build.
      //
      // `no-untranslated-literal` covers all of `src/`; the text that predates
      // that widening is listed in `eslint-rules/untranslated-baseline.json`,
      // which only shrinks (a converted string's entry is reported as stale
      // until deleted — see AGENTS.md "Localization").
      'ritual/no-untranslated-literal': [
        'error',
        {
          root: import.meta.dirname,
          baseline: loadUntranslatedBaseline(import.meta.dirname),
        },
      ],
      'ritual/no-bare-intl-locale': 'error',
      'ritual/no-inline-plural': 'error',

      // ── Directory layering.
      // Bottom-up: a file may import its own layer or anything below, never
      // above. Directories missing from the table are unconstrained. The
      // `allow` list is the known debt at the time the rule landed; the change
      // that closes a debt deletes its entry — never widen one. The list is
      // now empty, so the layering holds with no exceptions at all.
      'ritual/no-upward-import': [
        'error',
        {
          layers: [
            // `domain` is sub-layered into three. Fragments pin a single
            // file whose imports differ from its directory's layer
            // (longest-fragment-wins, see eslint-rules/no-upward-import.js).
            {
              name: 'core',
              dirs: [
                'src/i18n',
                'src/util',
                'src/config',
                'src/card',
                'src/list',
                'src/changes',
                'src/theme',
                'src/export',
                // The export engine's words, outside the persistence fence;
                // the config validator words a preset refusal through it.
                'src/export-wording',
                'src/buylist',
                'src/sync',
                'src/scryfall/types',
                'src/scryfall/card-utils',
                'src/pricing/price-currency',
                // The display formatter a message's price param renders through.
                'src/pricing/money-format',
                'src/pricing/price-source',
                'src/pricing/price-summary',
                'src/pricing/price-data',
                'src/cache/constants',
                'src/importers/text-file',
                'src/importers/archidekt-types',
                'src/importers/archidekt-categories',
                'src/importers/archidekt-collection',
                'src/importers/csv',
                // Dependency-free release coordinates, read by config/source-offer.
                'src/update/release-source',
              ],
            },
            {
              name: 'providers',
              dirs: [
                'src/scryfall',
                'src/cache',
                'src/cardkingdom',
                'src/pricing',
                'src/auth',
                // Imports `cache/bulk-provenance`; every importer is a command.
                'src/card/printing-pin',
                // Type-only imports from `buylist`, `cardkingdom`, `pricing`, `list`.
                'src/site-build/types',
              ],
            },
            {
              name: 'engines',
              dirs: [
                'src/clients',
                'src/importers',
                'src/deck-sync',
                'src/collection-sync',
                'src/api',
                'src/site-build',
                // `self-update`'s release lookup, verification and binary swap.
                'src/update',
                // `ritual doctor`'s facts and verdicts; the migration check is
                // handed in from the entry layer (`setMigrationProbe`).
                'src/doctor',
                // The cross-list summary: counts lists (core) and prices them
                // with the single-list price engine (providers).
                'src/summary',
              ],
            },
            { name: 'ui', dirs: ['src/ui'] },
            { name: 'list-view', dirs: ['src/list-view'] },
            { name: 'editor', dirs: ['src/editor'] },
            { name: 'site', dirs: ['src/site'] },
            { name: 'admin', dirs: ['src/admin'] },
            {
              name: 'entry',
              dirs: [
                'src/cli',
                'src/commands',
                'src/mcp',
                'src/serve',
                'src/skills',
                // The migration engine refreshes installed skills.
                'src/migrate',
                'src/cache-server',
                'src/cache-feed',
              ],
            },
          ],
          // Empty, and meant to stay that way: fix the layering, not the list.
          allow: [],
        },
      ],

      // ── Targeted: catches review issue #4 (commander `.action(cb)` lands
      // `options` as `any` because of commander's `(...args: any[])` signature).
      // `no-unsafe-argument` flags passing that `any` into typed APIs.
      '@typescript-eslint/no-unsafe-argument': 'error',

      // ── Clear-bug rules (low false-positive, real bug classes) ─────────
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-base-to-string': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': 'error',

      // ── Style cleanup (cheap to fix, prevents bit-rot) ─────────────────
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-unused-vars': 'off', // ts-eslint's variant supersedes the core rule
      // The core rule reads a TypeScript overload set as a redeclaration; the
      // ts-eslint variant understands overload signatures.
      'no-redeclare': 'off',
      '@typescript-eslint/no-redeclare': 'error',
      'prefer-const': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-escape': 'error',
      'no-useless-assignment': 'error',
      // `no-unassigned-vars` produces false positives for SolidJS refs
      // (`let foo!: HTMLDivElement; ref={foo}` — Solid populates the var via
      // the JSX `ref` prop). The rule doesn't see that as an assignment.
      'no-unassigned-vars': 'off',
      'no-control-regex': 'error',
    },
  },
  {
    // The whole preset (plugins, settings, language options), restricted to the
    // web sources, with its rules raised.
    ...solidV2,
    files: WEB_SOURCES,
    rules: SOLID_RULES,
  },
  {
    // Every spec and helper takes `test` / `expect` from the shared module, so
    // the Solid diagnostics fixture runs for every test.
    files: ['test/e2e/**/*.{ts,tsx,mts}'],
    ignores: ['test/e2e/helpers/test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...['@playwright/test', 'playwright/test'].map((name) => ({
              name,
              importNames: ['test', 'expect'],
              message:
                "Import test/expect from test/e2e/helpers/test.ts, whose fixture fails a test on Solid dev diagnostics (types may still come from '@playwright/test').",
            })),
          ],
        },
      ],
    },
  },
  {
    files: ['test/**/*.{ts,tsx}'],
    rules: {
      // Test files don't need full module-boundary typing.
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      // Tests routinely use ad-hoc inline shapes for mock data and response
      // assertions; requiring a named type for every one would be high noise.
      'ritual/no-anonymous-object-types': 'off',
      // Tests assert on English by design (the suite pins `locale=en`), and
      // they construct plural fixtures deliberately.
      'ritual/no-untranslated-literal': 'off',
      'ritual/no-inline-plural': 'off',
      // `ritual/no-bare-intl-locale` deliberately stays ON here. A bare
      // `localeCompare` / `toLocaleString` in a test follows the *host* locale,
      // which is precisely the cross-machine flakiness `LOCALE_ENV` and
      // Playwright's `locale: 'en-US'` exist to prevent — the rule catches the
      // one hole those two cannot cover. A test that means to exercise the bare
      // form uses an `eslint-disable-next-line` at that line.
    },
  },
]
