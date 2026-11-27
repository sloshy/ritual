/**
 * The Bun plugin that compiles Solid JSX with `@solidjs/compiler`, Solid's
 * native (Oxc) JSX compiler. Every `.tsx`/`.jsx` module the SPA bundles, the
 * from-source site and admin builds, and `bun test` load goes through it.
 *
 * The compiler rewrites JSX only: TypeScript syntax passes through untouched,
 * so a `.tsx` result goes back to Bun as `ts` (no JSX is left in it) and Bun
 * strips the types.
 *
 * `@solidjs/compiler` loads a native binding (`@solidjs/compiler-<platform>`)
 * when a module is first transformed. It is imported lazily, inside the load
 * hook, so a compiled `ritual` binary — which ships pre-built bundles and never
 * builds the SPAs — never evaluates it.
 */
import type { BunPlugin, Loader } from 'bun'
import path from 'node:path'
import { t } from '../i18n/t'
import { getErrorMessage } from '../util/errors'

/**
 * No source-map option: neither `Bun.build` nor Bun's runtime loader chains a
 * map a plugin hands back (checked on Bun 1.4.5 — bundle maps and stack traces
 * both point into the compiled code either way), so emitting one buys nothing.
 */
export type SolidPluginOptions = {
  /** `dom` for the browser bundles, `ssr` for `bun test` (which resolves Solid's server build). */
  generate: 'dom' | 'ssr'
  /**
   * Compile in dev mode: dev-only diagnostics, and the source names and
   * locations a dev diagnostic is attributed with (see `solidPlugin`).
   */
  dev?: boolean
}

const JSX_FILE = /\.[jt]sx$/
/** Every module a dev build names primitives in: JSX files and plain `.ts`/`.js`. */
const SOURCE_FILE = /\.[jt]sx?$/

/**
 * What `sourceNames.locations` paths are relative to: the repository root, so
 * a diagnostic's `at src/site/App.tsx:18:3` names the file whatever directory
 * the CLI was started from (the compiler defaults to the working directory).
 */
const PROJECT_ROOT = path.resolve(import.meta.dir, '..', '..')

/** The Bun loader that parses what the compiler hands back for `file` (no JSX is left in it). */
function loaderFor(file: string): Loader {
  const ext = path.extname(file)
  return ext === '.jsx' || ext === '.js' ? 'js' : 'ts'
}

/**
 * A dev build attributes every Solid diagnostic: the JSX transform's
 * `sourceNames` (on whenever `dev` is) labels components and binding effects
 * with their tag and `file:line:col`, and the standalone `transformSourceNames`
 * pass — which the compiler leaves to the build tool, as `@solidjs/vite-plugin`
 * runs it — names each `createSignal` / `createMemo` / `createEffect` / store
 * after the binding it is declared as and records its location, in `.ts`
 * modules as well as JSX. Together they give a console report its
 * `in <App> › <Row> › useThing.doubled` and `at src/ui/Row.tsx:18:3` lines.
 * Production builds run neither.
 */
export function solidPlugin(options: SolidPluginOptions): BunPlugin {
  const { generate, dev = false } = options
  return {
    name: 'ritual-solid',
    setup(build) {
      build.onLoad(
        { filter: dev ? SOURCE_FILE : JSX_FILE, namespace: 'file' },
        async ({ path: file }) => {
          // Packages ship compiled JavaScript; only Ritual's own sources are JSX.
          if (file.includes(`${path.sep}node_modules${path.sep}`)) return undefined
          const { transform, transformSourceNames } = await import('@solidjs/compiler')
          const source = await Bun.file(file).text()
          let named = source
          if (dev) {
            try {
              named = transformSourceNames(source, { filename: file, root: PROJECT_ROOT }).code
            } catch (cause) {
              throw new Error(
                t('cli.buildSite.sourceNamesFailed', { file, reason: getErrorMessage(cause) }),
                { cause },
              )
            }
          }
          if (!JSX_FILE.test(file)) return { loader: loaderFor(file), contents: named }
          let code: string
          try {
            code = transform(named, { filename: file, root: PROJECT_ROOT, generate, dev }).code
          } catch (cause) {
            throw new Error(
              t('cli.buildSite.jsxCompileFailed', { file, reason: getErrorMessage(cause) }),
              { cause },
            )
          }
          return { loader: loaderFor(file), contents: code }
        },
      )
    },
  }
}
