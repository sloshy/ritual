/**
 * One function per admin API request, typed against the handler's own response
 * type. The only place the admin SPA spells these endpoints' URLs. Every
 * function throws {@link AdminApiError} (from `api-client.ts`) unless its
 * comment says otherwise.
 *
 * Server modules are imported for their types only (`import type`): a value
 * import would pull server code into the browser bundle.
 *
 * Import as a namespace: `import * as api from '../api'`.
 */

import type { UnnumberedLines } from '../../list/numbered-lines'
import { apiMessage } from '../../api/result'
import type { CardPriceSuccess } from '../../api/card-price'
import type { CardPrintingsSuccess } from '../../api/card-printings'
import type { ArchidektLoginStatus } from '../../auth/interfaces'
import type { BuylistStatusResponse } from '../../buylist/types'
import type { ChangeSet } from '../../changes/changelog-blocks'
import { listSavePath, type ListSaveRequest } from '../../changes/wire-changes'
import type { RitualConfig } from '../../config/ritual-config'
import { isSourceOffer } from '../../config/source-offer'
import type { CardArtRef } from '../../list/card-art'
import type { DeckData, DeckFormatKey } from '../../list/deck'
import type { ListInfo } from '../../list/list-identity'
import type { ListType } from '../../list/list-type'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import type { PriceSource } from '../../pricing/price-source'
import type { ScryfallCard } from '../../scryfall/types'
import type { SyncMessage } from '../../sync/message'
import { isRecord } from '../../util/json'
import type { CardArtSaveRequest, CardArtSaveResponse } from '../api/art'
import type { NumberedList } from '../../list/numbered-lines'
import type { AuditLogResponse } from '../api/audit'
import type { CardIndexResponse } from '../api/card-index'
import type { CollectionListItem, CollectionsListResponse } from '../api/collection-list'
import type {
  CollectionSyncRequest,
  CollectionSyncRunResponse,
  CollectionSyncStatusResponse,
} from '../api/collection-sync'
import type { ConfigResponse } from '../api/config'
import type { DeckCreateRequest } from '../api/deck-create'
import type { DeckSyncRequest, DeckSyncRunResponse, DeckSyncStatusResponse } from '../api/deck-sync'
import type { HistoryLoadResponse } from '../api/history'
import type { BundleImportResponse } from '../api/import-changes'
import type { ImportCsvRequest, ImportCsvResponse } from '../api/import-csv'
import type { ImportDeckRequest } from '../api/import-deck'
import type { ListsResponse } from '../api/lists'
import type {
  CollectionFullLoadResult,
  DeckFullLoadResult,
  WantedFullLoadResult,
} from '../api/load-results'
import type {
  DeckMetadataRequest,
  FlatListMetadataRequest,
  MetadataResponse,
} from '../api/metadata'
import type {
  MoveCommitItem,
  MoveCommitRequest,
  MoveCommitResponse,
  RemoveCommitItem,
  RemoveCommitRequest,
  RemoveCommitResponse,
  SelectedMoveItem,
  SelectedMoveRequest,
  SelectedMoveResponse,
} from '../api/move'
import type { SellRefreshResponse } from '../api/sell'
import type { SyncRunRefusal } from '../api/sync-route'
import type { DeckListItem, DecksListResponse, StatusResponse } from '../api/status'
import type { TotpSetupResponse, TotpStatusResponse } from '../api/totp'
import type { WantedListItem, WantedListsListResponse } from '../api/wanted-list'
import type { AuditEntry } from '../audit-log'
import {
  AdminApiError,
  adminGet,
  adminSend,
  adminSendWorded,
  type AdminFallback,
  type AdminRequestOptions,
} from './api-client'
import { collectionEntriesOf, wantedEntriesOf } from './move-card-data'
import {
  hasContentHash,
  isListSaveAnswer,
  type ListSaveAnswer,
  type WithContentHash,
} from './save-answer'

export type { ListSaveAnswer } from './save-answer'

// ── Request and result types ─────────────────────────────────────────

/** `POST /api/login` body. */
export type LoginBody = { username: string; password: string; totpCode?: string }

/** `POST /api/setup` body. */
export type SetupBody = { username: string; password: string; setupToken: string }

/** `PUT /api/config` body: any subset of the config; an empty `defaultPriceSource` clears it. */
export type ConfigPatch = Partial<Omit<RitualConfig, 'defaultPriceSource'>> & {
  defaultPriceSource?: PriceSource | ''
}

/** One row of a per-type list index (`GET /api/decks`, `/api/collections`, `/api/wanted`). */
export type ListIndexItem = DeckListItem | CollectionListItem | WantedListItem

/** `POST /api/{type}/create` body; `format` only for a deck. */
export type CreateListBody = { name: string; format?: DeckFormatKey }

/**
 * The body a metadata write sends, typed as the route's own request shapes so a
 * misspelled key (or `labels` on a wanted list) is a compile error.
 */
export type ListMetadataBody = DeckMetadataRequest | FlatListMetadataRequest

/** What `POST /api/totp/setup` hands back to show the user. */
export type TotpSetupData = Omit<Extract<TotpSetupResponse, { success: true }>, 'success'>

/** `POST /api/login/archidekt` body. */
export type ArchidektCredentials = { username: string; password: string }

/** A Sync Decks run that could be performed. */
export type DeckSyncRunSuccess = Extract<DeckSyncRunResponse, { success: true }>

/** A Sync Collection run that could be performed. */
export type CollectionSyncRunSuccess = Extract<CollectionSyncRunResponse, { success: true }>

/** Scryfall display data for the cards of one list. */
export type MoveCardData = Pick<DeckFullLoadResult, 'cards' | 'printings' | 'symbolMap'>

/** One list's contents as loaded, before any pending move is applied. */
export type RichListData =
  | { type: 'deck'; deck: DeckData }
  | { type: 'collection'; entries: CollectionCardEntry[]; sectionOrder: string[] }
  | { type: 'wanted'; entries: WantedListCardEntry[]; sectionOrder: string[] }

/** One list's contents plus the display data for its cards. */
export type MoveListDetail = {
  list: RichListData
  cardData: MoveCardData
  /** The lines the list's file has not numbered yet, as its load reports them. */
  unnumbered?: UnnumberedLines
}

/** Each list type's full load body (`GET /api/{type}/{slug}`). */
export type FullLoadBodies = {
  deck: DeckFullLoadResult
  collection: CollectionFullLoadResult
  wanted: WantedFullLoadResult
}

/** A whole list's full load body: it carries the content hash a save needs. */
export type WholeListLoad<K extends ListType> = FullLoadBodies[K] & WithContentHash

/** Where one list type's index lives, and the key its body carries the rows under. */
type ListIndexRoute<R> = { url: string; key: keyof R }

/** Each list type's index route, checked against its handler's response type. */
type ListIndexRoutes = {
  deck: ListIndexRoute<DecksListResponse>
  collection: ListIndexRoute<CollectionsListResponse>
  wanted: ListIndexRoute<WantedListsListResponse>
}

const LIST_INDEX = {
  deck: { url: '/api/decks', key: 'decks' },
  collection: { url: '/api/collections', key: 'collections' },
  wanted: { url: '/api/wanted', key: 'wantedLists' },
} as const satisfies ListIndexRoutes

/** The rows of one per-type list index. */
async function listIndex<R>(
  route: ListIndexRoute<R>,
  options: AdminRequestOptions,
): Promise<R[keyof R]> {
  const body = await adminGet<R>(route.url, options)
  return body[route.key]
}

/** `<prefix>/<type>/<slug>`, the one spelling of a per-list route. */
function listPath(prefix: string, listType: ListType, slug: string): string {
  return `${prefix}/${encodeURIComponent(listType)}/${encodeURIComponent(slug)}`
}

/** The success body of `POST /api/totp/setup`, with a usable secret and URI. */
function isTotpSetupData(body: unknown): body is TotpSetupData {
  return (
    isRecord(body) &&
    typeof body.secret === 'string' &&
    body.secret !== '' &&
    typeof body.uri === 'string' &&
    body.uri !== ''
  )
}

/** The success body of `GET /api/config`, with a config object. */
function isConfigResponse(body: unknown): body is ConfigResponse {
  return isRecord(body) && isRecord(body.config)
}

/** The body of `GET /api/totp/status`, with a boolean `enabled`. */
function isTotpStatusResponse(body: unknown): body is TotpStatusResponse {
  return isRecord(body) && typeof body.enabled === 'boolean'
}

/** The refusal key `GET /api/buylist/status` answers with when no feed was downloaded yet. */
const NO_FEED_KEY = 'domain.cache.cardKingdom.missingApiAdvice'

// ── Boot and session ─────────────────────────────────────────────────

function isBoolean(value: unknown): boolean {
  return typeof value === 'boolean'
}

/** One check per {@link StatusResponse} field; a field added to the type fails to compile here. */
const STATUS_FIELDS = {
  ok: isBoolean,
  setupRequired: isBoolean,
  totpEnabled: isBoolean,
  sellMode: isBoolean,
  about: isSourceOffer,
} as const satisfies Record<keyof StatusResponse, (value: unknown) => boolean>

/**
 * Whether an untyped body off the wire really is a status payload. Every field
 * is declared non-optional, so asserting the parsed JSON into the type would let
 * an error envelope (or a server ahead of or behind this bundle) masquerade as a
 * status, with `sellMode` reading as `undefined`.
 */
function isStatusResponse(value: unknown): value is StatusResponse {
  if (!isRecord(value)) return false
  return Object.entries(STATUS_FIELDS).every(([field, check]) => check(value[field]))
}

/**
 * `GET /api/status`: what the server says before there is a session. A body
 * that is not a well-formed status payload throws, worded as the server being
 * out of reach.
 */
export function status(): Promise<StatusResponse> {
  return adminGet('/api/status', {
    fallback: apiMessage('admin.app.statusFailed'),
    accept: isStatusResponse,
  })
}

/** Whether the browser holds a session: probes `GET /api/decks`. Never throws; any failure is `false`. */
export function hasSession(): Promise<boolean> {
  return adminGet<unknown>('/api/decks').then(
    () => true,
    () => false,
  )
}

/** `POST /api/login`. */
export async function login(body: LoginBody): Promise<void> {
  await adminSend<unknown>('POST', '/api/login', body)
}

/** `POST /api/setup`: create the first account. */
export async function setup(body: SetupBody): Promise<void> {
  await adminSend<unknown>('POST', '/api/setup', body)
}

/** `POST /api/logout`. */
export async function logout(): Promise<void> {
  await adminSend<unknown>('POST', '/api/logout')
}

// ── Config ───────────────────────────────────────────────────────────

/** `GET /api/config`: the effective config. Throws when the body has no config object. */
export async function config(): Promise<RitualConfig> {
  const body = await adminGet('/api/config', {
    fallback: apiMessage('admin.settings.loadFailed'),
    accept: isConfigResponse,
  })
  return body.config
}

/** `PUT /api/config`: replace the top-level keys `patch` carries. */
export async function saveConfig(patch: ConfigPatch): Promise<void> {
  await adminSend<ConfigResponse>('PUT', '/api/config', patch)
}

// ── Lists ────────────────────────────────────────────────────────────

/** `GET /api/lists`: every list of every type. */
export async function lists(options?: AdminRequestOptions): Promise<ListInfo[]> {
  const body = await adminGet<ListsResponse>('/api/lists', options)
  return body.lists
}

/** The lists of one type (`GET /api/decks`, `/api/collections`, `/api/wanted`). */
export function listsOfType(
  listType: ListType,
  options?: AdminRequestOptions,
): Promise<ListIndexItem[]> {
  const request: AdminRequestOptions = {
    ...options,
    fallback: options?.fallback ?? apiMessage('admin.list.loadFailed', { listType }),
  }
  switch (listType) {
    case 'deck':
      return listIndex<DecksListResponse>(LIST_INDEX.deck, request)
    case 'collection':
      return listIndex<CollectionsListResponse>(LIST_INDEX.collection, request)
    case 'wanted':
      return listIndex<WantedListsListResponse>(LIST_INDEX.wanted, request)
  }
}

/**
 * `GET /api/{type}/{slug}`: the one request for a list's full load body.
 * Build `options` at the call: a pre-built `AdminRequestOptions` infers `T = never`.
 */
function fullLoad<K extends ListType, T extends FullLoadBodies[K] = FullLoadBodies[K]>(
  listType: K,
  slug: string,
  options?: AdminRequestOptions<T>,
): Promise<T> {
  return adminGet<T>(listPath('/api', listType, slug), options)
}

/**
 * `GET /api/{type}/{slug}`: one list's full load body, as its editor reads it.
 * The guard checks the content hash (a body without one throws) and trusts the
 * rest of the body.
 */
export function editorList<K extends ListType>(
  listType: K,
  slug: string,
  signal?: AbortSignal,
): Promise<WholeListLoad<K>> {
  return fullLoad(listType, slug, {
    signal,
    fallback: apiMessage('ui.editor.loadFailed', { listType }),
    accept: (body): body is WholeListLoad<K> => hasContentHash(body),
  })
}

/** `GET /api/{type}/{slug}`: one list's full load body, for a reader that saves nothing (the swap wizard's sources, the share filters). */
export function listBody<K extends ListType>(
  listType: K,
  slug: string,
): Promise<FullLoadBodies[K]> {
  return fullLoad(listType, slug)
}

/**
 * `POST /api/{type}/{slug}/save`: replay `request.changes` over the list. A body
 * that is not a save answer fails unworded; the caller words every unworded failure.
 */
export function saveListChanges(
  listType: ListType,
  slug: string,
  request: ListSaveRequest,
): Promise<ListSaveAnswer> {
  return adminSend('POST', listSavePath(listType, slug), request, { accept: isListSaveAnswer })
}

/** `POST /api/{type}/create`. Resolves the server's success sentence. */
export function createList(listType: ListType, body: CreateListBody): Promise<SyncMessage | null> {
  return adminSendWorded('POST', `/api/${listType}/create`, body satisfies DeckCreateRequest)
}

/** `POST /api/{type}/{slug}/rename`. Resolves the server's success sentence. */
export function renameList(
  listType: ListType,
  slug: string,
  newName: string,
): Promise<SyncMessage | null> {
  return adminSendWorded('POST', `${listPath('/api', listType, slug)}/rename`, { newName })
}

/** `DELETE /api/{type}/{slug}`. Resolves the server's success sentence. */
export function deleteList(
  listType: ListType,
  slug: string,
  confirmName: string,
): Promise<SyncMessage | null> {
  return adminSendWorded('DELETE', listPath('/api', listType, slug), { confirmName })
}

/**
 * `PUT /api/metadata/{type}/{slug}`: write front-matter keys of a list. The
 * returned `contentHash` must be adopted by the editor session that sent
 * `body.contentHash`, or its next card save conflicts with this write.
 */
export function saveListMetadata(
  listType: ListType,
  slug: string,
  body: ListMetadataBody,
): Promise<MetadataResponse> {
  return adminSend<MetadataResponse>('PUT', listPath('/api/metadata', listType, slug), body, {
    fallback: ({ status }) => apiMessage('admin.metadata.saveFailed', { status }),
  })
}

/** The success body of `PUT /api/art/{type}/{slug}`, as far as a write needs it: `success: true`. */
function isCardArtSaved(
  body: unknown,
): body is Pick<CardArtSaveResponse, 'success' | 'listNumbered'> {
  return isRecord(body) && body.success === true
}

/**
 * `PUT /api/art/{type}/{slug}`: set one card's custom art, or clear it with
 * `null`. `contentHash` is the load the id was read from, which the route needs
 * for a line the file has not numbered yet; the answer says how the list file
 * changed when the write numbered it. A
 * body without `success: true` throws.
 */
export async function saveCardArt(
  listType: ListType,
  slug: string,
  cardId: number,
  art: CardArtRef | null,
  contentHash?: string,
): Promise<NumberedList | undefined> {
  const body: CardArtSaveRequest = { cardId, art, contentHash }
  const saved = await adminSend('PUT', listPath('/api/art', listType, slug), body, {
    fallback: ({ status }) => apiMessage('admin.art.saveFailed', { status }),
    accept: isCardArtSaved,
  })
  return saved.listNumbered
}

// ── TOTP ─────────────────────────────────────────────────────────────

/** `GET /api/totp/status`: whether sign-in asks for a second factor. Throws when the body has no boolean `enabled`. */
export async function totpStatus(): Promise<boolean> {
  const body = await adminGet('/api/totp/status', {
    fallback: apiMessage('admin.totp.statusFailed'),
    accept: isTotpStatusResponse,
  })
  return body.enabled
}

/** `POST /api/totp/setup`: a new secret to confirm. Throws when the body lacks the secret or its URI. */
export async function totpSetup(): Promise<TotpSetupData> {
  const body = await adminSend('POST', '/api/totp/setup', undefined, {
    fallback: apiMessage('admin.totp.setupFailed'),
    accept: isTotpSetupData,
  })
  return { secret: body.secret, uri: body.uri }
}

/** `POST /api/totp/verify-setup`: confirm the secret with a code, which turns TOTP on. */
export async function totpVerify(code: string): Promise<void> {
  await adminSend<unknown>('POST', '/api/totp/verify-setup', { code })
}

/** `POST /api/totp/disable`. */
export async function totpDisable(): Promise<void> {
  await adminSend<unknown>('POST', '/api/totp/disable')
}

// ── Pages ────────────────────────────────────────────────────────────

/** `GET /api/audit-log`: the newest `limit` entries. */
export async function auditLog(limit: number): Promise<AuditEntry[]> {
  const body = await adminGet<AuditLogResponse>(`/api/audit-log?limit=${limit}`, {
    fallback: apiMessage('admin.auditLog.loadFailed'),
  })
  return body.entries
}

/** `GET /api/login/archidekt`: the stored Archidekt session. */
export function archidektStatus(): Promise<ArchidektLoginStatus> {
  return adminGet<ArchidektLoginStatus>('/api/login/archidekt', {
    fallback: apiMessage('admin.archidektPage.statusUnavailable'),
  })
}

/** `POST /api/login/archidekt`. Resolves the server's success sentence. */
export function archidektLogin(body: ArchidektCredentials): Promise<SyncMessage | null> {
  return adminSendWorded('POST', '/api/login/archidekt', body)
}

/**
 * `GET /api/buylist/status`. `null` when no feed has been downloaded yet: the
 * route's own 503 refusal saying so. Any other failure, a bare 503 included, throws.
 */
export async function buylistStatus(): Promise<BuylistStatusResponse | null> {
  try {
    return await adminGet<BuylistStatusResponse>('/api/buylist/status', {
      fallback: apiMessage('admin.buylist.statusFailed'),
    })
  } catch (error) {
    if (
      error instanceof AdminApiError &&
      error.status === 503 &&
      error.worded &&
      error.syncMessage.messageKey === NO_FEED_KEY
    ) {
      return null
    }
    throw error
  }
}

/** `POST /api/sell/refresh?force=true`: download the buylist feed even when the copy is fresh. */
export function refreshBuylist(): Promise<SellRefreshResponse> {
  return adminSend<SellRefreshResponse>('POST', '/api/sell/refresh?force=true')
}

/** `GET /api/deck-sync`: the Archidekt-linked decks and the account. */
export function deckSyncStatus(): Promise<DeckSyncStatusResponse> {
  return adminGet<DeckSyncStatusResponse>('/api/deck-sync', {
    fallback: apiMessage('admin.deckSync.loadFailed'),
  })
}

/** `POST /api/deck-sync`: one run without progress streaming. */
export function runDeckSync(request: DeckSyncRequest): Promise<DeckSyncRunSuccess> {
  return adminSend<DeckSyncRunSuccess>('POST', '/api/deck-sync', request)
}

/** Whether a sync run's body is the refusal of a run that never started. */
function isSyncRunRefusal(body: unknown): body is SyncRunRefusal {
  return isRecord(body) && body.success === false && typeof body.loginRequired === 'boolean'
}

/**
 * Whether a refused sync run ({@link runDeckSync}, {@link runCollectionSync})
 * asks for a fresh Archidekt login. A run that threw answers a plain error
 * body, which carries no `loginRequired`.
 */
export function syncRunNeedsLogin(error: unknown): boolean {
  return error instanceof AdminApiError && isSyncRunRefusal(error.body) && error.body.loginRequired
}

/** `GET /api/collection-sync`: the collections, the account and the sync settings. */
export function collectionSyncStatus(): Promise<CollectionSyncStatusResponse> {
  return adminGet<CollectionSyncStatusResponse>('/api/collection-sync', {
    fallback: apiMessage('admin.collectionSync.loadFailed'),
  })
}

/** `POST /api/collection-sync`: one run without progress streaming. */
export function runCollectionSync(
  request: CollectionSyncRequest,
): Promise<CollectionSyncRunSuccess> {
  return adminSend<CollectionSyncRunSuccess>('POST', '/api/collection-sync', request)
}

/** `POST /api/build-site`: one build without progress streaming. Resolves the server's success sentence. */
export function buildSite(): Promise<SyncMessage | null> {
  return adminSendWorded('POST', '/api/build-site')
}

/** `POST /api/cache/refresh`: one refresh without progress streaming. Resolves the server's success sentence. */
export function refreshCache(): Promise<SyncMessage | null> {
  return adminSendWorded('POST', '/api/cache/refresh')
}

/** `GET /api/history/{type}/{slug}`: one list's change sets. */
export function history(list: ListInfo): Promise<HistoryLoadResponse> {
  return adminGet<HistoryLoadResponse>(listPath('/api/history', list.listType, list.slug), {
    fallback: ({ reason }) => apiMessage('admin.history.loadFailed', { name: list.name, reason }),
  })
}

/**
 * `POST /api/history/{type}/{slug}/save`: replace one list's change sets, as
 * loaded with `contentHash`. Resolves the server's success sentence.
 */
export function saveHistory(
  list: ListInfo,
  sets: ChangeSet[],
  contentHash: string,
): Promise<SyncMessage | null> {
  return adminSendWorded('POST', `${listPath('/api/history', list.listType, list.slug)}/save`, {
    sets,
    contentHash,
  })
}

/** `GET /api/card-index`: every list and every physical card across them. */
export function cardIndex(): Promise<CardIndexResponse> {
  return adminGet<CardIndexResponse>('/api/card-index', {
    fallback: ({ reason }) => apiMessage('admin.move.loadListsFailed', { reason }),
  })
}

/** The display data a full load body carries. */
export function cardDataOf(body: MoveCardData): MoveCardData {
  return { cards: body.cards, printings: body.printings, symbolMap: body.symbolMap }
}

/** One list's full load body (`GET /api/{type}/{slug}`) as Move Cards reads it. */
export async function listDetail(list: ListInfo): Promise<MoveListDetail> {
  const fallback: AdminFallback = ({ status, reason }) =>
    status === 0
      ? apiMessage('admin.move.loadListFailedReason', { name: list.name, reason })
      : apiMessage('admin.move.loadListFailed', { name: list.name })
  switch (list.listType) {
    case 'deck': {
      const body = await fullLoad('deck', list.slug, { fallback })
      return {
        list: { type: 'deck', deck: body.deck },
        cardData: cardDataOf(body),
        unnumbered: body.unnumbered,
      }
    }
    case 'collection': {
      const body = await fullLoad('collection', list.slug, { fallback })
      const sectionOrder = body.sectionOrder ?? []
      return {
        list: { type: 'collection', entries: collectionEntriesOf(body.entries), sectionOrder },
        cardData: cardDataOf(body),
        unnumbered: body.unnumbered,
      }
    }
    case 'wanted': {
      const body = await fullLoad('wanted', list.slug, { fallback })
      const sectionOrder = body.sectionOrder ?? []
      return {
        list: { type: 'wanted', entries: wantedEntriesOf(body.entries), sectionOrder },
        cardData: cardDataOf(body),
        unnumbered: body.unnumbered,
      }
    }
  }
}

/** `GET /api/card-printings?name=`: every printing of one card. */
export async function cardPrintings(name: string): Promise<ScryfallCard[]> {
  const body = await adminGet<CardPrintingsSuccess>(
    `/api/card-printings?name=${encodeURIComponent(name)}`,
  )
  return body.printings
}

/** `GET /api/card-price?name=`: one card's printings and its representative and cheapest per store. */
export function cardPrice(name: string): Promise<CardPriceSuccess> {
  return adminGet<CardPriceSuccess>(`/api/card-price?name=${encodeURIComponent(name)}`)
}

/** `POST /api/move/commit`: apply a batch of queued moves. */
export function commitMoves(moves: MoveCommitItem[]): Promise<MoveCommitResponse> {
  const body: MoveCommitRequest = { moves }
  return adminSend<MoveCommitResponse>('POST', '/api/move/commit', body)
}

/** `POST /api/remove/commit`: remove selected copies across lists. */
export function removeSelected(
  removes: readonly RemoveCommitItem[],
): Promise<RemoveCommitResponse> {
  const body: RemoveCommitRequest = { removes: [...removes] }
  return adminSend<RemoveCommitResponse>('POST', '/api/remove/commit', body)
}

/** `POST /api/move/selected`: move selected copies to one list. */
export function moveSelected(moves: readonly SelectedMoveItem[]): Promise<SelectedMoveResponse> {
  const body: SelectedMoveRequest = { moves: [...moves] }
  return adminSend<SelectedMoveResponse>('POST', '/api/move/selected', body)
}

/** `POST /api/import-deck`. Resolves the server's success sentence. */
export function importDeck(request: ImportDeckRequest): Promise<SyncMessage | null> {
  return adminSendWorded('POST', '/api/import-deck', request)
}

/** `POST /api/import-csv`: the per-row report of an accepted import. */
export function importCsv(request: ImportCsvRequest): Promise<ImportCsvResponse> {
  return adminSend<ImportCsvResponse>('POST', '/api/import-csv', request, {
    fallback: apiMessage('admin.importCsv.failed'),
  })
}

/** `POST /api/import-changes`: apply a change bundle, sent as the text it was read from. */
export function importChanges(bundleJson: string): Promise<BundleImportResponse> {
  return adminSend<BundleImportResponse>('POST', '/api/import-changes', bundleJson, {
    fallback: apiMessage('admin.importChanges.applyFailed'),
  })
}
