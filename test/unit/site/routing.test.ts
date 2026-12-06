import { describe, expect, test } from 'bun:test'
import {
  hashQuery,
  hasViewAddress,
  listRouteOf,
  NO_VIEW_ADDRESS,
  routeCarriesListView,
  routeIdentity,
  routeOf,
  splitHash,
  viewRewrite,
  type Route,
  type ViewAddress,
} from '../../../src/site/routing'
import { TRADE_PARAMS } from '../../../src/site/trade-url-encode'

/**
 * `routeIdentity` decides two things at once: whether the page fades and scrolls
 * to the top, and whether the open dialogs (card modal, quick switch, combine)
 * are torn down. Both directions matter — an identity that is too coarse leaves
 * a modal open across a real navigation, and one that is too fine closes it when
 * a toolbar control merely mirrors itself into the hash.
 */
const SAME: [string, Route, Route][] = [
  [
    'a deck and the same deck with its primer open',
    { page: 'deck', slug: 'alpha' },
    { page: 'deck', slug: 'alpha', primerOpen: true, sectionId: 'Main' },
  ],
  [
    'the same combined view parsed twice',
    { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'alpha' }] },
    { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'alpha' }] },
  ],
  [
    'the trade page with and without a shared trade',
    { page: 'trade', query: '' },
    { page: 'trade', query: `${TRADE_PARAMS.leftCollection}=1` },
  ],
]

const DIFFERENT: [string, Route, Route][] = [
  ['two decks', { page: 'deck', slug: 'alpha' }, { page: 'deck', slug: 'beta' }],
  [
    'a deck and a collection of the same slug',
    { page: 'deck', slug: 'alpha' },
    { page: 'collection', slug: 'alpha' },
  ],
  ['two index tabs', { page: 'index', tab: 'decks' }, { page: 'index', tab: 'collections' }],
  [
    'combined views over different lists',
    { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'alpha' }] },
    { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'beta' }] },
  ],
  [
    'a combined view of everything versus one of a single list',
    { page: 'combined', all: true, refs: [] },
    { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'alpha' }] },
  ],
  [
    'all decks versus all collections',
    { page: 'combined', all: true, allType: 'deck', refs: [] },
    { page: 'combined', all: true, allType: 'collection', refs: [] },
  ],
  ['trade and find', { page: 'trade', query: '' }, { page: 'find' }],
]

describe('routeIdentity', () => {
  test.each(SAME)('%s are one view', (_label, a, b) => {
    expect(routeIdentity(a)).toBe(routeIdentity(b))
  })

  test.each(DIFFERENT)('%s are different views', (_label, a, b) => {
    expect(routeIdentity(a)).not.toBe(routeIdentity(b))
  })
})

const ROUTES: [string, Route][] = [
  ['', { page: 'index', tab: 'decks' }],
  ['#/', { page: 'index', tab: 'decks' }],
  ['#/collections', { page: 'index', tab: 'collections' }],
  ['#/wanted', { page: 'index', tab: 'wanted' }],
  ['#/deck/alpha?view=list', { page: 'deck', slug: 'alpha', primerOpen: false }],
  ['#/deck/alpha/primer', { page: 'deck', slug: 'alpha', primerOpen: true }],
  [
    '#/deck/alpha/primer/combo?sort=name',
    { page: 'deck', slug: 'alpha', primerOpen: true, sectionId: 'combo' },
  ],
  ['#/collection/binder?group=set', { page: 'collection', slug: 'binder' }],
  ['#/wanted/upgrades', { page: 'wanted', slug: 'upgrades' }],
  [
    '#/combined?lists=deck:alpha,collection:binder',
    {
      page: 'combined',
      all: false,
      allType: undefined,
      refs: [
        { type: 'deck', slug: 'alpha' },
        { type: 'collection', slug: 'binder' },
      ],
    },
  ],
  ['#/trade', { page: 'trade', query: '' }],
  [
    `#/trade?${TRADE_PARAMS.leftCollection}=1,2`,
    { page: 'trade', query: `${TRADE_PARAMS.leftCollection}=1,2` },
  ],
  ['#/find', { page: 'find' }],
  ['#/search-results', { page: 'search-results' }],
  ['#/nowhere', { page: 'index', tab: 'decks' }],
  // An incomplete hash names the decks index: a hash router has no error page.
  ['#/deck/', { page: 'index', tab: 'decks' }],
  ['#/collection/?view=list', { page: 'index', tab: 'decks' }],
  ['#deck/alpha', { page: 'deck', slug: 'alpha', primerOpen: false }],
  ['#/deck/alpha/primer/', { page: 'deck', slug: 'alpha', primerOpen: true }],
]

describe('routeOf', () => {
  test.each(ROUTES)('%p names its route', (hash, route) => {
    expect(routeOf(hash)).toEqual(route)
  })
})

describe('splitHash', () => {
  test('cuts at the first ?', () => {
    expect(splitHash('#/deck/alpha?view=list&q=a?b')).toEqual({
      path: '#/deck/alpha',
      query: 'view=list&q=a?b',
    })
  })

  test('a hash without a query is all path', () => {
    expect(splitHash('#/deck/alpha')).toEqual({ path: '#/deck/alpha', query: '' })
    expect(splitHash('')).toEqual({ path: '', query: '' })
  })
})

describe('hashQuery', () => {
  test('is the part after the first ?', () => {
    expect(hashQuery('#/deck/alpha?view=list&sort=name')).toBe('view=list&sort=name')
  })

  test('is empty for a hash without a query', () => {
    expect(hashQuery('#/deck/alpha')).toBe('')
    expect(hashQuery('')).toBe('')
  })
})

describe('routeCarriesListView', () => {
  test.each<[string, Route]>([
    ['a deck', { page: 'deck', slug: 'alpha' }],
    ['a collection', { page: 'collection', slug: 'binder' }],
    ['a wanted list', { page: 'wanted', slug: 'upgrades' }],
    ['a combined view', { page: 'combined', all: true, refs: [] }],
  ])('%s carries list-view state', (_label, route) => {
    expect(routeCarriesListView(route)).toBe(true)
  })

  test.each<[string, Route]>([
    ['the index', { page: 'index', tab: 'decks' }],
    ['the trade page', { page: 'trade', query: 'sell=1' }],
    ['the find page', { page: 'find' }],
    ['search results', { page: 'search-results' }],
  ])('%s does not', (_label, route) => {
    expect(routeCarriesListView(route)).toBe(false)
  })
})

describe('listRouteOf', () => {
  test.each<[string, Route]>([
    ['a deck', { page: 'deck', slug: 'alpha', primerOpen: true }],
    ['a collection', { page: 'collection', slug: 'binder' }],
    ['a wanted list', { page: 'wanted', slug: 'upgrades' }],
  ])('%s is a list route', (_label, route) => {
    expect<Route | null>(listRouteOf(route)).toBe(route)
  })

  test.each<[string, Route]>([
    ['the index', { page: 'index', tab: 'decks' }],
    ['a combined view', { page: 'combined', all: false, refs: [{ type: 'deck', slug: 'a' }] }],
    ['the trade page', { page: 'trade', query: '' }],
    ['the find page', { page: 'find' }],
    ['search results', { page: 'search-results' }],
  ])('%s is not', (_label, route) => {
    expect(listRouteOf(route)).toBeNull()
  })
})

describe('viewRewrite', () => {
  const DECK = routeIdentity({ page: 'deck', slug: 'alpha' })

  test.each<[string, string, (hash: string) => string, string | null]>([
    [
      'writes a new query for the view',
      '#/deck/alpha',
      () => '#/deck/alpha?view=list',
      '#/deck/alpha?view=list',
    ],
    [
      'writes within the view (the primer opens)',
      '#/deck/alpha?view=list',
      () => '#/deck/alpha/primer?view=list',
      '#/deck/alpha/primer?view=list',
    ],
    [
      'answers the hash itself when nothing changes',
      '#/deck/alpha',
      (hash) => hash,
      '#/deck/alpha',
    ],
    [
      'refuses when the address bar names another view',
      '#/deck/beta',
      () => '#/deck/alpha?view=list',
      null,
    ],
    [
      'refuses when the rewrite would name another view',
      '#/deck/alpha',
      () => '#/collection/alpha',
      null,
    ],
  ])('%s', (_label, hash, next, expected) => {
    // The router is settled on the hash in the address bar.
    expect(viewRewrite(DECK, hash, hash, next)).toBe(expected)
  })

  test('refuses while a navigation is on its way: the address bar is not where the router settled', () => {
    expect(
      viewRewrite(DECK, '#/deck/alpha', '#/deck/alpha?group=cmc', () => '#/deck/alpha?view=list'),
    ).toBeNull()
  })

  test('does not ask for the rewrite when the address bar names another view', () => {
    let asked = false
    viewRewrite(DECK, '#/deck/beta', '#/deck/beta', (hash) => {
      asked = true
      return hash
    })
    expect(asked).toBe(false)
  })
})

describe('hasViewAddress', () => {
  test('is false for the inert address outside the public site', () => {
    expect(hasViewAddress(NO_VIEW_ADDRESS)).toBe(false)
  })

  test("is true for a view's own address", () => {
    // Behaves exactly like NO_VIEW_ADDRESS: the check is by identity, not by behaviour.
    const address: ViewAddress = {
      serial: () => 0,
      query: () => '',
      replace: () => false,
      repath: () => false,
    }
    expect(hasViewAddress(address)).toBe(true)
  })
})
