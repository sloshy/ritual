import type { CollectionDetail, DeckDetail, WantedListDetail } from '../list/site-data'
import { appliedLocaleTag } from '../i18n/runtime'
import { tIn } from '../i18n/t'
import { asLoadError } from '../ui/load-error'
import { isAbortError } from '../util/errors'
import { dataUrl, detailPath, isRemoteBase, type DataConnection } from './api-base'
import {
  canSeedDetail,
  listRefKey,
  mergeBakedBuylists,
  seedFromDetails,
  type CombinedListRef,
  type ListDetailResult,
  type LoadedListDetail,
  type NamedListRef,
} from './combined-list'
import { fetchJson } from './fetch-json'
import type { SessionCache } from './session-cache'
import type { QuoteBook } from './pricing'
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

/** One list's fetch, carried with its ref: the detail, or `null` when it failed. */
type SettledListLoad = { ref: NamedListRef; loaded: LoadedListDetail | null }

/**
 * Log a list that could not be loaded, worded from the applied locale as plain
 * state: a fetcher reads nothing reactive.
 */
function logFailedList(ref: NamedListRef, ...error: [unknown?]): void {
  console.error(
    tIn(appliedLocaleTag(), 'site.lists.loadFailedLog', { list: listRefKey(ref) }),
    ...error,
  )
}

/**
 * Many lists in parallel, selection order kept. A list that fails to load, or
 * whose body seeding cannot read ({@link canSeedDetail}), is logged and
 * returned in `failed` (a remote backend's failure was already reported by
 * {@link fetchData}). Touches no cache. The promise rejects only when aborted.
 */
export async function loadListDetails(
  connection: DataConnection,
  refs: readonly NamedListRef[],
  signal?: AbortSignal,
): Promise<ListDetailsLoad> {
  const settledLoads = await Promise.all(
    refs.map(async (ref): Promise<SettledListLoad> => {
      try {
        const loaded = await fetchListDetail(connection, ref, signal)
        return { ref, loaded: { ref, name: ref.name, ...loaded } }
      } catch (error) {
        if (isAbortError(error)) throw error
        logFailedList(ref, error)
        return { ref, loaded: null }
      }
    }),
  )
  const lists: LoadedListDetail[] = []
  const failed: NamedListRef[] = []
  for (const { ref, loaded } of settledLoads) {
    if (loaded === null) {
      failed.push(ref)
    } else if (canSeedDetail(loaded)) {
      lists.push(loaded)
    } else {
      logFailedList(ref)
      failed.push(ref)
    }
  }
  return { lists, failed }
}

/** Where {@link fetchListDetails} puts the baked data of the lists it loads. */
export type ListDetailSinks = {
  /** The session cache, seeded with the lists' cards and printings. */
  cache: SessionCache
  /** The quote book, given the lists' baked quotes. */
  quotes: Pick<QuoteBook, 'absorb'>
}

/**
 * {@link loadListDetails}, then the loaded lists' baked cards and printings
 * seeded into the session cache together (which writes no signal), and their
 * baked quotes folded into the quote book, before it resolves. Both run in the
 * download's continuation. The promise rejects only when aborted.
 */
export async function fetchListDetails(
  connection: DataConnection,
  sinks: ListDetailSinks,
  refs: readonly NamedListRef[],
  signal?: AbortSignal,
): Promise<ListDetailsLoad> {
  const load = await loadListDetails(connection, refs, signal)
  seedFromDetails(sinks.cache, load.lists)
  // Merged first: the fresher feed wins where two lists baked one key.
  sinks.quotes.absorb(mergeBakedBuylists(load.lists))
  return load
}
