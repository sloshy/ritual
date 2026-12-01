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

import { apiMessage } from '../../api/result'
import type { CardPrintingsSuccess } from '../../api/card-printings'
import type { ArchidektLoginStatus } from '../../auth/interfaces'
import type { BuylistStatusResponse } from '../../buylist/types'
import type { ChangeSet } from '../../changes/changelog-blocks'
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
  type AdminRequestOptions,
} from './api-client'
import { collectionEntriesOf, wantedEntriesOf } from './move-card-data'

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
export type MoveListDetail = { list: RichListData; cardData: MoveCardData }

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

/** `GET /api/config`: the effective config. */
export async function config(): Promise<RitualConfig> {
  const body = await adminGet<ConfigResponse>('/api/config', {
    fallback: apiMessage('admin.settings.loadFailed'),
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
 * `GET /api/{type}/{slug}`: one list's full load body, as its editor reads it.
 * The caller names the body's type (the editor page's own response type).
 */
export function editorList<T>(listType: ListType, slug: string, signal?: AbortSignal): Promise<T> {
  return adminGet<T>(listPath('/api', listType, slug), {
    signal,
    fallback: apiMessage('ui.editor.loadFailed', { listType }),
  })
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

/** `PUT /api/art/{type}/{slug}`: set one card's custom art, or clear it with `null`. */
export async function saveCardArt(
  listType: ListType,
  slug: string,
  cardId: number,
  art: CardArtRef | null,
): Promise<void> {
  const body: CardArtSaveRequest = { cardId, art }
  await adminSend<CardArtSaveResponse>('PUT', listPath('/api/art', listType, slug), body, {
    fallback: ({ status }) => apiMessage('admin.art.saveFailed', { status }),
  })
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

/** `POST /api/history/{type}/{slug}/save`: replace one list's change sets. Resolves the server's success sentence. */
export function saveHistory(list: ListInfo, sets: ChangeSet[]): Promise<SyncMessage | null> {
  return adminSendWorded('POST', `${listPath('/api/history', list.listType, list.slug)}/save`, {
    sets,
  })
}

/** `GET /api/card-index`: every list and every physical card across them. */
export function cardIndex(): Promise<CardIndexResponse> {
  return adminGet<CardIndexResponse>('/api/card-index', {
    fallback: ({ reason }) => apiMessage('admin.move.loadListsFailed', { reason }),
  })
}

/** The display data a full load body carries. */
function cardDataOf(body: MoveCardData): MoveCardData {
  return { cards: body.cards, printings: body.printings, symbolMap: body.symbolMap }
}

/** One list's full load body (`GET /api/{type}/{slug}`) as Move Cards reads it. */
export async function listDetail(list: ListInfo): Promise<MoveListDetail> {
  const url = listPath('/api', list.listType, list.slug)
  const options: AdminRequestOptions = {
    fallback: ({ status, reason }) =>
      status === 0
        ? apiMessage('admin.move.loadListFailedReason', { name: list.name, reason })
        : apiMessage('admin.move.loadListFailed', { name: list.name }),
  }
  switch (list.listType) {
    case 'deck': {
      const body = await adminGet<DeckFullLoadResult>(url, options)
      return { list: { type: 'deck', deck: body.deck }, cardData: cardDataOf(body) }
    }
    case 'collection': {
      const body = await adminGet<CollectionFullLoadResult>(url, options)
      const sectionOrder = body.sectionOrder ?? []
      return {
        list: { type: 'collection', entries: collectionEntriesOf(body.entries), sectionOrder },
        cardData: cardDataOf(body),
      }
    }
    case 'wanted': {
      const body = await adminGet<WantedFullLoadResult>(url, options)
      const sectionOrder = body.sectionOrder ?? []
      return {
        list: { type: 'wanted', entries: wantedEntriesOf(body.entries), sectionOrder },
        cardData: cardDataOf(body),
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
