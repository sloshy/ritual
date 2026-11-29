import { createContext, createDeferred, createMemo, useContext, type Accessor } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import {
  cardPrintingKey,
  lookupPrintingCard,
  printingKey,
  type PrintingRef,
} from '../card/printing-key'
import { hasSpecificPrinting } from '../card/card-printing'
import { findMatchKey } from '../card/find-search'
import {
  listRefKey,
  parseListRefKeyToken,
  type CombinedListRef,
  type ListRefKey,
  type NamedListRef,
} from '../list-view/combined-list'
import {
  updateShareSelection,
  type CardFilterContext,
  type CardFilters,
  type ListShareKeys,
  type ShareFilterField,
  type ShareIndex,
  type ShareLoad,
} from './card-filters'
import type { CardFiltersControl } from './useCardFilters'
import type { DataConnection } from '../list-view/api-base'
import { fetchListDetail } from '../list-view/list-detail'
import { appliedLocaleTag } from '../i18n/runtime'
import { tIn } from '../i18n/t'
import { sameItems } from '../ui/equals'

/**
 * Lazy, session-cached loading of other lists' contents for the toolbar's
 * "Shares cards with" / "Doesn't share cards with" filters.
 *
 * The comparison is against SAVED (baked/persisted) list contents only —
 * pending in-memory editor sessions of other lists are deliberately ignored,
 * matching the Find page and Find Other Printings. Each selected list is
 * fetched once per session, on first selection, through a pluggable
 * {@link ListShareSource}: the public site reads the list's detail JSON, the
 * admin site its credentialed load routes (`src/admin/site/share-source.ts`).
 *
 * `card-filters.ts` never imports this module — pages hand the loaded index in
 * through {@link CardFilterContext} — so the predicate stays pure and the
 * import graph acyclic.
 */

/**
 * One card line as the share-key builder reads it: the entry's name plus its
 * pin and language token, when present — exactly the fields
 * {@link lookupPrintingCard} resolves by, so a `[ja]` line resolves its
 * baked `set:cn@lang` object.
 */
export type ShareEntryRef = Pick<PrintingRef, 'name' | 'set' | 'collectorNumber' | 'language'>

/**
 * Build one list's share key sets from its entries and its baked/loaded cards
 * map. Names go through {@link findMatchKey} (the resolved Scryfall name
 * preferred over the entry name, front face only, case/diacritic-folded).
 * Printings: the entry's own pin when present, else the resolved display
 * printing, else nothing — an unresolvable name-only line has a name identity
 * but no printing identity.
 */
export function buildListShareKeys(
  entries: readonly ShareEntryRef[],
  cards: Record<string, ScryfallCard | null>,
): ListShareKeys {
  const names = new Set<string>()
  const printings = new Set<string>()
  for (const entry of entries) {
    const resolved = lookupPrintingCard(cards, entry)
    names.add(findMatchKey(resolved?.name ?? entry.name))
    if (hasSpecificPrinting(entry)) {
      printings.add(printingKey(entry.set, entry.collectorNumber))
    } else if (resolved) {
      printings.add(cardPrintingKey(resolved))
    }
  }
  return { names, printings }
}

/**
 * Loads one list's saved/baked contents as share keys. The promise reports a
 * failed load as `null` or as a rejection; only a pending reactive read (the
 * connection, before the request starts) may throw synchronously.
 */
export interface ListShareSource {
  load(ref: CombinedListRef): Promise<ListShareKeys | null>
}

/**
 * The share keys loaded this session, over one {@link ListShareSource}. Plain:
 * it writes no signal, so a page re-derives its index only when its own
 * selection changes or its own loads land. Only {@link loadShare} writes its two
 * maps. A failed load is cached as `'failed'`: it contributes nothing to the
 * predicate (like a key absent here) but is not retried. Results stay cached
 * for the session even after the list is deselected.
 */
export type ListShareCache = {
  readonly source: ListShareSource
  /** `ListRefKey` -> load outcome, for every load that has settled. */
  readonly loaded: Map<ListRefKey, ShareLoad>
  /**
   * The loads still out. A promise started in a page's compute may be kept
   * here because neither app hydrates; the map makes starting a load
   * idempotent across re-runs and pages, so a key is requested once.
   */
  readonly inFlight: Map<ListRefKey, Promise<void>>
}

export function createListShareCache(source: ListShareSource): ListShareCache {
  return { source, loaded: new Map(), inFlight: new Map() }
}

/** The session's share cache, created by each app's providers over its own source. */
export const ListShareContext = createContext<ListShareCache>()

/**
 * Start loading `key` into `cache` unless it is cached or already out, and
 * answer the load to wait for; `undefined` when there is nothing to wait for
 * (cached, or a malformed token). A source that answers `null` or rejects
 * caches `'failed'` (the rejection is logged), so the promise never rejects.
 */
export function loadShare(cache: ListShareCache, key: ListRefKey): Promise<void> | undefined {
  if (cache.loaded.has(key)) return undefined
  const out = cache.inFlight.get(key)
  if (out) return out
  const ref = parseListRefKeyToken(key)
  if (!ref) return undefined
  const task = cache.source
    .load(ref)
    .then(
      (keys): ShareLoad => keys ?? 'failed',
      (error: unknown): ShareLoad => {
        console.error(
          tIn(appliedLocaleTag(), 'site.filter.shareLoadRejectedLog', { list: key }),
          error,
        )
        return 'failed'
      },
    )
    .then((load) => {
      cache.loaded.set(key, load)
      cache.inFlight.delete(key)
    })
  cache.inFlight.set(key, task)
  return task
}

/** The empty share index: nothing selected, or nothing loaded yet. */
const EMPTY_SHARES: ShareIndex = new Map()

/**
 * The cached loads for `keys`. Answers `prev` when it already holds exactly
 * those loads, so the filtering memos downstream keep their input's identity.
 */
export function shareIndexFor(
  cache: ListShareCache,
  keys: readonly ListRefKey[],
  prev: ShareIndex,
): ShareIndex {
  const next = new Map<ListRefKey, ShareLoad>()
  for (const key of keys) {
    const load = cache.loaded.get(key)
    if (load !== undefined) next.set(key, load)
  }
  const unchanged =
    next.size === prev.size && [...next].every(([key, load]) => prev.get(key) === load)
  return unchanged ? prev : next
}

/**
 * The public site's source: the list's baked (or live-served) detail JSON —
 * exactly what the read pages render, so membership matches what a visitor
 * sees on that list's own page. Read through `connection` when each load
 * starts, with its failure report replaced by a no-op: share tokens arrive
 * from user-editable URLs, so a missing list is expected input here and must
 * not degrade the whole app into static/fallback data mode. When a remote
 * backend fails, the load still answers from the baked copy, unreported.
 */
export function createPublicListShareSource(connection: Accessor<DataConnection>): ListShareSource {
  return {
    // Plain, so a pending connection read throws to the caller rather than
    // being caught below as a failed load.
    load(ref: CombinedListRef): Promise<ListShareKeys | null> {
      return loadPublicShare({ base: connection().base, reportFailure: () => {} }, ref)
    },
  }
}

async function loadPublicShare(
  quiet: DataConnection,
  ref: CombinedListRef,
): Promise<ListShareKeys | null> {
  try {
    const loaded = await fetchListDetail(quiet, ref)
    return loaded.kind === 'deck'
      ? buildListShareKeys(
          loaded.detail.deck.sections.flatMap((section) => section.cards),
          loaded.detail.cards,
        )
      : buildListShareKeys(loaded.detail.entries, loaded.detail.cards)
  } catch (e) {
    console.error(
      tIn(appliedLocaleTag(), 'site.filter.shareLoadFailedLog', { list: listRefKey(ref) }),
      e,
    )
    return null
  }
}

/**
 * A page's share index for the lists selected in its two share filters. The
 * returned context overlays the session cache on the page's deferred index at
 * read time, so a list the cache already holds filters at once, even while
 * another selected list is still loading. The deferred loads what the cache
 * lacks; it is the notification that a load landed (lists loading together
 * apply once all of them have landed) and keeps the index's identity stable.
 * The index never holds the page: an unloaded list counts as absent. Read the
 * returned context inside the filtering memo.
 */
export function useShareFilterContext(filters: CardFiltersControl): () => CardFilterContext {
  const cache = useContext(ListShareContext)
  // Gated, so the index re-asks only when a chip changes, not on every filter
  // write that rebuilds the selection arrays.
  const keys = createMemo(
    (): readonly ListRefKey[] => [...filters.filters.sharedWith, ...filters.filters.notSharedWith],
    { equals: sameItems },
  )
  const shares = createDeferred(
    (prev: ShareIndex = EMPTY_SHARES): ShareIndex | Promise<ShareIndex> => {
      const selected = keys()
      const waits = selected.flatMap((key) => loadShare(cache, key) ?? [])
      const index = (): ShareIndex => shareIndexFor(cache, selected, prev)
      if (waits.length === 0) return index()
      return Promise.all(waits).then(index)
    },
    { loadingValue: EMPTY_SHARES },
  )
  return () => ({ shares: shareIndexFor(cache, keys(), shares()) })
}

/** A page's share-filter offering: every other list, plus the page's own refKey. */
export interface ShareListsForPage {
  others: NamedListRef[]
  selfKey: ListRefKey
}

/**
 * The single spelling of "every list except this one, plus my own key": feeds
 * a page's share-filter options (`others`) and its URL-sync `currentShareList`
 * (`selfKey`), so the two can never disagree about which list is "this page".
 */
export function shareListsExcluding(
  lists: readonly NamedListRef[] | undefined,
  self: CombinedListRef,
): ShareListsForPage {
  const selfKey = listRefKey(self)
  return {
    others: (lists ?? []).filter((list) => listRefKey(list) !== selfKey),
    selfKey,
  }
}

/**
 * Drop `selfKey` from both share selections, writing only when a chip actually
 * names it. `useListViewUrlSync` already strips the current list from URL
 * state, but that sync is inert where URL state is off (the admin editors,
 * Move Cards) — and those surfaces keep one page component mounted across slug
 * switches, so a chip naming the newly opened list would survive and filter
 * the list against itself. Pages call this whenever their slug changes.
 */
export function pruneOwnShareSelections(filters: CardFiltersControl, selfKey: ListRefKey): void {
  // Composed through updateShareSelection — the selections' single writer, so
  // the disjointness invariant keeps exactly one owner — but only for a field
  // that actually holds the key: the writer rebuilds the field it is handed,
  // and an untouched selection must keep its array identity for the memos
  // keyed on it.
  let patch: Pick<CardFilters, ShareFilterField> | undefined
  for (const field of ['sharedWith', 'notSharedWith'] as const) {
    const base = patch ?? filters.filters
    if (!base[field].includes(selfKey)) continue
    patch = updateShareSelection(
      base,
      field,
      base[field].filter((key) => key !== selfKey),
    )
  }
  if (patch) filters.update(patch)
}
