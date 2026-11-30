import { createDeferred, createMemo, isPending, useContext, type Accessor } from 'solid-js'
import type { ListType } from '../list/list-type'
import { loadListDetails } from '../list-view/list-detail'
import { sameListRefs, type NamedListRef } from '../list-view/combined-list'
import { SiteBackendContext } from './site-backend'
import { SiteDataContext } from './site-data'
import {
  searchTradeEntries,
  tradeEntriesOf,
  TRADE_ENTRIES_NONE,
  TRADE_ENTRIES_NOT_LOADED,
  type TradeEntrySet,
  type TradeSearchEntry,
} from './trade-entries'

/** No lists to load. */
const NO_LISTS: readonly NamedListRef[] = Object.freeze([])

type UseTradeDataParams = {
  /** The "Include decks" switch: decks are downloaded the first time it is on. */
  includeDecks: Accessor<boolean>
  /** The shared link names deck cards, so decks are downloaded at once. */
  linkNeedsDecks: boolean
}

type TradeData = {
  collections: Accessor<TradeEntrySet>
  wanted: Accessor<TradeEntrySet>
  decks: Accessor<TradeEntrySet>
  /** The collections' entries are loading (first load, or after the site's collections changed). */
  collectionsBusy: Accessor<boolean>
  /** The wanted lists' entries are loading. */
  wantedBusy: Accessor<boolean>
  /** The decks' entries are loading (once asked for). */
  decksBusy: Accessor<boolean>
  /** Search the collections (and the decks while `includeDecks` is on) by partial card name. */
  searchLeft: (query: string) => TradeSearchEntry[]
  /** Search the wanted lists by partial card name. */
  searchWanted: (query: string) => TradeSearchEntry[]
}

/**
 * The trade page's searchable entries, one source per side: every list of
 * the side's type, downloaded together. Each source is deferred with a
 * placeholder, so the page is usable while its lists download and the old
 * entries stay searchable while a changed list set re-downloads. A source
 * reads the connection and the site's lists of its type before the request,
 * so a list added to or removed from the site, or a degraded backend,
 * reloads that side. The loader cannot reject (a deferred source must not):
 * `loadListDetails` without an abort signal logs and skips a list that
 * fails, and the chain ends in a catch that answers none. The loads do not
 * seed the session cache: the printing picker keeps asking the network for
 * a card's printings rather than answering from a list's baked ones.
 */
export function useTradeData(params: UseTradeDataParams): TradeData {
  const site = useContext(SiteDataContext)
  const backend = useContext(SiteBackendContext)

  // Latches: decks are downloaded the first time they are asked for, and kept.
  const decksWanted = createMemo(
    (prev: boolean = false) => prev || params.linkNeedsDecks || params.includeDecks(),
  )

  /**
   * The site's lists of one type, equality-gated so an index re-read that
   * names the same lists reloads nothing. Decks count only once asked for.
   */
  const listsOf = (type: ListType): Accessor<readonly NamedListRef[]> =>
    createMemo(
      () =>
        type === 'deck' && !decksWanted()
          ? NO_LISTS
          : site.lists().filter((list) => list.type === type),
      { equals: sameListRefs },
    )

  const entriesOf = (lists: Accessor<readonly NamedListRef[]>): Accessor<TradeEntrySet> =>
    createDeferred(
      (): TradeEntrySet | Promise<TradeEntrySet> => {
        const connection = backend.connection()
        const refs = lists()
        if (refs.length === 0) return TRADE_ENTRIES_NONE
        return (
          loadListDetails(connection, refs)
            .then((load): TradeEntrySet => ({ entries: tradeEntriesOf(load), loaded: true }))
            // Anything the shared loader or the builders throw; the loader
            // itself skips a list that fails.
            .catch((error: unknown) => {
              console.error(error)
              return TRADE_ENTRIES_NONE
            })
        )
      },
      { loadingValue: TRADE_ENTRIES_NOT_LOADED },
    )

  const collections = entriesOf(listsOf('collection'))
  const wanted = entriesOf(listsOf('wanted'))
  const decks = entriesOf(listsOf('deck'))

  const busy =
    (set: Accessor<TradeEntrySet>): Accessor<boolean> =>
    () =>
      !set().loaded || isPending(() => set())

  return {
    collections,
    wanted,
    decks,
    collectionsBusy: busy(collections),
    wantedBusy: busy(wanted),
    decksBusy: busy(decks),
    searchLeft: (query) =>
      searchTradeEntries(
        query,
        params.includeDecks() ? [collections().entries, decks().entries] : [collections().entries],
      ),
    searchWanted: (query) => searchTradeEntries(query, [wanted().entries]),
  }
}
