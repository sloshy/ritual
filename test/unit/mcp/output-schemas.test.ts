import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { CACHE_DIR_SOURCES } from '../../../src/config/cache-location'
import type { Client } from '@modelcontextprotocol/client'
import { fromJsonSchema, type JsonSchemaType } from '@modelcontextprotocol/server'
import {
  BUILD_SITE_OUTPUT,
  CONFIG_OUTPUT,
  CREATE_LIST_OUTPUT,
  DELETE_LIST_OUTPUT,
  DIFF_LISTS_OUTPUT,
  EXPORT_CARDS_OUTPUT,
  FIND_CARDS_OUTPUT,
  GET_CACHE_STATUS_OUTPUT,
  GET_CARD_PRINTINGS_OUTPUT,
  GET_CONFIG_OUTPUT,
  GET_DIAGNOSTICS_OUTPUT,
  GET_HISTORY_OUTPUT,
  GET_LIST_OUTPUT,
  GET_LIST_PRICES_OUTPUT,
  GET_SELL_CART_OUTPUT,
  GET_SELL_REPORT_OUTPUT,
  IMPORT_CHANGE_BUNDLE_OUTPUT,
  IMPORT_CSV_OUTPUT,
  IMPORT_DECK_OUTPUT,
  MOVE_SELECTED_CARDS_OUTPUT,
  MUTATION_OUTPUT,
  REFRESH_BUYLIST_OUTPUT,
  REFRESH_CACHE_OUTPUT,
  REMOVE_SELECTED_CARDS_OUTPUT,
  RENAME_LIST_OUTPUT,
  REWRITE_HISTORY_OUTPUT,
  SET_CARD_ART_OUTPUT,
  SUMMARIZE_LISTS_OUTPUT,
  SYNC_COLLECTION_OUTPUT,
  SYNC_DECKS_OUTPUT,
  TOOL_ERROR_OUTPUT,
  TOOL_OUTPUT_SCHEMAS,
} from '../../../src/mcp/schema-json'
import { defsFor } from '../../../src/mcp/schema-defs'
import type { MovePhysicalCard } from '../../../src/card/card-index-types'
import { apiErrorToMcp } from '../../../src/mcp/errors'
import { toToolErrorPayload } from '../../../src/mcp/result'
import { MCP_TOOL_NAMES } from '../../../src/mcp/tools/names'
import { exportWarning } from '../../../src/export/text'
import { syncMessage, syncRef } from '../../../src/sync/message'
import { exportWarningMessage } from '../../../src/export-wording/message'
import type {
  DiffResult,
  ExportResult,
  FindCardsResult,
  SellCartResult,
} from '../../../src/mcp/tools/read-tools'
import { cartWarningMessage } from '../../../src/buylist/cart-message'
import type { ListInfo } from '../../../src/list/list-identity'
import { VALID_FINISHES } from '../../../src/card/finish-condition'
import { CARD_LANGUAGES } from '../../../src/card/card-language'
import { BY_RULE_UNPRICED_REASONS, UNPRICED_REASONS } from '../../../src/pricing/price-report'
import type {
  BuildSiteResult,
  BuylistRefreshResult,
  CollectionSyncResult,
  DeckSyncResult,
} from '../../../src/mcp/tools/destructive-tools'
import type { ImportCsvResponse } from '../../../src/admin/api/import-csv'
import type { ImportDeckResponse } from '../../../src/admin/api/import-deck'
import type { BundleImportResponse } from '../../../src/admin/api/import-changes'
import type {
  CollectionSyncPrinting,
  CollectionSyncReport,
} from '../../../src/collection-sync/engine'
import { setupMcpClient, type McpTestSession } from './harness'
import { buildDoctorReport } from '../../../src/doctor/report'
import { CONTEXT, healthy } from '../../helpers/doctor-facts'

/**
 * The drift net for the hand-authored output schemas.
 *
 * There are three independent checks here and they cover different failures:
 * emitted-equals-authored catches a change in how the SDK converts a schema;
 * the per-tool root pins catch an edit to a schema whose shape carries contract
 * meaning; the catalogue-wide invariants catch a schema authored by copying an
 * *input* schema, which is the mistake that would ship `format` or
 * `additionalProperties: false` and turn a working tool into an `isError`.
 *
 * Explicit expectations rather than snapshot files, deliberately: a schema diff
 * has to be readable in review, not a regenerated `.snap`.
 *
 * Only the first group needs a live server, so only it pays for a temp
 * workspace and a connected client; everything below reads the authored
 * constants directly.
 */

/** A JSON Schema node, as far as these assertions walk one. */
type SchemaNode = {
  type?: unknown
  format?: unknown
  $schema?: unknown
  additionalProperties?: SchemaNode | boolean
  minimum?: unknown
  maximum?: unknown
  properties?: Record<string, SchemaNode>
  required?: string[]
  const?: unknown
  enum?: unknown[]
  oneOf?: SchemaNode[]
  anyOf?: SchemaNode[]
  items?: SchemaNode
  $ref?: unknown
  $defs?: Record<string, SchemaNode>
}

/**
 * Every nested schema object reachable from a root, root included.
 *
 * Descends only through the keywords that *hold* schemas — a property literally
 * named `format` (as `DeckData` has) is a property name, not the `format`
 * keyword, and a blind recursive walk would report it as one.
 */
function walk(node: unknown): SchemaNode[] {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return []
  const self = node as SchemaNode
  const record = node as Record<string, unknown>
  const children: SchemaNode[] = []
  for (const key of ['properties', '$defs'] as const) {
    const map = record[key]
    if (typeof map === 'object' && map !== null) {
      children.push(...Object.values(map).flatMap(walk))
    }
  }
  for (const key of ['items', 'additionalProperties'] as const) {
    children.push(...walk(record[key]))
  }
  for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
    const branches = record[key]
    if (Array.isArray(branches)) children.push(...branches.flatMap(walk))
  }
  return [self, ...children]
}

/** Validate a sample payload through the very Ajv instance the SDK calls at runtime. */
async function validates(schema: JsonSchemaType, sample: unknown): Promise<boolean> {
  const result = await fromJsonSchema(schema)['~standard'].validate(sample)
  return result.issues === undefined
}

/**
 * An entry-only field advertised on all three list-entry fragments as an
 * optional array of plain strings — the shape both `categories` and `tags` have,
 * asserted once so a third such field is one call rather than another copy. Each
 * caller keeps its own contrast (which fragments must *not* advertise it), since
 * that is what distinguishes them.
 */
function expectEntryOnlyStringArray(field: 'categories' | 'tags'): void {
  for (const def of ['DeckCard', 'CollectionEntry', 'WantedEntry'] as const) {
    const schema = defsFor(def)[def] as unknown as SchemaNode
    expect({
      def,
      type: schema.properties?.[field]?.type,
      items: schema.properties?.[field]?.items?.type,
    }) //
      .toEqual({ def, type: 'array', items: 'string' })
    // Absent means none, so the field must never be required.
    expect(schema.required ?? []).not.toContain(field)
  }
}

describe('MCP output schemas, as advertised over a connection', () => {
  let session: McpTestSession
  let client: Client

  beforeEach(async () => {
    session = await setupMcpClient('schema-test')
    client = session.client
  })

  afterEach(async () => {
    await session.close()
  })

  test('every tool advertises the schema this module authored, byte for byte', async () => {
    // What this pins is the *registration mapping* plus the SDK's round trip:
    // that each tool is handed the constant this module names for it, and that
    // the constant survives conversion unchanged. It says nothing about whether
    // a schema describes its handler correctly — that is what the sample
    // conformance and the per-tool root pins below are for.
    const { tools } = await client.listTools()
    // Keyed by the tool-name union, so look it up through a string-keyed view
    // rather than asserting a live catalogue name is one of those literals.
    const authoredByName: ReadonlyMap<string, JsonSchemaType> = new Map(
      Object.entries(TOOL_OUTPUT_SCHEMAS),
    )
    for (const tool of tools) {
      const authored = authoredByName.get(tool.name)
      expect({ name: tool.name, declared: tool.outputSchema !== undefined }) //
        .toEqual({ name: tool.name, declared: true })
      expect(authored).toBeDefined()
      expect(tool.outputSchema).toEqual(authored)
    }
    // No stale entries either: the map and the catalogue are the same key set.
    expect(Object.keys(TOOL_OUTPUT_SCHEMAS).sort()).toEqual([...MCP_TOOL_NAMES].sort())
  })

  test('every advertised output schema obeys the authoring rules', async () => {
    const { tools } = await client.listTools()
    for (const tool of tools) {
      const root = tool.outputSchema as unknown as SchemaNode
      // An object root is what makes the 2025 and 2026 codecs agree: a
      // non-object root is silently re-wrapped as `{result: …}` on the legacy leg.
      expect({ name: tool.name, rootType: root.type }).toEqual({
        name: tool.name,
        rootType: 'object',
      })
      for (const node of walk(root)) {
        expect({ name: tool.name, hasSchemaKey: node.$schema !== undefined }) //
          .toEqual({ name: tool.name, hasSchemaKey: false })
        // `format` is Ajv-enforced at call time, so a near-miss timestamp would
        // degrade a working tool into an error result.
        expect({ name: tool.name, hasFormat: node.format !== undefined }) //
          .toEqual({ name: tool.name, hasFormat: false })
        // Closed objects would break the moment a handler response is widened.
        expect({ name: tool.name, closed: node.additionalProperties === false }) //
          .toEqual({ name: tool.name, closed: false })
        // Numeric bounds guide a *caller*, so they belong on inputs. The
        // catalogue-wide MAX_SAFE_INTEGER purge only catches the one value these
        // would most often carry; this catches the keywords themselves.
        expect({
          name: tool.name,
          bounded: node.minimum !== undefined || node.maximum !== undefined,
        }).toEqual({ name: tool.name, bounded: false })
      }
    }
  })
})

describe('MCP output schemas, as authored', () => {
  test('the schemas whose shape is a contract pin their exact roots', () => {
    // get_list: three branches, each self-describing through `view` + `listType`.
    const listBranches = (GET_LIST_OUTPUT as unknown as SchemaNode).oneOf ?? []
    expect(listBranches).toHaveLength(3)
    expect(listBranches.map((b) => Object.keys(b.properties ?? {}))).toEqual([
      [
        'view',
        'listType',
        'slug',
        'warnings',
        'deck',
        'frontMatter',
        'labels',
        'image',
        'customArt',
        'totalCount',
        'unnumbered',
        'artWarnings',
        'categories',
        'categoryWarnings',
      ],
      [
        'view',
        'listType',
        'slug',
        'warnings',
        'entries',
        'sectionOrder',
        'description',
        'labels',
        'image',
        'customArt',
        'totalCount',
        'unnumbered',
        'artWarnings',
        'categories',
        'categoryWarnings',
      ],
      ['view', 'listType', 'slug', 'warnings', 'counts'],
    ])
    // Custom art rides beside the entries, keyed by &N, on both cards arms — a
    // client that can edit it needs the raw {file}/{url} reference, so the map's
    // values must stay the two-arm reference and never a display URL.
    for (const branch of listBranches.slice(0, 2)) {
      const artValues = branch.properties?.customArt?.additionalProperties
      const artArms = typeof artValues === 'object' ? (artValues.anyOf ?? []) : []
      expect(artArms.map((arm) => Object.keys(arm.properties ?? {}))).toEqual([['file'], ['url']])
      // Never required: a list whose cards have no art omits the key entirely.
      expect(branch.required ?? []).not.toContain('customArt')
    }
    // The cover override is the same three-arm reference on both cards arms, and
    // never required: a list with no `image:` key omits it, which is how an agent
    // tells "the built-in cover rule applies" from "a cover is set".
    for (const branch of listBranches.slice(0, 2)) {
      const imageArms = branch.properties?.image?.anyOf ?? []
      expect(imageArms.map((arm) => Object.keys(arm.properties ?? {}))).toEqual([
        ['card'],
        ['file'],
        ['url'],
      ])
      expect(branch.required ?? []).not.toContain('image')
    }
    // `warnings` is required on all three arms, not merely present: a client
    // that never sees the key is a client that reads a truncated list as whole.
    for (const branch of listBranches) {
      expect(branch.required).toContain('warnings')
      // Each warning is a message — English plus its key — never a bare string.
      expect(branch.properties?.warnings?.items?.required).toEqual(['message'])
    }
    // `artWarnings` is the opposite: a separate, optional channel. Folding a
    // custom-art problem into `warnings` would read as "this list has lines a
    // mutation would eat", which is what that channel promises and art is not.
    for (const branch of listBranches.slice(0, 2)) {
      expect(branch.required ?? []).not.toContain('artWarnings')
    }
    expect(listBranches[2]?.properties?.artWarnings).toBeUndefined()
    // Categories ride beside the entries too, keyed by card NAME: `order` is the
    // vocabulary and `cards` is an open map of name → ordered category list.
    // Never required — absent means the list has none, which is the same rule
    // the per-card field obeys.
    for (const branch of listBranches.slice(0, 2)) {
      const categories = branch.properties?.categories
      expect(categories?.properties?.order?.items?.type).toBe('string')
      expect(categories?.properties?.cards?.type).toBe('object')
      const cardValues = categories?.properties?.cards?.additionalProperties
      expect(typeof cardValues === 'object' ? cardValues.type : undefined).toBe('array')
      expect(typeof cardValues === 'object' ? cardValues.items?.type : undefined).toBe('string')
      expect(branch.required ?? []).not.toContain('categories')
      expect(branch.required ?? []).not.toContain('categoryWarnings')
    }
    expect(listBranches[2]?.properties?.categories).toBeUndefined()
    for (const branch of listBranches) {
      expect(branch.required).toContain('view')
      expect(branch.required).toContain('listType')
    }
    // The discriminant *values*, not merely their presence: a client picks its
    // branch by reading these two strings, so "cards"/"summary" and the deck
    // arm's pinned listType are the contract.
    expect(listBranches.map((b) => b.properties?.view?.const)).toEqual([
      'cards',
      'cards',
      'summary',
    ])
    expect(listBranches[0]?.properties?.listType?.const).toBe('deck')

    // The mutation result: `effects` and `unmatched` are the fields that killed
    // the post-write `get_list` round trip, so they are required, not optional.
    const mutation = MUTATION_OUTPUT as unknown as SchemaNode
    expect(Object.keys(mutation.properties ?? {})).toEqual([
      'applied',
      'message',
      // The localization pair every other admin-authored result carries.
      'messageKey',
      'messageParams',
      // The files were saved, but git failed after them; absent otherwise.
      'gitWarning',
      'listType',
      'slug',
      'effects',
      'linesCombined',
      'unmatched',
      // The sidecar channels a save reports on, mirroring get_list's arms.
      'artWarnings',
      'categoryWarnings',
      'prunedCategories',
    ])
    expect(mutation.required).toEqual([
      'applied',
      'message',
      'listType',
      'slug',
      'effects',
      'unmatched',
    ])
    // Optional, like the load routes' copy: a save whose art reconcile was
    // clean says nothing at all rather than an empty list. The two categories
    // channels obey the same rule.
    expect(mutation.required ?? []).not.toContain('artWarnings')
    expect(mutation.required ?? []).not.toContain('categoryWarnings')
    expect(mutation.required ?? []).not.toContain('prunedCategories')

    // The three other schemas that report a categories channel the handler
    // already sends: the two cross-list batches prune the lists they write, and
    // get_history says when it could not read the sidecar it derives category
    // events from. All optional — nothing pruned means nothing said.
    const categoryChannels: { schema: JsonSchemaType; field: string }[] = [
      { schema: MOVE_SELECTED_CARDS_OUTPUT, field: 'prunedCategories' },
      { schema: REMOVE_SELECTED_CARDS_OUTPUT, field: 'prunedCategories' },
      { schema: GET_HISTORY_OUTPUT, field: 'categoryWarnings' },
    ]
    for (const { schema, field } of categoryChannels) {
      const node = schema as unknown as SchemaNode
      expect(Object.keys(node.properties ?? {})).toContain(field)
      expect(node.properties?.[field]?.items?.type).toBe('string')
      expect(node.required ?? []).not.toContain(field)
    }

    // set_card_art echoes what the card now carries, and `art` is required with
    // `null` as a *value*: a cleared card carries nothing, and an omitted key
    // would be indistinguishable from a handler that forgot to report.
    const setCardArt = SET_CARD_ART_OUTPUT as unknown as SchemaNode
    expect(Object.keys(setCardArt.properties ?? {})).toEqual([
      'message',
      'messageKey',
      'messageParams',
      'gitWarning',
      'slug',
      'cardId',
      'art',
    ])
    expect(setCardArt.required).toEqual(['message', 'slug', 'cardId', 'art'])
    expect((setCardArt.properties?.art?.anyOf ?? []).at(-1)?.type).toBe('null')

    // export_cards is a union, discriminable by a single const-valued key, and
    // the two values a client branches on are themselves the contract.
    const exportBranches = (EXPORT_CARDS_OUTPUT as unknown as SchemaNode).oneOf ?? []
    expect(exportBranches).toHaveLength(2)
    for (const branch of exportBranches) expect(branch.required).toContain('mode')
    expect(exportBranches.map((b) => b.properties?.mode?.const)).toEqual(['content', 'file'])

    // get_list_prices: one body, so no `mode`; exactly one list, always there;
    // each warning a message naming its list by identity.
    const listPrices = GET_LIST_PRICES_OUTPUT as unknown as SchemaNode
    expect(listPrices.oneOf).toBeUndefined()
    expect(Object.keys(listPrices.properties ?? {})).toEqual([
      'source',
      'currency',
      'lastRefreshedAt',
      'list',
      'cards',
      'warnings',
    ])
    expect(listPrices.required).toEqual([
      'source',
      'currency',
      'lastRefreshedAt',
      'list',
      'cards',
      'warnings',
    ])
    expect(listPrices.properties?.warnings?.items?.required).toEqual(['message', 'list'])
    // get_sell_report shares the loader, and so the same warning shape.
    const sellReport = GET_SELL_REPORT_OUTPUT as unknown as SchemaNode
    expect(sellReport.properties?.warnings?.items?.required).toEqual(['message', 'list'])
    // Both reports name a list by display title and identify it by type + slug,
    // on its row and on every entry.
    const priceRow = defsFor('ListPriceSummary')['ListPriceSummary'] as unknown as SchemaNode
    for (const field of ['listType', 'slug', 'name']) expect(priceRow.required).toContain(field)
    expect(priceRow.properties?.type).toBeUndefined()
    const sellRow = sellReport.properties?.lists?.items
    for (const field of ['listType', 'slug', 'name']) expect(sellRow?.required).toContain(field)
    expect(sellRow?.properties?.type).toBeUndefined()
    const sellLine = sellReport.properties?.entries?.items
    for (const field of ['listType', 'listSlug', 'listName']) {
      expect(sellLine?.required).toContain(field)
    }

    // summarize_lists: the priced fields, `typeTotals` and the cache age are all
    // conditional, so only the rows, the totals and the warnings are required.
    const summarize = SUMMARIZE_LISTS_OUTPUT as unknown as SchemaNode
    expect(Object.keys(summarize.properties ?? {})).toEqual([
      'lists',
      'totals',
      'typeTotals',
      'source',
      'currency',
      'lastRefreshedAt',
      'warnings',
    ])
    expect(summarize.required).toEqual(['lists', 'totals', 'warnings'])
    expect(summarize.properties?.warnings?.items?.required).toEqual(['message'])
    const row = defsFor('ListsSummaryRow')['ListsSummaryRow'] as unknown as SchemaNode
    expect(row.required).toEqual(['listType', 'slug', 'name', 'counts'])

    // PricedEntry: both finish fields are the shared enum, not free strings. The
    // report only ever emits a modelled finish, so a client can switch on them.
    // `unpricedReason` is the engine's own list — the by-rule reasons (`proxy`
    // and `custom-art`, cards with no price by rule rather than for want of
    // data) must reach a client that branches on why a price is missing.
    const pricedEntry = defsFor('PricedEntry')['PricedEntry'] as unknown as SchemaNode
    for (const field of ['finish', 'lowestFinish']) {
      expect(pricedEntry.properties?.[field]?.enum).toEqual([...VALID_FINISHES])
    }
    const unpricedReasons = pricedEntry.properties?.['unpricedReason']?.enum ?? []
    expect(unpricedReasons).toEqual([...UNPRICED_REASONS])
    for (const reason of BY_RULE_UNPRICED_REASONS) expect(unpricedReasons).toContain(reason)

    // The config pair: only `get_config` reports what a session flag (`--sell-mode`)
    // displaced, and `overrides` must stay *optional* — its absence is what says
    // "this server runs the stored config", so requiring it would make every
    // ordinary read fail Ajv. `update_config` echoes what it persisted and
    // therefore never carries the key at all.
    const getConfig = GET_CONFIG_OUTPUT as unknown as SchemaNode
    expect(Object.keys(getConfig.properties ?? {})).toEqual(['config', 'overrides'])
    expect(getConfig.required).toEqual(['config'])
    expect(Object.keys(getConfig.properties?.overrides?.properties ?? {})).toEqual([
      'site.sellMode',
    ])
    expect(Object.keys((CONFIG_OUTPUT as unknown as SchemaNode).properties ?? {})).toEqual([
      'config',
      'gitWarning',
    ])

    // find_cards: `lists` rides on an opt-in flag, so it must stay optional.
    const findCards = FIND_CARDS_OUTPUT as unknown as SchemaNode
    expect(findCards.required).toEqual(['cards', 'warnings'])
    expect(Object.keys(findCards.properties ?? {})).toContain('lists')

    // import_csv: `success` became a pure envelope flag, so the per-row report is
    // what a client branches on. Both `failures` and `failedCount` are required —
    // an optional pair is exactly how a partially-failed import reads as a clean
    // one to a client that never checks.
    const importCsv = IMPORT_CSV_OUTPUT as unknown as SchemaNode
    // `warnings` is required for the same reason: an agent has no header wizard,
    // so the assumption the handler made about the first row must always be there.
    expect(Object.keys(importCsv.properties ?? {})).toEqual([
      'message',
      'messageKey',
      'messageParams',
      'gitWarning',
      'cardCount',
      'failures',
      'failedCount',
      'warnings',
    ])
    expect(importCsv.required).toEqual([
      'message',
      'cardCount',
      'failures',
      'failedCount',
      'warnings',
    ])
  })

  test('the language vocabulary rides on every entry-shaped and printing-shaped fragment', () => {
    // Entry-shaped payloads (list entries, physical cards, save effects) carry
    // `language` as the shared enum — the same 17 codes the input schemas
    // accept, so what a write sent comes back under the same vocabulary.
    for (const def of [
      'DeckCard',
      'CollectionEntry',
      'WantedEntry',
      'PhysicalCard',
      'SaveEffectPrinting',
      'DiffPrinting',
    ] as const) {
      const schema = defsFor(def)[def] as unknown as SchemaNode
      expect({ def, enum: schema.properties?.language?.enum }) //
        .toEqual({ def, enum: [...CARD_LANGUAGES] })
      // Absent means English, so `language` must never be required.
      expect(schema.required ?? []).not.toContain('language')
    }

    // Scryfall-card-shaped payloads spell it `lang` (Scryfall's own field): a
    // free string, since the cache stores whatever the bulk carried.
    for (const def of ['PrintingIdentity', 'PrintingListing', 'PrintingSummary'] as const) {
      const schema = defsFor(def)[def] as unknown as SchemaNode
      expect({ def, lang: schema.properties?.lang?.type }).toEqual({ def, lang: 'string' })
      expect(schema.required ?? []).not.toContain('lang')
    }

    // get_card_printings always reports the language rollup.
    const printings = GET_CARD_PRINTINGS_OUTPUT as unknown as SchemaNode
    expect(printings.properties?.languages?.type).toBe('array')
    expect(printings.required).toContain('languages')

    // get_cache_status reports the bulk provenance that language support added,
    // and all three fields are always set by the collector.
    const cacheStatus = GET_CACHE_STATUS_OUTPUT as unknown as SchemaNode
    expect(cacheStatus.properties?.defaultLanguage?.enum).toEqual([...CARD_LANGUAGES])
    for (const field of ['defaultLanguage', 'cardBulkType', 'bulkTypeStale']) {
      expect(cacheStatus.required).toContain(field)
    }
    const bulkTypeArms = cacheStatus.properties?.cardBulkType?.anyOf ?? []
    expect(bulkTypeArms.map((arm) => arm.enum ?? arm.type)).toEqual([
      ['default_cards', 'all_cards'],
      'null',
    ])
    // ...and where the cache lives, and which setting chose it.
    expect(cacheStatus.properties?.cacheDir?.type).toBe('string')
    expect(cacheStatus.properties?.cacheDirSource?.enum).toEqual([...CACHE_DIR_SOURCES])
    for (const field of ['cacheDir', 'cacheDirSource']) {
      expect(cacheStatus.required).toContain(field)
    }
  })

  test('every list-entry fragment carries its categories, as plain strings', () => {
    // Categories ride on every entry shape on every list type, as an optional
    // array of plain strings in the owner's own casing, primary first.
    expectEntryOnlyStringArray('categories')
    // A physical card out of the card index and a save effect never report
    // categories (name-keyed deck data, not a copy's), so neither may advertise
    // the field.
    const physical = defsFor('PhysicalCard').PhysicalCard as unknown as SchemaNode
    expect(physical.properties?.categories).toBeUndefined()
    const effect = defsFor('SaveEffect').SaveEffect as unknown as SchemaNode
    expect(effect.properties?.categories).toBeUndefined()
  })

  test('every list-entry fragment carries the card tags, as canonical strings', () => {
    // Tags ride on every entry shape on every list type — unlike labels, which
    // a wanted entry never carries — as an optional array of plain strings: the
    // canonical value (lowercase, no "#"), never the card-line token.
    expectEntryOnlyStringArray('tags')
    // The contrast the comment draws: a wanted entry has tags but no labels.
    const wanted = defsFor('WantedEntry').WantedEntry as unknown as SchemaNode
    expect(wanted.properties?.labels).toBeUndefined()
    // A physical card out of the card index carries its line's tags too, in the
    // same shape as an entry's.
    const physical = defsFor('PhysicalCard').PhysicalCard as unknown as SchemaNode
    expect(physical.properties?.tags).toEqual(
      (defsFor('DeckCard').DeckCard as unknown as SchemaNode).properties?.tags,
    )
  })

  test('find_cards accepts a fully populated physical card, and refuses a mistyped one', async () => {
    const card: MovePhysicalCard = {
      key: 'collection:binder:7:0',
      listType: 'collection',
      listSlug: 'binder',
      listName: 'Binder',
      section: 'Red',
      name: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      finish: 'foil',
      condition: 'LP',
      language: 'ja',
      labels: ['sale', 'no-trade'],
      effectiveLabels: ['sale'],
      tags: ['Burn'],
      note: 'signed',
      cardId: 7,
      copyIndex: 0,
      contentHash: 'abc',
    }
    const sample: FindCardsResult = { cards: [card], warnings: [] }
    expect(await validates(FIND_CARDS_OUTPUT, sample)).toBe(true)
    expect(
      await validates(FIND_CARDS_OUTPUT, {
        cards: [{ ...card, effectiveLabels: 'sale' }],
        warnings: [],
      }),
    ).toBe(false)
  })

  test('a physical card names its list and section, and advertises its labels', () => {
    const physical = defsFor('PhysicalCard').PhysicalCard as unknown as SchemaNode
    expect(physical.required).toContain('listName')
    expect(physical.required).toContain('section')
    expect(physical.properties?.labels).toBeDefined()
    expect(physical.properties?.effectiveLabels).toBeDefined()
    // effectiveLabels is absent on wanted entries, so it cannot be required.
    expect(physical.required).not.toContain('effectiveLabels')
  })

  test('defsFor closes transitively over $refs', () => {
    // DeckData refs DeckSection, which refs DeckCard — a schema that named only
    // the first would leave two dangling `$ref`s Ajv rejects at call time.
    expect(Object.keys(defsFor('DeckData'))).toEqual(['DeckCard', 'DeckData', 'DeckSection'])
  })

  test('every $ref in every tool schema resolves inside that schema', () => {
    // `defsFor` throws at module load on a reference to a fragment that does not
    // exist at all; this is the other half — a fragment that exists but was not
    // pulled into the schema that references it, which Ajv would only report as
    // an `isError` the first time the tool ran.
    for (const [name, schema] of Object.entries(TOOL_OUTPUT_SCHEMAS)) {
      const root = schema as unknown as SchemaNode
      const available = new Set(Object.keys(root.$defs ?? {}))
      for (const match of JSON.stringify(schema).matchAll(/"\$ref":"#\/\$defs\/([A-Za-z]+)"/g)) {
        expect({ tool: name, def: match[1], resolved: available.has(match[1] ?? '') }) //
          .toEqual({ tool: name, def: match[1], resolved: true })
      }
    }
  })

  describe('sample conformance for tools no test can call', () => {
    // build_site shells out to a full site build and refresh_cache downloads
    // Scryfall bulk data, so neither is ever invoked from the suite. Their
    // schemas are validated here against the exact body their handler returns,
    // through the same Ajv the SDK uses — otherwise a wrong `required` would ship.
    test('build_site and refresh_cache accept their handlers’ success bodies', async () => {
      const buildSample: BuildSiteResult = {
        message: 'Site built successfully',
        outDir: '/home/user/ritual/dist',
        durationMs: 42_000,
      }
      expect(await validates(BUILD_SITE_OUTPUT, buildSample)).toBe(true)
      expect(
        await validates(REFRESH_CACHE_OUTPUT, {
          message: 'Cache refreshed successfully',
          messageKey: 'admin.api.cache.refreshed',
        }),
      ).toBe(true)
      // And reject one missing its required fields.
      expect(await validates(BUILD_SITE_OUTPUT, {})).toBe(false)
      expect(await validates(BUILD_SITE_OUTPUT, { message: 'Site built successfully' })).toBe(false)
      // The localization pair rides beside `message` on every admin-authored
      // response: optional (handlers gain keys incrementally) but accepted, so
      // a widened handler never turns a working tool into an isError result.
      expect(
        await validates(BUILD_SITE_OUTPUT, {
          message: 'Site built successfully',
          messageKey: 'admin.api.buildSite.built',
          messageParams: {},
          outDir: '/tmp/dist',
          durationMs: 12,
        }),
      ).toBe(true)
    })

    test('get_diagnostics accepts every arm of the report', async () => {
      // The live tool only ever reports the suite's own setup (a dev build, a
      // local cache), so the other arms are sampled from the engine itself.
      const troubled = healthy()
      troubled.config = {
        state: 'invalid',
        problems: [syncMessage('domain.config.mustBeBoolean', { field: 'updateCheck' })],
      }
      troubled.migrations = {
        state: 'ahead',
        remedy: 'ritual self-update --tag 9.0.0',
        problem: null,
      }
      troubled.cache = { ...troubled.cache, server: '127.0.0.1:4000', status: null }
      troubled.update = { ...troubled.update, latest: '9.0.0', available: true }
      troubled.listNames = {
        drifted: [
          { listType: 'deck', slug: 'old', name: 'Burn', titleSlug: 'Burn' },
          { listType: 'wanted', slug: 'odd', name: '???', titleSlug: null },
        ],
        shared: [
          {
            listType: 'collection',
            lists: [
              { listType: 'collection', slug: 'Binder', name: 'Binder' },
              { listType: 'collection', slug: 'binder-', name: 'binder-' },
            ],
          },
        ],
        problem: null,
      }
      expect(await validates(GET_DIAGNOSTICS_OUTPUT, buildDoctorReport(troubled, CONTEXT))).toBe(
        true,
      )

      const broken = healthy()
      broken.config = {
        state: 'unreadable',
        problems: [syncMessage('domain.config.fileNotObject')],
      }
      broken.migrations = { state: 'unknown', remedy: null, problem: null }
      broken.cache = {
        ...broken.cache,
        status: null,
        problem: syncMessage('domain.config.fileNotObject'),
      }
      broken.update = { mode: 'docker', latest: null, checkedAt: null, available: false }
      broken.listNames = {
        drifted: [],
        shared: [],
        problem: syncMessage('domain.config.fileNotObject'),
      }
      expect(await validates(GET_DIAGNOSTICS_OUTPUT, buildDoctorReport(broken, CONTEXT))).toBe(true)
      // And the healthy report, whose cache status is the get_cache_status payload.
      expect(await validates(GET_DIAGNOSTICS_OUTPUT, buildDoctorReport(healthy(), CONTEXT))).toBe(
        true,
      )
    })

    test('refresh_buylist carries its fallback and skipped rows as messages', async () => {
      // A real download can never run in the suite, so the stale-fallback body
      // is sampled here, built from the engine's own message builders.
      const sample: BuylistRefreshResult = {
        refreshed: false,
        feedRetrievedAt: 1785850800000,
        feedCreatedAt: '2026-08-04 06:06:09',
        productCount: 149978,
        staleFallback: syncMessage('domain.cache.cardKingdom.downloadHttpFailed', { status: 503 }),
        skippedRows: [
          syncMessage('domain.cache.cardKingdom.feed.productSkipped', {
            index: 3,
            reason: syncRef('domain.cache.cardKingdom.product.noName'),
          }),
        ],
      }
      expect(await validates(REFRESH_BUYLIST_OUTPUT, sample)).toBe(true)
      // A clean run omits the fallback entirely.
      const { staleFallback: _omitted, ...fresh } = sample
      expect(await validates(REFRESH_BUYLIST_OUTPUT, { ...fresh, skippedRows: [] })).toBe(true)
      // A bare string is not a message, in either slot.
      expect(
        await validates(REFRESH_BUYLIST_OUTPUT, { ...sample, staleFallback: 'HTTP 503' }),
      ).toBe(false)
      expect(await validates(REFRESH_BUYLIST_OUTPUT, { ...sample, skippedRows: ['row'] })).toBe(
        false,
      )
      const node = REFRESH_BUYLIST_OUTPUT as unknown as SchemaNode
      expect(node.required).toEqual([
        'refreshed',
        'feedRetrievedAt',
        'feedCreatedAt',
        'productCount',
        'skippedRows',
      ])
      expect(node.properties?.skippedRows?.items?.required).toEqual(['message'])
      expect(node.properties?.staleFallback?.required).toEqual(['message'])
    })

    test('import_csv accepts a partly-failed import, failure rows and all', async () => {
      // The route is exercised end to end in test/integration/import-csv.test.ts;
      // what only this layer can pin is that the *schema* accepts the body that
      // route returns — including a non-empty `failures`, which is the only thing
      // that exercises the `CsvRowFailure` $def at runtime.
      const sample: Omit<ImportCsvResponse, 'success'> = {
        message: "Imported 2 cards into collection 'Binder'; 1 row failed validation",
        // The summary's counts are plural nouns of their own, nested as params.
        messageKey: 'admin.api.importCsv.partial',
        messageParams: {
          result: {
            messageKey: 'admin.api.importCsv.imported',
            messageParams: {
              listType: 'collection',
              cards: { messageKey: 'domain.count.cards', messageParams: { count: 2 } },
              name: 'Binder',
            },
          },
          failed: { messageKey: 'admin.api.importCsv.rowsFailed', messageParams: { count: 1 } },
        },
        cardCount: 2,
        failures: [
          {
            lineNumber: 4,
            raw: 'Arcane Signet,,',
            reason:
              'Missing set code (required for collections); Missing collector number (required for collections)',
            // Several reasons nest as a list of messages.
            reasonKey: 'domain.sync.reasonList',
            reasonParams: {
              reasons: {
                list: [
                  { messageKey: 'domain.import.csv.missingSet' },
                  { messageKey: 'domain.import.csv.missingCollectorNumber' },
                ],
                join: 'clauses',
              },
            },
          },
        ],
        failedCount: 1,
        warnings: [
          {
            message: 'Skipped header row: name,set,collector_number',
            messageKey: 'admin.api.importCsv.headerSkipped',
            messageParams: { row: 'name,set,collector_number' },
          },
        ],
      }
      expect(await validates(IMPORT_CSV_OUTPUT, sample)).toBe(true)
      // A warning is a message object now, never a bare string.
      expect(
        await validates(IMPORT_CSV_OUTPUT, {
          ...sample,
          warnings: ['Skipped header row: name,set,collector_number'],
        }),
      ).toBe(false)
      // A failure row missing its `reason` is not a report a client can render.
      expect(
        await validates(IMPORT_CSV_OUTPUT, {
          ...sample,
          failures: [{ lineNumber: 4, raw: 'Arcane Signet,,' }],
        }),
      ).toBe(false)
    })

    test('import_deck accepts its warnings and advisories as messages', async () => {
      const sample: Omit<ImportDeckResponse, 'success'> = {
        message: "Successfully imported 'Burn' — 1 line could not be parsed and was skipped",
        messageKey: 'admin.api.importDeck.imported',
        messageParams: {
          name: 'Burn',
          notes: {
            list: [{ messageKey: 'admin.api.importDeck.skippedNote', messageParams: { count: 1 } }],
            join: 'concat',
          },
        },
        deckName: 'Burn',
        warnings: [
          {
            message: 'Skipped malformed line: not a card line',
            messageKey: 'domain.import.text.malformedLine',
            messageParams: { line: 'not a card line' },
          },
          // A card kept without its labels says so, so a client need not read prose.
          {
            message:
              'line 3: Conflicting labels [sale,no-sale] — [sale] cannot be both set and negated.',
            messageKey: 'domain.card.line.atLine',
            messageParams: {
              line: 3,
              text: {
                messageKey: 'domain.card.line.labelsContradictory',
                messageParams: { token: '[sale,no-sale]', label: 'sale' },
              },
            },
            labelsDropped: true,
          },
        ],
        advisories: [
          // A message with no catalog entry is still a message.
          { message: 'Fetched from an older server' },
        ],
        syncPrintings: true,
      }
      expect(await validates(IMPORT_DECK_OUTPUT, sample)).toBe(true)
      expect(await validates(IMPORT_DECK_OUTPUT, { ...sample, warnings: ['not a card'] })).toBe(
        false,
      )
      expect(
        await validates(IMPORT_DECK_OUTPUT, {
          ...sample,
          warnings: [{ message: 'line 3', labelsDropped: 'yes' }],
        }),
      ).toBe(false)
      // The flag is a mark, present only when true: `false` would be a second way to say "skipped".
      expect(
        await validates(IMPORT_DECK_OUTPUT, {
          ...sample,
          warnings: [{ message: 'line 3', labelsDropped: false }],
        }),
      ).toBe(false)
    })

    test('export_cards and diff_lists carry their warnings as messages', async () => {
      // A real nested warning: the section list is a list of messages of its own.
      const warning = exportWarningMessage(
        exportWarning('extras-omitted', { sections: [{ section: 'Maybeboard', quantity: 2 }] }),
      )
      const exported: ExportResult = {
        mode: 'content',
        format: 'text',
        entryCount: 1,
        warnings: [warning],
        content: '1 Sol Ring (C21) 263',
      }
      expect(await validates(EXPORT_CARDS_OUTPUT, exported)).toBe(true)
      expect(
        await validates(EXPORT_CARDS_OUTPUT, { ...exported, warnings: [warning.message] }),
      ).toBe(false)
      // The format is the export enum, not free text.
      expect(await validates(EXPORT_CARDS_OUTPUT, { ...exported, format: 'xml' })).toBe(false)
      const ref: ListInfo = { listType: 'deck', slug: 'burn', name: 'Burn' }
      const diff: DiffResult = {
        a: ref,
        b: ref,
        by: 'name',
        matches: [],
        onlyInA: [],
        onlyInB: [],
        warnings: [warning],
      }
      expect(await validates(DIFF_LISTS_OUTPUT, diff)).toBe(true)
      expect(await validates(DIFF_LISTS_OUTPUT, { ...diff, warnings: [warning.message] })).toBe(
        false,
      )
    })

    test('get_sell_cart carries its warnings as messages', async () => {
      const warning = cartWarningMessage({
        code: 'etched-as-foil',
        params: { titles: ['Sol Ring'] },
      })
      const cart: SellCartResult = {
        csv: 'Sol Ring,Commander Legends,true,1\n',
        titleCount: 1,
        cardCount: 1,
        warnings: [warning],
      }
      expect(await validates(GET_SELL_CART_OUTPUT, cart)).toBe(true)
      expect(await validates(GET_SELL_CART_OUTPUT, { ...cart, warnings: [warning.message] })).toBe(
        false,
      )
    })

    test('import_change_bundle accepts a per-list failure carrying its key', async () => {
      const sample: Omit<BundleImportResponse, 'success'> = {
        message: 'Applied 0 changes; 1 list failed',
        messageKey: 'admin.api.importChanges.appliedWithFailures',
        messageParams: {
          changes: { messageKey: 'domain.count.changes', messageParams: { count: 0 } },
          count: 1,
        },
        failedCount: 1,
        lists: [
          {
            listType: 'collection',
            // What a bundle naming a list that is gone gets back: the list
            // resolver's own refusal, keyed.
            slug: '',
            name: 'Binder',
            applied: 0,
            conflicts: [],
            error: "No collection named 'Binder' found.",
            errorKey: 'errors.resolveList.notFoundOfType',
            errorParams: { type: 'collection', query: 'Binder' },
          },
        ],
      }
      expect(await validates(IMPORT_CHANGE_BUNDLE_OUTPUT, sample)).toBe(true)
      // The pair is advertised on each list, and optional: a list that applied
      // cleanly carries neither.
      const item = defsFor('ListImportResult').ListImportResult as unknown as SchemaNode
      const listFields = Object.keys(item.properties ?? {})
      for (const field of ['error', 'errorKey', 'errorParams']) expect(listFields).toContain(field)
      expect(item.required ?? []).not.toContain('errorKey')
      expect(item.required ?? []).not.toContain('errorParams')
      // The report names the list's type as every result does; the bundle
      // file's own `kind` stays on the input.
      expect(item.required).toContain('listType')
      expect(listFields).not.toContain('kind')
    })

    test('rename_list reports the renamed list as a list reference plus its old slug', () => {
      const node = RENAME_LIST_OUTPUT as unknown as SchemaNode
      for (const field of ['listType', 'slug', 'name', 'oldSlug', 'newFilePath', 'oldFilePath']) {
        expect(node.required).toContain(field)
      }
      expect(Object.keys(node.properties ?? {})).not.toContain('newSlug')
    })

    test('delete_list reports the deleted list as a list reference', () => {
      const node = DELETE_LIST_OUTPUT as unknown as SchemaNode
      for (const field of ['listType', 'slug', 'name', 'deletedFiles', 'trashDir']) {
        expect(node.required).toContain(field)
      }
    })

    test('the sync tools accept a representative report', async () => {
      // Typed against the tools' own result types, so a field the schema
      // requires but the report never carries is a compile error here rather
      // than a sample quietly written to match whatever the schema said.
      const deckSample: DeckSyncResult = {
        message: 'Synced 1 deck.',
        // The clause list beside the English sentence: what a client joins and
        // pluralizes in its own language instead of re-parsing the prose.
        summary: {
          clauses: [{ message: 'Synced 1 deck', messageKey: 'admin.api.deckSync.pulled' }],
        },
        report: {
          direction: 'pull',
          decks: [
            { name: 'Burn', status: 'synced', outcome: 'changed' },
            {
              name: 'Borrowed',
              status: 'skipped',
              reason: 'you do not own Archidekt deck 1',
              reasonKey: 'domain.sync.notDeckOwner',
              reasonParams: { deckId: '1' },
            },
            {
              name: 'Preview',
              status: 'synced',
              outcome: 'dry-run',
              reason: 'dry-run: +1 added, -0 removed, ~0 quantity changed',
              reasonKey: 'domain.sync.reasonDryRun',
              // Params nest: a list of clause references, rendered in one locale.
              reasonParams: {
                summary: {
                  list: [
                    {
                      messageKey: 'domain.sync.deckCounts',
                      messageParams: { direction: 'pull', added: 1, removed: 0, quantity: 0 },
                    },
                  ],
                  join: 'concat',
                },
              },
            },
            {
              name: 'Stax',
              status: 'synced',
              outcome: 'changed',
              // One of every card-change kind, so each `oneOf` arm is exercised.
              changes: [
                { kind: 'added', name: 'Sol Ring', quantity: 1, board: 'Main' },
                {
                  kind: 'removed',
                  name: 'Lightning Bolt',
                  quantity: 1,
                  board: 'Sideboard',
                  printing: { set: '2xm', collectorNumber: '117', finish: 'foil' },
                },
                { kind: 'quantity', name: 'Island', board: 'Main', from: 2, to: 3 },
                { kind: 'move', name: 'Island', quantity: 1, from: 'Main', to: 'Sideboard' },
                {
                  kind: 'printing',
                  name: 'Sol Ring',
                  board: 'Main',
                  from: {},
                  to: { set: 'lea', collectorNumber: '270' },
                },
                { kind: 'categories', name: 'Sol Ring', categories: ['Ramp'] },
              ],
            },
          ],
          failedCount: 0,
          unreadable: [],
          cancelled: false,
        },
      }
      expect(await validates(SYNC_DECKS_OUTPUT, deckSample)).toBe(true)
      // A change of no known kind matches no arm.
      expect(
        await validates(SYNC_DECKS_OUTPUT, {
          ...deckSample,
          report: {
            ...deckSample.report,
            decks: [
              {
                name: 'Stax',
                status: 'synced',
                outcome: 'changed',
                changes: [{ kind: 'swap', name: 'X' }],
              },
            ],
          },
        }),
      ).toBe(false)
      // An unreadable deck names its file and each line as a message, never a string.
      const unreadable = [
        {
          name: 'Stax',
          file: 'stax.md',
          warnings: [
            {
              message: 'line 3: Unrecognized token [jp]. (did you mean [ja]?)',
              messageKey: 'domain.card.line.atLine',
              messageParams: {
                line: 3,
                text: {
                  messageKey: 'domain.card.line.unknownToken',
                  messageParams: { token: '[jp]' },
                },
              },
            },
          ],
        },
      ]
      expect(
        await validates(SYNC_DECKS_OUTPUT, {
          ...deckSample,
          report: { ...deckSample.report, unreadable },
        }),
      ).toBe(true)
      for (const bad of [
        [{ ...unreadable[0], warnings: ['Skipped malformed line: junk'] }],
        [{ name: 'Stax', warnings: [] }],
      ]) {
        expect(
          await validates(SYNC_DECKS_OUTPUT, {
            ...deckSample,
            report: { ...deckSample.report, unreadable: bad },
          }),
        ).toBe(false)
      }
      // A push whose owned-deck list came back cut short says why, as a message;
      // the field is optional, and never a bare string.
      const ownedDecksIncomplete = {
        message:
          'Archidekt served a next-page link it had already served (…); stopped after 2 decks.',
        messageKey: 'domain.sync.archidekt.pageRepeated',
        messageParams: {
          url: 'https://archidekt.com/api/decks/curated/self/?page=2',
          decks: { messageKey: 'domain.count.decks', messageParams: { count: 2 } },
        },
      }
      expect(
        await validates(SYNC_DECKS_OUTPUT, {
          ...deckSample,
          report: { ...deckSample.report, ownedDecksIncomplete },
        }),
      ).toBe(true)
      expect(
        await validates(SYNC_DECKS_OUTPUT, {
          ...deckSample,
          report: { ...deckSample.report, ownedDecksIncomplete: ownedDecksIncomplete.message },
        }),
      ).toBe(false)
      expect(
        (SYNC_DECKS_OUTPUT as unknown as SchemaNode).properties?.report?.required,
      ).not.toContain('ownedDecksIncomplete')
      // An outcome outside the fixed set is not a report.
      expect(
        await validates(SYNC_DECKS_OUTPUT, {
          ...deckSample,
          report: {
            ...deckSample.report,
            decks: [{ name: 'Stax', status: 'synced', outcome: 'bogus' }],
          },
        }),
      ).toBe(false)

      const SOL_RING: CollectionSyncPrinting = {
        set: 'ltc',
        collectorNumber: '284',
        finish: 'nonfoil',
        condition: 'NM',
      }
      const collectionReport: CollectionSyncReport = {
        direction: 'push',
        into: null,
        dryRun: false,
        lists: [
          {
            name: 'Binder',
            status: 'synced',
            outcome: 'changed',
            added: 1,
            removed: 0,
            pending: 0,
            // One of every card-change kind, so each `oneOf` arm is exercised.
            changes: [
              { kind: 'added', name: 'Sol Ring', quantity: 1, printing: SOL_RING },
              { kind: 'added', via: 'csv', name: 'Mox', quantity: 1, printing: SOL_RING },
              { kind: 'removed', name: 'Sol Ring', quantity: 1, printing: SOL_RING },
              {
                kind: 'pending',
                name: 'Lightning Bolt',
                quantity: 2,
                printing: { ...SOL_RING, finish: 'foil', language: 'ja' },
              },
            ],
          },
        ],
        unlisted: [{ kind: 'removed', name: 'Island', quantity: 3, printing: SOL_RING }],
        failedCount: 0,
        errors: ['Failed to remove Island from Archidekt'],
        errorMessages: [
          {
            message: 'Failed to remove Island from Archidekt',
            messageKey: 'domain.sync.removeFromArchidektFailed',
            messageParams: { card: 'Island' },
          },
        ],
        unreadable: [],
        cancelled: false,
        unresolvedAmbiguity: false,
        ambiguous: [],
        localIncomplete: false,
        csv: null,
        totals: { added: 1, removed: 0, skipped: 0, pending: 0 },
      }
      const collectionSample: CollectionSyncResult = {
        message: 'Synced 1 list.',
        summary: {
          clauses: [{ message: 'Synced 1 list', messageKey: 'admin.api.collectionSync.totals' }],
        },
        report: collectionReport,
      }
      expect(await validates(SYNC_COLLECTION_OUTPUT, collectionSample)).toBe(true)
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: { ...collectionReport, unreadable },
        }),
      ).toBe(true)
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: {
            ...collectionReport,
            unreadable: [{ ...unreadable[0], warnings: ['Skipped malformed line: junk'] }],
          },
        }),
      ).toBe(false)
      // A run-level failure whose params nest three deep — a push the card-cache
      // check refused because the download hit another process's lock — is the
      // shape the report really carries, and the schema takes it.
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: {
            ...collectionReport,
            errors: ['Card cache download failed: … Nothing was pushed.'],
            errorMessages: [
              {
                message: 'Card cache download failed: … Nothing was pushed.',
                messageKey: 'domain.sync.nothingPushed',
                messageParams: {
                  message: {
                    messageKey: 'domain.cache.uploadRemedy',
                    messageParams: {
                      reason: {
                        messageKey: 'domain.cache.downloadFailed',
                        messageParams: {
                          error: {
                            messageKey: 'domain.cache.lockTimedOut',
                            messageParams: {
                              timeout: { durationMs: 300_000 },
                              holder: { messageKey: 'domain.cache.lockHolderUnknown' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        }),
      ).toBe(true)
      // A change of no known kind matches no arm, and `unlisted` holds removals only.
      const removed = { kind: 'removed', name: 'Island', quantity: 1, printing: SOL_RING }
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: {
            ...collectionReport,
            lists: [{ ...collectionReport.lists[0], changes: [{ ...removed, kind: 'swapped' }] }],
          },
        }),
      ).toBe(false)
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: { ...collectionReport, unlisted: [{ ...removed, kind: 'added' }] },
        }),
      ).toBe(false)
      // A run-level failure always carries its English.
      expect(
        await validates(SYNC_COLLECTION_OUTPUT, {
          ...collectionSample,
          report: {
            ...collectionReport,
            // The key and params of a real failure, with its English missing.
            errorMessages: [
              {
                messageKey: 'domain.sync.removeFromArchidektFailed',
                messageParams: { card: 'Island' },
              },
            ],
          },
        }),
      ).toBe(false)
    })
  })

  test('every admin-authored message advertises its localization pair', () => {
    // The response shape the admin API was widened to: `message`
    // stays rendered English and required — that is what an agent reads and it
    // never moves — while `messageKey`/`messageParams` ride beside it, optional,
    // for a client that renders in the reader's locale. A schema that advertised
    // `message` alone would be a schema a client cannot discover the key from.
    const keyed: JsonSchemaType[] = [
      CREATE_LIST_OUTPUT,
      RENAME_LIST_OUTPUT,
      DELETE_LIST_OUTPUT,
      REWRITE_HISTORY_OUTPUT,
      BUILD_SITE_OUTPUT,
      REFRESH_CACHE_OUTPUT,
      MOVE_SELECTED_CARDS_OUTPUT,
      REMOVE_SELECTED_CARDS_OUTPUT,
      MUTATION_OUTPUT,
      SET_CARD_ART_OUTPUT,
      IMPORT_CSV_OUTPUT,
      IMPORT_DECK_OUTPUT,
      IMPORT_CHANGE_BUNDLE_OUTPUT,
    ]
    for (const schema of keyed) {
      const node = schema as unknown as SchemaNode
      const properties = Object.keys(node.properties ?? {})
      for (const field of ['message', 'messageKey', 'messageParams']) {
        expect(properties).toContain(field)
      }
      // Required English, optional key: the pair is additive, never a new thing
      // a client must handle.
      expect(node.required).toContain('message')
      expect(node.required ?? []).not.toContain('messageKey')
      expect(node.required ?? []).not.toContain('messageParams')
    }

    // A sync run has no single key — its summary is a list of clauses — so the
    // structure rides as `summary` instead, and it is required: a client that
    // never sees it is a client stuck re-parsing English prose.
    for (const schema of [SYNC_DECKS_OUTPUT, SYNC_COLLECTION_OUTPUT]) {
      const node = schema as unknown as SchemaNode
      expect(node.required).toContain('summary')
      const clause = node.properties?.summary?.properties?.clauses?.items
      expect(Object.keys(clause?.properties ?? {})).toEqual([
        'message',
        'messageKey',
        'messageParams',
      ])
      expect(clause?.required).toEqual(['message'])
    }
    // The run-level flags a client branches on are always present, not optional
    // extras: dropping one from `required` is what would turn a real result into
    // a runtime schema failure.
    expect((SYNC_DECKS_OUTPUT as unknown as SchemaNode).properties?.report?.required).toContain(
      'cancelled',
    )
    const collectionReport = (SYNC_COLLECTION_OUTPUT as unknown as SchemaNode).properties?.report
    expect(collectionReport?.required).toContain('cancelled')
    expect(collectionReport?.required).toContain('unresolvedAmbiguity')
  })

  test('the tool-error payload is formalized, though it is never an outputSchema arm', async () => {
    // `isError` results skip output validation entirely, so this shape is
    // documented and pinned rather than attached to every tool. Built by the
    // real producer rather than a literal, so a change to how a conflict is
    // classified shows up here.
    expect(
      await validates(
        TOOL_ERROR_OUTPUT,
        toToolErrorPayload(apiErrorToMcp(409, { message: 'modified' })),
      ),
    ).toBe(true)
    expect(await validates(TOOL_ERROR_OUTPUT, { error: true, code: 'nope', message: 'x' })).toBe(
      false,
    )
  })
})
