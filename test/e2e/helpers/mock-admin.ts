import type { Page, Route } from '@playwright/test'
import type { SyncEvent, UnreadableSource } from '../../../src/sync/common'
import type { ImportCsvRequest, ImportCsvResponse } from '../../../src/admin/api/import-csv'
import type { CsvRowFailure } from '../../../src/importers/csv'
import type { MoveCommitResponse, RemoveCommitResponse } from '../../../src/admin/api/move'
import {
  syncList,
  syncMessage,
  syncRef,
  syncSize,
  type SyncMessage,
} from '../../../src/sync/message'
import type { CacheRefreshEvent } from '../../../src/scryfall/progress'
import { AUDIT_REASONS } from '../../../src/admin/audit-reasons'
import type { ArchidektLoginStatus } from '../../../src/auth/interfaces'
import type { DeckSyncRunResponse } from '../../../src/admin/api/deck-sync'
import type {
  CollectionSyncList,
  CollectionSyncRequest,
  CollectionSyncRunResponse,
  CollectionSyncStatusResponse,
} from '../../../src/admin/api/collection-sync'
import type {
  DeckSyncCardChange,
  SyncableDeck,
  UnreadableDeck,
} from '../../../src/deck-sync/engine'
import type {
  CollectionSyncCardChange,
  CollectionSyncCardRemoved,
  CollectionSyncCsv,
  CollectionSyncListResult,
  UnreadableList,
} from '../../../src/collection-sync/engine'
import { CSV_UPLOAD_THRESHOLD } from '../../../src/collection-sync/csv'
import type { AmbiguousRemoval } from '../../../src/collection-sync/describe'
import type { CardIndexResponse } from '../../../src/admin/api/card-index'
import type { DecksListResponse, StatusResponse } from '../../../src/admin/api/status'
import type { SellRefreshResponse } from '../../../src/admin/api/sell'
import type { HistoryLoadResponse, HistorySaveResponse } from '../../../src/admin/api/history'
import { apiMessage } from '../../../src/api/result'
import type { ApiConflictResponse, ApiErrorResponse } from '../../../src/api/http'
import { missingFeedApiAdvice } from '../../../src/cardkingdom/ensure'
import { renderSyncSummaryEnglish, type SyncSummary } from '../../../src/admin/api/sync-summary'
import {
  type BundleImportResponse,
  type BundleImportResult,
  type ListImportResult,
  bundleImportMessage,
} from '../../../src/admin/api/import-changes'
import type { BuildSiteResponse } from '../../../src/admin/api/build-site'
import type {
  CollectionFullLoadResult,
  CollectionLoadEntry,
  DeckFullLoadResult,
  DeckLoadSection,
  WantedFullLoadResult,
} from '../../../src/admin/api/load-results'
import type { ListInfo } from '../../../src/list/list-identity'
import type { CollectionCardEntry } from '../../../src/list/site-data'
import { effectiveLabels } from '../../../src/card/card-labels'
import type { RitualConfig } from '../../../src/config/ritual-config'
import { defaultSiteSelection } from '../../../src/config/list-selection'
import type { SiteConfig } from '../../../src/config/ritual-config'
import type { ConfigResponse } from '../../../src/admin/api/config'
import type { GitWarningFields } from '../../../src/admin/api/save-helpers'
import type { DeckCreateRequest } from '../../../src/admin/api/deck-create'
import type { CollectionsListResponse } from '../../../src/admin/api/collection-list'
import type { WantedListsListResponse } from '../../../src/admin/api/wanted-list'
import type {
  ListCreateResponse,
  ListDeleteResponse,
  ListRenameResponse,
} from '../../../src/admin/api/list-lifecycle'
import type { ConfigPatch, ListIndexItem } from '../../../src/admin/site/api'
import { LIST_TYPES, type ListType } from '../../../src/list/list-type'
import { DEFAULT_SEARCH_DEBOUNCE_MS } from '../../../src/config/search-debounce'
import { fulfillJson, fulfillJsonRoute } from './fulfill'
import type { ScryfallCard } from '../../../src/scryfall/types'
import type { CardPriceFailure, CardPriceSuccess } from '../../../src/api/card-price'
import type { CardPrintingsSuccess } from '../../../src/api/card-printings'
import { scryfallCardLanguage, sortLanguages } from '../../../src/card/card-language'
import type { AssignedId, ListSaveResponse } from '../../../src/admin/api/list-save'
import { MOCK_COLLECTION_DETAIL, makeMockScryfallCard } from './mock-cards'
import { localeTag } from '../../../src/i18n/locale-tag-message'
import { EXAMPLE_SOURCE_OFFER } from '../../helpers/source-offer'

/** A deck as the admin's deck index lists it. */
export type MockDeck = {
  slug: string
  name: string
}

type MockCollection = {
  slug: string
  name: string
}

type AuditEntry = {
  timestamp: string
  success: boolean
  username: string
  ip: string
  reason: string
  userAgent: string
}

export const MOCK_DECKS: MockDeck[] = [
  { slug: 'test-deck', name: 'Test Deck' },
  { slug: 'another-deck', name: 'Another Deck' },
]

export const MOCK_COLLECTIONS: MockCollection[] = [
  { slug: 'test-collection', name: 'Test Collection' },
]

export const MOCK_AUDIT_ENTRIES: AuditEntry[] = [
  {
    timestamp: '2026-03-08T12:00:00.000Z',
    success: true,
    username: 'testadmin',
    ip: '127.0.0.1',
    reason: AUDIT_REASONS.loginSucceeded,
    userAgent: 'Mozilla/5.0 Playwright',
  },
  {
    timestamp: '2026-03-08T11:55:00.000Z',
    success: false,
    username: 'attacker',
    ip: '192.168.1.100',
    reason: 'Invalid password',
    userAgent: 'curl/7.88.1',
  },
]

export const MOCK_CONFIG = {
  decksDir: './decks',
  collectionsDir: './collections',
  wantedDir: './wanted',
  artDir: './art',
  defaultPriceSource: 'cardmarket',
  defaultLanguage: 'en',
  uiLocale: localeTag('en'),
  cacheLockTimeoutSeconds: 300,
  cacheSource: 'scryfall',
  searchDebounceMs: DEFAULT_SEARCH_DEBOUNCE_MS,
  updateCheck: true,
  admin: {
    gitEnabled: false,
    gitAutoCommit: false,
    gitAutoPush: false,
    trustProxy: false,
    trustedProxies: [],
    secureCookies: false,
    rateLimitEnabled: true,
    rateLimitMaxAttempts: 5,
    rateLimitWindowMinutes: 15,
    failedAuthDelayMs: 1000,
    ipAllowList: [],
    ipDenyList: [],
    userAgentAllowList: [],
    userAgentDenyList: [],
  },
  collectionSync: { pullTarget: 'Inbox' },
  priceSources: ['tcgplayer', 'cardmarket'],
  defaultCategories: ['Ramp', 'Draw', 'Removal'],
} satisfies RitualConfig

/**
 * Mock the decks list API endpoint
 */
export async function mockDecksApi(page: Page): Promise<void> {
  await mockDeckIndex(page, MOCK_DECKS)
}

/**
 * Serve `decks` as the admin's deck list (the editor's list picker). Register
 * it after any {@link mockDeckEditorLoad}, which serves its one deck as the
 * list: the handler registered last answers.
 */
export async function mockDeckIndex(page: Page, decks: readonly MockDeck[]): Promise<void> {
  await fulfillJson(page, '**/api/decks', { decks }, { method: 'GET' })
}

/** A deck line as {@link mockDeckEditorLoad} takes it: `effectiveLabels` defaults to the deck's. */
export type MockDeckLine = Omit<DeckLoadSection['cards'][number], 'effectiveLabels'> &
  Partial<Pick<DeckLoadSection['cards'][number], 'effectiveLabels'>>

/** One deck the deck editor loads, as {@link mockDeckEditorLoad} serves it. */
export type MockEditorDeck = {
  slug: string
  name: string
  /** The `Main` section's lines. */
  cards: MockDeckLine[]
  /** Each card name's printings; the first is the card's Scryfall object. */
  printings: Record<string, ScryfallCard[]>
  /** The deck's primer text, when it has one. */
  primer?: string
  /** Further load-response fields (`contentHash`, `labels`, lowest-price maps). */
  extra?: Partial<DeckFullLoadResult>
}

/**
 * Serve `deck` as the only deck in the admin's deck list, and its full load
 * response. Registered before the editor opens, so the list picker offers it.
 */
export async function mockDeckEditorLoad(page: Page, deck: MockEditorDeck): Promise<void> {
  const { slug, name } = deck
  const defaults = deck.extra?.labels ?? []
  await mockDeckIndex(page, [{ slug, name }])
  const body: DeckFullLoadResult = {
    success: true,
    view: 'full',
    slug,
    totalCount: deck.cards.length,
    warnings: [],
    deck: {
      name,
      ...(deck.primer === undefined ? {} : { primer: deck.primer }),
      sections: [
        {
          name: 'Main',
          cards: deck.cards.map((card) => ({
            ...card,
            effectiveLabels: card.effectiveLabels ?? [...defaults],
          })),
        },
      ],
    },
    cards: Object.fromEntries(
      Object.entries(deck.printings).map(([cardName, printings]) => [
        cardName,
        printings[0] ?? null,
      ]),
    ),
    printings: deck.printings,
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    symbolMap: {},
    frontMatter: {},
    // A whole list's load always carries its hash; a deck that names its own keeps it.
    contentHash: `${slug}-hash`,
    ...deck.extra,
  }
  await fulfillJson(page, `**/api/deck/${slug}`, body)
}

/**
 * The printings {@link mockCardLookups} answers with: one list for every name,
 * or a list per name (the request's `name` parameter).
 */
export type MockCardPrintings =
  readonly ScryfallCard[] | ((name: string) => readonly ScryfallCard[])

/** Options of {@link mockCardLookups}. */
export type MockCardLookupsOptions = {
  /**
   * The printing the price lookup names cheapest in every currency, when it is
   * not the first: prices that moved since the list's load. One of the
   * printings answered.
   */
  cheapest?: ScryfallCard
}

/**
 * Answer both card lookups the admin makes from the same `printings`:
 * `GET /api/card-printings`, the printing picker's list, and
 * `GET /api/card-price`, the lookup an editor makes for a card it just added
 * (the first printing is the card's representative, and its cheapest in every
 * currency unless `options.cheapest` names another; a name with no printings
 * is refused as the server refuses it).
 *
 * The server answers both routes from one cache entry, and the deck editor
 * replaces the name's printing list with the price lookup's answer. Mocking
 * only the picker leaves that lookup to the suite's server, whose cache has
 * never heard of a made-up printing: its answer takes that printing away from
 * a line that was just pinned to it, and the line shows (and is quoted as) the
 * name's representative instead. A name the synthetic cache lacks sends the
 * server to Scryfall. A test that needs one route to answer differently (a
 * hold, a failure, a counter) registers its own handler for it after this one.
 *
 * The server answers a list's load and these lookups from one cache, so a mock
 * world agrees on which printing is cheapest: put first the printing the
 * list's load names cheapest for the card, unless the test is about prices
 * that moved since the load (`options.cheapest`).
 */
export async function mockCardLookups(
  page: Page,
  printings: MockCardPrintings,
  options: MockCardLookupsOptions = {},
): Promise<void> {
  const { cheapest } = options
  /** Refuse a `cheapest` that is not one of the printings answered: no server could name it. */
  const checkCheapest = (found: readonly ScryfallCard[]): void => {
    if (cheapest === undefined || found.length === 0) return
    if (found.some((printing) => printing.id === cheapest.id)) return
    throw new Error(
      `mockCardLookups: cheapest ${cheapest.id} is not among the printings answered (${found.map((printing) => printing.id).join(', ')})`,
    )
  }
  if (typeof printings !== 'function') checkCheapest(printings)
  const printingsFor = (route: Route): readonly ScryfallCard[] => {
    if (typeof printings !== 'function') return printings
    const found = printings(new URL(route.request().url()).searchParams.get('name') ?? '')
    checkCheapest(found)
    return found
  }
  await fulfillJson(
    page,
    '**/api/card-printings*',
    (route): CardPrintingsSuccess => {
      const found = printingsFor(route)
      return {
        success: true,
        printings: [...found],
        languages: sortLanguages(new Set(found.map(scryfallCardLanguage))),
        // As the route answers: no printings is not a complete list.
        complete: found.length > 0,
      }
    },
    { method: 'GET' },
  )
  await page.route('**/api/card-price*', async (route: Route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback()
      return
    }
    const found = printingsFor(route)
    const [first] = found
    if (first === undefined) {
      const name = new URL(route.request().url()).searchParams.get('name') ?? ''
      const refusal: CardPriceFailure = {
        success: false,
        printings: [],
        representative: null,
        lowestPriceCard: null,
        lowestPriceCardEur: null,
        lowestPriceCardTix: null,
        ...apiMessage('admin.api.card.noPrintings', { name }),
      }
      await fulfillJsonRoute(route, refusal, 404)
      return
    }
    const lowest = cheapest ?? first
    const body: CardPriceSuccess = {
      success: true,
      printings: [...found],
      representative: first,
      lowestPriceCard: lowest,
      lowestPriceCardEur: lowest,
      lowestPriceCardTix: lowest,
    }
    await fulfillJsonRoute(route, body)
  })
}

/** A posted change as {@link assignedIdsOf} reads it. */
type PostedLine = { action?: string; cardId?: number }

/** What the save route assigns the lines `changes` start: `next` and up, in order. */
export function assignedIdsOf(changes: readonly unknown[], next: number): AssignedId[] {
  const placeholders = (changes as readonly PostedLine[]).flatMap(({ action, cardId }) =>
    (action === 'add' || action === 'move-to') && cardId !== undefined && cardId < 0
      ? [cardId]
      : [],
  )
  return [...new Set(placeholders)].map((placeholder, index) => ({
    placeholder,
    cardId: next + index,
  }))
}

/** The first `&N` a mocked save gives a new line: above any a mocked list holds. */
export const FIRST_ASSIGNED_ID = 101

/**
 * Answer every save of deck `slug` with success, keeping the events of the
 * latest one: read them through the returned getter (`null` before any save).
 */
export async function captureDeckSaves<TChange>(
  page: Page,
  slug: string,
): Promise<() => TChange[] | null> {
  let saved: TChange[] | null = null
  await fulfillJson(page, `**/api/deck/${slug}/save`, (route): ListSaveResponse => {
    const changes = (JSON.parse(route.request().postData() ?? '{}') as { changes: TChange[] })
      .changes
    saved = changes
    return {
      success: true,
      ...apiMessage('admin.api.save.saved', { count: changes.length, name: slug }),
      contentHash: 'hash-2',
      effects: [],
      assignedIds: assignedIdsOf(changes, FIRST_ASSIGNED_ID),
    }
  })
  return () => saved
}

/** One save request as the editor posted it. */
export type CapturedSave<TChange> = {
  changes: TChange[]
  contentHash: string
  continueSession?: boolean
}

/**
 * Answer every save of the list at `/api/{listType}/{slug}/save` with success,
 * the n-th answer carrying `hash-{n + 1}`, and keep every request body in
 * order: read them through the returned getter.
 */
export async function captureListSaves<TChange>(
  page: Page,
  listType: 'deck' | 'collection' | 'wanted',
  slug: string,
): Promise<() => readonly CapturedSave<TChange>[]> {
  const saves: CapturedSave<TChange>[] = []
  await fulfillJson(page, `**/api/${listType}/${slug}/save`, (route): ListSaveResponse => {
    const body = JSON.parse(route.request().postData() ?? '{}') as CapturedSave<TChange>
    saves.push(body)
    return {
      success: true,
      ...apiMessage('admin.api.save.saved', { count: body.changes.length, name: slug }),
      contentHash: `hash-${saves.length + 1}`,
      effects: [],
      assignedIds: assignedIdsOf(body.changes, FIRST_ASSIGNED_ID),
    }
  })
  return () => saves
}

/**
 * Mock the collections list API endpoint
 */
export async function mockCollectionsApi(page: Page): Promise<void> {
  await fulfillJson(
    page,
    '**/api/collections',
    { collections: MOCK_COLLECTIONS },
    { method: 'GET' },
  )
}

/**
 * Mock the audit log API endpoint
 */
export async function mockAuditLogApi(page: Page): Promise<void> {
  await fulfillJson(page, '**/api/audit-log*', { success: true, entries: MOCK_AUDIT_ENTRIES })
}

/**
 * Mock the config API endpoints. `overrides` are merged over {@link MOCK_CONFIG}
 * per test (e.g. `{ defaultLanguage: 'ja' }` to exercise the admin's
 * config→editor-settings default-language wiring). Install it BEFORE the first
 * navigation when the value under test is read at app boot: the app root reads
 * `/api/config` on sign-in (a saved session counts) and again on each
 * navigation.
 */
export async function mockConfigApi(
  page: Page,
  overrides: Partial<RitualConfig> = {},
): Promise<void> {
  const config: RitualConfig = { ...MOCK_CONFIG, ...overrides }
  await fulfillJson(page, '**/api/config', { success: true, config }, { method: 'GET' })
  await fulfillJson(page, '**/api/config', { success: true, config }, { method: 'PUT' })
}

/** Controls for the config {@link serveConfigApi} serves. */
export type ServedConfig = {
  /** Merge `overrides` into the stored config, as an edit made outside the admin would. */
  set: (overrides: Partial<RitualConfig>) => void
  /** How many `GET /api/config` reads have arrived so far. */
  reads: () => number
}

/** The top-level keys a PUT clears when it sends them empty, as the real route does. */
const CLEARED_WHEN_EMPTY = ['defaultPriceSource', 'cacheFeedUrl', 'cacheDir'] as const

/**
 * Serve `/api/config` from one stored config the test controls, starting from
 * {@link MOCK_CONFIG} with `overrides`: a read answers it, and a save merges
 * its body over it as `src/admin/api/config.ts` does (`admin` merged deep, an
 * empty `defaultPriceSource` / `cacheFeedUrl` / `cacheDir` removed), so the
 * save's re-read answers what was saved. Install it before the first navigation.
 */
export async function serveConfigApi(
  page: Page,
  overrides: Partial<RitualConfig> = {},
): Promise<ServedConfig> {
  let config: RitualConfig = { ...MOCK_CONFIG, ...overrides }
  let reads = 0
  await page.route('**/api/config', async (route) => {
    const method = route.request().method()
    if (method === 'GET') reads += 1
    else if (method === 'PUT') {
      const body = route.request().postDataJSON() as Partial<RitualConfig>
      const merged: RitualConfig = {
        ...config,
        ...body,
        admin: body.admin ? { ...config.admin, ...body.admin } : config.admin,
      }
      for (const key of CLEARED_WHEN_EMPTY) {
        if (body[key] === '') delete merged[key]
      }
      config = merged
    } else {
      await route.fallback()
      return
    }
    await fulfillJsonRoute(route, { success: true, config })
  })
  return {
    set: (next) => {
      config = { ...config, ...next }
    },
    reads: () => reads,
  }
}

/**
 * The synthetic backend {@link mockListManagerApi} serves and mutates: the
 * three list indexes (keyed as their GET bodies key them) and the config's
 * `site` object, which a PUT replaces wholesale as the real route does.
 */
export type ListManagerState = {
  decks: ListIndexItem[]
  collections: ListIndexItem[]
  wantedLists: ListIndexItem[]
  site: SiteConfig
}

/**
 * A fresh {@link ListManagerState}: one list of each type (two decks), every
 * list public, and a `site` that also holds a deployment setting (`distDir`),
 * so a test can see that a visibility PUT sends the whole object.
 */
export function freshListManagerState(): ListManagerState {
  return {
    decks: [
      { slug: 'Existing Deck', name: 'Existing Deck' },
      { slug: 'Second Deck', name: 'Second Deck' },
    ],
    collections: [{ slug: 'Existing Collection', name: 'Existing Collection' }],
    wantedLists: [{ slug: 'Existing Wanted', name: 'Existing Wanted' }],
    site: { ...defaultSiteSelection(), distDir: './public' },
  }
}

/** The keys of {@link ListManagerState} that hold a list index. */
type ManagedListKey = Exclude<keyof ListManagerState, 'site'>

/** Each list type's index key in {@link ListManagerState}. */
const MANAGED_LIST_KEY = {
  deck: 'decks',
  collection: 'collections',
  wanted: 'wantedLists',
} as const satisfies Record<ListType, ManagedListKey>

/** `POST /api/{type}/{slug}/rename` body, as the page sends it. */
type RenameListBody = { newName?: string }

/** `DELETE /api/{type}/{slug}` body, as the page sends it. */
type DeleteListBody = { confirmName?: string }

/** The `<slug>` segment of `/api/<type>/<slug>[/rename]`. */
function managedSlug(route: Route): string {
  return decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3] ?? '')
}

/** A request's JSON body, typed as what the page sends. */
function requestBody<T>(route: Route): Partial<T> {
  return JSON.parse(route.request().postData() ?? '{}') as Partial<T>
}

/**
 * Mock the backend of Manage Lists over `state`: the three list indexes, create,
 * rename and delete for each type, and `GET`/`PUT /api/config`. The PUT replaces
 * `state.site` with the body's `site`, as the real route replaces a top-level
 * key, so a visibility toggle round-trips. Install it before the first
 * navigation; hold or fail one of its routes after it with `holdRoute` /
 * `failFirst`.
 */
export async function mockListManagerApi(page: Page, state: ListManagerState): Promise<void> {
  const config = (): ConfigResponse => ({
    success: true,
    config: { ...MOCK_CONFIG, site: state.site },
  })
  await fulfillJson(page, '**/api/config', config, { method: 'GET' })
  await fulfillJson(
    page,
    '**/api/config',
    (route) => {
      const patch = requestBody<ConfigPatch>(route)
      if (patch.site) state.site = patch.site
      return config()
    },
    { method: 'PUT' },
  )

  const GET = { method: 'GET' } as const
  await fulfillJson(
    page,
    '**/api/decks',
    () => ({ decks: state.decks }) satisfies DecksListResponse,
    GET,
  )
  await fulfillJson(
    page,
    '**/api/collections',
    () => ({ collections: state.collections }) satisfies CollectionsListResponse,
    GET,
  )
  await fulfillJson(
    page,
    '**/api/wanted',
    () => ({ wantedLists: state.wantedLists }) satisfies WantedListsListResponse,
    GET,
  )

  for (const listType of LIST_TYPES) {
    const key = MANAGED_LIST_KEY[listType]

    await page.route(`**/api/${listType}/create`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const name = (requestBody<DeckCreateRequest>(route).name ?? '').trim()
      if (!name) {
        await fulfillJsonRoute(
          route,
          { success: false, ...apiMessage('admin.api.list.nameRequired', { listType }) },
          400,
        )
        return
      }
      state[key].push({ slug: name, name })
      await fulfillJsonRoute(route, {
        success: true,
        ...apiMessage('admin.api.list.created', { listType, name }),
        slug: name,
      } satisfies ListCreateResponse)
    })

    await page.route(`**/api/${listType}/*/rename`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      const slug = managedSlug(route)
      const trimmed = (requestBody<RenameListBody>(route).newName ?? '').trim()
      const index = state[key].findIndex((list) => list.slug === slug)
      if (index === -1) {
        await fulfillJsonRoute(route, { success: false, message: 'not found' }, 404)
        return
      }
      state[key][index] = { slug: trimmed, name: trimmed }
      await fulfillJsonRoute(route, {
        success: true,
        ...apiMessage('admin.api.list.renamed', { listType, name: trimmed }),
        listType,
        slug: trimmed,
        name: trimmed,
        oldSlug: slug,
        newFilePath: `/workspace/${trimmed}.md`,
        oldFilePath: `/workspace/${slug}.md`,
      } satisfies ListRenameResponse)
    })

    // Only DELETE: the editors' GETs of the same URL fall through to their own mocks.
    await page.route(`**/api/${listType}/*`, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      const slug = managedSlug(route)
      const index = state[key].findIndex((list) => list.slug === slug)
      const name = state[key][index]?.name ?? slug
      // The real route refuses a confirmation that is not the list's name.
      if (requestBody<DeleteListBody>(route).confirmName !== name) {
        await fulfillJsonRoute(
          route,
          { success: false, ...syncMessage('domain.list.lifecycle.confirmMismatch', { name }) },
          400,
        )
        return
      }
      if (index !== -1) state[key].splice(index, 1)
      // Shaped like the real handler's response, whose message names the trash
      // folder the files moved to.
      const trash = `.trash/2026-10-05T14-03-22Z-${listType}-${slug}`
      await fulfillJsonRoute(route, {
        success: true,
        ...apiMessage('admin.api.list.deleted', { listType, name, trash }),
        listType,
        slug,
        name,
        deletedFiles: [],
        trashDir: `/workspace/${trash}`,
      } satisfies ListDeleteResponse)
    })
  }
}

/**
 * Mock the build-site stream, plus the POST fallback endpoint the page retries
 * over when the stream never connects. Events are driven from the test via
 * {@link emitStreamEvent}.
 */
export type BuildSiteMocks = {
  /** How many times the plain `POST /api/build-site` fallback was issued. */
  postedBuilds: () => number
}

export async function mockBuildSiteApi(page: Page): Promise<BuildSiteMocks> {
  await installMockEventSource(page)
  let posted = 0
  // Typed against the real response so a widened body (this one grew `outDir`
  // and `durationMs`) cannot leave the mock behind, telling the UI a shape the
  // server no longer sends.
  const body: BuildSiteResponse = {
    success: true,
    // The whole message triple, as the handler sends it: the alert renders the
    // key when it has one, so a mock carrying only English would silently test
    // the fallback path instead of the real one.
    ...apiMessage('admin.api.buildSite.built'),
    outDir: '/tmp/ritual-e2e/dist',
    durationMs: 1234,
  }
  await fulfillJson(
    page,
    '**/api/build-site',
    () => {
      posted++
      return body
    },
    { method: 'POST' },
  )
  return { postedBuilds: () => posted }
}

/**
 * Mock the import-deck API endpoint. Pass `onRequest` to capture the parsed
 * request body for assertions on what the page sent.
 */
export async function mockImportDeckApi(
  page: Page,
  onRequest?: (body: unknown) => void,
): Promise<void> {
  await fulfillJson(page, '**/api/import-deck', (route: Route) => {
    const body = route.request().postDataJSON() as { name?: string } | null
    onRequest?.(body)
    // Keyed and nested like the route's own summary, naming what the page sent,
    // so the page's keyed path (not only its English fallback) is observable.
    const deckName = body?.name ?? 'Imported Deck'
    return {
      success: true,
      ...syncMessage('admin.api.importDeck.imported', {
        name: deckName,
        notes: syncList([], 'concat'),
      }),
      deckName,
    }
  })
}

/**
 * Mock the import-csv API endpoint. Pass `onRequest` to capture the parsed
 * request body, `failures` to simulate rows that failed to import and `warnings`
 * for the route's non-fatal notices — both built with the importer's own
 * message builders, so the page's keyed path is the one exercised.
 */
export async function mockImportCsvApi(
  page: Page,
  onRequest?: (body: unknown) => void,
  failures?: CsvRowFailure[],
  warnings?: SyncMessage[],
): Promise<void> {
  await fulfillJson(page, '**/api/import-csv', (route: Route) => {
    const body = route.request().postDataJSON() as ImportCsvRequest
    onRequest?.(body)
    // `failures`/`failedCount` are always present on the real response: a
    // partially-failed import is a success whose per-row report is the point.
    // `warnings` likewise — the non-fatal channel (a refused category value, a
    // categories sidecar that could not be written) is always an array.
    const rows = failures ?? []
    const response: ImportCsvResponse = {
      success: true,
      // Keyed and nested like the route's own summary, naming what the page
      // sent, so the page's keyed path is observable.
      ...syncMessage(
        body.mode === 'append' ? 'admin.api.importCsv.appended' : 'admin.api.importCsv.imported',
        {
          listType: body.listType,
          cards: syncRef('domain.count.cards', { count: 3 }),
          name: body.name,
        },
      ),
      cardCount: 3,
      failures: rows,
      failedCount: rows.length,
      warnings: warnings ?? [],
    }
    return response
  })
}

/**
 * Mock the import-changes API endpoint. Pass `onRequest` to capture the parsed
 * request body, and `lists` to control the per-list outcomes reported back.
 *
 * A partially-failed import is still a 200 with `success: true` — the failure
 * count rides on `failedCount` so the per-list report survives — so the envelope
 * and summary line are built by the route's own helper rather than restated here.
 */
export async function mockImportChangesApi(
  page: Page,
  lists: ListImportResult[],
  onRequest?: (body: unknown) => void,
): Promise<void> {
  await fulfillJson(page, '**/api/import-changes', (route: Route) => {
    onRequest?.(route.request().postDataJSON())
    const result: BundleImportResult = {
      failedCount: lists.filter((l) => l.error !== undefined).length,
      lists,
    }
    const body: BundleImportResponse = {
      success: true,
      ...result,
      ...bundleImportMessage(result),
    }
    return body
  })
}

/**
 * Mock the TOTP status endpoint
 */
export async function mockTotpApi(page: Page): Promise<void> {
  await fulfillJson(page, '**/api/totp/status', { enabled: false })
}

/** A logged-in server's `GET /api/status`, offering sell mode or not. */
export function mockStatusResponse(sellMode = false): StatusResponse {
  return {
    ok: true,
    setupRequired: false,
    totpEnabled: false,
    sellMode,
    about: EXAMPLE_SOURCE_OFFER,
  }
}

/**
 * Answer `GET /api/status` with a fixed logged-in payload. Specs that mock the
 * config routes want this too: a Settings save re-reads the effective sell mode
 * from this endpoint, and unmocked it would reach the real e2e server (which
 * runs with `--sell-mode`) and answer for the wrong server. For a status whose
 * `sellMode` must track mock state per request, write the `fulfillJson` closure
 * locally instead (see sell-mode-gate.spec.ts).
 */
export async function mockStatusApi(page: Page, sellMode = false): Promise<void> {
  await fulfillJson(page, '**/api/status', () => mockStatusResponse(sellMode))
}

/**
 * The browser `window` as the SSE mocks see it: `EventSource` is replaceable,
 * and the installed mock instance is stashed for later dispatch.
 */
type MockEventSourceWindow = Window & {
  EventSource: unknown
  __mockEventSource?: EventTarget & { url: string }
}

/** Swap `window.EventSource` for the controllable stand-in. Runs in the page. */
function replaceEventSource(): void {
  class MockEventSource extends EventTarget {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 2
    readonly url: string
    readyState = 1
    constructor(url: string) {
      super()
      this.url = url
      ;(window as unknown as MockEventSourceWindow).__mockEventSource = this
    }
    close(): void {
      this.readyState = 2
    }
  }
  ;(window as unknown as MockEventSourceWindow).EventSource = MockEventSource
}

/**
 * Replace the page's `EventSource` with a controllable stand-in, for any page
 * driven by a server-sent event stream (cache refresh, deck sync). A
 * route-fulfilled SSE body delivers every event in one burst, unmounting the
 * progress UI before assertions can observe it — tests instead drive each event
 * explicitly via {@link emitStreamEvent}.
 *
 * Installed both into the current document and as an init script, so the mock
 * holds whether it is set up before or after the page navigates.
 */
export async function installMockEventSource(page: Page): Promise<void> {
  await page.addInitScript(replaceEventSource)
  await page.evaluate(replaceEventSource)
}

/** A sync stream's `unreadable-lines` frame. */
export type UnreadableLinesFrame = Extract<SyncEvent<unknown>, { kind: 'unreadable-lines' }>

/**
 * A sync stream's `unreadable-lines` frame, typed so each warning has to be a
 * message (English plus its key), as the engines send it — never a bare string.
 */
export function unreadableLinesFrame(items: UnreadableSource[]): UnreadableLinesFrame {
  return { kind: 'unreadable-lines', items }
}

/** The warning a deck or list parser records for a line it skipped, as the engines send it. */
export function skippedLineWarning(line: string): SyncMessage {
  return syncMessage('domain.import.text.malformedLine', { line })
}

/**
 * Dispatch one named SSE event on the mock EventSource installed by
 * {@link installMockEventSource}. The page must have constructed it already
 * (i.e. the action that opens the stream was clicked).
 */
export async function emitStreamEvent(
  page: Page,
  event: string,
  // `object`, not a string-keyed record: an event payload is often an
  // interface (`CacheRefreshEvent`), which has no index signature.
  data: object,
): Promise<void> {
  await page.evaluate(
    ([eventName, payload]) => {
      const es = (window as unknown as MockEventSourceWindow).__mockEventSource
      if (!es) throw new Error('Mock EventSource not constructed yet — start the stream first')
      es.dispatchEvent(new MessageEvent(eventName, { data: payload }))
    },
    [event, JSON.stringify(data)] as const,
  )
}

/**
 * Dispatch a connection-level failure: an `error` event carrying no data, which
 * is how a browser reports a stream that could not be opened (or was dropped).
 */
export async function emitStreamConnectionError(page: Page): Promise<void> {
  await page.evaluate(() => {
    const es = (window as unknown as MockEventSourceWindow).__mockEventSource
    if (!es) throw new Error('Mock EventSource not constructed yet — start the stream first')
    es.dispatchEvent(new Event('error'))
  })
}

/** The URL the page opened its (mock) event stream with. */
export async function streamUrl(page: Page): Promise<string> {
  return page.evaluate(() => {
    const es = (window as unknown as MockEventSourceWindow).__mockEventSource
    if (!es) throw new Error('Mock EventSource not constructed yet — start the stream first')
    return es.url
  })
}

/** The mock event stream as the page sees it, with the mark {@link markCurrentStream} sets. */
type MarkedStreamWindow = { __mockEventSource?: { url: string; marked?: boolean } }

/** Mark the stream the page has open, so {@link newStreamUrl} can tell a later one apart. */
export async function markCurrentStream(page: Page): Promise<void> {
  await page.evaluate(() => {
    const stream = (window as unknown as MarkedStreamWindow).__mockEventSource
    if (stream) stream.marked = true
  })
}

/** The URL of a stream opened since {@link markCurrentStream}; null when none was. */
export async function newStreamUrl(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const stream = (window as unknown as MarkedStreamWindow).__mockEventSource
    if (!stream || stream.marked === true) return null
    stream.marked = true
    return stream.url
  })
}

/**
 * One `progress` frame of the cache refresh stream, exactly as the route sends
 * it: the engine's stage (and percentage), plus the line as English with its
 * key and params.
 */
export function cacheRefreshProgressFrame(
  stage: CacheRefreshEvent['stage'],
  line: SyncMessage,
  percentage?: number,
): CacheRefreshEvent {
  return percentage === undefined ? { stage, ...line } : { stage, percentage, ...line }
}

/** The download frame the cache refresh specs share: half of 72.50 MiB in. */
export function cacheRefreshDownloadFrame(): CacheRefreshEvent {
  return cacheRefreshProgressFrame(
    'download',
    syncMessage('domain.cache.refresh.processing', {
      percentage: 50,
      received: syncSize(38_010_880),
      total: syncSize(76_021_760),
    }),
    50,
  )
}

/** What {@link mockCacheRefreshApi} lets a test observe: how many fallback POSTs were sent. */
export type CacheRefreshMocks = { postedRefreshes: () => number }

/**
 * Mock the cache refresh SSE stream, plus the POST fallback endpoint. Events are
 * driven from the test via {@link emitStreamEvent}; `postedRefreshes` counts the
 * fallback POSTs, so a test can prove a dropped stream did not start a second
 * refresh.
 */
export async function mockCacheRefreshApi(page: Page): Promise<CacheRefreshMocks> {
  await installMockEventSource(page)
  let posted = 0
  await fulfillJson(
    page,
    '**/api/cache/refresh',
    () => {
      posted++
      return { success: true, ...apiMessage('admin.api.cache.refreshed') }
    },
    { method: 'POST' },
  )
  return { postedRefreshes: () => posted }
}

/**
 * Mock the buylist status/refresh routes behind the Refresh Cache page's Card
 * Kingdom card. `status` chooses the initial state: 'missing' is the 503 a
 * fresh workspace answers with (an empty state, not an error).
 *
 * `refresh` overrides fields of the `POST /api/sell/refresh` answer, whose
 * default is the clean "downloaded a new feed" outcome. The three outcomes are
 * behaviorally distinct on the client — only `refreshed: true` drops the
 * session's quotes, and a `staleFallback` reports "not updated" — so a test has
 * to be able to ask for each. `refreshFailure` instead makes the refresh fail
 * outright, answering `502` with that message as the refusal.
 */
export type BuylistApiMock = {
  status?: 'present' | 'missing'
  refresh?: Partial<SellRefreshResponse>
  refreshFailure?: SyncMessage
}

export async function mockBuylistApi(page: Page, mock: BuylistApiMock = {}): Promise<void> {
  const { status = 'present', refresh = {}, refreshFailure } = mock
  await fulfillJson(
    page,
    '**/api/buylist/status',
    status === 'present'
      ? {
          success: true,
          buyer: 'cardkingdom',
          buyers: ['cardkingdom'],
          feedCreatedAt: '2026-08-04 06:06:09',
          feedRetrievedAt: 1785850800000,
          stale: false,
          productCount: 149978,
        }
      : { success: false, ...missingFeedApiAdvice() },
    { status: status === 'present' ? 200 : 503 },
  )
  await fulfillJson(
    page,
    '**/api/sell/refresh*',
    (): SellRefreshResponse | ApiErrorResponse =>
      refreshFailure !== undefined
        ? { success: false, ...refreshFailure }
        : {
            success: true,
            refreshed: true,
            feedRetrievedAt: 1785850800000,
            feedCreatedAt: '2026-08-04 06:06:09',
            productCount: 149978,
            skippedRows: [],
            ...refresh,
          },
    { method: 'POST', status: refreshFailure !== undefined ? 502 : 200 },
  )
}

// ===== Deck sync mock data =====

export const ARCHIDEKT_NOT_LOGGED_IN: ArchidektLoginStatus = {
  loggedIn: false,
  username: null,
  accessTokenExpiration: null,
  accessTokenValid: false,
  refreshTokenExpiration: null,
  refreshTokenValid: false,
  loginRequired: true,
}

export const ARCHIDEKT_LOGGED_IN: ArchidektLoginStatus = {
  loggedIn: true,
  username: 'testuser',
  accessTokenExpiration: new Date(Date.now() + 4 * 3600_000).toISOString(),
  accessTokenValid: true,
  refreshTokenExpiration: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
  refreshTokenValid: true,
  loginRequired: false,
}

export const ARCHIDEKT_SESSION_EXPIRED: ArchidektLoginStatus = {
  loggedIn: true,
  username: 'testuser',
  accessTokenExpiration: new Date(Date.now() - 4 * 3600_000).toISOString(),
  accessTokenValid: false,
  refreshTokenExpiration: new Date(Date.now() - 3600_000).toISOString(),
  refreshTokenValid: false,
  loginRequired: true,
}

/**
 * The linked decks the Sync Decks page lists: Winota Stax synced three hours
 * ago, Oops All Soldiers never. Built per call, so "three hours ago" is
 * measured from when a test installs the mock, not from when this module
 * loaded — a long single-worker run otherwise reads "3 hours, 1 minute ago".
 */
export function mockSyncDecks(): SyncableDeck[] {
  return [
    {
      slug: 'winota-stax',
      name: 'Winota Stax',
      sourceId: '111',
      sourceUrl: 'https://archidekt.com/decks/111',
      lastSynced: new Date(Date.now() - 3 * 3600_000).toISOString(),
    },
    {
      slug: 'oops-all-soldiers',
      name: 'Oops All Soldiers',
      sourceId: '222',
      sourceUrl: 'https://archidekt.com/decks/222',
      lastSynced: null,
    },
  ]
}

/** Handles on the deck-sync mocks, for asserting and reshaping mid-test. */
export type DeckSyncMocks = {
  /** Change what the next `GET /api/deck-sync` returns (e.g. after a run). */
  setDecks: (decks: SyncableDeck[]) => void
  /** Change the Archidekt session the next status load reports (e.g. after signing in). */
  setArchidekt: (status: ArchidektLoginStatus) => void
  /** Decks the non-streaming run reports as holding unreadable lines. */
  setUnreadable: (decks: UnreadableDeck[]) => void
  /** The card changes the non-streaming run reports for a deck, by deck name. */
  setDeckChanges: (changes: Record<string, DeckSyncCardChange[]>) => void
  /** How many times the page has loaded the deck list. */
  statusRequests: () => number
  /** Bodies posted to the non-streaming fallback endpoint. */
  postedRuns: () => unknown[]
}

/**
 * Mock the Sync Decks page endpoints: the deck/login listing, the SSE stream
 * (driven from the test via {@link emitStreamEvent}), and the non-streaming
 * POST fallback.
 */
export async function mockDeckSyncApi(
  page: Page,
  archidekt: ArchidektLoginStatus = ARCHIDEKT_LOGGED_IN,
  decks: SyncableDeck[] = mockSyncDecks(),
): Promise<DeckSyncMocks> {
  let currentDecks = decks
  let currentArchidekt = archidekt
  let currentUnreadable: UnreadableDeck[] = []
  let currentChanges: Record<string, DeckSyncCardChange[]> = {}
  let statusCount = 0
  const posted: unknown[] = []

  await installMockEventSource(page)

  await fulfillJson(
    page,
    '**/api/deck-sync',
    () => {
      statusCount += 1
      return { success: true, decks: currentDecks, archidekt: currentArchidekt }
    },
    { method: 'GET' },
  )

  await fulfillJson(
    page,
    '**/api/deck-sync',
    (route: Route): DeckSyncRunResponse => {
      posted.push(route.request().postDataJSON())
      // Typed against the real response so the mock cannot drift from the handler.
      const summary: SyncSummary = {
        clauses: [apiMessage('admin.api.deckSync.pulled', { count: currentDecks.length })],
      }
      return {
        success: true,
        message: renderSyncSummaryEnglish(summary),
        summary,
        report: {
          direction: 'pull',
          decks: currentDecks.map((deck) => {
            const changes = currentChanges[deck.name]
            return {
              name: deck.name,
              status: 'synced',
              outcome: 'changed',
              ...(changes ? { changes } : {}),
            }
          }),
          failedCount: 0,
          unreadable: currentUnreadable,
          cancelled: false,
        },
      }
    },
    { method: 'POST' },
  )

  return {
    setDecks: (next: SyncableDeck[]) => {
      currentDecks = next
    },
    setArchidekt: (next: ArchidektLoginStatus) => {
      currentArchidekt = next
    },
    setUnreadable: (next: UnreadableDeck[]) => {
      currentUnreadable = next
    },
    setDeckChanges: (next: Record<string, DeckSyncCardChange[]>) => {
      currentChanges = next
    },
    statusRequests: () => statusCount,
    postedRuns: () => posted,
  }
}

// ===== Collection sync mock data =====

export const MOCK_SYNC_COLLECTION_LISTS: CollectionSyncList[] = [
  // Slugs deliberately unlike the display names: a request scopes a run by slug,
  // so a page that sent the heading instead would still look right on screen.
  { slug: 'blue-binder', name: 'Blue Binder' },
  { slug: 'long-box', name: 'Long Box' },
]

/** The pull target the status reports, which no list answers to — as `Inbox` usually does not. */
export const MOCK_PULL_TARGET = 'Inbox'

/**
 * The CSV threshold the status reports — the engine's own, so the page's wording
 * is asserted against the number a real server would send.
 */
export const MOCK_CSV_THRESHOLD = CSV_UPLOAD_THRESHOLD

/** Handles on the collection-sync mocks, for asserting and reshaping mid-test. */
export type CollectionSyncMocks = {
  /** Change the lists the next `GET /api/collection-sync` reports. */
  setLists: (lists: CollectionSyncList[]) => void
  /** Change the Archidekt session the next status load reports (e.g. after signing in). */
  setArchidekt: (status: ArchidektLoginStatus) => void
  /** Change when the account last synced, e.g. to what a finished run would report. */
  setLastSynced: (iso: string | null) => void
  /** Lists the non-streaming run reports as holding unreadable lines. */
  setUnreadable: (lists: UnreadableList[]) => void
  /** Removals the non-streaming run reports as too ambiguous to place. */
  setAmbiguous: (removals: AmbiguousRemoval[]) => void
  /**
   * Run-level errors the non-streaming run reports. Empty is a run that applied
   * its changes; non-empty is one that stopped without writing, which is what
   * tells the page whether a reported ambiguity was placed or refused.
   */
  setErrors: (errors: string[]) => void
  /** What the non-streaming run reports the CSV import did with a push's new cards. */
  setCsv: (csv: CollectionSyncCsv | null) => void
  /**
   * The card changes the non-streaming run reports for a list, by list name.
   * The list's counts stay the mock's fixed `added: 1` — the page renders the
   * count line from the changes, never from those fields.
   */
  setListChanges: (changes: Record<string, CollectionSyncCardChange[]>) => void
  /** A push's removals of cards no list holds, as the non-streaming run reports them. */
  setUnlisted: (changes: CollectionSyncCardRemoved[]) => void
  /** How many times the page has loaded the status. */
  statusRequests: () => number
  /** Bodies posted to the non-streaming fallback endpoint. */
  postedRuns: () => unknown[]
}

/**
 * Mock the Sync Collection page endpoints: the list/login/status read, the SSE
 * stream (driven from the test via {@link emitStreamEvent}), and the
 * non-streaming POST fallback.
 */
export async function mockCollectionSyncApi(
  page: Page,
  archidekt: ArchidektLoginStatus = ARCHIDEKT_LOGGED_IN,
  lists: CollectionSyncList[] = MOCK_SYNC_COLLECTION_LISTS,
  pullTarget: string = MOCK_PULL_TARGET,
): Promise<CollectionSyncMocks> {
  let currentLists = lists
  let currentArchidekt = archidekt
  let currentLastSynced: string | null = new Date(Date.now() - 3 * 3600_000).toISOString()
  let currentUnreadable: UnreadableList[] = []
  let currentAmbiguous: AmbiguousRemoval[] = []
  let currentErrors: string[] = []
  let currentCsv: CollectionSyncCsv | null = null
  let currentChanges: Record<string, CollectionSyncCardChange[]> = {}
  let currentUnlisted: CollectionSyncCardRemoved[] = []
  let statusCount = 0
  const posted: unknown[] = []

  await installMockEventSource(page)

  await fulfillJson(
    page,
    '**/api/collection-sync',
    (): CollectionSyncStatusResponse => {
      statusCount += 1
      return {
        success: true,
        lists: currentLists,
        archidekt: currentArchidekt,
        lastSynced: currentLastSynced,
        pullTarget,
        csvThreshold: MOCK_CSV_THRESHOLD,
      }
    },
    { method: 'GET' },
  )

  await fulfillJson(
    page,
    '**/api/collection-sync',
    (route: Route): CollectionSyncRunResponse => {
      const request = route.request().postDataJSON() as CollectionSyncRequest
      posted.push(request)
      // Echoes the run it was asked for: a push has nowhere to put cards.
      const direction = request.direction
      const into = direction === 'push' ? null : pullTarget
      // Typed against the real response so the mock cannot drift from the handler.
      const results = currentLists.map((list): CollectionSyncListResult => {
        const changes = currentChanges[list.name]
        return {
          name: list.name,
          status: 'synced',
          outcome: 'changed',
          added: 1,
          removed: 0,
          pending: 0,
          ...(changes ? { changes } : {}),
        }
      })
      const action = direction === 'push' ? 'pushed' : 'pulled'
      const summary: SyncSummary = {
        clauses: [
          into === null
            ? apiMessage('admin.api.collectionSync.totals', {
                action,
                added: results.length,
                removed: 0,
              })
            : apiMessage('admin.api.collectionSync.totalsInto', {
                action,
                added: results.length,
                removed: 0,
                into,
              }),
        ],
      }
      return {
        success: true,
        message: renderSyncSummaryEnglish(summary),
        summary,
        report: {
          direction,
          into,
          dryRun: false,
          lists: results,
          failedCount: 0,
          errors: currentErrors,
          errorMessages: currentErrors.map((message) => ({ message })),
          unreadable: currentUnreadable,
          cancelled: false,
          // As the engine reports it: a run that stopped on the ambiguity it found.
          unresolvedAmbiguity: currentAmbiguous.length > 0 && currentErrors.length > 0,
          ambiguous: currentAmbiguous,
          localIncomplete: false,
          csv: currentCsv,
          totals: { added: results.length, removed: 0, skipped: 0, pending: 0 },
          ...(currentUnlisted.length > 0 ? { unlisted: currentUnlisted } : {}),
        },
      }
    },
    { method: 'POST' },
  )

  return {
    setLists: (next: CollectionSyncList[]) => {
      currentLists = next
    },
    setArchidekt: (next: ArchidektLoginStatus) => {
      currentArchidekt = next
    },
    setLastSynced: (next: string | null) => {
      currentLastSynced = next
    },
    setErrors: (next: string[]) => {
      currentErrors = next
    },
    setUnreadable: (next: UnreadableList[]) => {
      currentUnreadable = next
    },
    setAmbiguous: (next: AmbiguousRemoval[]) => {
      currentAmbiguous = next
    },
    setCsv: (next: CollectionSyncCsv | null) => {
      currentCsv = next
    },
    setListChanges: (next: Record<string, CollectionSyncCardChange[]>) => {
      currentChanges = next
    },
    setUnlisted: (next: CollectionSyncCardRemoved[]) => {
      currentUnlisted = next
    },
    statusRequests: () => statusCount,
    postedRuns: () => posted,
  }
}

/**
 * A collection line as the load route reads it from the file: an entry of the
 * load body before its labels in force are resolved against the list default
 * ({@link collectionBody} resolves them).
 */
export type CollectionLine = Omit<CollectionLoadEntry, 'effectiveLabels'>

/**
 * A line holding one copy of `card`'s printing in section Main, with no
 * tokens: the route sends no `finish`, `condition` or `language` for a bare
 * line. `overrides` set the `&N` id, the tokens and anything else the line says.
 */
export function collectionLine(
  card: ScryfallCard,
  overrides: Partial<CollectionLine> = {},
): CollectionLine {
  return {
    name: card.name,
    set: card.set,
    collectorNumber: card.collector_number,
    section: 'Main',
    ...overrides,
  }
}

/**
 * A baked collection entry as the admin load route reads its line: the line's
 * own fields and its categories. The baked entry's position and price are the
 * site build's, never the route's, and a resolved default (`nonfoil`, `NM`,
 * `en`) is a token the line does not carry, so the route does not send it.
 */
export function collectionLoadEntry(entry: CollectionCardEntry): CollectionLine {
  return {
    name: entry.name,
    set: entry.set,
    collectorNumber: entry.collectorNumber,
    finish: entry.finish === 'nonfoil' ? undefined : entry.finish,
    condition: entry.condition === 'NM' ? undefined : entry.condition,
    language: entry.language === 'en' ? undefined : entry.language,
    labels: entry.labels,
    tags: entry.tags,
    note: entry.note,
    cardId: entry.cardId,
    section: entry.section,
    categories: entry.categories,
  }
}

/** What a collection load body says beyond its lines and its cards: front matter, the hash, the section order. */
export type CollectionBodyExtra = Partial<
  Omit<CollectionFullLoadResult, 'success' | 'view' | 'slug' | 'entries' | 'totalCount'>
>

/**
 * A collection's full load body (`GET /api/collection/:slug`) holding `lines`.
 * Every entry's labels in force are resolved against the list default
 * (`extra.labels`), as the route resolves them; `cards` are keyed by printing
 * and by name, with each name's printings, as the route keys them. The
 * section order defaults to the lines' sections in first-seen order and the
 * content hash to `hash-1`.
 */
export function collectionBody(
  slug: string,
  lines: readonly CollectionLine[],
  cards: readonly ScryfallCard[],
  extra: CollectionBodyExtra = {},
): CollectionFullLoadResult {
  const cardsByKey: Record<string, ScryfallCard> = {}
  const printings: Record<string, ScryfallCard[]> = {}
  for (const card of new Set(cards)) {
    cardsByKey[`${card.set}:${card.collector_number}`] = card
    cardsByKey[card.name] ??= card
    ;(printings[card.name] ??= []).push(card)
  }
  return {
    success: true,
    view: 'full',
    slug,
    contentHash: 'hash-1',
    sectionOrder: [...new Set(lines.map((line) => line.section ?? 'Main'))],
    cards: cardsByKey,
    printings,
    symbolMap: {},
    warnings: [],
    ...extra,
    entries: lines.map((line) => ({
      ...line,
      effectiveLabels: effectiveLabels(line.labels, extra.labels),
    })),
    totalCount: lines.length,
  }
}

/**
 * Mock the admin API endpoint for loading a single collection with priced and unpriced cards.
 */
export async function mockAdminCollectionLoadApi(page: Page): Promise<void> {
  const body = collectionBody(
    'test-collection',
    MOCK_COLLECTION_DETAIL.entries.map(collectionLoadEntry),
    Object.values(MOCK_COLLECTION_DETAIL.cards),
    { description: MOCK_COLLECTION_DETAIL.description, contentHash: 'abc123' },
  )
  await fulfillJson(page, '**/api/collection/test-collection', body, { method: 'GET' })
}

// ===== Move Cards page mock data =====

const MOVE_BOLT_CARD = makeMockScryfallCard({
  id: 'move-bolt',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  oracle_text: 'Lightning Bolt deals 3 damage to any target.',
  mana_cost: '{R}',
  prices: { usd: '2.00' },
  finishes: ['nonfoil', 'foil'],
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
  color_identity: ['R'],
  released_at: '1993-08-05',
})

/**
 * A deck card held with no printing, in two copies. Moving it into a collection
 * has to ask for a printing (collections require one) and then for a copy count
 * — the one flow where both prompts run back to back.
 */
const MOVE_GROWTH_PRINTINGS = ['tst', 'pln'].map((set) =>
  makeMockScryfallCard({
    id: `move-growth-${set}`,
    name: 'Giant Growth',
    cmc: 1,
    type_line: 'Instant',
    mana_cost: '{G}',
    prices: { usd: '0.25' },
    set,
    set_name: set === 'tst' ? 'Test Set' : 'Plane Set',
    collector_number: '7',
    color_identity: ['G'],
  }),
)

/** The three lists {@link mockMoveCardsApi} serves. */
export const MOVE_LISTS: ListInfo[] = [
  { listType: 'deck', slug: 'move-deck', name: 'Move Deck' },
  { listType: 'collection', slug: 'move-binder', name: 'Move Binder' },
  { listType: 'wanted', slug: 'move-wishlist', name: 'Move Wishlist' },
]

const MOVE_DATA = {
  success: true,
  lists: MOVE_LISTS,
  cards: [
    {
      // A bare line: the index, like the load body, carries no finish or condition.
      key: 'collection:move-binder:1:0',
      listType: 'collection',
      listSlug: 'move-binder',
      listName: 'Move Binder',
      section: 'Main',
      name: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      effectiveLabels: [],
      cardId: 1,
      copyIndex: 0,
    },
    // Both physical copies of the deck's one printing-less Giant Growth entry.
    ...[0, 1].map((copyIndex) => ({
      key: `deck:move-deck:5:${copyIndex}`,
      listType: 'deck' as const,
      listSlug: 'move-deck',
      listName: 'Move Deck',
      section: 'Main',
      name: 'Giant Growth',
      effectiveLabels: [],
      cardId: 5,
      copyIndex,
    })),
  ],
  warnings: [],
} satisfies CardIndexResponse

/**
 * The Move Cards deck's load body: its one printing-less Giant Growth line,
 * holding `growthCopies` copies.
 */
export function moveDeckLoad(growthCopies: number): DeckFullLoadResult {
  const growth = { quantity: growthCopies, name: 'Giant Growth', cardId: 5, effectiveLabels: [] }
  return {
    success: true,
    view: 'full',
    deck: { name: 'Move Deck', sections: [{ name: 'Main', cards: [growth] }] },
    cards: { 'Giant Growth': MOVE_GROWTH_PRINTINGS[0]! },
    printings: { 'Giant Growth': MOVE_GROWTH_PRINTINGS },
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    symbolMap: {},
    frontMatter: {},
    slug: 'move-deck',
    contentHash: 'move-deck-hash',
    totalCount: growthCopies,
    warnings: [],
  }
}

/** Options for {@link mockMoveCardsApi}. */
export type MoveCardsMockOptions = {
  /** Add a second collection, holding the same one card as the first. */
  secondBinder?: boolean
  /** Refuse every commit with this body (HTTP 400) instead of accepting it. */
  commitFailure?: ApiErrorResponse
  /**
   * Accept `POST /api/remove/commit`; once one has been answered, the card index
   * and the second collection answer without the second collection's card, as
   * the server would after removing it. Takes effect with `secondBinder`.
   */
  removals?: boolean
}

/** The second collection {@link MoveCardsMockOptions.secondBinder} adds. */
export const SECOND_BINDER_INFO: ListInfo = {
  listType: 'collection',
  slug: 'move-trade',
  name: 'Move Trade',
}

/** Its one card's physical-copy key. */
export const SECOND_BINDER_CARD_KEY = 'collection:move-trade:1:0'

/** The binder's one card, a bare line: its printing and nothing else. */
export const BINDER_CARD_KEY = 'collection:move-binder:1:0'

/** The id the deck gives the binder's card once it has moved there. */
const MOVED_BOLT_ID = 6

/** The `moves` of a commit request body, unchecked beyond being an array. */
function sentMoves(body: unknown): unknown[] {
  return typeof body === 'object' && body !== null && 'moves' in body && Array.isArray(body.moves)
    ? body.moves
    : []
}

/** Whether a sent move item is the binder's card going to the deck. */
function isBinderBoltToDeck(item: unknown): boolean {
  return (
    typeof item === 'object' &&
    item !== null &&
    'cardKey' in item &&
    item.cardKey === BINDER_CARD_KEY &&
    'toSlug' in item &&
    item.toSlug === 'move-deck'
  )
}

/**
 * Mock the admin Move Cards endpoints: the bulk `/api/card-index`, the per-list
 * load endpoints for the three synthetic lists, card printings (for moved-in
 * rendering), and the commit endpoint. `onCommit` receives the parsed POST body.
 *
 * The mock is stateful in one respect: once a commit that moves the binder's
 * Lightning Bolt into the deck succeeds, the card index and both list bodies
 * answer with the card in the deck, as the server would after writing it.
 */
export async function mockMoveCardsApi(
  page: Page,
  onCommit?: (body: unknown) => void,
  options: MoveCardsMockOptions = {},
): Promise<void> {
  let boltInDeck = false
  let tradeCardRemoved = false

  await fulfillJson(page, '**/api/card-index', (): CardIndexResponse => {
    const lists = options.secondBinder ? [...MOVE_LISTS, SECOND_BINDER_INFO] : MOVE_LISTS
    const binderCard: CardIndexResponse['cards'][number] = MOVE_DATA.cards[0]!
    const deckCards: CardIndexResponse['cards'] = MOVE_DATA.cards.slice(1)
    const cards: CardIndexResponse['cards'] = boltInDeck
      ? [
          ...deckCards,
          {
            ...binderCard,
            key: `deck:move-deck:${MOVED_BOLT_ID}:0`,
            listType: 'deck',
            listSlug: 'move-deck',
            listName: 'Move Deck',
            cardId: MOVED_BOLT_ID,
          },
        ]
      : [...MOVE_DATA.cards]
    if (options.secondBinder && !tradeCardRemoved) {
      cards.push({
        ...binderCard,
        key: SECOND_BINDER_CARD_KEY,
        listSlug: SECOND_BINDER_INFO.slug,
        listName: SECOND_BINDER_INFO.name,
      })
    }
    return { ...MOVE_DATA, lists, cards }
  })

  await page.route('**/api/move/commit', async (route: Route) => {
    const body: unknown = route.request().postDataJSON()
    onCommit?.(body)
    if (options.commitFailure !== undefined) {
      await fulfillJsonRoute(route, options.commitFailure, 400)
      return
    }
    const moves = sentMoves(body)
    if (moves.some(isBinderBoltToDeck)) boltInDeck = true
    // Echo the requested count rather than a hardcoded 1: a multi-copy commit
    // would otherwise get a response that contradicts what it sent.
    const response: MoveCommitResponse = {
      success: true,
      moved: moves.length,
      requested: moves.length,
      skipped: 0,
      warnings: [],
      ...apiMessage('admin.api.move.moved', { count: moves.length }),
    }
    await fulfillJsonRoute(route, response)
  })

  const binder = collectionBody(
    'move-binder',
    [collectionLine(MOVE_BOLT_CARD, { cardId: 1 })],
    [MOVE_BOLT_CARD],
    { contentHash: 'move-binder-hash' },
  )
  await fulfillJson(page, '**/api/collection/move-binder', (): CollectionFullLoadResult =>
    boltInDeck ? { ...binder, entries: [], totalCount: 0 } : binder,
  )
  if (options.secondBinder) {
    const trade: CollectionFullLoadResult = {
      ...binder,
      slug: SECOND_BINDER_INFO.slug,
      contentHash: 'move-trade-hash',
      // Its line was added by hand and has no id in the file yet.
      unnumbered: {
        contentHash: 'move-trade-hash',
        cardIds: binder.entries.flatMap(({ cardId }) => cardId ?? []),
      },
    }
    await fulfillJson(
      page,
      `**/api/collection/${SECOND_BINDER_INFO.slug}`,
      (): CollectionFullLoadResult =>
        tradeCardRemoved
          ? { ...trade, entries: [], totalCount: 0, contentHash: 'move-trade-hash-2' }
          : trade,
    )
  }
  if (options.removals) {
    await fulfillJson(
      page,
      '**/api/remove/commit',
      (): RemoveCommitResponse => {
        tradeCardRemoved = true
        return { success: true, removed: 1, requested: 1, skipped: 0, warnings: [], message: 'ok' }
      },
      { method: 'POST' },
    )
  }

  const deck = moveDeckLoad(2)
  const growth = deck.deck.sections[0]!.cards[0]!
  await fulfillJson(page, '**/api/deck/move-deck', (): DeckFullLoadResult => {
    if (!boltInDeck) return deck
    const bolt = {
      quantity: 1,
      name: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      cardId: MOVED_BOLT_ID,
      effectiveLabels: [],
    }
    return {
      ...deck,
      deck: { name: 'Move Deck', sections: [{ name: 'Main', cards: [growth, bolt] }] },
      cards: { ...deck.cards, 'lea:161': MOVE_BOLT_CARD, 'Lightning Bolt': MOVE_BOLT_CARD },
      printings: { ...deck.printings, 'Lightning Bolt': [MOVE_BOLT_CARD] },
      totalCount: 3,
    }
  })

  const wishlist: WantedFullLoadResult = {
    success: true,
    view: 'full',
    entries: [],
    sectionOrder: ['Main'],
    cards: {},
    printings: {},
    symbolMap: {},
    slug: 'move-wishlist',
    contentHash: 'move-wishlist-hash',
    totalCount: 0,
    warnings: [],
  }
  await fulfillJson(page, '**/api/wanted/move-wishlist', wishlist)

  const lookups: Record<string, readonly ScryfallCard[]> = {
    'Giant Growth': MOVE_GROWTH_PRINTINGS,
    'Lightning Bolt': [MOVE_BOLT_CARD],
  }
  await mockCardLookups(page, (name) => lookups[name] ?? [])
}

// ===== Change history mock data =====

const HISTORY_LISTS = {
  success: true,
  lists: [
    { listType: 'deck', slug: 'history-deck', name: 'History Deck' },
    { listType: 'collection', slug: 'history-binder', name: 'History Binder' },
  ],
}

/** The detail URL of each list {@link mockChangeHistoryApi} serves, for holding or failing one. */
export const HISTORY_DETAIL_URLS = {
  deck: '**/api/history/deck/history-deck',
  binder: '**/api/history/collection/history-binder',
} as const

/** The save URL of each list {@link mockChangeHistoryApi} serves. */
export const HISTORY_SAVE_URLS = {
  deck: `${HISTORY_DETAIL_URLS.deck}/save`,
  binder: `${HISTORY_DETAIL_URLS.binder}/save`,
} as const

/** The binder's one change set: a card neither of the deck's sets names. */
const HISTORY_BINDER_DETAIL = {
  success: true,
  header: '# Changelog for History Binder',
  sets: [
    {
      timestamp: '2026-03-15T00:00:00.000Z',
      lines: ['- Added "Llanowar Elves" &1'],
      events: [
        { id: '2026-03-15#0', timestamp: 0, action: 'add', cardName: 'Llanowar Elves', cardId: 1 },
      ],
    },
  ],
  defaultEvents: [{ id: 'b0', timestamp: 0, action: 'add', cardName: 'Llanowar Elves', cardId: 1 }],
  contentHash: 'binder-v0',
} satisfies HistoryLoadResponse

const HISTORY_DETAIL = {
  success: true,
  header: '# Changelog for History Deck',
  // Returned newest-first by the real endpoint. The older set carries preserved
  // hand-written prose in `trailing`, so specs can pin its display + round trip.
  sets: [
    {
      timestamp: '2026-02-01T00:00:00.000Z',
      lines: ['- Added "Mana Crypt" &2'],
      events: [
        { id: '2026-02-01#0', timestamp: 0, action: 'add', cardName: 'Mana Crypt', cardId: 2 },
      ],
    },
    {
      timestamp: '2026-01-01T00:00:00.000Z',
      lines: ['- Added "Sol Ring" (LEA:1) &1'],
      events: [
        {
          id: '2026-01-01#0',
          timestamp: 0,
          action: 'add',
          cardName: 'Sol Ring',
          cardId: 1,
          set: 'lea',
          collectorNumber: '1',
        },
      ],
      trailing: ['NOTE: the FNM tuning session.'],
    },
  ],
  defaultEvents: [
    {
      id: 'd0',
      timestamp: 0,
      action: 'add',
      cardName: 'Sol Ring',
      cardId: 1,
      set: 'lea',
      collectorNumber: '1',
    },
    { id: 'd1', timestamp: 0, action: 'add', cardName: 'Mana Crypt', cardId: 2 },
  ],
  contentHash: 'deck-v0',
} satisfies HistoryLoadResponse

/** Options for {@link mockChangeHistoryApi}. */
export type MockChangeHistoryOptions = {
  /**
   * Make the older set a prose-only (block-less) one: prose lines but no events.
   * It cannot combine with the set that has events, so the Combine dialog is empty.
   */
  proseOnlyOlderSet?: boolean
} & GitWarningFields

/** One list's stored sets and their version; a change-history save's request body has the same shape. */
type StoredHistory = Pick<HistoryLoadResponse, 'sets' | 'contentHash'>

/** What a spec can do to the mocked histories behind the page's back. */
export type MockedHistory = {
  /** Record a change set in the deck's history, as an edit made elsewhere does. */
  recordInDeck: (set: HistoryLoadResponse['sets'][number]) => void
}

/** One list's detail and save URLs. */
type HistoryUrls = { detail: string; save: string }

/** Replace what is stored, under a new version. */
function storeHistory(stored: StoredHistory, sets: StoredHistory['sets']): void {
  stored.sets = sets
  stored.contentHash += '+'
}

/**
 * Serve one list's history from `stored`, and replace it with what a save
 * sends; a save naming another version is refused as the server refuses it.
 */
async function mockOneHistory(
  page: Page,
  urls: HistoryUrls,
  stored: StoredHistory,
  detail: HistoryLoadResponse,
  onSave?: (body: unknown) => void,
  git: GitWarningFields = {},
): Promise<void> {
  await fulfillJson(page, urls.detail, () => ({ ...detail, ...stored }))
  await page.route(urls.save, async (route: Route) => {
    const body = route.request().postDataJSON() as StoredHistory
    if (body.contentHash !== stored.contentHash) {
      const refusal: ApiConflictResponse = {
        success: false,
        ...apiMessage('admin.api.history.conflict'),
        conflict: true,
      }
      await fulfillJsonRoute(route, refusal, 409)
      return
    }
    onSave?.(body)
    storeHistory(stored, body.sets)
    const saved: HistorySaveResponse = {
      success: true,
      ...apiMessage('admin.api.history.saved', { count: body.sets.length }),
      setCount: body.sets.length,
      contentHash: stored.contentHash,
      ...git,
    }
    await fulfillJsonRoute(route, saved, 200)
  })
}

/**
 * Mock the change-history endpoints with two lists: a deck holding two change
 * sets and a binder holding one. The mock is stateful: a save replaces that
 * list's sets, and the next load returns what was saved. `onSave` receives each
 * accepted body so tests can assert what was saved.
 */
export async function mockChangeHistoryApi(
  page: Page,
  onSave?: (body: unknown) => void,
  { proseOnlyOlderSet = false, ...git }: MockChangeHistoryOptions = {},
): Promise<MockedHistory> {
  await fulfillJson(page, '**/api/lists', HISTORY_LISTS)

  // The older set is the second (the sets are newest first).
  const deckSets: HistoryLoadResponse['sets'] = proseOnlyOlderSet
    ? HISTORY_DETAIL.sets.map((set, index) => (index === 1 ? { ...set, events: [] } : set))
    : HISTORY_DETAIL.sets
  const deck: StoredHistory = { sets: deckSets, contentHash: HISTORY_DETAIL.contentHash }
  await mockOneHistory(
    page,
    { detail: HISTORY_DETAIL_URLS.deck, save: HISTORY_SAVE_URLS.deck },
    deck,
    HISTORY_DETAIL,
    onSave,
    git,
  )
  await mockOneHistory(
    page,
    { detail: HISTORY_DETAIL_URLS.binder, save: HISTORY_SAVE_URLS.binder },
    { sets: HISTORY_BINDER_DETAIL.sets, contentHash: HISTORY_BINDER_DETAIL.contentHash },
    HISTORY_BINDER_DETAIL,
    onSave,
  )
  return { recordInDeck: (set) => storeHistory(deck, [set, ...deck.sets]) }
}
