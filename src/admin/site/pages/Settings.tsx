import type { JSX } from '@solidjs/web'
import { action, createMemo, createSignal, For, Show, useContext } from 'solid-js'
import type {
  AdminConfig,
  CacheSource,
  RitualConfig,
  SiteConfig,
} from '../../../config/ritual-config'
// Value imports here must stay browser-safe: ritual-config pulls in node:fs,
// so only its types may be imported into the admin SPA bundle.
import { DEFAULT_CACHE_LOCK_TIMEOUT_SECONDS } from '../../../cache/constants'
import { DEFAULT_SEARCH_DEBOUNCE_MS } from '../../../config/search-debounce'
import { CARD_LANGUAGES, isCardLanguage, languageLabel } from '../../../card/card-language'
import {
  PRICE_SOURCE_LABELS,
  VALID_PRICE_SOURCES,
  isPriceSource,
  withPriceSource,
} from '../../../pricing/price-source'
import { applyPriceConfig } from '../hooks/usePriceView'
import { formatCardCategories, parseCardCategoriesInput } from '../../../card/card-categories'
import { setDefaultCategories } from '../../../config/default-categories'
import {
  INCLUDE_ALL,
  defaultSiteSelection,
  type SiteSelectionConfig,
} from '../../../config/list-selection'
import { applyDefaultLanguage } from '../hooks/useDefaultLanguage'
import { adoptConfiguredLocale, availableLocales } from '../hooks/useAdminLocale'
import { localeEndonym } from '../../../site/LanguageSwitcher'
import { isLocaleTagError, parseLocaleTag } from '../../../i18n/locale-tag'
import type { LocaleTag, MessageSegment } from '../../../i18n/types'
import { useI18n, useT, useTSegments } from '../../../ui/i18n'
import { apiMessage } from '../../../api/result'
import { renderSyncMessage, type SyncMessage } from '../../../sync/message'
import { StatusAlerts } from '../components/StatusAlerts'
import { TotpSettings } from '../components/TotpSettings'
import { PageHeading } from '../components/PageHeading'
import * as api from '../api'
import { AdminConfigContext } from '../admin-config'
import { AdminSessionContext } from '../admin-session'
import { createNotice } from '../notice'
import { call, reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import { DEFAULT_THEME_NAME, isThemeName, themeNames } from '../../../theme/themes'
import { COMMAND, CONFIG_KEY, ENV_VAR, EXAMPLE, FLAG, commandLine } from '../../../util/cli-tokens'

function listToString(list: string[]): string {
  return list.join('\n')
}

function parseList(value: string): string[] {
  return value
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * The `site` keys this page stores by presence: absent means the built-in
 * default, so the control's "off"/blank position deletes the key rather than
 * writing the default back as an explicit value.
 */
type OptionalSiteKey = 'apiBaseUrl' | 'sellMode' | 'theme'

/** The keys of the `admin` block that hold a list, edited one entry per line. */
type AdminListKey = {
  [K in keyof AdminConfig]-?: AdminConfig[K] extends string[] ? K : never
}[keyof AdminConfig]

/** The event a text field's change handler reads. */
type TextFieldEvent = { currentTarget: HTMLInputElement | HTMLTextAreaElement }

/**
 * A change handler for a field whose stored value is a normalised form of the
 * text (a list, a trimmed string, a number). It commits on change (on leaving
 * the field), not on every keystroke: the field's binding re-applies the stored
 * value whenever the draft changes, so committing per keystroke would erase a
 * newline or a space being typed. `commit` stores the typed text and returns the
 * text that stands for what it stored, which is written back into the field: the
 * binding does not re-apply a stored value that did not change.
 */
function committing(commit: (typed: string) => string): (e: TextFieldEvent) => void {
  return (e) => {
    const shown = commit(e.currentTarget.value)
    if (e.currentTarget.value !== shown) e.currentTarget.value = shown
  }
}

/** Render a stored `set:collector` printing key with the set code uppercased for display. */
function displayBannedPrinting(key: string): string {
  const colon = key.indexOf(':')
  return colon > 0 ? `${key.slice(0, colon).toUpperCase()}:${key.slice(colon + 1)}` : key
}

export function Settings(): JSX.Element {
  const t = useT()
  const tSegments = useTSegments()
  const { locale } = useI18n()
  const session = useContext(AdminSessionContext)
  const admin = useContext(AdminConfigContext)
  // The snapshot this form edits, page-local and not re-asked by the shell's
  // config reloads: they must not re-seed a draft being edited. Read under the
  // page's boundary, which shows a failed load with Try again.
  const loaded = createMemo(() => api.config())
  /** The form's edits, seeded from the snapshot once per load. */
  const [draft, setDraft] = createSignal<RitualConfig>(() => loaded())
  const notice = createNotice()
  // The Default Categories field keeps the *typed* text, not the parsed value:
  // `parseCardCategoriesInput` trims, folds inner whitespace and dedupes, so
  // binding the canonical spelling back into the input would rewrite it
  // mid-typing (typing `Ramp,` would snap straight back to `Ramp`). `null` means
  // "show the config's canonical spelling", which is what a fresh load and a
  // completed save want.
  const [categoriesDraft, setCategoriesDraft] = createSignal<string | null>(null)
  /**
   * The refusal for the current draft, or `undefined` while it parses. A refused
   * draft is never committed, so without this the field would keep the typed
   * text while Save quietly persisted the last accepted vocabulary. Held as the
   * parser's message and rendered in the JSX, so a language switch relabels it.
   */
  const categoriesError = createMemo((): SyncMessage | undefined => {
    const typed = categoriesDraft()
    if (typed === null) return undefined
    const parsed = parseCardCategoriesInput(typed)
    return parsed.ok ? undefined : parsed.error
  })

  /**
   * Render a hint's segments with every parameter wrapped in `<code>`. The
   * message is drawn as segments rather than split around the sample, so a
   * translator can put the code where their word order wants it.
   */
  const withCode = (segments: MessageSegment[]) => (
    <For each={segments}>
      {(segment) => (segment.kind === 'param' ? <code>{segment.value}</code> : segment.value)}
    </For>
  )

  /** The stored `site.theme` as loaded from the server. */
  const loadedTheme = (): string | undefined => loaded().site?.theme

  /**
   * Pushes for the app-level holders that the saved config feeds, each read
   * once at boot or at a page mount, so an already-mounted page follows the
   * save without a reload.
   */
  const publishSavedConfig = (saved: RitualConfig): void => {
    // The default-language holders are primed once at boot (no per-page
    // re-fetch), so a saved change must be pushed for an already-mounted
    // editor page to stamp the new language without a reload.
    applyDefaultLanguage(saved.defaultLanguage)
    // Same again for the price stores: the shared price-view store is
    // seeded at page mount, so a save must push the new list for already-
    // mounted editors to update their store picker and price reads.
    applyPriceConfig(saved.defaultPriceSource, saved.priceSources)
    // Same again for the category vocabulary: `useAdminConfigDefaults` primes
    // the module signal once per page mount, so without this push an
    // already-open editor keeps offering the stale suggestions.
    setDefaultCategories(saved.defaultCategories)
    // Same reasoning for the interface language: the admin resolves it once at
    // boot, so a saved change has to be pushed for the running app to adopt it
    // (it is the weakest tier, so an explicit choice still wins).
    adoptConfiguredLocale(saved.uiLocale)
  }

  /**
   * Store the draft, then re-read what the save can move. The form is locked
   * while this runs, so the draft cannot change under it.
   */
  const save = action(function* (submitted: RitualConfig) {
    notice.begin()
    // An empty string is how the route clears the default store; an absent key
    // would leave the stored one in place.
    const patch: api.ConfigPatch = {
      ...submitted,
      defaultPriceSource: submitted.defaultPriceSource ?? '',
    }
    try {
      yield* call(api.saveConfig(patch))
    } catch (error) {
      notice.fail(error, apiMessage('admin.settings.saveFailed'))
      return
    }
    // Sell mode is the one setting the client cannot compute for itself: a
    // server started with `--sell-mode` stays on whatever was just stored, so
    // the effective value comes from the re-read status, which the app root
    // feeds to every sell surface.
    yield reloaded(session.status, admin.source)
    publishSavedConfig(submitted)
    // The field shows the submitted vocabulary in its canonical spelling.
    setCategoriesDraft(null)
    // Last: the alert lands in the same update as the re-read status, and the
    // root effect feeds the sell flag from that status in the update's
    // continuation, so the "Settings saved" alert is the point at which every
    // pushed change has landed: the editors' sell toggle, the Move Cards sell
    // controls and the Cache page's buylist card have appeared (or gone) by the
    // time it shows. Anything waiting on the save, a person or the e2e helper,
    // can synchronize on the alert alone.
    notice.succeed(apiMessage('admin.settings.saved'))
  })

  const handleSave = (): void => {
    if (!notice.busy()) void save(draft())
  }

  const updateField = <K extends keyof RitualConfig>(field: K, value: RitualConfig[K]) => {
    setDraft((prev) => ({ ...prev, [field]: value }))
  }

  // Admin settings live under the nested `admin` object; merge into it so the
  // other admin fields are preserved.
  const updateAdminField = <K extends keyof AdminConfig>(field: K, value: AdminConfig[K]) => {
    setDraft((prev) => ({ ...prev, admin: { ...prev.admin, [field]: value } }))
  }

  /** Store one admin list from its text; returns the text the stored list shows as. */
  const updateAdminListField = (field: AdminListKey, value: string): string => {
    const list = parseList(value)
    setDraft((prev) => ({ ...prev, admin: { ...prev.admin, [field]: list } }))
    return listToString(list)
  }

  // The selection lists live under `site`; show the field's value or its default
  // (['*'] for include lists, [] for exclude lists) when absent.
  const siteList = (field: keyof SiteSelectionConfig, fallback: string[]): string[] =>
    draft().site?.[field] ?? fallback

  /** Store one selection list from its text; returns the text the stored list shows as. */
  const updateSiteListField = (field: keyof SiteSelectionConfig, value: string): string => {
    const list = parseList(value)
    setDraft((prev) => {
      // When the `site` object doesn't exist yet (init-site not run), seed all
      // three lists with the default so the untouched textareas keep showing '*'
      // and aren't dropped on save. An existing site keeps its other fields
      // (deployment settings and the other selection lists) via the spread.
      const site = prev.site ?? defaultSiteSelection()
      return { ...prev, site: { ...site, [field]: list } }
    })
    return listToString(list)
  }

  /**
   * Write one optional `site` key, or delete it when the value is `undefined`.
   *
   * The delete-means-unset contract is load-bearing and worth stating exactly
   * once: it only round-trips to a genuinely absent key because `PUT
   * /api/config` replaces `site` wholesale, and it is what keeps `config get
   * site.sellMode` exiting 3 (not_found) after an untick rather than reporting
   * an explicit `false` that reads like a standing decision the default already
   * makes. Seeding from `defaultSiteSelection()` keeps the untouched selection
   * textareas showing `*` when no `site` object exists yet (init-site not run).
   */
  const updateSiteKey = <K extends OptionalSiteKey>(key: K, value: SiteConfig[K] | undefined) => {
    setDraft((prev) => {
      const site: SiteConfig = { ...(prev.site ?? defaultSiteSelection()) }
      if (value === undefined) delete site[key]
      else site[key] = value
      return { ...prev, site }
    })
  }

  const siteTheme = (): string => draft().site?.theme ?? DEFAULT_THEME_NAME
  // Options come from the theme as *loaded*, not the draft: a custom theme
  // stays selectable after the user picks a built-in and changes their mind.
  const siteThemeOptions = createMemo((): string[] => {
    const stored = loadedTheme()
    return stored === undefined || isThemeName(stored) ? themeNames : [...themeNames, stored]
  })

  // Banned default printings live under `site`. Stored keys are lowercase
  // (`sld:123`) but shown with the set code uppercased; the server re-normalizes
  // whatever is submitted on save.
  const bannedPrintingsText = (): string =>
    (draft().site?.bannedPrintings ?? []).map(displayBannedPrinting).join('\n')

  /** Store the banned printings from their text; returns the text they show as. */
  const updateBannedPrintings = (value: string): string => {
    const bannedPrintings = parseList(value)
    setDraft((prev) => {
      const site = prev.site ?? defaultSiteSelection()
      return { ...prev, site: { ...site, bannedPrintings } }
    })
    return bannedPrintings.map(displayBannedPrinting).join('\n')
  }

  return (
    <div>
      <PageHeading page="settings" />
      <LoadBoundary fallback={<LoadingNote>{t('admin.settings.loading')}</LoadingNote>}>
        <StatusAlerts status={notice.status()} error={notice.error()} />
        {/* Locked while a save is in flight, the two-factor block and Save
            included: nothing typed during the save can be lost when it lands. */}
        <fieldset
          class={['form-container', 'settings-form', { 'is-pending': notice.busy() }]}
          disabled={notice.busy()}
        >
          {/* Directories */}
          <div>
            <label class="form-label">{t('admin.settings.decksDir')}</label>
            <input
              type="text"
              class="form-input"
              name="decksDir"
              placeholder={t('admin.settings.decksDirPlaceholder')}
              value={draft().decksDir}
              onInput={(e) => updateField('decksDir', e.currentTarget.value)}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.collectionsDir')}</label>
            <input
              type="text"
              class="form-input"
              name="collectionsDir"
              placeholder={t('admin.settings.collectionsDirPlaceholder')}
              value={draft().collectionsDir}
              onInput={(e) => updateField('collectionsDir', e.currentTarget.value)}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.wantedDir')}</label>
            <input
              type="text"
              class="form-input"
              name="wantedDir"
              placeholder={t('admin.settings.wantedDirPlaceholder')}
              value={draft().wantedDir}
              onInput={(e) => updateField('wantedDir', e.currentTarget.value)}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.artDir')}</label>
            <input
              type="text"
              class="form-input"
              name="artDir"
              placeholder={t('admin.settings.artDirPlaceholder')}
              value={draft().artDir}
              onInput={(e) => updateField('artDir', e.currentTarget.value)}
            />
            <p class="form-hint">{t('admin.settings.artDirHint')}</p>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.defaultPriceSource')}</label>
            <select
              class="form-input"
              name="defaultPriceSource"
              value={draft().defaultPriceSource ?? ''}
              onChange={(e) => {
                const raw = e.currentTarget.value
                updateField('defaultPriceSource', isPriceSource(raw) ? raw : undefined)
              }}
            >
              <option value="">{t('admin.settings.defaultPriceSourceAuto')}</option>
              <For each={VALID_PRICE_SOURCES}>
                {(source) => <option value={source}>{t(PRICE_SOURCE_LABELS[source])}</option>}
              </For>
            </select>
            <p class="form-hint">{t('admin.settings.defaultPriceSourceHint')}</p>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.priceSources')}</label>
            <For each={VALID_PRICE_SOURCES}>
              {(source) => (
                <label class="checkbox-label">
                  <input
                    type="checkbox"
                    name={`priceSource-${source}`}
                    checked={draft().priceSources.includes(source)}
                    onChange={(e) => {
                      const checked = e.currentTarget.checked
                      setDraft((prev) => ({
                        ...prev,
                        priceSources: withPriceSource(prev.priceSources, source, checked),
                      }))
                    }}
                  />
                  {t(PRICE_SOURCE_LABELS[source])}
                </label>
              )}
            </For>
            <p class="form-hint form-hint-top">{t('admin.settings.priceSourcesHint')}</p>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.defaultCategories')}</label>
            <input
              type="text"
              class={['form-input', { 'form-input--invalid': categoriesError() !== undefined }]}
              name="defaultCategories"
              aria-invalid={categoriesError() !== undefined ? 'true' : 'false'}
              value={categoriesDraft() ?? formatCardCategories(draft().defaultCategories)}
              onInput={(e) => {
                setCategoriesDraft(e.currentTarget.value)
                // A refused draft is not committed — the last accepted value
                // stays in `draft()` — so the refusal is shown below the field
                // rather than swallowed.
                const parsed = parseCardCategoriesInput(e.currentTarget.value)
                if (parsed.ok) updateField('defaultCategories', parsed.categories)
              }}
            />
            <p class="form-hint form-hint-top">{t('admin.settings.defaultCategoriesHint')}</p>
            <Show when={categoriesError()}>
              {(message) => (
                <p class="form-error" role="alert">
                  {renderSyncMessage(message())}
                </p>
              )}
            </Show>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.defaultLanguage')}</label>
            <select
              class="form-input"
              name="defaultLanguage"
              value={draft().defaultLanguage}
              onChange={(e) => {
                const value = e.currentTarget.value
                if (isCardLanguage(value)) updateField('defaultLanguage', value)
                else e.currentTarget.value = draft().defaultLanguage
              }}
            >
              <For each={CARD_LANGUAGES}>
                {(code) => (
                  <option value={code}>
                    {t('admin.settings.languageOption', {
                      name: languageLabel(code, locale()),
                      code,
                    })}
                  </option>
                )}
              </For>
            </select>
            <p class="form-hint form-hint-top">{t('admin.settings.defaultLanguageHint')}</p>
          </div>
          {/* Deliberately below Default Language and worded against it: the two
              are orthogonal, and reading one as the other is the mistake the
              naming split exists to prevent. */}
          <div>
            <label class="form-label">{t('admin.settings.uiLocale')}</label>
            <select
              class="form-input"
              name="uiLocale"
              value={draft().uiLocale}
              onChange={(e) => {
                // Validated at the edge like every other tag, so a hand-edited
                // option value can never reach an `Intl` constructor.
                const parsed = parseLocaleTag(e.currentTarget.value)
                if (isLocaleTagError(parsed)) e.currentTarget.value = draft().uiLocale
                else updateField('uiLocale', parsed)
              }}
            >
              <For each={availableLocales()}>
                {(tag: LocaleTag) => (
                  <option value={tag} lang={tag}>
                    {t('admin.settings.uiLocaleOption', { endonym: localeEndonym(tag), tag })}
                  </option>
                )}
              </For>
            </select>
            <p class="form-hint form-hint-top">{t('admin.settings.uiLocaleHint')}</p>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.cacheSource')}</label>
            <select
              class="form-input"
              name="cacheSource"
              value={draft().cacheSource}
              onChange={(e) => updateField('cacheSource', e.currentTarget.value as CacheSource)}
            >
              <option value="scryfall">{t('admin.settings.cacheSourceScryfall')}</option>
              <option value="feed">{t('admin.settings.cacheSourceFeed')}</option>
            </select>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.cacheFeedUrl')}</label>
            <input
              type="text"
              class="form-input"
              name="cacheFeedUrl"
              placeholder={t('admin.settings.cacheFeedUrlPlaceholder', { url: EXAMPLE.feedUrl })}
              value={draft().cacheFeedUrl ?? ''}
              onInput={(e) => updateField('cacheFeedUrl', e.currentTarget.value)}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.cacheDir')}</label>
            <input
              type="text"
              class="form-input"
              name="cacheDir"
              placeholder={t('admin.settings.cacheDirPlaceholder')}
              value={draft().cacheDir ?? ''}
              onInput={(e) => updateField('cacheDir', e.currentTarget.value)}
            />
            <p class="form-hint">
              {t('admin.settings.cacheDirHint', { envVar: ENV_VAR.cacheDir })}
            </p>
          </div>
          <div>
            <label class="form-label">{t('admin.settings.cacheLockTimeout')}</label>
            <input
              type="number"
              class="form-input"
              name="cacheLockTimeoutSeconds"
              min={1}
              step={1}
              placeholder={t('admin.settings.cacheLockTimeoutPlaceholder')}
              value={draft().cacheLockTimeoutSeconds}
              onChange={committing((typed) => {
                const seconds = parseInt(typed, 10) || DEFAULT_CACHE_LOCK_TIMEOUT_SECONDS
                updateField('cacheLockTimeoutSeconds', seconds)
                return String(seconds)
              })}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.searchDebounce')}</label>
            <input
              type="number"
              class="form-input"
              name="searchDebounceMs"
              min={0}
              step={100}
              placeholder={t('admin.settings.searchDebouncePlaceholder')}
              value={draft().searchDebounceMs}
              onChange={committing((typed) => {
                const n = parseInt(typed, 10)
                const ms = Number.isFinite(n) && n >= 0 ? n : DEFAULT_SEARCH_DEBOUNCE_MS
                updateField('searchDebounceMs', ms)
                return String(ms)
              })}
            />
            <p class="form-hint form-hint-top">{t('admin.settings.searchDebounceHint')}</p>
          </div>
          <label class="checkbox-label">
            <input
              type="checkbox"
              name="updateCheck"
              checked={draft().updateCheck}
              onChange={(e) => updateField('updateCheck', e.currentTarget.checked)}
            />
            {t('admin.settings.updateCheck')}
          </label>
          <p class="form-hint">{t('admin.settings.updateCheckHint')}</p>

          {/* Git settings */}
          <h3 class="section-subheading">{t('admin.settings.gitHeading')}</h3>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.gitEnabled}
              onChange={(e) => updateAdminField('gitEnabled', e.currentTarget.checked)}
            />
            {t('admin.settings.gitEnabled')}
          </label>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.gitAutoCommit}
              onChange={(e) => updateAdminField('gitAutoCommit', e.currentTarget.checked)}
              disabled={!draft().admin.gitEnabled}
            />
            {t('admin.settings.gitAutoCommit')}
          </label>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.gitAutoPush}
              onChange={(e) => updateAdminField('gitAutoPush', e.currentTarget.checked)}
              disabled={!draft().admin.gitEnabled || !draft().admin.gitAutoCommit}
            />
            {t('admin.settings.gitAutoPush')}
          </label>
          <p class="form-hint">{t('admin.settings.gitHint')}</p>

          {/* Proxy & Cookie Security */}
          <h3 class="section-subheading">{t('admin.settings.networkHeading')}</h3>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.trustProxy}
              onChange={(e) => updateAdminField('trustProxy', e.currentTarget.checked)}
            />
            {t('admin.settings.trustProxy')}
          </label>
          <p class="form-hint">{t('admin.settings.trustProxyHint')}</p>
          <div>
            <label class="form-label">{t('admin.settings.trustedProxies')}</label>
            <textarea
              name="trustedProxies"
              class="form-input form-input-monospace"
              value={listToString(draft().admin.trustedProxies)}
              onChange={committing((typed) => updateAdminListField('trustedProxies', typed))}
              placeholder={t('admin.settings.trustedProxiesPlaceholder', {
                example: EXAMPLE.trustedProxy,
              })}
            />
            <p class="form-hint form-hint-top">{t('admin.settings.trustedProxiesHint')}</p>
          </div>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.secureCookies}
              onChange={(e) => updateAdminField('secureCookies', e.currentTarget.checked)}
            />
            {t('admin.settings.secureCookies')}
          </label>
          <p class="form-hint">{t('admin.settings.secureCookiesHint')}</p>

          {/* Two-Factor Authentication */}
          <h3 class="section-subheading">{t('admin.settings.totpHeading')}</h3>
          <TotpSettings />

          {/* Rate Limiting */}
          <h3 class="section-subheading">{t('admin.settings.rateLimitHeading')}</h3>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={draft().admin.rateLimitEnabled}
              onChange={(e) => updateAdminField('rateLimitEnabled', e.currentTarget.checked)}
            />
            {t('admin.settings.rateLimitEnabled')}
          </label>

          <Show when={draft().admin.rateLimitEnabled}>
            <div class="form-grid-2col">
              <div>
                <label class="form-label">{t('admin.settings.rateLimitMax')}</label>
                <input
                  type="number"
                  min={1}
                  class="form-input"
                  value={draft().admin.rateLimitMaxAttempts}
                  onChange={committing((typed) => {
                    const n = parseInt(typed, 10) || 5
                    updateAdminField('rateLimitMaxAttempts', n)
                    return String(n)
                  })}
                />
              </div>
              <div>
                <label class="form-label">{t('admin.settings.rateLimitWindow')}</label>
                <input
                  type="number"
                  min={1}
                  class="form-input"
                  value={draft().admin.rateLimitWindowMinutes}
                  onChange={committing((typed) => {
                    const n = parseInt(typed, 10) || 5
                    updateAdminField('rateLimitWindowMinutes', n)
                    return String(n)
                  })}
                />
              </div>
            </div>
          </Show>

          <div>
            <label class="form-label">{t('admin.settings.failedAuthDelay')}</label>
            <input
              type="number"
              min={0}
              step={500}
              class="form-input"
              value={draft().admin.failedAuthDelayMs}
              onChange={committing((typed) => {
                const ms = parseInt(typed, 10) || 0
                updateAdminField('failedAuthDelayMs', ms)
                return String(ms)
              })}
            />
            <p class="form-hint form-hint-top">{t('admin.settings.failedAuthDelayHint')}</p>
          </div>

          {/* IP Allow/Deny Lists */}
          <h3 class="section-subheading">{t('admin.settings.ipHeading')}</h3>
          <p class="form-hint form-hint-gap">{t('admin.settings.ipHint')}</p>

          <div>
            <label class="form-label">{t('admin.settings.ipAllow')}</label>
            <textarea
              class="form-input form-input-monospace"
              value={listToString(draft().admin.ipAllowList)}
              onChange={committing((typed) => updateAdminListField('ipAllowList', typed))}
              placeholder={t('admin.settings.ipAllowPlaceholder')}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.ipDeny')}</label>
            <textarea
              class="form-input form-input-monospace"
              value={listToString(draft().admin.ipDenyList)}
              onChange={committing((typed) => updateAdminListField('ipDenyList', typed))}
              placeholder={t('admin.settings.ipDenyPlaceholder')}
            />
          </div>

          {/* User-Agent Allow/Deny Lists */}
          <h3 class="section-subheading">{t('admin.settings.uaHeading')}</h3>
          <p class="form-hint form-hint-gap">{t('admin.settings.uaHint')}</p>

          <div>
            <label class="form-label">{t('admin.settings.uaAllow')}</label>
            <textarea
              class="form-input form-input-monospace"
              value={listToString(draft().admin.userAgentAllowList)}
              onChange={committing((typed) => updateAdminListField('userAgentAllowList', typed))}
              placeholder={t('admin.settings.uaAllowPlaceholder')}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.uaDeny')}</label>
            <textarea
              class="form-input form-input-monospace"
              value={listToString(draft().admin.userAgentDenyList)}
              onChange={committing((typed) => updateAdminListField('userAgentDenyList', typed))}
              placeholder={t('admin.settings.uaDenyPlaceholder')}
            />
          </div>

          {/* Public Site lists */}
          <h3 class="section-subheading">{t('admin.settings.publicSiteHeading')}</h3>
          <p class="form-hint form-hint-gap">
            {withCode(tSegments('admin.settings.publishHint', { all: INCLUDE_ALL }))}
          </p>

          <div>
            <label class="form-label">{t('admin.settings.includeDecks')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="includeDecks"
              value={listToString(siteList('includeDecks', [INCLUDE_ALL]))}
              onChange={committing((typed) => updateSiteListField('includeDecks', typed))}
              placeholder={INCLUDE_ALL}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.includeCollections')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="includeCollections"
              value={listToString(siteList('includeCollections', [INCLUDE_ALL]))}
              onChange={committing((typed) => updateSiteListField('includeCollections', typed))}
              placeholder={INCLUDE_ALL}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.includeWanted')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="includeWantedLists"
              value={listToString(siteList('includeWantedLists', [INCLUDE_ALL]))}
              onChange={committing((typed) => updateSiteListField('includeWantedLists', typed))}
              placeholder={INCLUDE_ALL}
            />
          </div>

          <p class="form-hint form-hint-gap">{t('admin.settings.excludeHint')}</p>

          <div>
            <label class="form-label">{t('admin.settings.excludeDecks')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="excludeDecks"
              value={listToString(siteList('excludeDecks', []))}
              onChange={committing((typed) => updateSiteListField('excludeDecks', typed))}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.excludeCollections')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="excludeCollections"
              value={listToString(siteList('excludeCollections', []))}
              onChange={committing((typed) => updateSiteListField('excludeCollections', typed))}
            />
          </div>
          <div>
            <label class="form-label">{t('admin.settings.excludeWanted')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="excludeWantedLists"
              value={listToString(siteList('excludeWantedLists', []))}
              onChange={committing((typed) => updateSiteListField('excludeWantedLists', typed))}
            />
          </div>

          <p class="form-hint form-hint-gap">
            {withCode(
              tSegments('admin.settings.apiBaseUrlHint', {
                command: commandLine(COMMAND.serve, FLAG.api),
              }),
            )}
          </p>
          {/* The live-backend base URL for split deployments (static site +
              separately hosted `serve --api`). A blank input means "fully
              static" and removes the key; the same-origin empty-string variant
              (a reverse proxy) is a `config set` niche this input doesn't
              express. */}
          <div>
            <label class="form-label">{t('admin.settings.apiBaseUrl')}</label>
            <input
              type="text"
              class="form-input"
              name="apiBaseUrl"
              value={draft().site?.apiBaseUrl ?? ''}
              onChange={committing((typed) => {
                const url = typed.trim()
                updateSiteKey('apiBaseUrl', url || undefined)
                return url
              })}
              placeholder={EXAMPLE.apiBaseUrl}
            />
          </div>

          {/* Sell mode. Saving this takes effect immediately on both sides: the
              server gates its sell routes on a per-request config read, and the
              save handler re-reads the effective value so this admin's own sell
              surfaces appear or disappear without a reload. Unticking deletes
              the key rather than storing `false` — see `updateSiteKey`. */}
          <label class="checkbox-label">
            <input
              type="checkbox"
              name="sellMode"
              checked={draft().site?.sellMode === true}
              onChange={(e) => updateSiteKey('sellMode', e.currentTarget.checked || undefined)}
            />
            {t('admin.settings.sellMode')}
          </label>
          <p class="form-hint">
            {withCode(
              tSegments('admin.settings.sellModeHint', {
                flag: FLAG.sellMode,
              }),
            )}
          </p>

          {/* The opening theme of the built site. `default` deletes the key
              (see `updateSiteKey`); a custom name stored by hand or `config
              set` (one of `site.themeFiles`' themes) is kept as its own option
              so this select never silently rewrites it. */}
          <div>
            <label class="form-label">{t('admin.settings.siteTheme')}</label>
            <select
              class="form-input"
              name="siteTheme"
              value={siteTheme()}
              onChange={(e) => {
                const value = e.currentTarget.value
                updateSiteKey('theme', value === DEFAULT_THEME_NAME ? undefined : value)
              }}
            >
              <For each={siteThemeOptions()}>{(name) => <option value={name}>{name}</option>}</For>
            </select>
            <p class="form-hint">
              {withCode(
                tSegments('admin.settings.siteThemeHint', {
                  flag: FLAG.theme,
                  configKey: CONFIG_KEY.siteThemeFiles,
                }),
              )}
            </p>
          </div>

          {/* Banned default printings */}
          <h3 class="section-subheading">{t('admin.settings.printingsHeading')}</h3>
          <p class="form-hint form-hint-gap">
            {withCode(
              tSegments('admin.settings.printingsHint', {
                format: EXAMPLE.bannedPrintingFormat,
                example: EXAMPLE.bannedPrinting,
              }),
            )}
          </p>

          <div>
            <label class="form-label">{t('admin.settings.bannedPrintings')}</label>
            <textarea
              class="form-input form-input-monospace"
              name="bannedPrintings"
              value={bannedPrintingsText()}
              onChange={committing(updateBannedPrintings)}
              placeholder={t('admin.settings.bannedPrintingsPlaceholder', {
                example: EXAMPLE.bannedPrinting,
              })}
            />
          </div>

          {/* Save */}
          <button class="btn btn-primary" onClick={handleSave} disabled={notice.busy()}>
            {notice.busy() ? t('admin.settings.saving') : t('admin.settings.save')}
          </button>
        </fieldset>
      </LoadBoundary>
    </div>
  )
}
