import {
  action,
  createDeferred,
  createMemo,
  createOptimistic,
  isPending,
  useContext,
  type Accessor,
} from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { SessionCacheContext } from '../list-view/session-cache'
import { autocompleteCardNames, fetchCardPrintings } from './card-search'
import { SiteBackendContext } from './site-backend'
import { appliedLocaleTag } from '../i18n/runtime'
import { tIn } from '../i18n/t'
import { reloaded } from '../ui/action'

/** A term shorter than this (trimmed) is not searched. */
export const MIN_AUTOCOMPLETE_LENGTH = 2

/** No suggestions: a term too short to search, or none found yet. */
const NO_NAMES: readonly string[] = Object.freeze([])

/**
 * No printings: the picker is closed, loading, or the lookup failed. Mutable-typed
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

/** A failed printings lookup, as the picker shows it: the error and its Try again. */
export type PrintingsFailure = {
  /** What the lookup threw. */
  readonly error: unknown
  /** A Try again is out: the button is disabled. */
  readonly retrying: boolean
  /** Asks for the printings again; ignored while a retry is out. */
  readonly onRetry: () => void
}

/** One card's printings lookup: the printings, or that it failed. Never rejects. */
type PrintingsLookup =
  | { readonly state: 'loaded'; readonly printings: ScryfallCard[] }
  | { readonly state: 'failed'; readonly error: unknown }

/** No lookup: the picker is closed. */
const NO_LOOKUP: PrintingsLookup = { state: 'loaded', printings: NO_PRINTINGS }

type CardSearch = {
  names: Accessor<readonly string[]>
  namesBusy: Accessor<boolean>
  /** The printings of the picker's card; none while closed, loading or failed. */
  printings: Accessor<ScryfallCard[]>
  printingsBusy: Accessor<boolean>
  /** The lookup failed: what the picker shows in place of the list. */
  printingsFailure: Accessor<PrintingsFailure | null>
}

/**
 * Trade-page card search: the browser card-search client (see `./card-search`,
 * which serves from the live API's cache when one is configured, else
 * Scryfall) as two sources keyed by what they look up. Both are deferred with
 * a synchronous first value, so typing and opening the picker are never held;
 * a newer key supersedes the answer of an older one. Neither loader can
 * reject: a failed suggestion request keeps the suggestions already on
 * screen, and a failed printings lookup is a value the picker shows, with its
 * Try again. Each reads the connection before its request.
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
  const lookup = createDeferred((): PrintingsLookup | Promise<PrintingsLookup> => {
    const connection = backend.connection()
    const name = cardName()
    if (name === null) return NO_LOOKUP
    return fetchCardPrintings(connection, sessionCache, name).then(
      (printings): PrintingsLookup => ({ state: 'loaded', printings }),
      (error: unknown): PrintingsLookup => ({ state: 'failed', error }),
    )
  })
  // Try again: an action, so its optimistic flag reads as out until the
  // re-asked lookup lands (a re-asked deferred source never reads as pending).
  const [retrying, setRetrying] = createOptimistic(false)
  const retryLookup = action(function* () {
    setRetrying(true)
    yield reloaded(lookup)
  })
  // Up from the click until the retry settles: one at a time.
  let retryOut = false
  const retryPrintings = (): void => {
    if (retryOut) return
    retryOut = true
    retryLookup()
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        retryOut = false
      })
  }

  return {
    names,
    namesBusy: () => isPending(() => names()),
    printings: () => {
      const found = lookup()
      return found.state === 'loaded' ? found.printings : NO_PRINTINGS
    },
    printingsBusy: () => isPending(() => lookup()),
    printingsFailure: () => {
      const found = lookup()
      return found.state === 'failed'
        ? { error: found.error, retrying: retrying(), onRetry: retryPrintings }
        : null
    },
  }
}
