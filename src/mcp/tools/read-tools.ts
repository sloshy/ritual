import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { callApi, callApiData } from '../dispatch'
import { loadProjectedList, type ListProjection } from '../projection'
import { formatCardTags } from '../../card/card-tags'
import { outputSchemaFor, runTool } from '../result'
import {
  cardLabelSchema,
  cardTagSchema,
  deckFormatSchema,
  finishSchema,
  languageSchema,
  listRefSchema,
  listSlugRefSchema,
  listTypeSchema,
  PRICE_SOURCE_CURRENCIES,
  priceSourceSchema,
  setCodeField,
  setField,
  slugField,
  type ListRefInput,
} from '../schemas'
import type { AutocompleteResponse } from '../../api/autocomplete'
import type { CardDetailsSuccess } from '../../api/card-details'
import type { CardPriceSuccess } from '../../api/card-price'
import type { CardPrintingsSuccess } from '../../api/card-printings'
import type { CardSearchSuccess } from '../../api/card-search'
import type { CacheStatusResponse } from '../../admin/api/cache'
import type { DoctorResponse } from '../../admin/api/doctor'
import type { DoctorReport } from '../../doctor/report'
import {
  CARD_NAME_MATCHES,
  type CardIndexResponse,
  type CardIndexRows,
} from '../../admin/api/card-index'
import type { ConfigResponse } from '../../admin/api/config'
import type { DiffResponseBody } from '../../admin/api/diff'
import type { HistoryLoadResponse } from '../../admin/api/history'
import type { PriceListDetailResponse } from '../../admin/api/price'
import type {
  ListsSummaryQuery,
  ListsSummaryQueryKey,
  ListsSummaryResponse,
} from '../../admin/api/lists'
import { LISTS_SUMMARY_SORTS } from '../../summary/lists'
import type { SellCartResponse, SellReportResponse } from '../../admin/api/sell'
import type {
  CollectionSyncList,
  CollectionSyncStatusResponse,
} from '../../admin/api/collection-sync'
import type { DeckSyncStatusResponse } from '../../admin/api/deck-sync'
import type { ExportRequestBody, ExportResponseBody } from '../../admin/api/export'
import type { ArchidektLoginStatus } from '../../auth/interfaces'
import type { SyncableDeck } from '../../deck-sync/engine'
import { EXPORT_FORMATS } from '../../export/presets'
import { EXPORT_DIALECTS, EXPORT_PROPERTIES } from '../../export/render'
import { VALID_CONDITIONS, VALID_FINISHES } from '../../card/finish-condition'
import { CARD_LABELS } from '../../card/card-labels'
import { BUYERS, type BuylistQuotesResponse } from '../../buylist'
import { MAX_BUYLIST_PRINTINGS } from '../../api/buylist'
import { DIFF_BY_MODES } from '../../changes/list-diff'
import { listIdentityKey, type ListInfo } from '../../list/list-identity'
import type {
  CacheStatusResult,
  CardDetails,
  GetConfigResult,
  ListsResponse,
  OmitSuccess,
  PrintingListing,
  PrintingSummary,
} from '../types'
import {
  summarizePrinting,
  summarizePrintingIdentity,
  summarizePrintingOrNull,
} from '../../api/card-summary'

/** `list_lists` result: every (optionally type-filtered) list as a summary. */
export interface ListListsResult {
  /** Each list as `{ listType, slug, name }`, the pair every tool takes plus the display name. */
  lists: ListInfo[]
}

/**
 * `get_card_printings` result. Printings carry prices only when the caller asked
 * for them: the price block is roughly half a printing's bytes and is beside the
 * point when the question is "which printings exist".
 */
export interface CardPrintingsResult {
  name: string
  printings: PrintingListing[]
  /**
   * Distinct set:collectorNumber printings found before `limit` truncated the
   * list; absent when nothing was dropped. With an `all_cards`-backed cache a
   * printing can appear once per language, and the count is of printings, not
   * per-language card objects.
   */
  totalPrintings?: number
  /**
   * Every language the card's full printing list exists in (`en` first),
   * folding an absent `lang` to `en`. `["en"]` for any English-only
   * (default_cards-backed) cache.
   */
  languages: string[]
  /**
   * Whether the list is the card's complete printing set. False when the local
   * card cache holds no bulk-downloaded entry for the name — the one printing
   * shown then came from a single Scryfall lookup and is not "the only one".
   */
  complete: boolean
}

/** `get_sync_status`, decks half — what `GET /api/deck-sync` returns, minus `success`. */
export interface DeckSyncStatusSection {
  decks: SyncableDeck[]
  archidekt: ArchidektLoginStatus
}

/** `get_sync_status`, collection half — what `GET /api/collection-sync` returns, minus `success`. */
export interface CollectionSyncStatusSection {
  lists: CollectionSyncList[]
  archidekt: ArchidektLoginStatus
  lastSynced: string | null
  pullTarget: string
  csvThreshold: number
}

/**
 * `get_sync_status` result: whichever halves `target` asked for. Deliberately
 * two keys rather than one merged shape — the account has one Archidekt
 * collection but many linked decks, so the two halves genuinely differ.
 */
export interface SyncStatusResult {
  decks?: DeckSyncStatusSection
  collection?: CollectionSyncStatusSection
}

/** `find_cards` result: the matching physical cards, plus the list roster when asked for. */
export type FindCardsResult = CardIndexRows & {
  /** Every list, unfiltered — only present when `includeLists` was set. */
  lists?: ListInfo[]
}

/**
 * `get_card_price` result. The route's `lowestPriceCard*` fields are renamed to the
 * tool vocabulary here, so this type is the only record of that mapping.
 */
export interface CardPriceResult {
  name: string
  representative: PrintingSummary | null
  lowestUsd: PrintingSummary | null
  lowestEur: PrintingSummary | null
  lowestTix: PrintingSummary | null
}

/** `search_scryfall` result: one page of a raw Scryfall search. */
export type CardSearchResult = OmitSuccess<CardSearchSuccess>

/** `autocomplete_card` result: matching card names from the local cache. */
export type AutocompleteResult = OmitSuccess<AutocompleteResponse>

/** `get_list_prices` result: one list's price totals plus its priced card entries. */
export type ListPricesResult = OmitSuccess<PriceListDetailResponse>

/** `summarize_lists` result: per-list counts (and value), totals, and warnings. */
export type SummarizeListsResult = OmitSuccess<ListsSummaryResponse>

/** `summarize_lists` input: which lists, how they are counted and priced, and the row order. */
const summarizeListsSchema = z.object({
  // `satisfies` below: the tool takes exactly the route's parameters, each
  // parsing to the route's value type, so a new engine option missing here (or
  // a stray or mistyped one) is a compile error.
  listType: listTypeSchema.optional().describe('Only lists of this type.'),
  nameContains: z
    .string()
    .optional()
    .describe(
      'Whitespace-separated terms that must all appear, in any order, in the list’s display ' +
        'name (case, diacritics and punctuation folded), e.g. "box".',
    ),
  lists: z
    .array(listSlugRefSchema)
    .min(1)
    .optional()
    .describe(
      'Only these lists. A ref no list on disk matches is a warning, not an error; one of a ' +
        'type the other filters leave out is skipped.',
    ),
  label: cardLabelSchema
    .optional()
    .describe('Only lists whose front-matter default labels include this one.'),
  includeEmpty: z
    .boolean()
    .optional()
    .describe('Keep lists with no entries in their counted sections. Default true.'),
  format: deckFormatSchema
    .optional()
    .describe('Only decks of this format (collections and wanted lists never match).'),
  sections: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe(
      'Decks only: the sections (boards) that count, by exact, case-sensitive heading name ' +
        '(e.g. ["Commander", "Main"]); value narrows to them too. Omit to count every section. ' +
        'Collections and wanted lists are unaffected.',
    ),
  source: priceSourceSchema
    .optional()
    .describe(
      'Price every selected list at this store, adding `value` to each row and to the totals. ' +
        `${PRICE_SOURCE_CURRENCIES} Omit for counts only, which never need the card cache.`,
    ),
  sort: z
    .enum(LISTS_SUMMARY_SORTS)
    .optional()
    .describe(
      'Row order: name (default, ascending), quantity (copies, descending) or value (priced ' +
        'total, descending; needs source).',
    ),
  descending: z
    .boolean()
    .optional()
    .describe('Override the sort’s default direction; ties fall back to name ascending.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10_000)
    .optional()
    .describe('At most this many rows, after sorting. Totals still cover every selected list.'),
} satisfies { [K in ListsSummaryQueryKey]-?: z.ZodType<ListsSummaryQuery[K]> })

type SummarizeListsInput = z.infer<typeof summarizeListsSchema>

/** The `GET /api/lists/summary` query string for a tool input. */
export function summarizeListsQuery(input: SummarizeListsInput): string {
  const params = new URLSearchParams()
  if (input.listType !== undefined) params.set('listType', input.listType)
  if (input.nameContains !== undefined) params.set('nameContains', input.nameContains)
  for (const ref of input.lists ?? []) params.append('list', listIdentityKey(ref))
  if (input.label !== undefined) params.set('label', input.label)
  if (input.includeEmpty !== undefined) params.set('includeEmpty', String(input.includeEmpty))
  if (input.format !== undefined) params.set('format', input.format)
  for (const section of input.sections ?? []) params.append('section', section)
  if (input.source !== undefined) params.set('source', input.source)
  if (input.sort !== undefined) params.set('sort', input.sort)
  if (input.descending !== undefined) params.set('descending', String(input.descending))
  if (input.limit !== undefined) params.set('limit', String(input.limit))
  return params.size > 0 ? `?${params}` : ''
}

/** `get_sell_report` result: entries matched against the Card Kingdom buylist. */
export type SellReportResult = OmitSuccess<SellReportResponse>

/** `get_sell_cart` result: the CK sell-cart CSV plus its size against their caps. */
export type SellCartResult = OmitSuccess<SellCartResponse>

/** The scope/filter input shared by `get_sell_report` and `get_sell_cart`. */
const sellScopeSchema = z.object({
  listType: listTypeSchema
    .optional()
    .describe('Match every list of this type (default: collections).'),
  lists: z
    .array(listSlugRefSchema)
    .optional()
    .describe('Match exactly these lists instead of a whole type.'),
  tags: z
    .array(cardTagSchema)
    .min(1)
    .optional()
    .describe(
      'Only cards carrying one of these tags (exact, case-sensitive). Scopes the report before ' +
        'matching, so CK’s buy limits go to these cards: tag a hand-picked batch with ' +
        'apply_changes, then get_sell_cart with tags builds its sell cart.',
    ),
  sets: z.array(setCodeField).optional().describe('Only cards from these set codes.'),
  minPrice: z
    .number()
    .min(0)
    .optional()
    .describe('Only offers of at least this much per copy (USD).'),
  minRatio: z
    .number()
    .min(0)
    .optional()
    .describe(
      'Only offers worth at least this fraction of the TCGplayer market price (offerRatio; ' +
        '0.8 = 80%). Entries with no cached market price are dropped.',
    ),
  minOwned: z
    .number()
    .int()
    .min(0)
    // A bound no real collection reaches, so the advertised schema shows a
    // readable number instead of MAX_SAFE_INTEGER.
    .max(100_000)
    .optional()
    .describe(
      'Only cards you own at least this many copies of in total (ownedCopies.collection + ' +
        'ownedCopies.deck: every collection and deck, every printing, whatever the scope).',
    ),
})

type SellScopeInput = z.infer<typeof sellScopeSchema>

/** The admin sell endpoints' query string for a tool-scope input. */
function sellScopeQuery(scope: SellScopeInput): string {
  const params = new URLSearchParams()
  if (scope.lists !== undefined && scope.lists.length > 0) {
    for (const ref of scope.lists) params.append('list', listIdentityKey(ref))
  } else if (scope.listType !== undefined) {
    params.set('listType', scope.listType)
  }
  if (scope.tags !== undefined) params.set('tags', formatCardTags(scope.tags))
  if (scope.sets !== undefined && scope.sets.length > 0) params.set('sets', scope.sets.join(','))
  if (scope.minPrice !== undefined) params.set('min', String(scope.minPrice))
  if (scope.minRatio !== undefined) params.set('minRatio', String(scope.minRatio))
  if (scope.minOwned !== undefined) params.set('minOwned', String(scope.minOwned))
  return params.size > 0 ? `?${params}` : ''
}

/** `get_buylist_quotes` result: the buyer's offer for each requested printing. */
export type BuylistQuotesResult = OmitSuccess<BuylistQuotesResponse>

/** One printing to quote, in the shape the buylist endpoint accepts. */
const buylistPrintingSchema = z.object({
  set: setCodeField.describe('Set code of the printing.'),
  collectorNumber: z.string().min(1).describe('Collector number of the printing.'),
  finish: z.enum(VALID_FINISHES).describe('Finish of the copy being quoted.'),
  language: languageSchema
    .optional()
    .describe(
      'Language of the copy being quoted; omitted means English. The buyer only quotes ' +
        'English copies, so a non-English copy gets no quote.',
    ),
  scryfallId: z
    .string()
    .optional()
    .describe('Scryfall id of this exact printing, the primary join key when known.'),
})

/** `get_history` result: a list's change sets plus the default-rewrite events. */
export type HistoryResult = OmitSuccess<HistoryLoadResponse>

/** `diff_lists` result: the two sides, the matches, and each side's exclusives. */
export type DiffResult = OmitSuccess<DiffResponseBody>

/** `export_cards` result: the rendered content, or the file written. */
export type ExportResult = OmitSuccess<ExportResponseBody>

/** The `[type:]name` query value the admin diff route expects for one side. */
function diffSideParam(side: ListRefInput): string {
  return side.listType === undefined ? side.name : `${side.listType}:${side.name}`
}

/**
 * Register the read-only tools: listing, loading (projected to drop the heavy
 * Scryfall card/printing/price payloads the editors need but agents do not),
 * card search/lookup, price reports, change history, config, and exports.
 */
export function registerReadTools(server: McpServer): void {
  server.registerTool(
    'list_lists',
    {
      title: 'List lists',
      description:
        'List every deck, collection, and wanted list as { listType, slug, name }, ' +
        'optionally filtered to one list type.',
      inputSchema: z.object({
        listType: listTypeSchema.optional().describe('Only return lists of this type.'),
      }),
      outputSchema: outputSchemaFor<ListListsResult>('list_lists'),
      annotations: { readOnlyHint: true },
    },
    async ({ listType }) =>
      runTool(async (): Promise<ListListsResult> => {
        const data = (await callApi('GET', '/api/lists')) as ListsResponse
        return { lists: listType ? data.lists.filter((l) => l.listType === listType) : data.lists }
      }),
  )

  server.registerTool(
    'get_sync_status',
    {
      title: 'Get sync status',
      description:
        'Report what an Archidekt sync can cover, and whether one can run at all. Omit target ' +
        'for both halves: decks are what sync_decks operates on, collection is what a ' +
        'sync_collection run can cover. Both halves carry the stored Archidekt login, whose ' +
        'loginRequired flag says whether the matching sync tool can run.',
      inputSchema: z.object({
        target: z
          .enum(['decks', 'collection'])
          .optional()
          .describe('Which half to report; omit for both.'),
      }),
      outputSchema: outputSchemaFor<SyncStatusResult>('get_sync_status'),
      annotations: { readOnlyHint: true },
    },
    async ({ target }) =>
      runTool(async (): Promise<SyncStatusResult> => {
        const result: SyncStatusResult = {}
        if (target === undefined || target === 'decks') {
          const data = (await callApi('GET', '/api/deck-sync')) as DeckSyncStatusResponse
          result.decks = { decks: data.decks, archidekt: data.archidekt }
        }
        if (target === undefined || target === 'collection') {
          const data = (await callApi(
            'GET',
            '/api/collection-sync',
          )) as CollectionSyncStatusResponse
          result.collection = {
            lists: data.lists,
            archidekt: data.archidekt,
            lastSynced: data.lastSynced,
            pullTarget: data.pullTarget,
            csvThreshold: data.csvThreshold,
          }
        }
        return result
      }),
  )

  server.registerTool(
    'get_list',
    {
      title: 'Get list',
      description:
        'Read one list. view "summary" returns counts only: cheap, and the right first call on ' +
        'a list you have not seen. section and nameContains filter in either view; limit and ' +
        'offset page the cards view and are ignored by summary, whose counts always describe the ' +
        'whole filtered set. totalCount reports how many entries matched before limit and offset ' +
        'applied, so you can page. A cards view also carries the list’s front-matter blurb ' +
        '(description, on a flat list; a deck’s is in deck.description), its default card ' +
        'labels (labels), its cover image override (image, absent when the built-in cover rule ' +
        'applies) and, when any returned card has custom art, customArt keyed by &N id, and the ' +
        'list’s categories (categories: the vocabulary’s order plus each card NAME’s ordered ' +
        'assignments), with every returned card also carrying its own resolved categories, ' +
        'primary first, absent when it has none. ' +
        'warnings holds what a whole-file save cannot write back as it is (lines the parser ' +
        'could not read and fenced code blocks) as message objects ' +
        '({ message, messageKey, messageParams }); a mutation refuses a list that has any, and ' +
        'only the user can settle them by editing the file. ' +
        'artWarnings holds custom-art sidecar problems and categoryWarnings holds ' +
        'categories-sidecar problems, neither of which blocks anything. ' +
        'unnumbered, when present, names the cardIds of lines added by hand that have no &N in the ' +
        'file yet, with the contentHash a tool that edits, moves or removes them needs.',
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        view: z
          .enum(['cards', 'summary'])
          .optional()
          .describe('"summary" returns counts only (default "cards").'),
        section: z
          .string()
          .min(1)
          .optional()
          .describe('Exact section name (the markdown "## Section" heading); omit for all.'),
        nameContains: z
          .string()
          .min(1)
          .optional()
          .describe('Whitespace-separated name terms; every term must appear, in any order.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10_000)
          .optional()
          .describe('Max entries returned; totalCount reports the full match count.'),
        offset: z
          .number()
          .int()
          .min(0)
          .max(1_000_000)
          .optional()
          .describe('Entries to skip (with limit, for paging).'),
      }),
      outputSchema: outputSchemaFor<ListProjection>('get_list'),
      annotations: { readOnlyHint: true },
    },
    async ({ listType, slug, ...query }) =>
      runTool((): Promise<ListProjection> => loadProjectedList(listType, slug, query)),
  )

  server.registerTool(
    'search_scryfall',
    {
      title: 'Search Scryfall',
      description:
        'Search the live Scryfall API with its raw query syntax (e.g. "t:goblin c:r cmc<=2") and ' +
        'return card summaries (name, set, collector number, rarity, mana cost, CMC, type line, ' +
        'oracle text, color identity, prices), most popular first. The name says the data ' +
        'source: this always goes to the network, unlike find_cards (your own lists) and ' +
        'autocomplete_card (the local card cache). ' +
        'warm additionally writes results into the local card cache under names it does not ' +
        'already hold, and moves a card whose whole name the query spells out to the front; it ' +
        'writes to the cache only, never to your lists. One result page is fetched per call; ' +
        'walk further pages with page while hasMore is true.',
      inputSchema: z.object({
        query: z.string().min(1).describe('Scryfall query syntax, e.g. "t:goblin c:r cmc<=2".'),
        page: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional()
          .describe('1-based result page (default 1).'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(175)
          .optional()
          .describe('Max cards returned (default 20 when warm, otherwise the whole page).'),
        warm: z
          .boolean()
          .optional()
          .describe(
            'Also cache the results under names the local cache lacks, and promote full-name ' +
              'matches. Default false.',
          ),
      }),
      outputSchema: outputSchemaFor<CardSearchResult>('search_scryfall'),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, page, limit, warm }) =>
      runTool(async (): Promise<CardSearchResult> => {
        const params = new URLSearchParams({ q: query })
        if (page !== undefined) params.set('page', String(page))
        if (limit !== undefined) params.set('limit', String(limit))
        if (warm !== undefined) params.set('warm', String(warm))
        // The success variant: `callApi` throws on a non-2xx, so a failure body
        // never reaches here.
        const rest = await callApiData<CardSearchSuccess>('GET', `/api/card-search?${params}`)
        return rest
      }),
  )

  server.registerTool(
    'autocomplete_card',
    {
      title: 'Autocomplete card name',
      description:
        'Autocomplete card names from the local cache (up to 20), ignoring case, accents, and ' +
        'punctuation. Every whitespace-separated term must appear in the name, in any order, so ' +
        '"in tre" finds "In the Trenches". Closest matches first: a name spelled out in full, ' +
        'then names the query prefixes, then names whose words the terms begin.',
      inputSchema: z.object({ query: z.string().min(1).describe('Partial card name.') }),
      outputSchema: outputSchemaFor<AutocompleteResult>('autocomplete_card'),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query }) =>
      runTool(async (): Promise<AutocompleteResult> => {
        const data = (await callApi(
          'GET',
          `/api/autocomplete?q=${encodeURIComponent(query)}`,
        )) as AutocompleteResponse
        return { names: data.names }
      }),
  )

  server.registerTool(
    'find_cards',
    {
      title: 'Find cards in your lists',
      description:
        'Find where the physical copies of a card are across every deck, collection, and wanted list (the ' +
        'local cross-list index, no network). Each result is one physical copy (a deck line with ' +
        'quantity 3 yields three), carrying exactly the fields move_selected_cards and ' +
        'remove_selected_cards address entries by, plus the list’s display name, the section ' +
        'the line sits in, its labels (own override and effective) and tags. Filters intersect: ' +
        'by default name matches every whitespace-separated term in any order (as ' +
        'autocomplete_card matches); with match "exact" it must spell out the whole name or the ' +
        'front face of a double-faced card. listType/slug/set match exactly. warnings names any ' +
        'list file that could not be fully read, so an empty result is never silently wrong. ' +
        'The CLI equivalent is `ritual where`, whose JSON rows are these cards.',
      inputSchema: z.object({
        name: z.string().min(1).optional().describe('Whitespace-separated name terms.'),
        match: z
          .enum(CARD_NAME_MATCHES)
          .optional()
          .describe(
            'How name matches: "terms" (the default) — every term appears in the name, in any ' +
              'order; "exact" — the whole normalized name (case, accents and punctuation folded), ' +
              'or a double-faced card’s front face. Ignored without name.',
          ),
        listType: listTypeSchema.optional().describe('Only cards in lists of this type.'),
        slug: slugField.optional().describe('Only cards in this list.'),
        set: setField.describe('Only cards of this set code.'),
        includeLists: z
          .boolean()
          .optional()
          .describe(
            'Also return every list as { listType, slug, name }, the destinations a move can ' +
              'name. Default false; the roster does not depend on the filters.',
          ),
      }),
      outputSchema: outputSchemaFor<FindCardsResult>('find_cards'),
      annotations: { readOnlyHint: true },
    },
    async ({ name, match, listType, slug, set, includeLists }) =>
      runTool(async (): Promise<FindCardsResult> => {
        const params = new URLSearchParams()
        if (name !== undefined) params.set('name', name)
        if (match !== undefined) params.set('match', match)
        if (listType !== undefined) params.set('listType', listType)
        if (slug !== undefined) params.set('slug', slug)
        if (set !== undefined) params.set('set', set)
        const query = params.size > 0 ? `?${params}` : ''
        const data = (await callApi('GET', `/api/card-index${query}`)) as CardIndexResponse
        const result: FindCardsResult = { cards: data.cards, warnings: data.warnings }
        if (includeLists === true) result.lists = data.lists
        return result
      }),
  )

  server.registerTool(
    'get_card_details',
    {
      title: 'Get card details',
      description:
        'Everything known about one card, read from the local Scryfall cache (falling back to ' +
        'one Scryfall fetch when the cache lacks the name): oracle text, type line, ' +
        'mana cost and CMC, colors and color identity, keywords, format legalities, Scryfall ' +
        'Tagger oracle/art tags, the faces of a multi-faced card, and how many printings exist. ' +
        'A false `printingsComplete` means the cache holds no printing list for the name, so ' +
        '`printingCount` is only what one Scryfall lookup returned. ' +
        'Names are matched exactly and case-sensitively, so resolve a partial name with ' +
        'autocomplete_card first.',
      inputSchema: z.object({ name: z.string().min(1).describe('Exact card name.') }),
      outputSchema: outputSchemaFor<CardDetails>('get_card_details'),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name }) =>
      runTool(async (): Promise<CardDetails> => {
        // The success variant, for the same reason as `get_card_printings`: a
        // failure body is thrown by `callApi`, so `card` is never null here.
        const data = (await callApi(
          'GET',
          `/api/card-details?name=${encodeURIComponent(name)}`,
        )) as CardDetailsSuccess
        return data.card
      }),
  )

  server.registerTool(
    'get_card_printings',
    {
      title: 'Get card printings',
      description:
        'List the printings of a card, newest first, which is what a set/collectorNumber ' +
        'argument on the edit tools needs. Capped at 20 distinct printings by default; with a ' +
        'non-English cache every language object of an included printing is returned too (its lang ' +
        'field says which; absent means "en"), and languages summarizes every language the ' +
        'card exists in. Prices are left out unless ' +
        'includePrices is set; use get_card_price for the cheapest and representative printings ' +
        'instead. When `complete` is false the local card cache holds no printing list for this ' +
        'name, so the printings shown are whatever one lookup returned. Run refresh_cache before ' +
        'concluding a card has only one printing.',
      inputSchema: z.object({
        name: z.string().min(1).describe('Exact card name.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(1_000)
          .optional()
          .describe('Max printings returned (default 20, newest first).'),
        includePrices: z
          .boolean()
          .optional()
          .describe('Include each printing’s price block. Default false.'),
      }),
      outputSchema: outputSchemaFor<CardPrintingsResult>('get_card_printings'),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name, limit, includePrices }) =>
      runTool(async (): Promise<CardPrintingsResult> => {
        const params = new URLSearchParams({ name, limit: String(limit ?? 20) })
        // The success variant: `callApi` throws on a non-2xx, so a failure body
        // never reaches here.
        const data = (await callApi('GET', `/api/card-printings?${params}`)) as CardPrintingsSuccess
        const result: CardPrintingsResult = {
          name,
          printings: data.printings.map(
            includePrices === true ? summarizePrinting : summarizePrintingIdentity,
          ),
          languages: data.languages,
          complete: data.complete,
        }
        if (data.totalPrintings !== undefined) result.totalPrintings = data.totalPrintings
        return result
      }),
  )

  server.registerTool(
    'get_card_price',
    {
      title: 'Get card price',
      description:
        'Get a card’s representative printing and cheapest printing per currency. ' +
        'Reads the local card cache, but fetches from Scryfall (and updates the cache) when the ' +
        'name is uncached or its cached copy is more than a day old. The name is matched ' +
        'exactly; an unknown card name is an error (resolve partial names with ' +
        'autocomplete_card).',
      inputSchema: z.object({ name: z.string().min(1).describe('Exact card name.') }),
      outputSchema: outputSchemaFor<CardPriceResult>('get_card_price'),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name }) =>
      runTool(async (): Promise<CardPriceResult> => {
        const data = (await callApi(
          'GET',
          `/api/card-price?name=${encodeURIComponent(name)}`,
        )) as CardPriceSuccess
        return {
          name,
          representative: summarizePrintingOrNull(data.representative),
          lowestUsd: summarizePrintingOrNull(data.lowestPriceCard),
          lowestEur: summarizePrintingOrNull(data.lowestPriceCardEur),
          lowestTix: summarizePrintingOrNull(data.lowestPriceCardTix),
        }
      }),
  )

  server.registerTool(
    'summarize_lists',
    {
      title: 'Summarize lists',
      description:
        'Counts — and, with source, value at that store — across many lists in one call: one ' +
        'row per selected list (entries, copies and per-section counts, default labels, ' +
        'description, cover, deck format, and its priced totals), plus totals over the whole ' +
        'selection (lists, entries, copies, distinct card names, value) and per-type totals ' +
        'when it spans types. Use it instead of fanning out get_list summaries over ' +
        'list_lists: how many cards across all collections, which lists match a name, every ' +
        'deck with its board counts, the most valuable collections. Select with listType, ' +
        'nameContains, lists, label, format and includeEmpty (they intersect); sections picks ' +
        'which deck boards count. Counts never need the card cache. Totals always cover every ' +
        'selected list, while sort and limit only order and trim the rows. Prices are ' +
        'strictly cache-backed: an empty card cache, a list that fails to price, or ' +
        'cardkingdom with no cached feed leaves the counts in place with a warning (sort ' +
        '"value" is an error instead when the cache is empty or the Card Kingdom feed is ' +
        'missing, since that order cannot be produced). For one list’s priced card ' +
        'entries use get_list_prices.',
      inputSchema: summarizeListsSchema,
      outputSchema: outputSchemaFor<SummarizeListsResult>('summarize_lists'),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      runTool(async (): Promise<SummarizeListsResult> => {
        const data = await callApiData<ListsSummaryResponse>(
          'GET',
          `/api/lists/summary${summarizeListsQuery(input)}`,
        )
        return data
      }),
  )

  server.registerTool(
    'get_list_prices',
    {
      title: 'List prices',
      description:
        'Price one list from the local card cache: its totals plus every priced card entry, in ' +
        'file order. For counts and totals across many lists (every collection’s value, the ' +
        'top decks by value) use summarize_lists with source instead. Errors when the card ' +
        'cache is empty (run refresh_cache first). source picks the store (default: the ' +
        'configured defaultPriceSource): tcgplayer, cardmarket and cardhoarder read Scryfall’s ' +
        'copies of their prices; cardkingdom prices NM retail from the cached Card Kingdom feed, ' +
        'and errors when no feed is downloaded (run refresh_buylist, which itself needs sell ' +
        `mode or "cardkingdom" in priceSources). ${PRICE_SOURCE_CURRENCIES}`,
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        source: priceSourceSchema
          .optional()
          .describe(
            `Price store. ${PRICE_SOURCE_CURRENCIES} Default: the configured defaultPriceSource.`,
          ),
      }),
      outputSchema: outputSchemaFor<ListPricesResult>('get_list_prices'),
      annotations: { readOnlyHint: true },
    },
    async ({ listType, slug, source }) =>
      runTool(async (): Promise<ListPricesResult> => {
        const query = source === undefined ? '' : `?${new URLSearchParams({ source })}`
        const data = await callApiData<PriceListDetailResponse>(
          'GET',
          `/api/price/${listType}/${encodeURIComponent(slug)}${query}`,
        )
        return data
      }),
  )

  server.registerTool(
    'get_sell_report',
    {
      title: 'Sell report',
      description:
        'Match cards against the cached Card Kingdom buylist: what CK is buying, the cash ' +
        'quote per Near Mint copy, and their quantity caps. Scope with listType (default: ' +
        'collections) or lists, and narrow to cards carrying one of tags (applied before ' +
        'matching, so CK’s buy caps go to those cards); filter with sets / minPrice / minRatio ' +
        '(offer ÷ TCGplayer market) / minOwned (total copies owned). Entries carry the cardIds ' +
        '(&N) of their lines for follow-up edits, ownedCopies, edhrecRank and ' +
        'tcgplayerPrice / offerRatio; lists has a row per list in scope, zero when nothing in ' +
        'it sells. Strictly cache-backed: it errors ' +
        'when the card cache is empty (run refresh_cache) or no buylist feed has been ' +
        'downloaded (run refresh_buylist). Requires sell mode or the cardkingdom price source: with ' +
        'site.sellMode off, no "cardkingdom" in priceSources, and no --sell-mode flag on this ' +
        'server, this tool errors "Not found".',
      inputSchema: sellScopeSchema,
      outputSchema: outputSchemaFor<SellReportResult>('get_sell_report'),
      annotations: { readOnlyHint: true },
    },
    async (scope) =>
      runTool(async (): Promise<SellReportResult> => {
        const data = await callApiData<SellReportResponse>(
          'GET',
          `/api/sell/report${sellScopeQuery(scope)}`,
        )
        return data
      }),
  )

  server.registerTool(
    'get_sell_cart',
    {
      title: 'Sell-cart CSV',
      description:
        'Render the cards CK is buying as their sell-cart CSV import format (card name, ' +
        'edition, foil, quantity, no header row; CK’s own listing titles, including their ' +
        'variant note for variant printings, quantities capped at their buy ' +
        'limits), over the same scope and filters as get_sell_report. Upload the csv at ' +
        'cardkingdom.com/static/csvImport; warnings flag CK’s 500-title/5,000-card upload ' +
        'caps and etched foils the format cannot express. Requires sell mode, like ' +
        'get_sell_report.',
      inputSchema: sellScopeSchema,
      outputSchema: outputSchemaFor<SellCartResult>('get_sell_cart'),
      annotations: { readOnlyHint: true },
    },
    async (scope) =>
      runTool(async (): Promise<SellCartResult> => {
        const data = await callApiData<SellCartResponse>(
          'GET',
          `/api/sell/cart${sellScopeQuery(scope)}`,
        )
        return data
      }),
  )

  server.registerTool(
    'get_buylist_quotes',
    {
      title: 'Buylist quotes',
      description:
        'Look up the buyer’s current offer for specific printings, keyed by ' +
        '"set:collectorNumber:finish". Use this to price an arbitrary set of cards ' +
        '(a trade, a selection) without building a whole sell report; use get_sell_report ' +
        'to price entire lists. Printings the buyer has no product for are absent ' +
        'from the result. Strictly cache-backed: it errors when no buylist feed has been ' +
        'downloaded (run refresh_buylist). Requires sell mode, like get_sell_report.',
      inputSchema: z.object({
        printings: z
          .array(buylistPrintingSchema)
          .max(MAX_BUYLIST_PRINTINGS)
          .describe('The printings to quote.'),
        buyer: z
          .enum(BUYERS)
          .optional()
          .describe('Which buyer to quote against (default: cardkingdom).'),
      }),
      outputSchema: outputSchemaFor<BuylistQuotesResult>('get_buylist_quotes'),
      annotations: { readOnlyHint: true },
    },
    async ({ printings, buyer }) =>
      runTool(async (): Promise<BuylistQuotesResult> => {
        const data = await callApiData<BuylistQuotesResponse>('POST', '/api/buylist/quotes', {
          printings,
          ...(buyer !== undefined ? { buyer } : {}),
        })
        return data
      }),
  )

  server.registerTool(
    'get_history',
    {
      title: 'Get change history',
      description:
        'Load a list’s change history, newest first (each set’s prose lines plus its typed ' +
        'events), the defaultEvents a rewrite-with-defaults would write, and the contentHash ' +
        'rewrite_history needs.',
      inputSchema: z.object({ listType: listTypeSchema, slug: slugField }),
      outputSchema: outputSchemaFor<HistoryResult>('get_history'),
      annotations: { readOnlyHint: true },
    },
    async ({ listType, slug }) =>
      runTool(async (): Promise<HistoryResult> => {
        const rest = await callApiData<HistoryLoadResponse>(
          'GET',
          `/api/history/${listType}/${encodeURIComponent(slug)}`,
        )
        return rest
      }),
  )

  server.registerTool(
    'get_config',
    {
      title: 'Get config',
      description:
        'Get the current Ritual configuration, including defaultLanguage, the Scryfall ' +
        'language code stamped on newly added cards (and what decides which Scryfall bulk ' +
        'backs the card cache), and uiLocale, the unrelated BCP-47 tag naming the language ' +
        'the interface is shown in. Two different settings; uiLocale costs nothing to change. ' +
        'config is the stored configuration; overrides is what this running server is ' +
        'operating with where a session flag displaced it: a server started with ' +
        '--sell-mode reports overrides {"site.sellMode": true} while config.site.sellMode ' +
        'stays as stored (often unset). No overrides key means the two agree.',
      inputSchema: z.object({}),
      outputSchema: outputSchemaFor<GetConfigResult>('get_config'),
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool(
        // The typed strip already preserves `overrides` only when the server
        // sent it — the key's *absence* is what says this instance follows the
        // stored config — so the body needs no rebuild of its own.
        (): Promise<GetConfigResult> => callApiData<ConfigResponse>('GET', '/api/config'),
      ),
  )

  server.registerTool(
    'get_cache_status',
    {
      title: 'Get card cache status',
      description:
        'Report the local Scryfall card cache: whether it is empty, how many cards it holds, ' +
        'when it was last refreshed, how old its prices are and whether they are stale, whether ' +
        'Scryfall Tagger tags are present, where the cache is served from, the local cache ' +
        'directory (cacheDir) and which setting chose it (cacheDirSource: env, config, or the ' +
        'shared per-user default), and which Scryfall ' +
        'bulk built it (cardBulkType: default_cards for an English defaultLanguage, all_cards ' +
        'otherwise; bulkTypeStale means the cache and the configured defaultLanguage disagree ' +
        'and a full refresh_cache is needed). ' +
        'Check empty before pricing (an empty cache is what get_list_prices errors on) and ' +
        'priceStale before trusting the numbers; refresh_cache fixes both. Diagnostic only: ' +
        'reading this never refreshes or writes the cache.',
      inputSchema: z.object({}),
      outputSchema: outputSchemaFor<CacheStatusResult>('get_cache_status'),
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool(async (): Promise<CacheStatusResult> => {
        const rest = await callApiData<CacheStatusResponse>('GET', '/api/cache/status')
        return rest
      }),
  )

  server.registerTool(
    'get_diagnostics',
    {
      title: 'Get setup diagnostics',
      description:
        'Check the Ritual setup (what `ritual doctor` reports): the running build (version, ' +
        'release or development, binary/source/Docker install, platform, Bun version, and the ' +
        'issuesUrl bugs are reported at), the workspace (base directory, which list folders ' +
        'exist, list counts), list names (listNames: lists whose "# Title" no longer names ' +
        "their file, and titles two lists of one type share — a list's title and file name " +
        'are one name, unique per type; `ritual cleanup` renames drifted files; problem when the ' +
        'lists could not be read), ' +
        'ritual.config.json (absent, valid, invalid with every refused ' +
        'setting, or unreadable), pending workspace updates (what `ritual migrate --check` would ' +
        'find), the card cache (directory, the setting that chose it, the get_cache_status ' +
        'report), and the last update check. checks holds one verdict per area, each ok, warn or ' +
        'fail with an English summary and a one-line hint; ok is false when any check failed. ' +
        'Use it first when something behaves unexpectedly, and quote it when helping the user ' +
        'write a bug report. Read-only and offline: it never refreshes the cache or looks ' +
        'anything up on the network.',
      inputSchema: z.object({}),
      outputSchema: outputSchemaFor<DoctorReport>('get_diagnostics'),
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool((): Promise<DoctorReport> => callApiData<DoctorResponse>('GET', '/api/doctor')),
  )

  server.registerTool(
    'diff_lists',
    {
      title: 'Diff lists',
      description:
        'Compare two lists (any mix of deck/collection/wanted). by "name" (default) matches on ' +
        'the card name, aggregating printings per side; by "printing" matches on name + set + ' +
        'collector number + finish (a missing finish counts as nonfoil, and lines with no ' +
        'printing form their own bucket). Quantities are summed across all sections.',
      inputSchema: z.object({
        a: listRefSchema.describe('First list.'),
        b: listRefSchema.describe('Second list.'),
        by: z.enum(DIFF_BY_MODES).optional().describe('Identity to compare by (default "name").'),
      }),
      outputSchema: outputSchemaFor<DiffResult>('diff_lists'),
      annotations: { readOnlyHint: true },
    },
    async ({ a, b, by }) =>
      runTool(async (): Promise<DiffResult> => {
        const params = new URLSearchParams()
        params.set('a', diffSideParam(a))
        params.set('b', diffSideParam(b))
        if (by !== undefined) params.set('by', by)
        const rest = await callApiData<DiffResponseBody>('GET', `/api/diff?${params}`)
        return rest
      }),
  )

  server.registerTool(
    'export_cards',
    {
      title: 'Export cards',
      description:
        'Render a CSV, JSON, plain-text, or Markdown export of cards from decks, collections, ' +
        'and wanted lists. Select whole lists and/or pick cards by name terms; filter by name, ' +
        'set, finish, condition, labels, or tags; choose the columns and their order (csv/json only, since ' +
        'text and md have fixed line formats). With no lists and no cards, every list is exported. ' +
        'By default the rendered export comes back inline and nothing is written to disk; with ' +
        'write: true it instead writes a server-named file under exports/ in the base dir and ' +
        'returns its path (an existing file is never overwritten).',
      inputSchema: z.object({
        lists: z.array(listRefSchema).optional().describe('Lists to export whole.'),
        cards: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'Card picks: each entry is whitespace-separated name terms; every entry across ' +
              'all lists whose name matches all terms is added.',
          ),
        filters: z
          .object({
            name: z.string().optional().describe('Only cards whose name contains every term.'),
            set: z.string().optional().describe('Only cards from this set code.'),
            finish: finishSchema
              .optional()
              .describe('Only this finish; nonfoil also matches unmarked cards.'),
            conditions: z
              .array(z.enum([...VALID_CONDITIONS, 'none']))
              .optional()
              .describe(
                'Only cards with one of these conditions. An explicit grade matches only cards ' +
                  "with it marked; 'none' matches cards without one. Wanted entries never match.",
              ),
            labels: z
              .array(z.enum([...CARD_LABELS, 'none']))
              .optional()
              .describe(
                'Only deck and collection cards whose effective labels (their own signed labels ' +
                  "applied to the list default) include one of these; 'none' matches unlabeled cards. " +
                  'Wanted entries carry no labels and never match.',
              ),
            tags: z
              .array(cardTagSchema)
              .min(1)
              .optional()
              .describe(
                'Only cards carrying one of these tags (exact, case-sensitive; every list ' +
                  'type, wanted lists included). A card with no tags never matches; there is ' +
                  "no 'none' value: none is an ordinary tag.",
              ),
          })
          .optional(),
        format: z
          .enum(EXPORT_FORMATS)
          .optional()
          .describe(
            'Output format (default csv): csv, json, text (a plain-text decklist, whose line ' +
              'and board form follows the dialect), or md (canonical list markdown without ' +
              '&N ids).',
          ),
        columns: z
          .array(z.enum(EXPORT_PROPERTIES))
          .optional()
          .describe(
            'Columns to export, in output order. scryfallId is resolved from the local ' +
              'Scryfall cache; an uncached printing exports an empty cell and a warning. ' +
              'edhrecRank (lower is more popular) is also read from the cache, by card name, ' +
              'so unpinned lines get one too; an unranked card exports an empty cell. ' +
              "categories is the card name's categories in that list, comma-joined primary " +
              'first, and primaryCategory is the first; both are empty for an ' +
              'uncategorized card and are dropped by the text and md formats.',
          ),
        header: z.boolean().optional().describe('CSV: include the header row (default true).'),
        quoteAll: z.boolean().optional().describe('CSV: quote every cell (default false).'),
        dialect: z
          .enum(EXPORT_DIALECTS)
          .optional()
          .describe(
            'Output vocabulary (default ritual). For csv/json it picks value spellings: ' +
              "archidekt writes Archidekt's finish/condition words (Normal|Foil|Etched, " +
              'NM|LP|MP|HP|D) under a Variant header. For text it picks the decklist form: ' +
              'arena and moxfield write bare Commander/Deck/Sideboard board markers over ' +
              '"N Name (SET) CN" lines, moxfield splicing its *F*/*E* finish marker between ' +
              'the set and the collector number ("N Name (SET) *F* CN") and closing each line ' +
              'with the card’s categories as #tag tokens, primary first (a category with a ' +
              'space, a leading !, or a character a Ritual tag cannot hold is left out and ' +
              'named in warnings). Those two are ' +
              'decklists, so maybeboard and token sections are omitted and reported in ' +
              'warnings. ritual and archidekt write one flat list of "N Name (SET:CN)" lines ' +
              "and omit nothing. md is always Ritual's own markdown and rejects a dialect.",
          ),
        preset: z
          .string()
          .optional()
          .describe(
            'Start from a saved or built-in export preset; explicit fields override it. ' +
              "Built-in: archidekt (the CSV Archidekt's collection importer takes).",
          ),
        write: z
          .boolean()
          .optional()
          .describe(
            'Write the export to a server-named file under exports/ and return its path ' +
              'instead of the content. Default false.',
          ),
      }),
      outputSchema: outputSchemaFor<ExportResult>('export_cards'),
      // No readOnlyHint: write mode touches the filesystem. No destructiveHint
      // either — the writer never overwrites an existing file.
      annotations: {},
    },
    async ({ lists, ...rest }) =>
      runTool(async (): Promise<ExportResult> => {
        const body: ExportRequestBody = { ...rest, lists }
        return callApiData<ExportResponseBody>('POST', '/api/export', body)
      }),
  )
}
