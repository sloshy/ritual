import {
  action,
  createMemo,
  createOptimistic,
  createSignal,
  useContext,
  type Accessor,
} from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { batchFetchScryfall } from './scryfall-collection'
import { batchFetchApiPrices } from './api-prices'
import { isApiActive, type DataConnection } from '../list-view/api-base'
import { SiteBackendContext } from './site-backend'
import { SessionCacheContext } from '../list-view/session-cache'
import { call } from '../ui/action'
import { sameItems } from '../ui/equals'

/** A card in a list, reduced to what price-refresh needs: its Scryfall id and display name. */
export type PriceCardRef = {
  id: string
  name: string
}

export type PriceRefresh = {
  /** Fetch fresh prices for the list's cards into the session cache. */
  refresh: () => void
  refreshing: Accessor<boolean>
  /**
   * The last refresh fetched nothing at all; false while a refresh is running.
   * A partial refresh is not a failure: the cards it left behind are
   * {@link PriceRefresh.outdatedNames}.
   */
  failed: Accessor<boolean>
  /** Names of cards whose prices are older than the freshest in the list (mixed dates). */
  outdatedNames: Accessor<string[]>
}

type PriceRefreshInput = {
  /** The list's currently displayed cards (Scryfall id + name), reactive. */
  cards: Accessor<PriceCardRef[]>
  /** Baked price date (ISO) shipped with the list, if any. */
  pricesDate?: Accessor<string | undefined>
}

/**
 * What one refresh asks for, decided in the click handler: a live backend is
 * asked by the list's distinct card names, Scryfall by its distinct ids.
 */
type PriceRefreshRequest =
  | { readonly by: 'name'; readonly connection: DataConnection; readonly keys: readonly string[] }
  | { readonly by: 'id'; readonly keys: readonly string[] }

/** Distinct non-empty values, in first-seen order. */
function distinctNonEmpty(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))]
}

/**
 * Fetch fresh prices for a request. A live backend is asked by name (its cache
 * is name-keyed and refreshes stale prices from Scryfall server-side; the
 * printings it answers include the displayed ids); a static site asks Scryfall
 * by id. Neither rejects: a failed batch contributes nothing.
 */
function fetchFreshPrices(request: PriceRefreshRequest): Promise<ScryfallCard[]> {
  switch (request.by) {
    case 'name':
      return batchFetchApiPrices(request.connection, request.keys)
    case 'id':
      return batchFetchScryfall(request.keys).then((fetched) => [...fetched.values()])
  }
}

/**
 * Pure staleness rule: a card is outdated when another card in the list carries a
 * newer price. A card with no in-session refresh (`updatedAt` null/undefined) is
 * treated as old as the build (`pricesDate`), so the list reads as uniform until a
 * partial refresh introduces a mix. Returns the distinct names, in list order.
 */
export function outdatedCardNames(
  refs: PriceCardRef[],
  updatedAtOf: (id: string) => number | null | undefined,
  pricesDate: string | undefined,
): string[] {
  const parsed = pricesDate ? Date.parse(pricesDate) : Number.NaN
  const bakedEpoch = Number.isNaN(parsed) ? 0 : parsed
  const effective = (id: string): number => {
    const updated = updatedAtOf(id)
    return updated == null ? bakedEpoch : updated
  }
  let newest = bakedEpoch
  for (const ref of refs) newest = Math.max(newest, effective(ref.id))
  const names: string[] = []
  const seen = new Set<string>()
  for (const ref of refs) {
    if (effective(ref.id) < newest && !seen.has(ref.name)) {
      seen.add(ref.name)
      names.push(ref.name)
    }
  }
  return names
}

/**
 * Drives the "Update Prices" button and the price-staleness disclaimer on a public
 * list page. A refresh is an action: it batch-fetches the list's cards (from the
 * live backend by name, else from Scryfall by id) and writes them to the app's
 * session cache once the fetch answers (which bumps its `version`, so overlaid
 * prices re-render). A refresh that fetched nothing is reported by
 * {@link PriceRefresh.failed}. Cards left at the older build-time price after a
 * partial refresh are reported via {@link PriceRefresh.outdatedNames}.
 */
export function usePriceRefresh(input: PriceRefreshInput): PriceRefresh {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const [refreshing, setRefreshing] = createOptimistic(false)
  const [lastFailed, setLastFailed] = createSignal(false)
  // Up from the click that starts a refresh until its action settles. A plain
  // flag: the optimistic one reads its old value for the rest of the frame
  // that wrote it, so a second click in that frame would start a second fetch.
  let inFlight = false

  const run = action(function* (request: PriceRefreshRequest) {
    setRefreshing(true)
    const cards = yield* call(fetchFreshPrices(request))
    setLastFailed(cards.length === 0)
    if (cards.length > 0) sessionCache.putFetchedCards(cards, Date.now())
  })

  const refresh = (): void => {
    if (inFlight) return
    const cards = input.cards()
    const connection = backend.connection()
    const request: PriceRefreshRequest = isApiActive(connection.base)
      ? { by: 'name', connection, keys: distinctNonEmpty(cards.map((card) => card.name)) }
      : { by: 'id', keys: distinctNonEmpty(cards.map((card) => card.id)) }
    if (request.keys.length === 0) return
    inFlight = true
    void run(request)
      .catch((error: unknown) => {
        console.error(error)
        setLastFailed(true)
      })
      .finally(() => {
        inFlight = false
      })
  }

  // A plain write cannot clear the message when a refresh starts (the action
  // holds it until it settles); the optimistic flag masks it meanwhile.
  const failed = (): boolean => lastFailed() && !refreshing()

  const outdatedNames = createMemo<string[]>(
    () => outdatedCardNames(input.cards(), sessionCache.updatedAtOf(), input.pricesDate?.()),
    { equals: sameItems },
  )

  return { refresh, refreshing, failed, outdatedNames }
}
