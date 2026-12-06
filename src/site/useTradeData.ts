import { createMemo, useContext, type Accessor } from 'solid-js'
import type { ListType } from '../list/list-type'
import { sameListRefs, type NamedListRef } from '../list-view/combined-list'
import { NO_LISTS, useListDetailsSource, type ListDetailsSource } from './list-details-source'
import { SiteDataContext } from './site-data'
import { searchTradeEntries, tradeEntriesOf, type TradeSearchEntry } from './trade-entries'

/** A side with nothing to search: no lists of its type, not asked for yet, or a failed load. */
const NO_TRADE_ENTRIES: readonly TradeSearchEntry[] = Object.freeze([])

/** One side's searchable entries, with whether they have landed and whether they are loading. */
type TradeSide = ListDetailsSource<readonly TradeSearchEntry[]>

type UseTradeDataParams = {
  /** The "Include decks" switch: decks are downloaded the first time it is on. */
  includeDecks: Accessor<boolean>
  /** The shared link names deck cards, so decks are downloaded at once. */
  linkNeedsDecks: boolean
}

type TradeData = {
  /** The collections' entries. */
  collections: TradeSide
  /** The wanted lists' entries. */
  wanted: TradeSide
  /** The decks' entries, downloaded once asked for. */
  decks: TradeSide
  /** The lists whose entries could not be loaded, across the sides. */
  failed: Accessor<readonly NamedListRef[]>
  /** Search the collections (and the decks while `includeDecks` is on) by partial card name. */
  searchLeft: (query: string) => TradeSearchEntry[]
  /** Search the wanted lists by partial card name. */
  searchWanted: (query: string) => TradeSearchEntry[]
}

/**
 * The trade page's searchable entries, one source per side (every list of
 * the side's type, downloaded together through {@link useListDetailsSource}):
 * the page is usable while its lists download, the old entries stay
 * searchable while a changed list set re-downloads, and a list added to or
 * removed from the site, or a degraded backend, reloads that side. The loads
 * do not seed the session cache: the printing picker keeps asking the network
 * for a card's printings rather than answering from a list's baked ones.
 */
export function useTradeData(params: UseTradeDataParams): TradeData {
  const site = useContext(SiteDataContext)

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

  const entriesOf = (lists: Accessor<readonly NamedListRef[]>): TradeSide =>
    useListDetailsSource({
      lists,
      seedSessionCache: false,
      build: (load): readonly TradeSearchEntry[] => tradeEntriesOf(load),
      none: NO_TRADE_ENTRIES,
    })

  const collections = entriesOf(listsOf('collection'))
  const wanted = entriesOf(listsOf('wanted'))
  const decks = entriesOf(listsOf('deck'))
  // Decks answer none until they are wanted.
  const failed = createMemo(
    (): readonly NamedListRef[] => [...collections.failed(), ...wanted.failed(), ...decks.failed()],
    { equals: sameListRefs },
  )

  return {
    collections,
    wanted,
    decks,
    failed,
    searchLeft: (query) =>
      searchTradeEntries(
        query,
        params.includeDecks() ? [collections.value(), decks.value()] : [collections.value()],
      ),
    searchWanted: (query) => searchTradeEntries(query, [wanted.value()]),
  }
}
