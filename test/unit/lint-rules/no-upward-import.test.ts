import { REPO_ROOT } from '../../helpers/bun-lint'
import rule from '../../../lint-rules/no-upward-import.js'
import { testRule } from './tester'

// A three-layer table small enough to read; the real one is lint-rules/layers.js.
const LAYERS = [
  { name: 'domain', dirs: ['src/util', 'src/card', 'src/list'] },
  { name: 'editor', dirs: ['src/editor'] },
  { name: 'apps', dirs: ['src/site', 'src/admin'] },
]
const OPTIONS = [{ layers: LAYERS }]
/** One allow entry, used as a matched/unmatched pair below. */
const COMBINED_LIST_DEBT = [{ from: 'src/editor', to: 'src/site/combined-list' }]

testRule('no-upward-import', rule, {
  valid: [
    // Downward and same-layer imports, in every import form.
    {
      code: `import { a } from '../list/deck'`,
      filename: 'src/editor/commit.ts',
      options: OPTIONS,
    },
    {
      code: `import { a } from '../editor/useEditor'`,
      filename: 'src/site/DeckPage.tsx',
      options: OPTIONS,
    },
    {
      code: `import { a } from '../../site/data-types'`,
      filename: 'src/admin/api/x.ts',
      options: OPTIONS,
    },
    { code: `import { a } from './card-line'`, filename: 'src/card/card.ts', options: OPTIONS },
    { code: `export { a } from '../card/card'`, filename: 'src/list/deck.ts', options: OPTIONS },
    { code: `export * from '../util/fs'`, filename: 'src/editor/x.ts', options: OPTIONS },
    {
      code: `const m = await import('../list/deck')`,
      filename: 'src/editor/x.ts',
      options: OPTIONS,
    },
    // Bare specifiers are packages, never a layer — even when the text looks like a path
    // into a higher layer.
    {
      code: `import { a } from 'src/site/DeckPage'`,
      filename: 'src/list/deck.ts',
      options: OPTIONS,
    },
    // A statement with no source (nothing to resolve) is not a crash.
    { code: `export const a = 1`, filename: 'src/list/deck.ts', options: OPTIONS },
    // A dynamic import whose specifier is not a literal cannot be judged and is skipped.
    { code: `const m = await import(spec)`, filename: 'src/list/deck.ts', options: OPTIONS },
    // Files and targets outside every layer are unconstrained.
    {
      code: `import { a } from '../site/DeckPage'`,
      filename: 'src/commands/foo.ts',
      options: OPTIONS,
    },
    { code: `import { a } from '../i18n/t'`, filename: 'src/list/deck.ts', options: OPTIONS },
    // A sibling directory that merely shares a prefix is not the layer.
    {
      code: `import { a } from '../site-build/x'`,
      filename: 'src/list/deck.ts',
      options: OPTIONS,
    },
    // A single-module allow entry matches the file it names, extension and all.
    {
      code: `import { a } from '../editor/apply-batch'`,
      filename: 'src/list/list-mutate.ts',
      options: [{ layers: LAYERS, allow: [{ from: 'src/list/list-mutate', to: 'src/editor' }] }],
    },
    // The allow list is an exact (from, to) pair — this one matches.
    {
      code: `import { a } from '../site/combined-list'`,
      filename: 'src/editor/swap-targets.ts',
      options: [{ layers: LAYERS, allow: COMBINED_LIST_DEBT }],
    },
    // Type-only imports and re-exports can be opted out of the check.
    {
      code: `import type { A } from '../site/data-types'`,
      filename: 'src/editor/x.ts',
      options: [{ layers: LAYERS, ignoreTypeImports: true }],
    },
    {
      code: `export type { A } from '../site/data-types'`,
      filename: 'src/editor/x.ts',
      options: [{ layers: LAYERS, ignoreTypeImports: true }],
    },
    {
      code: `export type * from '../site/data-types'`,
      filename: 'src/editor/x.ts',
      options: [{ layers: LAYERS, ignoreTypeImports: true }],
    },
    // The longest matching fragment wins, so a sub-directory can sit lower than its parent.
    {
      code: `import { a } from '../../site/details/types'`,
      filename: 'src/list/x/y.ts',
      options: [
        {
          layers: [
            { name: 'domain', dirs: ['src/list', 'src/site/details'] },
            { name: 'apps', dirs: ['src/site'] },
          ],
        },
      ],
    },
  ],

  invalid: [
    {
      code: `import { DeckPage } from '../site/DeckPage'`,
      filename: 'src/editor/DeckEditController.tsx',
      options: OPTIONS,
      errors: [
        {
          messageId: 'upwardImport',
          data: {
            specifier: '../site/DeckPage',
            fromLayer: 'editor',
            fromDir: 'src/editor',
            toLayer: 'apps',
            toDir: 'src/site',
          },
        },
      ],
    },
    // Two layers up, from a nested importer.
    {
      code: `import { a } from '../../admin/api/save-helpers'`,
      filename: 'src/list/x/y.ts',
      options: OPTIONS,
      errors: [
        {
          messageId: 'upwardImport',
          data: {
            specifier: '../../admin/api/save-helpers',
            fromLayer: 'domain',
            fromDir: 'src/list',
            toLayer: 'apps',
            toDir: 'src/admin',
          },
        },
      ],
    },
    // Re-exports and dynamic imports count too.
    {
      code: `export { a } from '../editor/apply-batch'`,
      filename: 'src/list/list-mutate.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    {
      code: `export * from '../editor/apply-batch'`,
      filename: 'src/list/list-mutate.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    {
      code: `const m = await import('../editor/apply-batch')`,
      filename: 'src/list/list-mutate.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    // The option exempts type-only imports, not value imports.
    {
      code: `import { a } from '../site/DeckPage'`,
      filename: 'src/editor/x.ts',
      options: [{ layers: LAYERS, ignoreTypeImports: true }],
      errors: [{ messageId: 'upwardImport' }],
    },
    // An inline type specifier is a value import statement and is judged as one.
    {
      code: `import { type A } from '../site/DeckPage'`,
      filename: 'src/editor/x.ts',
      options: [{ layers: LAYERS, ignoreTypeImports: true }],
      errors: [{ messageId: 'upwardImport' }],
    },
    // Each upward statement is reported on its own.
    {
      code: `import { a } from '../site/DeckPage'\nimport { b } from '../admin/x'`,
      filename: 'src/editor/x.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }, { messageId: 'upwardImport' }],
    },
    // The longest fragment wins for the target: a sub-directory placed ABOVE its parent…
    {
      code: `import { a } from '../site/details/types'`,
      filename: 'src/list/x.ts',
      options: [
        {
          layers: [
            { name: 'domain', dirs: ['src/list', 'src/site'] },
            { name: 'apps', dirs: ['src/site/details'] },
          ],
        },
      ],
      errors: [
        {
          messageId: 'upwardImport',
          data: {
            specifier: '../site/details/types',
            fromLayer: 'domain',
            fromDir: 'src/list',
            toLayer: 'apps',
            toDir: 'src/site/details',
          },
        },
      ],
    },
    // …and for the importer: a file under the sub-directory is judged by the longer fragment.
    {
      code: `import { a } from '../../editor/apply-batch'`,
      filename: 'src/site/details/wanted.ts',
      options: [
        {
          layers: [
            { name: 'domain', dirs: ['src/site/details'] },
            { name: 'editor', dirs: ['src/editor'] },
            { name: 'apps', dirs: ['src/site'] },
          ],
        },
      ],
      errors: [
        {
          messageId: 'upwardImport',
          data: {
            specifier: '../../editor/apply-batch',
            fromLayer: 'domain',
            fromDir: 'src/site/details',
            toLayer: 'editor',
            toDir: 'src/editor',
          },
        },
      ],
    },
    // Windows separators are normalized before matching.
    {
      code: `import { a } from '../site/DeckPage'`,
      filename: 'src\\editor\\x.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    // …including the type-position import form.
    {
      code: `type P = import('../site/DeckPage').DeckPageProps`,
      filename: 'src/editor/x.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    // Type-only imports are checked by default.
    {
      code: `import type { A } from '../site/data-types'`,
      filename: 'src/editor/x.ts',
      options: OPTIONS,
      errors: [{ messageId: 'upwardImport' }],
    },
    // The allow list is exact: a neighbouring module in the same directory is not covered.
    {
      code: `import { a } from '../site/data-types'`,
      filename: 'src/editor/swap-targets.ts',
      options: [{ layers: LAYERS, allow: COMBINED_LIST_DEBT }],
      errors: [{ messageId: 'upwardImport' }],
    },
    // …and scoped to the importer too.
    {
      code: `import { a } from '../editor/apply-batch'`,
      filename: 'src/list/deck.ts',
      options: [{ layers: LAYERS, allow: [{ from: 'src/list/list-mutate', to: 'src/editor' }] }],
      errors: [{ messageId: 'upwardImport' }],
    },
  ],
})

/** An absolute path under a checkout at `root`, judged relative to it. */
const at = (root: string, file: string): Pick<AbsoluteCase, 'filename' | 'cwd'> => ({
  filename: `${root}/${file}`,
  cwd: root,
})
type AbsoluteCase = { filename: string; cwd: string }

const UPWARD = [{ messageId: 'upwardImport' }]
const IMPORT_SITE = `import { a } from '../site/DeckPage'`
/** A checkout path that itself contains a layer's directory. */
const NESTED = '/tmp/src/list/ritual'

testRule('no-upward-import', rule, {
  valid: [
    { code: IMPORT_SITE, ...at(REPO_ROOT, 'src/site/x.ts'), options: OPTIONS },
    { code: IMPORT_SITE, ...at(NESTED, 'src/site/x.ts'), options: OPTIONS },
  ],
  invalid: [
    { code: IMPORT_SITE, ...at(REPO_ROOT, 'src/editor/x.ts'), options: OPTIONS, errors: UPWARD },
    // A substring match on '/src/list/' would have put this file in 'domain'.
    { code: IMPORT_SITE, ...at(NESTED, 'src/editor/x.ts'), options: OPTIONS, errors: UPWARD },
    // The `root` option wins over the directory lint was started in.
    {
      code: IMPORT_SITE,
      filename: `${NESTED}/src/editor/x.ts`,
      cwd: `${NESTED}/src`,
      options: [{ root: NESTED, layers: LAYERS }],
      errors: UPWARD,
    },
  ],
})
