import { createDeferred, isPending, useContext, type Accessor } from 'solid-js'
import type { NamedListRef } from '../list-view/combined-list'
import { fetchListDetails, loadListDetails, type ListDetailsLoad } from '../list-view/list-detail'
import { SessionCacheContext } from '../list-view/session-cache'
import { usePricing } from '../list-view/pricing'
import { SiteBackendContext } from './site-backend'

/** No lists to load: what a source's `lists` answers until its lists are wanted. */
export const NO_LISTS: readonly NamedListRef[] = Object.freeze([])

/** Options of {@link useListDetailsSource}. */
export type ListDetailsSourceOptions<T> = {
  /**
   * The lists to download, read before the request. The source is as lazy as
   * this accessor: it answers {@link NO_LISTS} until the lists are wanted.
   */
  readonly lists: Accessor<readonly NamedListRef[]>
  /**
   * Whether the loaded lists' baked cards and printings seed the session
   * cache, and their baked quotes the quote book (`fetchListDetails`), or not
   * (`loadListDetails`).
   */
  readonly seedSessionCache: boolean
  /**
   * The value built from a finished download. It runs in the download's
   * continuation, so it may write where the data arrives; it is never moved
   * into a computation.
   */
  readonly build: (load: ListDetailsLoad) => T
  /**
   * The value before the first download lands, for no lists, and for a
   * download whose builder threw (every requested list then reads as failed).
   */
  readonly none: NoInfer<T>
}

/** What {@link useListDetailsSource} answers. */
export type ListDetailsSource<T> = {
  /** The value built from the last download that landed, else `none`. */
  readonly value: Accessor<T>
  /** A download has landed, or there was nothing to download. */
  readonly loaded: Accessor<boolean>
  /** The first download is out, or a changed list set is re-downloading. */
  readonly busy: Accessor<boolean>
  /** The lists the last download that landed could not load; none before one lands. */
  readonly failed: Accessor<readonly NamedListRef[]>
}

/**
 * The deferred source's value: the built value, whether a download has
 * landed, and which lists failed.
 */
type LandedDetails<T> = {
  readonly value: T
  readonly loaded: boolean
  /** The lists of that download that could not be loaded. */
  readonly failed: readonly NamedListRef[]
}

/**
 * Many lists' details as a deferred source, for a panel that stays usable
 * while they download: its readers are never held, and the old value stays
 * while a changed list set re-downloads (`busy` reports it). The connection
 * and the lists are read before the request, so a list added to or removed
 * from the site, or a degraded backend, reloads the details. An empty list
 * set answers `none` synchronously, as loaded.
 *
 * The loader cannot reject (a deferred source must not): it takes no abort
 * signal, the shared loader logs a list that fails and leaves it out of the
 * load (`failed` names it), and the chain ends in a catch that logs anything
 * else and answers `none`'s value, as loaded, with every requested list as
 * failed. A builder that throws therefore names lists that did download: the
 * reader cannot tell which list broke it.
 */
export function useListDetailsSource<T>(
  options: ListDetailsSourceOptions<T>,
): ListDetailsSource<T> {
  const backend = useContext(SiteBackendContext)
  const sessionCache = useContext(SessionCacheContext)
  const pricing = usePricing()
  const none: LandedDetails<T> = { value: options.none, loaded: true, failed: NO_LISTS }
  const details = createDeferred(
    (): LandedDetails<T> | Promise<LandedDetails<T>> => {
      const connection = backend.connection()
      const refs = options.lists()
      if (refs.length === 0) return none
      const load = options.seedSessionCache
        ? fetchListDetails(connection, { cache: sessionCache, quotes: pricing.quotes }, refs)
        : loadListDetails(connection, refs)
      return (
        load
          .then((landed): LandedDetails<T> => ({
            value: options.build(landed),
            loaded: true,
            failed: landed.failed,
          }))
          // Anything the builder throws; the loader itself skips a list that fails.
          .catch((error: unknown): LandedDetails<T> => {
            console.error(error)
            return { value: options.none, loaded: true, failed: refs }
          })
      )
    },
    { loadingValue: { value: options.none, loaded: false, failed: NO_LISTS } },
  )
  const loaded = (): boolean => details().loaded
  return {
    value: () => details().value,
    loaded,
    busy: () => !loaded() || isPending(() => details()),
    failed: () => details().failed,
  }
}
