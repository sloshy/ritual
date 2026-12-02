/**
 * The data the Move Cards page renders, as plain values: a flat list's load
 * body converted to the site entry types, the viewed list's own display data,
 * and printings looked up by card name for the cards it does not cover
 * (moved-in cards and search hits). Plain module, no Solid.
 */

import type { WithCardCategories } from '../../card/card-categories'
import { toCollectionCardEntries } from '../../changes/collection-changes'
import { assignCard, indexPrintingCard } from '../../editor/card-data-utils'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import { toWantedCardEntries, type ParsedWantedEntry } from '../../list/wanted-entries'
import type { ScryfallCard } from '../../scryfall/types'
import type { CollectionEntry } from '../api/load-results'
import type { MoveCardData } from './api'

/** Display data with no cards in it. Frozen, maps included: it is shared. */
export const EMPTY_CARD_DATA: MoveCardData = Object.freeze({
  cards: Object.freeze({}),
  printings: Object.freeze({}),
  symbolMap: Object.freeze({}),
})

/** One card name's printings, as its lookup answered. */
export type NamedPrintings = { name: string; printings: readonly ScryfallCard[] }

/** The most recently released of `printings`, the first of equals; `undefined` for none. */
function newestPrinting(printings: readonly ScryfallCard[]): ScryfallCard | undefined {
  let newest: ScryfallCard | undefined
  for (const printing of printings) {
    if (newest === undefined || (printing.released_at ?? '') > (newest.released_at ?? '')) {
      newest = printing
    }
  }
  return newest
}

/**
 * Index each name's printings the way the list load endpoints key their
 * `cards` maps: every printing by `set:collector_number` (a foreign-language
 * object under `set:cn@lang`), and the newest printing under the name as its
 * representative. A name with no printings is left out, so it renders name-only.
 */
export function indexPrintingsByName(found: readonly NamedPrintings[]): MoveCardData {
  const cards: Record<string, ScryfallCard | null> = {}
  const printings: Record<string, ScryfallCard[]> = {}
  for (const { name, printings: own } of found) {
    const newest = newestPrinting(own)
    if (newest === undefined) continue
    for (const printing of own) indexPrintingCard(cards, printing, assignCard)
    cards[name] = newest
    printings[name] = [...own]
  }
  return { cards, printings, symbolMap: {} }
}

/**
 * One set of display data from two: every key of `primary` wins over the same
 * key of `fallback`, in each of the three maps.
 */
export function mergeCardData(primary: MoveCardData, fallback: MoveCardData): MoveCardData {
  return {
    cards: { ...fallback.cards, ...primary.cards },
    printings: { ...fallback.printings, ...primary.printings },
    symbolMap: { ...fallback.symbolMap, ...primary.symbolMap },
  }
}

/**
 * A collection load body's entries as the site entry type, through the change
 * engine's own mapping (resolved finish, condition and language; `fileOrder`
 * by position; price 0 until the page prices it), each keeping its categories.
 */
export function collectionEntriesOf(
  entries: WithCardCategories<CollectionEntry>[],
): CollectionCardEntry[] {
  return toCollectionCardEntries(entries).map((entry, index) =>
    withCategoriesOf(entry, entries[index]),
  )
}

/**
 * A wanted list load body's entries as the site entry type, through the change
 * engine's own mapping (`state` from the line, `fileOrder` by position, price 0
 * until the page prices it), each keeping its categories.
 */
export function wantedEntriesOf(
  entries: WithCardCategories<ParsedWantedEntry>[],
): WantedListCardEntry[] {
  return toWantedCardEntries([...entries]).map((entry, index) =>
    withCategoriesOf(entry, entries[index]),
  )
}

/** `entry` with the categories its wire entry carried; no key when it carried none. */
function withCategoriesOf<T extends object>(
  entry: T,
  wire: WithCardCategories<object> | undefined,
): T & WithCardCategories<object> {
  return wire?.categories === undefined ? entry : { ...entry, categories: wire.categories }
}

/**
 * A flat load body's entries as the admin flat editors hold them: as sent,
 * without the change engine's mapping. Bug-list candidate 77: the wire entry
 * lacks the site entry's `price` and `fileOrder` (and its resolved finish,
 * condition and language), so the two types do not overlap and only the two
 * typed wrappers below may call this.
 */
function entriesAsSent<E>(entries: readonly object[]): E[] {
  return entries as E[]
}

/** A collection load body's entries as sent ({@link entriesAsSent}), not through {@link collectionEntriesOf}. */
export function collectionEntriesAsSent(
  entries: readonly WithCardCategories<CollectionEntry>[],
): CollectionCardEntry[] {
  return entriesAsSent(entries)
}

/** A wanted list load body's entries as sent ({@link entriesAsSent}), not through {@link wantedEntriesOf}. */
export function wantedEntriesAsSent(
  entries: readonly WithCardCategories<ParsedWantedEntry>[],
): WantedListCardEntry[] {
  return entriesAsSent(entries)
}
