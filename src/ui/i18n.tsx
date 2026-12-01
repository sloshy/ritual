/**
 * Solid bindings for the i18n runtime.
 *
 * The runtime (`src/i18n/runtime.ts`) is plain module state, which Solid cannot
 * observe. The store here derives the locale on screen reactively and writes
 * the runtime's state after it, so a locale switch actually re-renders:
 * {@link useT} hands back a `t` that **reads `locale()` on every call**, which
 * makes every `t()` inside JSX a real reactive dependency.
 *
 * The store also registers its accessor with the runtime
 * (`registerLocaleSource`), so `currentLocale()` itself becomes reactive inside
 * a tracking scope. That is what keeps the module-level renderers that read the
 * locale ambiently — `formatDateTime`, `formatPrice`, `compareDisplay`,
 * `changeSegments`, `cardLabelName` — in step with the `t()` calls around them,
 * without threading a translator through every one of them.
 *
 * That is necessary but not sufficient. Module-level label tables
 * (`SORT_BY_LABELS`, `NAV_DESTINATIONS`, …) are evaluated once at import, so a
 * table holding rendered strings would keep the nav and toolbar in the previous
 * language after a switch. The mechanical rule is that a label table holds
 * `MessageKey`s — data — and is resolved at render time.
 */

import {
  createContext,
  createDeferred,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  useContext,
  type Accessor,
} from 'solid-js'
import { ensureLocaleLoaded } from '../i18n/dictionary-fetch'
import { localeDirection } from '../i18n/direction'
import {
  appliedLocaleTag,
  DEFAULT_LOCALE,
  getDictionary,
  readLocaleOverride,
  readStoredLocale,
  registerLocaleSource,
  resolveBrowserLocale,
  setLocale as setRuntimeLocale,
  writeStoredLocale,
} from '../i18n/runtime'
import {
  tDynamic,
  tIn,
  tSegmentsIn,
  type MessageParams,
  type ParameterlessKey,
  type RenderParams,
  type TranslateArgs,
} from '../i18n/t'
import type { MessageKey } from '../i18n/messages/en'
import type { LocaleCatalog, LocaleTag, MessageSegment } from '../i18n/types'

/** What a deployment says about UI languages. */
export type LocaleConfig = {
  /** Its `uiLocale`; undefined when it has none or it is not known yet. */
  configured: string | undefined
  /** The locales it ships dictionaries for, English first. */
  available: readonly LocaleTag[]
}

/** What the i18n store derives the UI locale from. */
export type I18nInputs = {
  /**
   * The deployment's locale config, or `undefined` while it is not known.
   * Plain state: it never pends and never throws. The store is created above
   * the app's boot boundary, where a read of a source that fails would halt
   * the app.
   */
  config: Accessor<LocaleConfig | undefined>
  /** `?locale=` from the link the page was opened with. The public root reads it once; the admin omits it. */
  query?: string | undefined
}

/** The reactive translator handed to components. */
export type I18nStore = {
  /** The locale the text on screen is rendered in. Never pending; safe in a handler, a continuation and at setup. */
  locale: Accessor<LocaleTag>
  /** What a language picker shows: the pick while its dictionary loads, else `locale()`. */
  shown: Accessor<LocaleTag>
  /** True once the text is rendered from the deployment's config with its dictionary loaded. Latched; never pending. The public boot gate reads it. */
  booted: Accessor<boolean>
  /** Pick a UI language. Each call asks again, so a dictionary that failed is retried. */
  choose: (tag: LocaleTag) => void
  /** Reactive `t`: tracks {@link I18nStore.locale} on every call. */
  t: <K extends MessageKey>(key: K, ...args: TranslateArgs<K>) => string
  /** Reactive renderer for a key chosen at runtime. See {@link useTDynamic}. */
  tDynamic: (key: MessageKey, params?: RenderParams) => string
  /** Reactive `tSegments`, for a parameter that must render as markup mid-sentence. */
  tSegments: <K extends MessageKey>(key: K, params: MessageParams<K>) => MessageSegment[]
}

/** One pick of a UI language. A fresh object per pick: its identity is the pick. */
type LocalePick = { readonly tag: LocaleTag }

/**
 * What the text on screen was rendered from, and why: the locale **and** the
 * dictionary it had when it rendered (either changing means every `t()` call
 * may now answer differently), whether the deployment's config informed it,
 * and the pick it answers.
 */
type RenderedLocale = {
  readonly tag: LocaleTag
  readonly dictionary: LocaleCatalog | undefined
  /** False only for the boot rendering: the deployment's config was not known yet. */
  readonly informed: boolean
  /** The pick this rendering answers; undefined when no pick decided it. */
  readonly pick: LocalePick | undefined
}

/** What the tiers resolve to, and whether the deployment's config was among them. */
type LocaleTarget = { readonly tag: LocaleTag; readonly informed: boolean }

/** Answered for the available locales while the deployment's config is not known. */
const NO_LOCALES: readonly LocaleTag[] = Object.freeze([])

/** Every field of {@link RenderedLocale}, `pick` by identity. A new field is added here too. */
function sameRendering(a: RenderedLocale, b: RenderedLocale): boolean {
  return (
    a.tag === b.tag &&
    a.dictionary === b.dictionary &&
    a.informed === b.informed &&
    a.pick === b.pick
  )
}

/** Every field of {@link LocaleTarget}. A new field is added here too. */
function sameTarget(a: LocaleTarget | undefined, b: LocaleTarget | undefined): boolean {
  return a?.tag === b?.tag && a?.informed === b?.informed
}

/**
 * Stamp the locale onto the document, matching what the shell's `boot.js` did
 * before first paint, so a switch leaves no stale `lang` behind for screen
 * readers, hyphenation, or a right-to-left stylesheet.
 */
function applyDocumentLocale(tag: LocaleTag): void {
  const element = document.documentElement
  element.lang = tag
  element.dir = localeDirection(tag)
}

/**
 * The app's i18n store, created once in each app's root providers, above the
 * boot gate.
 *
 * The locale resolves, in order, from the `__ritualLocale__` seam, the pick, a
 * `?locale=` link, the stored choice, the browser's languages and the
 * deployment's configured `uiLocale`. The text on screen is a rendering of one
 * resolved locale with its dictionary: it never suspends, keeps the current
 * language on screen while a dictionary loads, and a later pick supersedes an
 * earlier one still in flight. One effect applies each landed rendering to the
 * runtime's plain state, the document and, for a pick, `localStorage`.
 */
export function createI18n(inputs: I18nInputs): I18nStore {
  // Plain, read once: boot facts that never change in a page session.
  const override = readLocaleOverride()
  const storedAtBoot = readStoredLocale()
  const preferred = navigator.languages
  const bootTag = appliedLocaleTag()
  const boot: RenderedLocale = {
    tag: bootTag,
    dictionary: getDictionary(bootTag),
    informed: false,
    pick: undefined,
  }

  // The pick. A fresh object each time, so the same language picked again asks
  // for its dictionary again.
  const [picked, setPicked] = createSignal<LocalePick | undefined>(undefined)

  // What the tiers resolve to. A memo, so a config that is written again with
  // the same answer (the admin re-reads its config on every navigation) asks
  // for nothing.
  const target = createMemo<LocaleTarget | undefined>(
    () => {
      const config = inputs.config()
      const pick = picked()
      if (config === undefined && pick === undefined) return undefined
      return {
        tag: resolveBrowserLocale({
          override,
          picked: pick?.tag,
          query: inputs.query,
          stored: storedAtBoot,
          preferred,
          configured: config?.configured,
          available: config?.available ?? NO_LOCALES,
        }),
        informed: config !== undefined,
      }
    },
    { equals: sameTarget },
  )

  // The rendering. Never suspends: the loading value answers until a first run
  // that fetches has landed, and a later run that fetches keeps the last one
  // readable. A plain function that returns a value or a promise, never
  // `async`: a language whose dictionary is loaded (English always is) lands in
  // the same flush, with no flight. The promise never rejects: a dictionary
  // that cannot be fetched answers English.
  const rendered = createDeferred<RenderedLocale>(
    () => {
      // Read here too: every pick re-runs this, same tag or not.
      const pick = picked()
      const wanted = target()
      if (wanted === undefined) return boot
      const land = (tag: LocaleTag): RenderedLocale => ({
        tag,
        dictionary: getDictionary(tag),
        informed: wanted.informed,
        pick,
      })
      if (wanted.tag === DEFAULT_LOCALE || getDictionary(wanted.tag) !== undefined) {
        return land(wanted.tag)
      }
      return ensureLocaleLoaded(wanted.tag).then(land)
    },
    { loadingValue: boot, equals: sameRendering },
  )

  // A plain function, never a memo of the tag: a dictionary that arrives for
  // the tag already in force (the seam) must re-run every reader.
  const locale: Accessor<LocaleTag> = () => rendered().tag
  // The pick until the rendering answers it. Compared as data, not read from
  // `isPending`, which is false during a source's first load. A pick that
  // changes nothing still lands a rendering that names it, so the picker's
  // value is re-applied.
  const shown: Accessor<LocaleTag> = () => {
    const pick = picked()
    return pick !== undefined && rendered().pick !== pick ? pick.tag : locale()
  }
  const booted = createMemo((prev: boolean = false) => prev || rendered().informed)

  // Reading `locale()` from inside `currentLocale()` is what makes every
  // module-level renderer reactive.
  registerLocaleSource(locale)
  onCleanup(() => registerLocaleSource(null))

  // The imperative boundary: the runtime's plain state, the document, localStorage.
  createEffect(
    () => rendered(),
    (now) => {
      // The boot rendering: the shell's own stamp stands. A pick that lands
      // before the config is known is applied and stored like any other.
      if (!now.informed && now.pick === undefined) return
      setRuntimeLocale(now.tag)
      applyDocumentLocale(now.tag)
      // What was applied, and only for a pick: a dictionary that could not be
      // fetched remembers English, so the next load does not retry it.
      if (now.pick !== undefined) writeStoredLocale(now.tag)
    },
  )

  return {
    locale,
    shown,
    booted,
    choose: (tag: LocaleTag): void => {
      setPicked({ tag })
    },
    t: <K extends MessageKey>(key: K, ...args: TranslateArgs<K>): string =>
      tIn(locale(), key, ...args),
    tDynamic: (key: MessageKey, params?: RenderParams): string => tDynamic(locale(), key, params),
    tSegments: <K extends MessageKey>(key: K, params: MessageParams<K>): MessageSegment[] =>
      tSegmentsIn(locale(), key, params),
  }
}

/** The app's i18n store, provided at each app's root. */
export const I18nContext = createContext<I18nStore>()

/**
 * The i18n store. Throws outside {@link I18nContext}: both app roots provide it
 * above everything that renders.
 */
export function useI18n(): I18nStore {
  return useContext(I18nContext)
}

/**
 * The reactive translator. `const t = useT()` at the top of a component, then
 * `t('ui.dialog.cancel')` in JSX — each call reads the locale, so the
 * text updates when the language changes.
 */
export function useT(): I18nStore['t'] {
  return useI18n().t
}

/**
 * A reactive translator for a key read out of a **data table** at render time —
 * `KeyHint.label`, `ShortcutGroup.title`, and the other `Record<Key, MessageKey>`
 * tables that store message keys rather than rendered text.
 *
 * `t`'s parameter checking keys off the *literal* message key, and a table
 * lookup has already widened that to the whole `MessageKey` union, so the check
 * cannot fire. The widening is absorbed by {@link ParameterlessKey}: a table
 * whose values need parameters will not type-check against this signature, so
 * "a label table entry that renders a raw `{placeholder}`" is a compile error
 * rather than a doc-comment rule.
 */
export function useTKey(): (key: ParameterlessKey) => string {
  return useI18n().tDynamic
}

/**
 * A reactive translator for a key **and** parameters chosen at runtime — a
 * response's `messageKey`/`messageParams`, a stored `EditorStatusMessage`.
 *
 * Unlike {@link useTKey} the parameters are unchecked here, which is sound only
 * because the producer (`apiMessage`, `statusMessage`) validated the pair while
 * it still had the literal key. Prefer `useT()` wherever the key is a literal.
 */
export function useTDynamic(): I18nStore['tDynamic'] {
  return useI18n().tDynamic
}

/**
 * The reactive segment renderer, for a sentence with one parameter that must
 * carry markup — a bolded phrase, a `<code>` span, a clickable card name. Render
 * the segments with `<For>` and wrap the `param` segment you care about; the
 * translator keeps control of where in the sentence it sits. When the markup is
 * a link to another site, `LinkedMessage` (`ui/LinkedMessage.tsx`) does this.
 */
export function useTSegments(): I18nStore['tSegments'] {
  return useI18n().tSegments
}
