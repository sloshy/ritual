import { createSignal } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { ListType } from '../list/list-type'
import { isAbortError } from '../util/errors'
import { createLatestSignal } from '../ui/latest-signal'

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

/** A configured base with its trailing slashes removed; `null` and `undefined` mean static. */
export function normalizeApiBase(url: string | null | undefined): ApiBase {
  if (url === null || url === undefined) return null
  return url.replace(/\/+$/, '')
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
  if (base === null || base === '') return path
  return `${base}/${path}`
}

/** URL for an `api/...` endpoint path. Only meaningful while the base is active. */
export function apiUrl(base: ApiBase, path: string): string {
  if (base === null || base === '') return `/${path}`
  return `${base}/${path}`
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
  if (base === null || base === '') return false
  return !isAbortError(error)
}

/*
 * The app's base, as module state. `useSiteData` resolves it from
 * `index.json`'s `apiBaseUrl` field on boot. Degradation is one-way and
 * whole-app: when a configured remote base stops answering,
 * {@link reportDataFetchError} drops the base back to `null` so every consumer
 * (data URLs, search provider, prices, the live badge) falls back to static
 * behavior together. Refreshing the page retries the live backend.
 *
 * Latest-valued: boot resolves the base and fetches through it in the same
 * task, before the write would otherwise be visible.
 */
const [apiBaseValue, writeApiBase] = createLatestSignal<ApiBase>(null)
const [apiDegradedSignal, setApiDegradedSignal] = createSignal(false)

export const apiBase: Accessor<ApiBase> = apiBaseValue

/** True once a configured live backend proved unreachable and the fallback engaged. */
export const apiDegraded: Accessor<boolean> = apiDegradedSignal

/** Set the resolved API base (normalizing away trailing slashes); `null` = static. */
export function setApiBase(url: string | null): void {
  writeApiBase(normalizeApiBase(url))
}

/** True while a live backend (same-origin or remote) is in use. */
export function apiActive(): boolean {
  return isApiActive(apiBase())
}

/** Reset to the static state. Intended for tests. */
export function resetApiBase(): void {
  writeApiBase(null)
  setApiDegradedSignal(false)
}

/**
 * Report a failed data fetch. No-op unless {@link shouldDegrade} says so for
 * the base in force. One-way for the session: flips the app back to static
 * mode and raises {@link apiDegraded}.
 */
export function reportDataFetchError(error: unknown): void {
  if (!shouldDegrade(apiBase(), error)) return
  writeApiBase(null)
  setApiDegradedSignal(true)
}

/** The connection in force. Tracks the API base when called in a tracking scope. */
export function dataConnection(): DataConnection {
  return { base: apiBase(), reportFailure: reportDataFetchError }
}
