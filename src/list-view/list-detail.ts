import type { CollectionDetail, DeckDetail, WantedListDetail } from '../list/site-data'
import { appliedLocaleTag } from '../i18n/runtime'
import { tIn } from '../i18n/t'
import { asLoadError } from '../ui/load-error'
import { isAbortError } from '../util/errors'
import { dataUrl, detailPath, isRemoteBase, type DataConnection } from './api-base'
import {
  listRefKey,
  seedFromDetails,
  type CombinedListRef,
  type ListDetailResult,
  type LoadedListDetail,
  type NamedListRef,
} from './combined-list'
import { fetchJson } from './fetch-json'
import type { SessionCache } from './session-cache'
import type { ListType } from '../list/list-type'

/**
 * The public site's list-detail fetchers. Each takes the {@link DataConnection}
 * its caller read before the first `await`, reads nothing reactive itself, and
 * throws a `LoadError` (or an `AbortError`) when the list cannot be loaded.
 */

/**
 * Fetch app-relative JSON through the connection. When a remote backend fails,
 * the failure is reported and the same flight answers from the baked copy, so a
 * backend that stops answering does not flash an error before the degraded base
 * reaches the caller. A same-origin or static failure throws. This is the one
 * place a data request reports a backend failure. Exported because the detail
 * fetchers below are built on it and its unit tests pin it directly.
 */
export async function fetchData<T>(
  connection: DataConnection,
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const { base, reportFailure } = connection
  try {
    return await fetchJson<T>(dataUrl(base, path), signal)
  } catch (error) {
    if (isAbortError(error)) throw error
    if (!isRemoteBase(base)) throw error
    reportFailure(error)
    return fetchJson<T>(path, signal)
  }
}

/** Each list type's detail JSON. */
export type ListDetailByType = {
  deck: DeckDetail
  collection: CollectionDetail
  wanted: WantedListDetail
}

function fetchDetail<K extends ListType>(
  connection: DataConnection,
  kind: K,
  slug: string,
  signal: AbortSignal | undefined,
): Promise<ListDetailByType[K]> {
  return fetchData<ListDetailByType[K]>(connection, detailPath(kind, slug), signal).catch(
    (error: unknown) => {
      throw asLoadError(error, 'ui.load.failed')
    },
  )
}

/** One deck's detail JSON. Throws a `LoadError`. */
export function fetchDeckDetail(
  connection: DataConnection,
  slug: string,
  signal?: AbortSignal,
): Promise<DeckDetail> {
  return fetchDetail(connection, 'deck', slug, signal)
}

/** One collection's detail JSON. Throws a `LoadError`. */
export function fetchCollectionDetail(
  connection: DataConnection,
  slug: string,
  signal?: AbortSignal,
): Promise<CollectionDetail> {
  return fetchDetail(connection, 'collection', slug, signal)
}

/** One wanted list's detail JSON. Throws a `LoadError`. */
export function fetchWantedDetail(
  connection: DataConnection,
  slug: string,
  signal?: AbortSignal,
): Promise<WantedListDetail> {
  return fetchDetail(connection, 'wanted', slug, signal)
}

/** One list's detail, tagged by type. Throws a `LoadError`. */
export async function fetchListDetail(
  connection: DataConnection,
  ref: CombinedListRef,
  signal?: AbortSignal,
): Promise<ListDetailResult> {
  if (ref.type === 'deck') {
    return { kind: 'deck', detail: await fetchDeckDetail(connection, ref.slug, signal) }
  }
  if (ref.type === 'collection') {
    return { kind: 'collection', detail: await fetchCollectionDetail(connection, ref.slug, signal) }
  }
  return { kind: 'wanted', detail: await fetchWantedDetail(connection, ref.slug, signal) }
}

/** What {@link fetchListDetails} answers: the lists that loaded, and the ones that did not. */
export type ListDetailsLoad = {
  /** The loaded lists, in selection order. */
  lists: LoadedListDetail[]
  /** The lists that failed to load, in selection order. */
  failed: NamedListRef[]
}

/**
 * Many lists in parallel, selection order kept. A list that fails is logged
 * and returned in `failed` (a remote backend's failure was already reported by
 * {@link fetchData}); the promise rejects only when aborted. The loaded lists' baked cards and
 * printings are seeded into the session cache (which writes no signal) before
 * it resolves.
 */
export async function fetchListDetails(
  connection: DataConnection,
  cache: SessionCache,
  refs: readonly NamedListRef[],
  signal?: AbortSignal,
): Promise<ListDetailsLoad> {
  const settledLoads = await Promise.all(
    refs.map(async (ref): Promise<LoadedListDetail | null> => {
      try {
        const loaded = await fetchListDetail(connection, ref, signal)
        return { ref, name: ref.name, ...loaded }
      } catch (error) {
        if (isAbortError(error)) throw error
        // Worded from the applied locale as plain state: a fetcher reads nothing reactive.
        console.error(
          tIn(appliedLocaleTag(), 'site.combined.loadFailedLog', { list: listRefKey(ref) }),
          error,
        )
        return null
      }
    }),
  )
  const result: ListDetailsLoad = { lists: [], failed: [] }
  settledLoads.forEach((loaded, i) => {
    if (loaded === null) result.failed.push(refs[i]!)
    else result.lists.push(loaded)
  })
  seedFromDetails(cache, result.lists)
  return result
}
