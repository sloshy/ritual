import {
  DEFAULT_ADMIN_CONFIG,
  getRitualConfigPath,
  getSessionOverrides,
  isConfigParseError,
  loadRitualConfig,
  parseAdminConfig,
  cacheDirCheckContext,
  parseCacheDir,
  parseCacheFeedUrl,
  parseCacheLockTimeoutSeconds,
  parseCacheSource,
  parseCollectionSyncConfig,
  parseDefaultLanguage,
  parseExportPresetsField,
  parseSearchDebounceMs,
  parseSiteConfig,
  parseUiLocale,
  parseUpdateCheck,
  refreshRitualConfig,
  saveRitualConfig,
  type ConfigParseError,
  type RitualConfig,
  type SessionOverrides,
} from '../../config/ritual-config'
import { parseDefaultCategories } from '../../card/card-categories'
import { parseDefaultPriceSource, parsePriceSources } from '../../pricing/price-source'
import { autoCommitAndPush, type GitWarningFields } from './save-helpers'
import { apiHandler } from '../utils'
import { badRequest, nestedRefusal, readJsonObjectBody } from '../../api/http'
import { apiMessage } from '../../api/result'
import type { SyncMessage } from '../../sync/message'
import { getBaseDir } from '../../config/base-dir'

/**
 * `GET /api/config` and `PUT /api/config` — the effective configuration:
 * ritual.config.json merged over the built-in defaults (the file is optional
 * and may not exist yet).
 */
export interface ConfigResponse extends GitWarningFields {
  success: true
  config: RitualConfig
  /**
   * What this *running server* is operating with in place of the stored
   * `config`, when a session flag such as `--sell-mode` displaced something.
   * Present on `GET` only when at least one override is in force — a client
   * that never sees the key is talking to an instance that follows the config.
   *
   * Never on `PUT`: a write echoes back what it persisted, and an override is
   * not persisted (nor changed) by one.
   */
  overrides?: SessionOverrides
}

/** Marks every RitualConfig key; `satisfies` keeps the allowlist exhaustive. */
type KnownConfigKeyMap = Record<keyof RitualConfig, true>

/** Top-level ritual.config.json keys a PUT /api/config body may carry. */
const KNOWN_CONFIG_KEYS: ReadonlySet<string> = new Set(
  Object.keys({
    decksDir: true,
    collectionsDir: true,
    wantedDir: true,
    artDir: true,
    defaultPriceSource: true,
    priceSources: true,
    defaultCategories: true,
    defaultLanguage: true,
    uiLocale: true,
    cacheLockTimeoutSeconds: true,
    cacheSource: true,
    cacheFeedUrl: true,
    cacheDir: true,
    searchDebounceMs: true,
    updateCheck: true,
    admin: true,
    collectionSync: true,
    site: true,
    managed: true,
    exportPresets: true,
  } satisfies KnownConfigKeyMap),
)

/**
 * Nested `admin` keys a PUT /api/config body may carry, derived from the
 * default admin config (which `satisfies AdminConfig`, so it names every key).
 */
const KNOWN_ADMIN_CONFIG_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_ADMIN_CONFIG))

/** The directory keys, all plain (unconstrained) strings. */
const DIRECTORY_CONFIG_KEYS = ['decksDir', 'collectionsDir', 'wantedDir', 'artDir'] as const

/**
 * The keys sharing one presence-check → parse → stage shape — the constrained
 * scalars plus the constrained arrays, since the helper is generic over
 * `RitualConfig[K]` and never assumed a scalar. `cacheFeedUrl` is deliberately
 * not one of them: its empty-string-clears rule needs its own branch.
 */
type ParsedConfigKey =
  | 'defaultLanguage'
  | 'uiLocale'
  | 'cacheLockTimeoutSeconds'
  | 'cacheSource'
  | 'searchDebounceMs'
  | 'updateCheck'
  | 'priceSources'
  | 'defaultCategories'

/**
 * Validate one constrained key of a PUT /api/config body and stage it into
 * `updates`. Returns the parse error's message when the value is malformed, or
 * null when the key is absent or was staged successfully.
 */
function applyParsedUpdate<K extends ParsedConfigKey>(
  raw: Record<string, unknown>,
  updates: Partial<RitualConfig>,
  key: K,
  parse: (value: unknown) => RitualConfig[K] | ConfigParseError,
): SyncMessage | null {
  const value = raw[key]
  if (value === undefined) return null
  const parsed = parse(value)
  // `K` is generic, so the impostor check cannot be re-proved here.
  if (isConfigParseError<unknown>(parsed)) return parsed.error
  updates[key] = parsed
  return null
}

export function handleGetConfig(): Promise<Response> {
  // apiHandler so a config file hand-edited into invalid JSON while the server
  // runs answers with its actionable parse message, not a contentless 500.
  return apiHandler(async () => {
    const config = await loadRitualConfig()
    // `config` stays the stored configuration; the overrides ride beside it so a
    // client can tell what this instance is actually running with without the
    // two answers ever being conflated.
    const overrides = getSessionOverrides()
    const resp: ConfigResponse =
      Object.keys(overrides).length > 0
        ? { success: true, config, overrides }
        : { success: true, config }
    return Response.json(resp)
  })
}

export function handleUpdateConfig(req: Request): Promise<Response> {
  return apiHandler(async () => {
    const parsedBody = await readJsonObjectBody(req)
    if (!parsedBody.ok) return parsedBody.response
    const raw = parsedBody.body

    // Validate every present top-level key before merging, so an invalid value
    // is rejected with feedback here instead of persisted and then silently
    // reset to its default (with only a console.warn) on the next config load.
    for (const key of Object.keys(raw)) {
      if (!KNOWN_CONFIG_KEYS.has(key)) {
        return badRequest(apiMessage('admin.api.config.unknownKey', { key }))
      }
    }

    const updates = raw as Partial<RitualConfig>

    for (const key of DIRECTORY_CONFIG_KEYS) {
      if (raw[key] !== undefined && typeof raw[key] !== 'string') {
        return badRequest(apiMessage('admin.api.config.notString', { key }))
      }
    }

    // Validate each present constrained key, rejecting on the first malformed
    // value. `??` chains to the next key only while no error has been produced,
    // so a bad update never half-applies. `priceSources` (store names,
    // lowercased, deduped) and `defaultCategories` (the shape rule in
    // `card-categories.ts`) are constrained arrays and ride the same chain:
    // refuse a bad value here rather than persisting one the loader would
    // silently reset to the default.
    const scalarError =
      applyParsedUpdate(raw, updates, 'defaultLanguage', parseDefaultLanguage) ??
      applyParsedUpdate(raw, updates, 'uiLocale', parseUiLocale) ??
      applyParsedUpdate(raw, updates, 'cacheLockTimeoutSeconds', parseCacheLockTimeoutSeconds) ??
      applyParsedUpdate(raw, updates, 'cacheSource', parseCacheSource) ??
      applyParsedUpdate(raw, updates, 'searchDebounceMs', parseSearchDebounceMs) ??
      applyParsedUpdate(raw, updates, 'updateCheck', parseUpdateCheck) ??
      applyParsedUpdate(raw, updates, 'priceSources', parsePriceSources) ??
      applyParsedUpdate(raw, updates, 'defaultCategories', parseDefaultCategories)
    // A refusal is English plus its key, its params possibly nested (a section's
    // refusal nests the field's, a list of accepted values is a list).
    if (scalarError !== null) {
      return nestedRefusal(scalarError)
    }

    // An empty string clears the default store (the first enabled store then
    // applies); like `cacheFeedUrl` below, the key is removed from the merged
    // config, not just from the update.
    let clearDefaultPriceSource = false
    if (raw.defaultPriceSource !== undefined) {
      const parsed =
        raw.defaultPriceSource === '' ? undefined : parseDefaultPriceSource(raw.defaultPriceSource)
      if (isConfigParseError(parsed)) return nestedRefusal(parsed.error)
      if (parsed === undefined) {
        // `updates` aliases the raw body; never leave a `''` typed as a store.
        clearDefaultPriceSource = true
        delete updates.defaultPriceSource
      } else {
        updates.defaultPriceSource = parsed
      }
    }

    // An empty string clears the override (falls back to the built-in default);
    // the key must be removed from the merged config, not just from the update.
    let clearCacheFeedUrl = false
    if (raw.cacheFeedUrl !== undefined) {
      if (raw.cacheFeedUrl === '') {
        clearCacheFeedUrl = true
        delete updates.cacheFeedUrl
      } else {
        const parsed = parseCacheFeedUrl(raw.cacheFeedUrl)
        if (isConfigParseError(parsed)) {
          return nestedRefusal(parsed.error)
        }
        updates.cacheFeedUrl = parsed
      }
    }

    // Same empty-clears rule: `''` returns the workspace to the shared per-user cache.
    let clearCacheDir = false
    if (raw.cacheDir !== undefined) {
      if (raw.cacheDir === '') {
        clearCacheDir = true
        delete updates.cacheDir
      } else {
        // Checked against the list folders this save leaves in place.
        const current = await loadRitualConfig()
        const parsed = parseCacheDir(
          raw.cacheDir,
          cacheDirCheckContext({
            decksDir: typeof raw.decksDir === 'string' ? raw.decksDir : current.decksDir,
            collectionsDir:
              typeof raw.collectionsDir === 'string' ? raw.collectionsDir : current.collectionsDir,
            wantedDir: typeof raw.wantedDir === 'string' ? raw.wantedDir : current.wantedDir,
          }),
        )
        if (isConfigParseError(parsed)) {
          return nestedRefusal(parsed.error)
        }
        updates.cacheDir = parsed
      }
    }

    // `admin` merges deep (see below), so parseAdminConfig is used purely as a
    // validator of the present fields — the raw partial is what gets merged,
    // never the parsed result, whose defaulted absent fields would clobber the
    // current values. Because the raw partial is merged verbatim, unknown
    // nested keys must be rejected here (parseAdminConfig silently ignores
    // them), mirroring the top-level allowlist and the CLI's
    // `config set admin.<field>` behavior.
    if (raw.admin !== undefined) {
      const parsed = parseAdminConfig(raw.admin)
      if (isConfigParseError(parsed)) {
        return nestedRefusal(parsed.error)
      }
      if (typeof raw.admin === 'object' && raw.admin !== null) {
        for (const key of Object.keys(raw.admin)) {
          if (!KNOWN_ADMIN_CONFIG_KEYS.has(key)) {
            return badRequest(apiMessage('admin.api.config.unknownAdminKey', { key }))
          }
        }
        // The one admin list the loader rewrites into a canonical spelling is
        // stored that way, as `config set` stores it, so the file and this
        // answer agree with the next read. (`updates` aliases the raw body.)
        const adminBody = raw.admin as Record<string, unknown>
        if ('trustedProxies' in adminBody) adminBody.trustedProxies = parsed.trustedProxies
      }
    }

    // `collectionSync` replaces wholesale, like `site` below: the parser
    // defaults every absent field, so a partial object round-trips to a
    // complete one rather than dropping what it omitted.
    if (raw.collectionSync !== undefined) {
      const parsed = parseCollectionSyncConfig(raw.collectionSync)
      if (isConfigParseError(parsed)) {
        return nestedRefusal(parsed.error)
      }
      updates.collectionSync = parsed
    }

    // `site` replaces wholesale: parseSiteConfig validates the full object and
    // normalizes bannedPrintings to canonical lowercase `set:collectorNumber`
    // keys, matching what `config set` writes. Unlike `config set`, there is
    // deliberately no guard on the init-site-managed deployment keys here —
    // the admin Settings UI round-trips the full site object (deployment keys
    // included), so the admin path must accept them.
    if (raw.site !== undefined) {
      const parsed = parseSiteConfig(raw.site)
      if (isConfigParseError(parsed)) {
        return nestedRefusal(parsed.error)
      }
      updates.site = parsed
    }

    if (raw.exportPresets !== undefined) {
      const parsed = parseExportPresetsField(raw.exportPresets)
      if (isConfigParseError(parsed)) {
        return nestedRefusal(parsed.error)
      }
      updates.exportPresets = parsed
    }

    // `managed` is Ritual's own bookkeeping (written only by `init-site` and
    // `migrate`). It is accepted so a client can round-trip the whole config
    // it read, but never taken from the body: the stored block always wins.
    delete updates.managed

    const current = await loadRitualConfig()
    // `admin` is nested, so a partial update must merge into it rather than
    // replace it wholesale (the top-level spread would otherwise drop omitted
    // admin fields).
    const merged: RitualConfig = {
      ...current,
      ...updates,
      admin: updates.admin ? { ...current.admin, ...updates.admin } : current.admin,
    }
    if (clearCacheFeedUrl) {
      delete merged.cacheFeedUrl
    }
    if (clearCacheDir) {
      delete merged.cacheDir
    }
    if (clearDefaultPriceSource) {
      delete merged.defaultPriceSource
    }
    await saveRitualConfig(merged)
    await refreshRitualConfig()

    const git = await autoCommitAndPush(
      getBaseDir(),
      [getRitualConfigPath()],
      'Update ritual configuration',
    )

    const resp: ConfigResponse = { success: true, config: merged, ...git }
    return Response.json(resp)
  })
}
