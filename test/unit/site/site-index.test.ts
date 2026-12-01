import { afterEach, describe, expect, test } from 'bun:test'
import type { SiteIndex } from '../../../src/list/site-data'
import { HttpStatusError } from '../../../src/list-view/fetch-json'
import {
  fetchSiteIndex,
  localeFromHashQuery,
  namedLists,
  parseSiteIndex,
} from '../../../src/site/site-index'
import { LoadError } from '../../../src/ui/load-error'
import { rejectionOf } from '../../helpers/rejection'
import { stubFetch, type StubbedFetch } from '../../helpers/stub-fetch'

/**
 * The site index's plain half: the fetch the boot gate waits on, the list refs
 * it derives, and the boot locale's hash query.
 */

let stubbed: StubbedFetch | undefined

afterEach(() => {
  stubbed?.restore()
  stubbed = undefined
})

/** Only the fields `namedLists` reads, and the ones `parseSiteIndex` requires. */
const index = {
  decks: [{ slug: 'burn', name: 'Burn' }],
  collections: [{ slug: 'binder', name: 'Binder' }],
  wantedLists: [{ slug: 'wants', name: 'Wants' }],
  availableLocales: ['en'],
} as unknown as SiteIndex

describe('fetchSiteIndex', () => {
  test('answers the parsed index', async () => {
    stubbed = stubFetch({ 'index.json': () => Response.json(index) })
    expect(await fetchSiteIndex('index.json')).toEqual(index)
  })

  test('a non-OK status throws a LoadError carrying the failure as its cause', async () => {
    stubbed = stubFetch({ 'index.json': () => new Response('down', { status: 500 }) })

    const error = await rejectionOf(fetchSiteIndex('index.json'))
    expect(error).toBeInstanceOf(LoadError)
    expect((error as LoadError).syncMessage.messageKey).toBe('site.app.indexLoadFailed')
    expect(((error as LoadError).cause as HttpStatusError).status).toBe(500)
  })

  test('a body that is not JSON throws a LoadError carrying the parse failure', async () => {
    stubbed = stubFetch({ 'index.json': () => new Response('<html>', { status: 200 }) })

    const error = await rejectionOf(fetchSiteIndex('index.json'))
    expect(error).toBeInstanceOf(LoadError)
    expect((error as LoadError).syncMessage.messageKey).toBe('site.app.indexLoadFailed')
    expect((error as LoadError).cause).toBeInstanceOf(SyntaxError)
  })

  test('a JSON body that is not an index throws a LoadError', async () => {
    stubbed = stubFetch({ 'index.json': () => Response.json({ success: false, error: 'down' }) })

    const error = await rejectionOf(fetchSiteIndex('index.json'))
    expect(error).toBeInstanceOf(LoadError)
    expect((error as LoadError).syncMessage.messageKey).toBe('site.app.indexLoadFailed')
  })
})

describe('parseSiteIndex', () => {
  test('accepts an object with decks and availableLocales arrays, with or without a string apiBaseUrl', () => {
    expect(parseSiteIndex(index)).toBe(index)
    const live = { ...index, apiBaseUrl: 'https://api.test' }
    expect(parseSiteIndex(live)).toBe(live)
  })

  test.each([
    ['null', null],
    ['an array', [index]],
    ['a string', 'index'],
    ['an object without decks', { collections: [] }],
    ['decks that are not an array', { decks: {} }],
    ['an apiBaseUrl that is not a string', { decks: [], apiBaseUrl: 42, availableLocales: [] }],
    ['an index without availableLocales', { decks: [] }],
    ['availableLocales that are not an array', { decks: [], availableLocales: 'en' }],
  ])('rejects %s', (_label, value) => {
    expect(parseSiteIndex(value)).toBeNull()
  })
})

describe('namedLists', () => {
  test('lists decks, then collections, then wanted lists, as named refs', () => {
    expect(namedLists(index)).toEqual([
      { type: 'deck', slug: 'burn', name: 'Burn' },
      { type: 'collection', slug: 'binder', name: 'Binder' },
      { type: 'wanted', slug: 'wants', name: 'Wants' },
    ])
  })

  test('reads absent wanted lists as none', () => {
    const noWanted = { decks: index.decks, collections: [] } as unknown as SiteIndex
    expect(namedLists(noWanted)).toEqual([{ type: 'deck', slug: 'burn', name: 'Burn' }])
  })
})

describe('localeFromHashQuery', () => {
  test('reads the locale parameter from the hash query', () => {
    expect(localeFromHashQuery('#/deck/burn?sort=name&locale=ja')).toBe('ja')
  })

  test('reads an empty parameter as an empty string', () => {
    expect(localeFromHashQuery('#/?locale=')).toBe('')
  })

  test('is undefined without a query or without the parameter', () => {
    expect(localeFromHashQuery('#/deck/burn')).toBeUndefined()
    expect(localeFromHashQuery('#/deck/burn?sort=name')).toBeUndefined()
  })
})
