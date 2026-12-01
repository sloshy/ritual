import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onFlush,
  onSettled,
  type Accessor,
} from 'solid-js'
import type { CardCategory } from '../card/card-categories'
import type { SourceOffer } from '../config/source-offer'
import { setSearchDebounceMs } from '../config/search-debounce'
import { setDefaultCategories } from '../config/default-categories'
import { setDefaultLanguage } from '../editor/default-language'
import type { LocaleTag } from '../i18n/types'
import type {
  CollectionSummary,
  DeckSummary,
  SiteIndex,
  WantedListSummary,
} from '../list/site-data'
import {
  apiUrl,
  dataUrl,
  isApiActive,
  isRemoteBase,
  normalizeApiBase,
  type DataConnection,
} from '../list-view/api-base'
import {
  createBuylistFetcher,
  setBuylistFetcher,
  setBuylistQuotesOnline,
} from '../list-view/buylist-quotes'
import { sameListRefs, type NamedListRef } from '../list-view/combined-list'
import { seedPriceView } from '../list-view/price-view'
import { sameItems } from '../ui/equals'
import type { LocaleConfig } from '../ui/i18n'
import { createSiteBackend, type SiteBackend } from './site-backend'
import { fetchSiteIndex, namedLists } from './site-index'

/**
 * The public site's index and what derives from it. Created once, above the
 * boot gate. Every accessor but `revalidate`, `backend` and `bootLocales` reads
 * the index, so each pends until the first index load; below `SiteBoot` none of
 * them does.
 */
export type SiteData = {
  /** The index in force: the live one when a backend answers, else the baked one. */
  index: Accessor<SiteIndex>
  decks: Accessor<DeckSummary[]>
  collections: Accessor<CollectionSummary[]>
  wantedLists: Accessor<WantedListSummary[]>
  /** Every list as a named ref; identity changes only when a list is added, removed or renamed. */
  lists: Accessor<NamedListRef[]>
  useScryfallImgUrls: Accessor<boolean>
  /** When the baked prices were fetched; a refetched index without one keeps the last. */
  pricesDate: Accessor<string | null>
  /**
   * Whether sell mode is offered: the site was built with `site.sellMode` on.
   * Each list's detail carries its own baked quotes, so a static host offers it too.
   */
  sellMode: Accessor<boolean>
  /** The Ritual that built or serves this site, for the footer's source offer. */
  about: Accessor<SourceOffer>
  /** Every locale this deployment publishes a dictionary for, English first. */
  availableLocales: Accessor<LocaleTag[]>
  /**
   * What the index the site booted with says about UI languages: `undefined`
   * until that index has loaded, then fixed. Plain state, never pending and
   * never failed, for the i18n store, which is created above the boot gate.
   */
  bootLocales: Accessor<LocaleConfig | undefined>
  /**
   * Re-ask the live index in the background and write it in force when it
   * answers. `connection` is the connection in force, read by the caller in a
   * tracked scope or a handler. Does nothing on a static site, once a remote
   * backend has degraded, or while a re-ask is already out. Quiet: a failure
   * keeps the current index (a remote one degrades).
   */
  revalidate: (connection: DataConnection) => void
  /** Where the site's data, search and price requests go. */
  backend: SiteBackend
}

/**
 * The index's config, pushed into the module state the price view, the search
 * debounce and the editor's default language and categories read it from,
 * every value each time, so no earlier index's value outlives it. Runs in the
 * continuation of each boot load (before the value is returned, so everything
 * constructed under the boot gate reads the configured values at setup), when
 * a re-ask writes a new index in force, and on a degrade with the baked index,
 * whose config is then in force.
 */
function applyIndexConfig(index: SiteIndex): void {
  setSearchDebounceMs(index.searchDebounceMs)
  setDefaultLanguage(index.defaultLanguage)
  // Absent on sites built before categories existed, which reads as "no
  // configured suggestions", never as the shipped default vocabulary.
  setDefaultCategories(index.defaultCategories ?? NO_CATEGORIES)
  // The stores and the one to open on; the currency in view follows the store
  // (a pick outlives every refetch). An empty list hides all price UI.
  seedPriceView({ stores: index.priceSources, defaultSource: index.defaultPriceSource })
}

/** Pushed for an index without configured categories: none. */
const NO_CATEGORIES: readonly CardCategory[] = Object.freeze([])

/** Answered for an index without wanted lists, so every read gives the same array. */
const NO_WANTED_LISTS: readonly WantedListSummary[] = Object.freeze([])

function sameSourceOffer(a: SourceOffer, b: SourceOffer): boolean {
  return (
    a.version === b.version &&
    a.license === b.license &&
    a.sourceUrl === b.sourceUrl &&
    a.revisionUrl === b.revisionUrl
  )
}

/**
 * The site's data store. The origin's own `index.json` (baked on a static
 * host, live under `serve --api`) names the API base; the index in force is
 * the remote backend's when one is configured and answering, else the origin's.
 * Only the first load of the origin's index can fail (the boot boundary shows
 * it); a later re-ask that fails keeps what is on screen.
 */
export function createSiteData(): SiteData {
  // The origin's index and whether the backend has degraded: plain state, read
  // by the degrade and by later loads to decide whose config is in force.
  let baked: SiteIndex | undefined
  let degraded = false
  // A re-ask is out: later calls wait for it instead of asking again.
  let reasking = false

  const [bootLocales, setBootLocales] = createSignal<LocaleConfig | undefined>(undefined)
  // Called from a load's continuation with the index the site boots with. The first one stands.
  const bootsWith = (index: SiteIndex): SiteIndex => {
    setBootLocales(
      (known) => known ?? { configured: index.uiLocale, available: index.availableLocales },
    )
    return index
  }

  const loadOrigin = (): Promise<SiteIndex> =>
    fetchSiteIndex('index.json').then((loaded) => {
      baked = loaded
      applyIndexConfig(loaded)
      // With no remote backend to ask, the origin's index is the one in force.
      // This decides from the index's own base, before the backend exists;
      // `booted` decides the same question from `connection.base`. They agree
      // because nothing can degrade the backend before `booted` first runs. If
      // they disagreed, neither would call `bootsWith`, the i18n store would
      // never boot and the site would stay on its boot screen with no error.
      if (!isRemoteBase(normalizeApiBase(loaded.apiBaseUrl))) bootsWith(loaded)
      return loaded
    })
  const loadRemote = (url: string): Promise<SiteIndex> =>
    fetchSiteIndex(url).then((loaded) => {
      // A flight that lands after the degrade is not the index in force.
      if (!degraded) applyIndexConfig(loaded)
      return loaded
    })

  // Boot-only: never re-asked once answered (a failed first load reaches the
  // boot boundary, whose Try again runs it again).
  const origin = createMemo(() => loadOrigin())
  const backend = createSiteBackend(
    () => origin().apiBaseUrl,
    () => {
      degraded = true
      // The baked index is in force now, and so is its config. On its own: the
      // degrade's frame is held while the mounted details reload.
      onFlush(() => {
        if (baked !== undefined) applyIndexConfig(baked)
      })
    },
  )

  // The first index in force: the remote backend's when one answers at boot,
  // else the origin's. Boot-only too: a degrade re-runs it, and it then answers
  // the origin's synchronously.
  const booted = createMemo<SiteIndex>(() => {
    const origins = origin()
    const connection = backend.connection()
    const base = connection.base
    // Static, degraded, or same-origin live (the origin's index is the live one).
    // `loadOrigin` has called `bootsWith` for this case: it must decide it the
    // same way (see there), or the site never leaves its boot screen.
    if (!isRemoteBase(base)) return origins
    return loadRemote(dataUrl(base, 'index.json'))
      .catch((error: unknown) => {
        // A dead remote backend degrades: this memo re-runs and answers the origin's.
        connection.reportFailure(error)
        return origins
      })
      .then(bootsWith)
  })

  // The index in force: the boot answer, then whatever a re-ask wrote. It is
  // never re-asked with `refresh`, so nothing built later waits on a re-ask.
  // A degrade re-runs `booted`, which resets it to the origin's index.
  const [index, setIndex] = createSignal<SiteIndex>(() => booted())

  const revalidate = (connection: DataConnection): void => {
    if (!isApiActive(connection.base) || reasking) return
    reasking = true
    fetchSiteIndex(dataUrl(connection.base, 'index.json'))
      .then(
        (next) => {
          if (degraded) return
          applyIndexConfig(next)
          setIndex(next)
        },
        (error: unknown) => {
          // A remote base degrades; a same-origin failure keeps the index.
          connection.reportFailure(error)
        },
      )
      .finally(() => {
        reasking = false
      })
  }

  const lists = createMemo(() => namedLists(index()), { equals: sameListRefs })
  const pricesDate = createMemo<string | null>((prev) => index().pricesDate ?? prev ?? null)
  const availableLocales = createMemo(() => index().availableLocales, { equals: sameItems })
  const about = createMemo(() => index().about, { equals: sameSourceOffer })

  // Resolved per call, from the base in force when the request starts.
  setBuylistFetcher((buyer, printings) =>
    createBuylistFetcher({ url: apiUrl(backend.connection().base, 'api/buylist/quotes') })(
      buyer,
      printings,
    ),
  )
  // Relays whether a live backend answers into the quote module's state, which
  // the printing pickers read: they quote on demand exactly while one does, so
  // a backend that degrades takes them back to the baked quotes.
  createEffect(() => backend.active(), {
    effect: (online) => setBuylistQuotesOnline(online),
    // A first index load that fails is the boot boundary's to show.
    error: () => {},
  })

  return {
    index,
    decks: () => index().decks,
    collections: () => index().collections,
    // Typed mutable for its readers' props; none of them sorts it in place.
    wantedLists: () => index().wantedLists ?? (NO_WANTED_LISTS as WantedListSummary[]),
    lists,
    useScryfallImgUrls: () => index().useScryfallImgUrls,
    pricesDate,
    // Absent on sites built before sell mode existed, which reads as off.
    sellMode: () => index().sellMode === true,
    about,
    availableLocales,
    bootLocales,
    revalidate,
    backend,
  }
}

/**
 * Re-ask the live index when the page changes (`pageKey`) and when the tab
 * comes back into view. Call it under the boot gate: the listener is set up
 * once the app has settled, and torn down with it.
 */
export function useSiteRevalidation(site: SiteData, pageKey: Accessor<string>): void {
  createEffect(
    () => [pageKey(), site.backend.connection()] as const,
    ([, connection]) => site.revalidate(connection),
    { defer: true },
  )
  onSettled(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') site.revalidate(site.backend.connection())
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  })
}

/** The site's data store, provided at the app root. */
export const SiteDataContext = createContext<SiteData>()
