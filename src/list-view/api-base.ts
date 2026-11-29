import type { ListType } from '../list/list-type'
import { isAbortError } from '../util/errors'

/**
 * The public site's backend: where its data, search and price requests go.
 *
 * - `null` — fully static site (baked JSON, browser→Scryfall search).
 * - `''`   — same-origin live API (`ritual serve --api`).
 * - a URL  — split deployment: static CDN build + separately hosted API.
 *
 * The URL builders below are pure: they take the base as an argument. A request
 * takes a {@link DataConnection}, read before its first `await`.
 */
export type ApiBase = string | null

/** What one request needs to know about the backend. Read it before the first `await`. */
export type DataConnection = {
  /** `null`: static site. `''`: same-origin live API. A URL: a separately hosted API. */
  base: ApiBase
  /** A data request failed. A remote backend that stopped answering degrades the app to its baked data. */
  reportFailure: (error: unknown) => void
}

/** The static site's connection: no backend, and nothing to report a failure to. */
export const STATIC_CONNECTION: DataConnection = Object.freeze({
  base: null,
  reportFailure: () => {},
})

/** A configured base (an index's `apiBaseUrl`) with its trailing slashes removed; absent means static. */
export function normalizeApiBase(url: string | undefined): ApiBase {
  if (url === undefined) return null
  return url.replace(/\/+$/, '')
}

/** True for a separately hosted API: a base that is neither static (`null`) nor same-origin (`''`). */
export function isRemoteBase(base: ApiBase): base is string {
  return base !== null && base !== ''
}

/** True when a live backend (same-origin or remote) answers requests. */
export function isApiActive(base: ApiBase): boolean {
  return base !== null
}

/**
 * URL for an app-relative data path (`index.json`, `decks/x.json`): prefixed
 * with a remote base, relative (the baked file, or the same-origin API) otherwise.
 */
export function dataUrl(base: ApiBase, path: string): string {
  return isRemoteBase(base) ? `${base}/${path}` : path
}

/**
 * URL for an `api/...` endpoint path: absolute for a remote base, the
 * root-relative path for both `null` and `''`. Only answered while a live
 * backend is in use.
 */
export function apiUrl(base: ApiBase, path: string): string {
  return isRemoteBase(base) ? `${base}/${path}` : `/${path}`
}

/** The app-relative detail JSON path for a list. */
export function detailPath(kind: ListType, slug: string): string {
  if (kind === 'deck') return `decks/${slug}.json`
  if (kind === 'collection') return `collections/${slug}.json`
  return `wanted/${slug}.json`
}

/** {@link dataUrl} applied to {@link detailPath}. */
export function detailUrl(base: ApiBase, kind: ListType, slug: string): string {
  return dataUrl(base, detailPath(kind, slug))
}

/**
 * Whether a failed request should degrade the app to static mode: only for a
 * remote base (the same-origin and static modes have no distinct fallback copy
 * to switch to), and only for a real failure rather than an abort.
 */
export function shouldDegrade(base: ApiBase, error: unknown): boolean {
  return isRemoteBase(base) && !isAbortError(error)
}
