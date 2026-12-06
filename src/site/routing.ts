import { createContext, createSignal, onCleanup, onFlush } from 'solid-js'
import type { Accessor } from 'solid-js'
import type { ListType } from '../list/list-type'
import type { CombinedListRef } from '../list-view/combined-list'
import { parseCombinedQuery } from '../list-view/combined-list'

export type Route =
  | { page: 'index'; tab?: 'decks' | 'collections' | 'wanted' }
  | { page: 'deck'; slug: string; primerOpen?: boolean; sectionId?: string }
  | { page: 'collection'; slug: string }
  | { page: 'wanted'; slug: string }
  | { page: 'combined'; all: boolean; allType?: ListType; refs: readonly CombinedListRef[] }
  | {
      page: 'trade'
      /** The link's hash query, which may carry a trade. */
      query: string
    }
  | { page: 'find' }
  | { page: 'search-results' }

/** A route that shows one list. */
export type ListRoute = Extract<Route, { page: ListType }>

/** The one list a route shows, or null. */
export function listRouteOf(route: Route): ListRoute | null {
  switch (route.page) {
    case 'deck':
    case 'collection':
    case 'wanted':
      return route
    case 'index':
    case 'combined':
    case 'trade':
    case 'find':
    case 'search-results':
      return null
  }
}

/**
 * A link as followed: its hash as written, the route the hash names and the
 * hash's query, without the `?`.
 */
export type Arrival = { readonly hash: string; readonly route: Route; readonly query: string }

/** A hash cut at its first `?`. */
export type HashParts = {
  /** The hash before the `?`, as written (`#/deck/alpha`). */
  readonly path: string
  /** The query after the `?`, without it; empty when the hash has none. */
  readonly query: string
}

/** Cut a hash at its first `?`. */
export function splitHash(hash: string): HashParts {
  const qIdx = hash.indexOf('?')
  return qIdx < 0
    ? { path: hash, query: '' }
    : { path: hash.slice(0, qIdx), query: hash.slice(qIdx + 1) }
}

/** The query part of a hash, without the `?`; empty when it has none. */
export function hashQuery(hash: string): string {
  return splitHash(hash).query
}

/**
 * The route a hash names. A hash router has no error page: an unknown or
 * incomplete hash (an empty slug, an unknown path) names the decks index.
 */
export function routeOf(hash: string): Route {
  const { path: rawPath, query } = splitHash(hash)
  const path = rawPath.replace(/^#\/?/, '')
  if (path === 'combined') {
    const { all, allType, refs } = parseCombinedQuery(query)
    return { page: 'combined', all, allType, refs }
  }
  if (path.startsWith('deck/')) {
    const rest = path.slice('deck/'.length)
    const parts = rest.split('/')
    const slug = parts[0]
    if (slug) {
      const primerOpen = parts[1] === 'primer'
      const sectionId = primerOpen ? parts[2] || undefined : undefined
      return { page: 'deck', slug, primerOpen, sectionId }
    }
  }
  if (path.startsWith('collection/')) {
    const slug = path.slice('collection/'.length)
    if (slug) return { page: 'collection', slug }
  }
  if (path.startsWith('wanted/')) {
    const slug = path.slice('wanted/'.length)
    if (slug) return { page: 'wanted', slug }
  }
  if (path === 'collections') {
    return { page: 'index', tab: 'collections' }
  }
  if (path === 'wanted') {
    return { page: 'index', tab: 'wanted' }
  }
  if (path === 'trade') {
    return { page: 'trade', query }
  }
  if (path === 'find') {
    return { page: 'find' }
  }
  if (path === 'search-results') {
    return { page: 'search-results' }
  }
  return { page: 'index', tab: 'decks' }
}

/** The link in the address bar. */
export function currentArrival(): Arrival {
  const hash = window.location.hash
  return { hash, route: routeOf(hash), query: hashQuery(hash) }
}

/**
 * Which *view* a route names, ignoring in-view state (a deck's open primer, a
 * scrolled-to section) and the hash query entirely.
 *
 * The router compares views with it: whether a navigation fades the page out
 * and scrolls it to the top, whether a link opens another view, and whether
 * `replace` and `repath` may write for the view on screen. The app resets its
 * transient dialogs when it changes, and only then: a primer anchor or a
 * rewritten query leaves them open.
 */
export function routeIdentity(route: Route): string {
  switch (route.page) {
    case 'deck':
    case 'collection':
    case 'wanted':
      return `${route.page}/${route.slug}`
    case 'combined':
      return `combined/${route.all ? `all:${route.allType ?? ''}` : ''}/${route.refs
        .map((ref) => `${ref.type}:${ref.slug}`)
        .join(',')}`
    case 'index':
      return `index/${route.tab ?? ''}`
    // Listed rather than defaulted: a route added to the union must decide what
    // identifies it, instead of silently collapsing onto its page name.
    case 'trade':
    case 'find':
    case 'search-results':
      return route.page
  }
}

/** The view a hash names. */
function viewOf(hash: string): string {
  return routeIdentity(routeOf(hash))
}

/** Whether a route's pages take list-view state from their link: the four that mirror it. */
export function routeCarriesListView(route: Route): boolean {
  switch (route.page) {
    case 'deck':
    case 'collection':
    case 'wanted':
    case 'combined':
      return true
    case 'index':
    case 'trade':
    case 'find':
    case 'search-results':
      return false
  }
}

/** The address bar, as the view on screen may read and rewrite it. */
export type ViewAddress = {
  /**
   * Counts the arrivals that named no view of their own: a link that opened
   * another view without one, and a link within the view that carries none (a
   * primer contents link, an in-page anchor, a session key alone), which left
   * the address bar without the page's view. A computation that keeps the
   * address bar showing a page's state reads it, so it runs again then. A link
   * that names its own view is not counted: a page built for it seeds from it,
   * and a page that stays on screen leaves it in the address bar, unapplied,
   * for a reload or a later navigation.
   */
  readonly serial: Accessor<number>
  /**
   * The query of the view on screen: the link's when the view opened, then as
   * the view last wrote it. A page built for the view seeds from it. Plain
   * state, never tracked: a page reads it once, while it is built.
   */
  readonly query: () => string
  /**
   * Replace the address bar's hash with `next(hash)`: no history entry, no
   * navigation. Does nothing, and answers false, when the address bar no
   * longer names the view on screen (a navigation is on its way) or `next`
   * would name another view.
   */
  readonly replace: (next: (hash: string) => string) => boolean
  /**
   * Replace the address bar's path within the view, as `replace` does and under
   * the same conditions, without taking the written hash's query as the view's
   * own: the record stays what the view last wrote. For a control that moves
   * the path only (a primer's Read more), which carries along whatever query
   * the address bar holds.
   */
  readonly repath: (next: (hash: string) => string) => boolean
}

/** No address: outside the public site (the admin), and in a unit test. */
export const NO_VIEW_ADDRESS: ViewAddress = Object.freeze({
  serial: () => 0,
  query: () => '',
  replace: () => false,
  repath: () => false,
})

/** Whether `address` is a view's own: false for {@link NO_VIEW_ADDRESS}, outside the public site. */
export function hasViewAddress(address: ViewAddress): boolean {
  return address !== NO_VIEW_ADDRESS
}

/**
 * The address of the view on screen. Defaults to none, a real, inert
 * fallback: the admin's pages have no shareable view.
 */
export const ViewAddressContext = createContext<ViewAddress>(NO_VIEW_ADDRESS)

/**
 * The hash `replace` and `repath` write for the view identified by `shown`,
 * with the address bar at `hash` and the router last settled on `settled`:
 * `next(hash)`, or null while a navigation is on its way (the address bar is
 * not at the hash the router settled on: it will arrive, and the mirror
 * follows it), when the address bar names another view, or when `next(hash)`
 * would.
 */
export function viewRewrite(
  shown: string,
  settled: string,
  hash: string,
  next: (hash: string) => string,
): string | null {
  if (hash !== settled || viewOf(hash) !== shown) return null
  const to = next(hash)
  return viewOf(to) === shown ? to : null
}

export type SiteRoutingOptions = {
  /**
   * Whether a link names a view of its own (the list-view state a page shows).
   * A link within the view that does is left whole: not applied, not
   * rewritten.
   */
  readonly namesView: (arrival: Arrival) => boolean
  /**
   * A link was taken: what it asks of app-wide state is applied. Runs in the
   * navigation's own frame, before the route is written, so what it writes
   * lands with the view.
   */
  readonly onLink: (arrival: Arrival) => void
  /**
   * A link opened another view. Runs in the navigation's own frame, just
   * before the route is written, so what it writes lands with the view.
   */
  readonly onViewChange: (arrival: Arrival) => void
}

export type SiteRouting = {
  readonly route: Accessor<Route>
  readonly visible: Accessor<boolean>
  readonly address: ViewAddress
}

/**
 * The public site's router, from the link the app opened with. It owns the
 * address: it reads a link once per navigation (here and in its fade's
 * continuation), and hands the view on screen its query and a guarded
 * `replace` and `repath`.
 */
export function createSiteRouting(opened: Arrival, options: SiteRoutingOptions): SiteRouting {
  const [route, setRoute] = createSignal<Route>(opened.route)
  const [visible, setVisible] = createSignal(true)
  const [serial, setSerial] = createSignal(0)
  // Plain state, read and written by this router's handlers and by `write`:
  // the view on screen, the hash query that belongs to it, and the hash the
  // router last arrived at or wrote.
  let shown = routeIdentity(opened.route)
  let query = opened.query
  let settled = opened.hash
  let fading = false
  let timer: ReturnType<typeof setTimeout> | null = null

  // Take the link in the address bar, or leave it. One frame: the record, what
  // the link asks of the session, the route and the serial land in one flush.
  // A link to the view on screen that names a view of its own is left whole;
  // every other link is taken, and when it names no view the serial moves so
  // the page on screen writes its view back. Answers whether anything arrived.
  const arrive = (): boolean => {
    const arrival = currentArrival()
    // The hash the router last arrived at or wrote: nothing to do (Back to the
    // origin inside a fade, a hashchange just behind the timer).
    if (arrival.hash === settled) return false
    settled = arrival.hash
    const identity = routeIdentity(arrival.route)
    const opensView = identity !== shown
    const namesView = options.namesView(arrival)
    // A link within the view that names a view of its own is left whole: not
    // applied, not rewritten. Every other arrival is taken.
    const taken = opensView || !namesView
    shown = identity
    // The view's own query: the link's when the view opens (or on a route
    // that carries no list view), never an arrival's within a list view.
    if (opensView || !routeCarriesListView(arrival.route)) query = arrival.query
    if (taken) options.onLink(arrival)
    if (opensView) options.onViewChange(arrival)
    setRoute(arrival.route)
    if (!namesView) setSerial((count) => count + 1)
    return true
  }

  const onHashChange = (): void => {
    // A fade in progress reads the hash when it ends.
    if (fading) return
    // Within one view (a primer anchor, an edited query) there is no fade.
    if (viewOf(window.location.hash) === shown) {
      arrive()
      return
    }
    fading = true
    setVisible(false)
    timer = setTimeout(() => {
      timer = null
      fading = false
      // The hash as it stands now: a navigation made during the fade is where
      // the page goes. A return to the hash on screen arrives nowhere: the page
      // fades back in where it was, without a scroll.
      if (!arrive()) {
        setVisible(true)
        return
      }
      window.scrollTo(0, 0)
      // On its own: a route change that holds must not keep the page faded out.
      onFlush(() => setVisible(true))
    }, 200)
  }

  // `replace` and `repath`: `own` says whether the written query becomes the
  // view's record.
  const write = (next: (hash: string) => string, own: boolean): boolean => {
    const hash = window.location.hash
    const to = viewRewrite(shown, settled, hash, next)
    if (to === null) return false
    if (own) query = hashQuery(to)
    if (to !== hash) {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}${to}`,
      )
    }
    // Read back, so a browser's re-encoding of the hash cannot wedge the record.
    settled = window.location.hash
    return true
  }

  // Live from construction, and released with the owner: the listener must
  // exist before the first render settles.
  window.addEventListener('hashchange', onHashChange)
  onCleanup(() => {
    window.removeEventListener('hashchange', onHashChange)
    if (timer !== null) clearTimeout(timer)
  })

  return {
    route,
    visible,
    address: {
      serial,
      query: () => query,
      replace: (next) => write(next, true),
      repath: (next) => write(next, false),
    },
  }
}

/** The public site's router. Default-less: created in `SiteConfigProviders`. */
export const SiteRoutingContext = createContext<SiteRouting>()
