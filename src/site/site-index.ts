import type { SiteIndex } from '../list/site-data'
import type { NamedListRef } from '../list-view/combined-list'
import { fetchJson } from '../list-view/fetch-json'
import { LoadError, asLoadError } from '../ui/load-error'
import { readStoredLocale, resolveBrowserLocale, type LocaleOverride } from '../i18n/runtime'
import type { LocaleTag } from '../i18n/types'

/** The fields {@link parseSiteIndex} checks, before it has checked them. */
type IndexCandidate = { decks?: unknown; apiBaseUrl?: unknown }

/**
 * A fetched body as a site index, or `null` when it is not one. Minimal on
 * purpose: the index is the build's own output, so this only tells an index
 * from something else answering at its URL (a JSON error page from a backend):
 * an object whose `decks` is an array and whose `apiBaseUrl` is a string or
 * absent.
 */
export function parseSiteIndex(value: unknown): SiteIndex | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as IndexCandidate
  if (!Array.isArray(candidate.decks)) return null
  if (candidate.apiBaseUrl !== undefined && typeof candidate.apiBaseUrl !== 'string') return null
  return value as SiteIndex
}

/**
 * Fetch a site index (`index.json`, the origin's own or a remote backend's).
 * Throws a `LoadError` (`site.app.indexLoadFailed`) when the request fails or
 * the body is not an index.
 */
export async function fetchSiteIndex(url: string): Promise<SiteIndex> {
  let body: unknown
  try {
    body = await fetchJson<unknown>(url)
  } catch (error) {
    throw asLoadError(error, 'site.app.indexLoadFailed')
  }
  const index = parseSiteIndex(body)
  if (index === null) throw new LoadError('site.app.indexLoadFailed')
  return index
}

/** Every list the index names, as named refs: decks, then collections, then wanted lists. */
export function namedLists(index: SiteIndex): NamedListRef[] {
  const out: NamedListRef[] = []
  for (const d of index.decks) out.push({ type: 'deck', slug: d.slug, name: d.name })
  for (const c of index.collections) out.push({ type: 'collection', slug: c.slug, name: c.name })
  for (const w of index.wantedLists ?? []) out.push({ type: 'wanted', slug: w.slug, name: w.name })
  return out
}

/** The `?locale=` value from the hash query, or undefined when there is none. */
export function localeFromHashQuery(hash: string): string | undefined {
  const start = hash.indexOf('?')
  if (start < 0) return undefined
  return new URLSearchParams(hash.slice(start + 1)).get('locale') ?? undefined
}

/**
 * The locale the site boots in: the `__ritualLocale__` seam, a `?locale=`
 * query, a stored choice, the browser's languages, then the index's own
 * `uiLocale`, among the locales the index publishes.
 */
export function bootLocaleRequest(index: SiteIndex): LocaleTag {
  return resolveBrowserLocale({
    override: (globalThis as unknown as LocaleOverride).__ritualLocale__,
    query: localeFromHashQuery(window.location.hash),
    stored: readStoredLocale(),
    preferred: navigator.languages,
    configured: index.uiLocale,
    available: index.availableLocales,
  })
}
