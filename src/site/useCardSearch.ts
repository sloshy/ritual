import { createDeferred, createMemo, isPending, useContext, type Accessor } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { SessionCacheContext } from '../list-view/session-cache'
import { autocompleteCardNames, fetchCardPrintings } from './card-search'
import { SiteBackendContext } from './site-backend'
import { appliedLocaleTag } from '../i18n/runtime'
import { tIn } from '../i18n/t'

/** A term shorter than this (trimmed) is not searched. */
export const MIN_AUTOCOMPLETE_LENGTH = 2

/** No suggestions: a term too short to search, or none found yet. */
const NO_NAMES: readonly string[] = Object.freeze([])

/**
 * No printings: the picker is closed, or the lookup failed. Mutable-typed
 * because `TradePrintingPicker` (and the shared collector-query filter it
 * calls) take a mutable array; never mutated.
 */
const NO_PRINTINGS: ScryfallCard[] = []

type UseCardSearchInput = {
  /** The committed text to autocomplete, or '' when the column is not searching cards. */
  query: Accessor<string>
  /** The card whose printings the picker shows, or null when it is closed. */
  printingsOf: Accessor<string | null>
}

type CardSearch = {
  names: Accessor<readonly string[]>
  namesBusy: Accessor<boolean>
  printings: Accessor<ScryfallCard[]>
  printingsBusy: Accessor<boolean>
}

/**
 * Trade-page card search: the browser card-search client (see `./card-search`,
 * which serves from the live API's cache when one is configured, else
 * Scryfall) as two sources keyed by what they look up. Both are deferred with
 * a synchronous first value, so typing and opening the picker are never held;
 * a newer key supersedes the answer of an older one. Neither loader can
 * reject: a failed suggestion request keeps the suggestions already on
 * screen, a failed printings lookup answers none. Each reads the connection
 * before its request.
 */
export function useCardSearch(input: UseCardSearchInput): CardSearch {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)

  const term = createMemo(() => input.query().trim())
  const names = createDeferred(
    (prev: readonly string[] = NO_NAMES): readonly string[] | Promise<readonly string[]> => {
      const connection = backend.connection()
      const text = term()
      if (text.length < MIN_AUTOCOMPLETE_LENGTH) return NO_NAMES
      return autocompleteCardNames(connection, text).catch((error: unknown) => {
        console.warn(tIn(appliedLocaleTag(), 'site.trade.autocompleteFailedLog'), error)
        return prev
      })
    },
  )

  const cardName = createMemo(() => input.printingsOf())
  const printings = createDeferred((): ScryfallCard[] | Promise<ScryfallCard[]> => {
    const connection = backend.connection()
    const name = cardName()
    if (name === null) return NO_PRINTINGS
    return fetchCardPrintings(connection, sessionCache, name).catch((error: unknown) => {
      console.warn(tIn(appliedLocaleTag(), 'site.trade.printingsFailedLog'), error)
      return NO_PRINTINGS
    })
  })

  return {
    names,
    namesBusy: () => isPending(() => names()),
    printings,
    printingsBusy: () => isPending(() => printings()),
  }
}
