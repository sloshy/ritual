import { afterEach, describe, expect, test } from 'bun:test'
import * as api from '../../src/admin/site/api'
import { collectionEntriesOf, wantedEntriesOf } from '../../src/admin/site/move-card-data'
import { AdminApiError, type AdminFailureCause } from '../../src/admin/site/api-client'
import type { StatusResponse } from '../../src/admin/api/status'
import type {
  CollectionFullLoadResult,
  DeckFullLoadResult,
  WantedFullLoadResult,
} from '../../src/admin/api/load-results'
import { apiMessage } from '../../src/api/result'
import type { ListInfo } from '../../src/list/list-identity'
import type { ListType } from '../../src/list/list-type'
import type { MessageKey } from '../../src/i18n/messages/en'
import type { SyncMessageParams } from '../../src/sync/message'
import { apiRejection } from '../helpers/rejection'
import { EXAMPLE_SOURCE_OFFER } from '../helpers/source-offer'
import { stubFetch, type StubbedFetch, type StubRoute } from '../helpers/stub-fetch'

let stub: StubbedFetch | undefined

/** Serve every request under `/api` with `route`. */
function serve(route: StubRoute): StubbedFetch {
  stub = stubFetch({ '/api': route })
  return stub
}

/** Answer every request with `body` at `status`. */
function serveJson(body: unknown, status = 200): StubbedFetch {
  return serve(() => Response.json(body, { status }))
}

function serveNetworkFailure(): StubbedFetch {
  return serve(() => {
    throw new TypeError('Failed to fetch')
  })
}

afterEach(() => {
  stub?.restore()
  stub = undefined
})

const VALID_STATUS = {
  ok: true,
  setupRequired: false,
  totpEnabled: true,
  sellMode: false,
  about: EXAMPLE_SOURCE_OFFER,
} satisfies StatusResponse

const BURN: ListInfo = { listType: 'deck', slug: 'burn', name: 'Burn' }
const SERVER_SENTENCE = apiMessage('admin.list.nowHidden', { name: 'Burn' })

describe('status', () => {
  test('returns a well-formed status payload', async () => {
    serveJson(VALID_STATUS)
    expect(await api.status()).toEqual(VALID_STATUS)
  })

  test.each<[string, Record<string, unknown>]>([
    ...Object.keys(VALID_STATUS).map((field): [string, Record<string, unknown>] => {
      const body: Record<string, unknown> = { ...VALID_STATUS }
      delete body[field]
      return [`missing ${field}`, body]
    }),
    ['a string sellMode', { ...VALID_STATUS, sellMode: 'false' }],
    ['a malformed source offer', { ...VALID_STATUS, about: { version: 1 } }],
  ])('rejects a body with %s, keeping the real status', async (_label, body) => {
    serveJson(body)
    const failure = await apiRejection(api.status())
    expect(failure.syncMessage.messageKey).toBe('admin.app.statusFailed')
    expect(failure.status).toBe(200)
    expect(failure.body).toEqual(body)
  })
})

describe('hasSession', () => {
  test('is true when the probe answers', async () => {
    const sent = serveJson({ decks: [] })
    expect(await api.hasSession()).toBe(true)
    expect(sent.sent.map((request) => request.url)).toEqual(['/api/decks'])
  })

  test('is false for a 401', async () => {
    serveJson({ success: false, message: 'Unauthorized' }, 401)
    expect(await api.hasSession()).toBe(false)
  })

  test('is false, not a rejection, when the request never arrives', async () => {
    serveNetworkFailure()
    expect(await api.hasSession()).toBe(false)
  })
})

describe('buylistStatus', () => {
  test("maps the route's own no-feed refusal to null", async () => {
    serveJson(
      {
        success: false,
        message: 'No buylist feed yet',
        messageKey: 'domain.cache.cardKingdom.missingApiAdvice',
      },
      503,
    )
    expect(await api.buylistStatus()).toBeNull()
  })

  test.each<[string, unknown, number]>([
    ['a bare 503', {}, 503],
    ['a 503 worded otherwise', { success: false, message: 'Service Unavailable' }, 503],
    ['a 500', { success: false }, 500],
  ])('throws %s', async (_label, body, status) => {
    serveJson(body, status)
    const error = await apiRejection(api.buylistStatus())
    expect(error.status).toBe(status)
  })
})

describe('listsOfType', () => {
  test.each<[ListType, string, string]>([
    ['deck', '/api/decks', 'decks'],
    ['collection', '/api/collections', 'collections'],
    ['wanted', '/api/wanted', 'wantedLists'],
  ])('%s reads %s under %s', async (listType, url, key) => {
    const rows = [{ slug: 'burn', name: 'Burn' }]
    const sent = serveJson({ [key]: rows })
    expect(await api.listsOfType(listType)).toEqual(rows)
    expect(sent.sent.map((request) => request.url)).toEqual([url])
  })

  test('the failure names the list type, also when the caller forwards no fallback', async () => {
    serveJson({}, 500)
    for (const options of [undefined, { fallback: undefined }]) {
      const error = await apiRejection(api.listsOfType('wanted', options))
      expect(error.syncMessage.messageKey).toBe('admin.list.loadFailed')
      expect(error.syncMessage.messageParams).toEqual({ listType: 'wanted' })
    }
  })

  test("the caller's fallback replaces the default", async () => {
    serveJson({}, 500)
    const fallback = apiMessage('admin.app.loading')
    const error = await apiRejection(api.listsOfType('wanted', { fallback }))
    expect(error.syncMessage).toEqual(fallback)
  })
})

describe('config', () => {
  // A success body without the config must reject the read: the shell's
  // config as last read would otherwise be written with nothing.
  test.each<[string, Record<string, unknown>]>([
    ['no config', { success: true }],
    ['a string config', { success: true, config: 'en' }],
  ])('config throws for a body with %s', async (_label, body) => {
    serveJson(body)
    const error = await apiRejection(api.config())
    expect(error.syncMessage.messageKey).toBe('admin.settings.loadFailed')
    expect(error.status).toBe(200)
  })
})

describe('totp', () => {
  test.each<[boolean]>([[true], [false]])('totpStatus reads enabled %p', async (enabled) => {
    serveJson({ enabled })
    expect(await api.totpStatus()).toBe(enabled)
  })

  // A body that does not say whether TOTP is on is not "off": reading it as
  // off would offer setup on a server that already asks for a code.
  test.each<[string, Record<string, unknown>]>([
    ['no enabled', {}],
    ['a string enabled', { enabled: 'true' }],
  ])('totpStatus throws for a body with %s', async (_label, body) => {
    serveJson(body)
    const error = await apiRejection(api.totpStatus())
    expect(error.syncMessage.messageKey).toBe('admin.totp.statusFailed')
    expect(error.status).toBe(200)
  })

  test('totpSetup returns the secret and its URI', async () => {
    serveJson({ success: true, secret: 'S3CR3T', uri: 'otpauth://totp/x' })
    expect(await api.totpSetup()).toEqual({ secret: 'S3CR3T', uri: 'otpauth://totp/x' })
  })

  test.each<[string, Record<string, unknown>]>([
    ['no secret', { success: true, uri: 'otpauth://totp/x' }],
    ['no URI', { success: true, secret: 'S3CR3T' }],
    ['an empty secret', { success: true, secret: '', uri: 'otpauth://totp/x' }],
    ['an empty URI', { success: true, secret: 'S3CR3T', uri: '' }],
  ])('totpSetup throws for a body with %s', async (_label, body) => {
    serveJson(body)
    const error = await apiRejection(api.totpSetup())
    expect(error.syncMessage.messageKey).toBe('admin.totp.setupFailed')
    expect(error.status).toBe(200)
  })
})

describe('fallbacks built from the cause', () => {
  test.each<
    [string, () => Promise<unknown>, (cause: AdminFailureCause) => [MessageKey, SyncMessageParams]]
  >([
    [
      'saveListMetadata',
      () => api.saveListMetadata('deck', 'burn', { contentHash: 'h' }),
      ({ status }) => ['admin.metadata.saveFailed', { status }],
    ],
    [
      'saveCardArt',
      () => api.saveCardArt('deck', 'burn', 1, null),
      ({ status }) => ['admin.art.saveFailed', { status }],
    ],
    [
      'history',
      () => api.history(BURN),
      ({ reason }) => ['admin.history.loadFailed', { name: 'Burn', reason }],
    ],
    [
      'cardIndex',
      () => api.cardIndex(),
      ({ reason }) => ['admin.move.loadListsFailed', { reason }],
    ],
  ])('%s words a refusal from its status and reason', async (_label, call, expected) => {
    serveJson({}, 500)
    const error = await apiRejection(call())
    const [key, params] = expected({ status: 500, reason: 'HTTP 500' })
    expect(error.syncMessage.messageKey).toBe(key)
    expect(error.syncMessage.messageParams).toEqual(params)
  })
})

describe('endpoints that resolve the server sentence', () => {
  test.each<[string, () => Promise<unknown>, string, string, unknown]>([
    [
      'createList',
      () => api.createList('deck', { name: 'Burn', format: 'modern' }),
      'POST',
      '/api/deck/create',
      { name: 'Burn', format: 'modern' },
    ],
    [
      'renameList',
      () => api.renameList('collection', 'my binder', 'Binder'),
      'POST',
      '/api/collection/my%20binder/rename',
      { newName: 'Binder' },
    ],
    [
      'deleteList',
      () => api.deleteList('wanted', 'wish', 'Wish'),
      'DELETE',
      '/api/wanted/wish',
      { confirmName: 'Wish' },
    ],
    [
      'archidektLogin',
      () => api.archidektLogin({ username: 'u', password: 'p' }),
      'POST',
      '/api/login/archidekt',
      { username: 'u', password: 'p' },
    ],
    ['buildSite', () => api.buildSite(), 'POST', '/api/build-site', undefined],
    ['refreshCache', () => api.refreshCache(), 'POST', '/api/cache/refresh', undefined],
    [
      'saveHistory',
      () => api.saveHistory(BURN, [], 'abc'),
      'POST',
      '/api/history/deck/burn/save',
      { sets: [], contentHash: 'abc' },
    ],
    [
      'importDeck',
      () => api.importDeck({ mode: 'text', content: '1 Sol Ring', overwrite: false }),
      'POST',
      '/api/import-deck',
      { mode: 'text', content: '1 Sol Ring', overwrite: false },
    ],
  ])('%s sends its request', async (_label, call, method, url, body) => {
    const sent = serveJson({ success: true })
    await call()
    expect(sent.sent).toHaveLength(1)
    expect(sent.sent[0]).toMatchObject({ method, url })
    expect(sent.sent[0]?.body).toEqual(body)
  })

  test("returns the server's sentence", async () => {
    serveJson({ success: true, ...SERVER_SENTENCE })
    expect(await api.buildSite()).toEqual(SERVER_SENTENCE)
  })

  test('returns null when there is none', async () => {
    serveJson({ success: true })
    expect(await api.buildSite()).toBeNull()
  })
})

describe('listDetail', () => {
  const CARD_DATA = {
    cards: { 'lightning bolt': null },
    printings: { 'Lightning Bolt': [] },
    symbolMap: { '{R}': 'r.svg' },
  } satisfies api.MoveCardData

  const LOAD_BASE = {
    success: true as const,
    slug: 'x',
    totalCount: 1,
    warnings: [],
    view: 'full' as const,
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    ...CARD_DATA,
  }

  const ENTRY = {
    name: 'Lightning Bolt',
    set: 'lea',
    collectorNumber: '161',
    effectiveLabels: [],
  }

  test('maps a deck body', async () => {
    const deck = { name: 'Burn', sections: [] }
    const unnumbered = { contentHash: 'h1', cardIds: [2] }
    const body = { ...LOAD_BASE, deck, frontMatter: {}, unnumbered } satisfies DeckFullLoadResult
    const sent = serveJson(body)
    expect(await api.listDetail(BURN)).toEqual({
      list: { type: 'deck', deck },
      cardData: CARD_DATA,
      unnumbered,
    })
    expect(sent.sent.map((request) => request.url)).toEqual(['/api/deck/burn'])
  })

  test('maps a collection body with its section order', async () => {
    const body = {
      ...LOAD_BASE,
      entries: [ENTRY],
      sectionOrder: ['Binder', 'Box'],
    } satisfies CollectionFullLoadResult
    serveJson(body)
    const list: ListInfo = { listType: 'collection', slug: 'binder', name: 'Binder' }
    const detail = await api.listDetail(list)
    // Converted to the site entry type (the mapping is pinned in move-card-data.test.ts).
    expect(detail.list).toEqual({
      type: 'collection',
      entries: collectionEntriesOf([ENTRY]),
      sectionOrder: ['Binder', 'Box'],
    })
    expect(detail.cardData).toEqual(CARD_DATA)
  })

  test.each<[string, string[] | undefined, string[]]>([
    ['its section order', ['Want'], ['Want']],
    ['no section order as none', undefined, []],
  ])('maps a wanted body with %s', async (_label, sectionOrder, expected) => {
    const wanted = { ...ENTRY, effectiveLabels: [], quantity: 1 }
    const body = {
      ...LOAD_BASE,
      entries: [wanted],
      ...(sectionOrder === undefined ? {} : { sectionOrder }),
    } satisfies WantedFullLoadResult
    const sent = serveJson(body)
    const list: ListInfo = { listType: 'wanted', slug: 'wish list', name: 'Wish List' }
    const detail = await api.listDetail(list)
    expect(detail.list).toEqual({
      type: 'wanted',
      entries: wantedEntriesOf([wanted]),
      sectionOrder: expected,
    })
    expect(sent.sent.map((request) => request.url)).toEqual(['/api/wanted/wish%20list'])
  })

  test('words a refusal and an unreachable server differently', async () => {
    const list: ListInfo = { listType: 'collection', slug: 'binder', name: 'Binder' }
    serveJson({}, 500)
    const refused = await apiRejection(api.listDetail(list))
    expect(refused.syncMessage.messageKey).toBe('admin.move.loadListFailed')
    expect(refused.syncMessage.messageParams).toEqual({ name: 'Binder' })
    stub?.restore()
    serveNetworkFailure()
    const unreachable = await apiRejection(api.listDetail(list))
    expect(unreachable.syncMessage.messageKey).toBe('admin.move.loadListFailedReason')
    expect(unreachable.syncMessage.messageParams).toEqual({
      name: 'Binder',
      reason: 'Failed to fetch',
    })
  })
})

describe('listBody', () => {
  test('asks by the encoded slug and resolves a body without a content hash; a refusal rejects', async () => {
    const body = { success: true, entries: [], cards: {} }
    const served = serveJson(body)

    const loaded: unknown = await api.listBody('wanted', 'wish list')
    expect(loaded).toEqual(body)
    expect(served.sent.map((request) => request.url)).toEqual(['/api/wanted/wish%20list'])

    served.restore()
    serveJson({}, 500)
    const failure = await apiRejection(api.listBody('deck', 'gone'))
    expect(failure.status).toBe(500)
  })
})

describe('syncRunNeedsLogin', () => {
  /** A refused run as the transport throws it, carrying `body`. */
  function refusal(body: unknown): AdminApiError {
    return new AdminApiError(apiMessage('admin.deckSync.failed'), {
      status: 401,
      reason: 'HTTP 401',
      body,
      worded: true,
    })
  }

  test('a refusal that asks for a login needs one', () => {
    expect(
      api.syncRunNeedsLogin(refusal({ success: false, message: 'Log in', loginRequired: true })),
    ).toBe(true)
  })

  test('a refusal that does not ask for a login, or says nothing about it, needs none', () => {
    expect(
      api.syncRunNeedsLogin(refusal({ success: false, message: 'No', loginRequired: false })),
    ).toBe(false)
    expect(api.syncRunNeedsLogin(refusal({ success: false, message: 'Threw' }))).toBe(false)
  })

  test('a body that is not a record, or an error from outside the transport, needs none', () => {
    expect(api.syncRunNeedsLogin(refusal('not json'))).toBe(false)
    expect(api.syncRunNeedsLogin(new Error('loginRequired'))).toBe(false)
  })
})
