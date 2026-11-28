import type { ScryfallCard, ScryfallList } from '../scryfall/types'
import type { AutocompleteResponse } from '../api/autocomplete'
import type { CardPrintingsResponse } from '../api/card-printings'
import type { SessionCache } from '../list-view/session-cache'
import { promoteFullNameMatches } from '../card/term-match'
import { foldRepeatedFaceNames, mapScryfallCard } from '../scryfall/card-utils'
import { apiUrl, isApiActive, type DataConnection } from '../list-view/api-base'
import { HttpStatusError, signalInit } from '../list-view/fetch-json'

/**
 * The public site's browser-side card search (the trade page's search box and
 * the list editors' search modal). Each call dispatches on the connection's
 * base: with a live backend the queries go to its cache-backed endpoints — the
 * same term-separation matching the admin editor has — and without one they go
 * straight to Scryfall, the serverless site's only option.
 *
 * Both lookups reject when the backend could not be asked (a network failure)
 * or answered with an error status (an `HttpStatusError`); `[]` means "asked,
 * nothing there". An `AbortSignal` passed here is forwarded to `fetch`, and a
 * cancelled request rejects with an `AbortError`. Callers own their own UI
 * state (debouncing, loading flags, abort signals).
 */

const SCRYFALL_API = 'https://api.scryfall.com'

type ScryfallAutocompleteResponse = {
  object: string
  total_values: number
  data: string[]
}

/**
 * Autocomplete card names for a partial query.
 *
 * Backed by a live API, the server term-matches and ranks over its card cache
 * (`in tre` finds "In the Trenches"), and its order is used verbatim. Without
 * one, the query is asked of Scryfall as-is — deliberately NOT the term
 * matching the CLI and admin editor apply, since Scryfall's autocomplete
 * matches the query as one contiguous string; the public site surfaces
 * Scryfall's own results rather than approximating the local semantics with
 * extra requests, and its search UI says so (see `createSiteSearch`'s `sourceNote`).
 * Scryfall ranks its suggestions by popularity, so a name the query already
 * spells out in full is floated to the top (see {@link promoteFullNameMatches}).
 */
export async function autocompleteCardNames(
  connection: DataConnection,
  query: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const { base } = connection
  const init = signalInit(signal)
  if (isApiActive(base)) {
    const resp = await fetch(apiUrl(base, `api/autocomplete?q=${encodeURIComponent(query)}`), init)
    if (!resp.ok) throw new HttpStatusError(resp.status)
    const data = (await resp.json()) as AutocompleteResponse
    return data.success ? data.names : []
  }

  const url = `${SCRYFALL_API}/cards/autocomplete?q=${encodeURIComponent(query)}`
  const resp = await fetch(url, init)
  if (!resp.ok) throw new HttpStatusError(resp.status)
  const data = (await resp.json()) as ScryfallAutocompleteResponse
  // Scryfall suggests a reversible printing ("Blood Crypt // Blood Crypt") as a
  // card of its own; Ritual folds it into its card everywhere (the cache does
  // the same), and an exact-name search for the folded name finds it.
  const names = [...new Set((data.data ?? []).map((name) => foldRepeatedFaceNames(name)))]
  return promoteFullNameMatches(names, query, (name) => name)
}

/**
 * All printings of an exact card name, newest first.
 *
 * Printings are read through the in-memory session cache (`cache`): a name
 * already shipped in the list data (or fetched earlier this session) is reused
 * instead of a new request; fresh fetches are recorded back into the cache in
 * the request's continuation, which bumps the cache's version. With a live API the
 * lookup is answered from the server's card cache, and an error status throws
 * an `HttpStatusError`. On Scryfall, the exact-name search misses some names
 * (tokens, edge cases), so a search that does not answer OK falls back to a
 * fuzzy named lookup, which yields the single card it resolves to; the fuzzy
 * lookup answering 404 means there is no such card (`[]`), and any other error
 * status throws an `HttpStatusError`. A network failure rejects in every mode.
 */
export async function fetchCardPrintings(
  connection: DataConnection,
  cache: SessionCache,
  cardName: string,
  signal?: AbortSignal,
): Promise<ScryfallCard[]> {
  // A cache hit answers even an already-cancelled request: there is no network
  // work left to cancel, so there is nothing to reject.
  const cached = cache.printingsByName(cardName)
  if (cached) return cached

  const { base } = connection
  const init = signalInit(signal)
  if (isApiActive(base)) {
    const resp = await fetch(
      apiUrl(base, `api/card-printings?name=${encodeURIComponent(cardName)}`),
      init,
    )
    if (!resp.ok) throw new HttpStatusError(resp.status)
    const data = (await resp.json()) as CardPrintingsResponse
    return data.success ? cachePrintings(cache, cardName, data.printings) : []
  }

  // Scryfall's raw objects are mapped as the cache maps them: a reversible
  // printing ("X // X") is named X and gets the top-level type, cost and colors
  // Scryfall leaves on its faces, so picking it adds a whole card named X.
  const exact = encodeURIComponent(`!"${foldRepeatedFaceNames(cardName)}"`)
  const searchUrl = `${SCRYFALL_API}/cards/search?q=${exact}&unique=prints&order=released&dir=desc`
  const search = await fetch(searchUrl, init)

  if (search.ok) {
    const data = (await search.json()) as ScryfallList<ScryfallCard>
    return cachePrintings(cache, cardName, (data.data ?? []).map(mapScryfallCard))
  }

  const namedUrl = `${SCRYFALL_API}/cards/named?fuzzy=${encodeURIComponent(cardName)}`
  const named = await fetch(namedUrl, init)
  if (named.status === 404) return []
  if (!named.ok) throw new HttpStatusError(named.status)
  return cachePrintings(cache, cardName, [mapScryfallCard((await named.json()) as ScryfallCard)])
}

function cachePrintings(
  cache: SessionCache,
  cardName: string,
  printings: ScryfallCard[],
): ScryfallCard[] {
  cache.putFetchedPrintings(cardName, printings, Date.now())
  return printings
}
