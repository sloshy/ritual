import type { InputRequiredResult, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { tryClaimBuild, type BuildSiteResponse } from '../../admin/api/build-site'
import type { CacheRefreshResponse } from '../../admin/api/cache'
import type { SellRefreshResponse } from '../../admin/api/sell'
import type {
  CollectionSyncRequest,
  CollectionSyncRunResponse,
} from '../../admin/api/collection-sync'
import type { ConfigResponse } from '../../admin/api/config'
import type { DeckSyncRequest, DeckSyncRunResponse } from '../../admin/api/deck-sync'
import type { HistorySaveResponse } from '../../admin/api/history'
import type { ListDeleteResponse, ListRenameResponse } from '../../admin/api/list-lifecycle'
import { callApi, callApiData } from '../dispatch'
import { toolCallOptions } from '../progress'
import type { ListChangeNotifier } from '../notify'
import { outputSchemaFor, runTool, type RunToolOptions } from '../result'
import {
  clientSupportsElicitation,
  elicitRemovalAssignments,
  readRemovalAssignments,
} from '../removal-elicitation'
import { listTypeSchema, slugField } from '../schemas'
import type { TaskSupport } from '../tasks/runtime'
import type { OmitSuccess, UpdateConfigResult } from '../types'
import { CSV_UPLOAD_THRESHOLD } from '../../collection-sync/csv'
import { SYNC_CHANGE_FILTERS, SYNC_DIRECTIONS } from '../../sync/common'

/** `rename_list` result: the renamed list as it is now (`listType`, `slug`, `name`), its `oldSlug`, and both paths. */
export type RenameListResult = OmitSuccess<ListRenameResponse>

/** `delete_list` result: the list that is gone (`listType`, `slug`, `name`) and where its files went. */
export type DeleteListResult = OmitSuccess<ListDeleteResponse>

/** `rewrite_history` result: how many change sets were written, and the new `contentHash`. */
export type HistoryRewriteResult = OmitSuccess<HistorySaveResponse>

/** `build_site` result. */
export type BuildSiteResult = OmitSuccess<BuildSiteResponse>

/** `refresh_cache` result. */
export type CacheRefreshResult = OmitSuccess<CacheRefreshResponse>

/** `refresh_buylist` result. */
export type BuylistRefreshResult = OmitSuccess<SellRefreshResponse>

/** The success arm of a sync run — `callApi` throws on the failure arm. */
type SyncRunSuccess<T> = Extract<T, { success: true }>

/** `sync_decks` result: the run's per-deck report. */
export type DeckSyncResult = OmitSuccess<SyncRunSuccess<DeckSyncRunResponse>>

/** `sync_collection` result: the run's per-list report. */
export type CollectionSyncResult = OmitSuccess<SyncRunSuccess<CollectionSyncRunResponse>>

const newNameField = z.string().min(1).describe('New display name.')
const confirmNameField = z
  .string()
  .min(1)
  .describe(
    'Must exactly match the list’s current display name (its "# Title"), or the call fails.',
  )

const HISTORY_CONFLICT: RunToolOptions = {
  conflictRecovery:
    'Re-read the history with get_history, then re-apply your edits to the sets it returns.',
}

const changeSetSchema = z.object({
  timestamp: z.string().describe('ISO-8601 timestamp for the change set.'),
  lines: z
    .array(z.string())
    .min(1)
    .describe('Prose change lines, each starting with "- " (e.g. "- Added Sol Ring").'),
  events: z
    .array(z.record(z.string(), z.unknown()))
    .describe(
      'The set’s typed change events, one per line in the same order. Echo them back from ' +
        'get_history. Empty only for a prose-only set that had none.',
    ),
  trailing: z
    .array(z.string())
    .optional()
    .describe(
      'Hand-written non-change lines to preserve after this set’s change lines (must not start with "- " or "## ").',
    ),
})

// ── Wording shared by the two Archidekt sync tools ────────────────────
//
// sync_decks and sync_collection expose the same flags over the same
// vocabulary, so the prose describing them lives here once, parameterized by
// what each tool syncs. Only the descriptions are shared: the fields themselves
// are built per tool, since a tool’s raw input shape is its own.

const SYNC_DIRECTION_DESCRIPTION = '"pull" (Archidekt → local) or "push" (local → Archidekt).'

const SYNC_DRY_RUN_DESCRIPTION = 'Report what would sync without writing files or pushing changes.'

/**
 * `allowRemoveAll`, worded for what an empty source would empty (`"a deck"`,
 * `"the collection"`).
 */
function allowRemoveAllDescription(subject: string): string {
  return (
    `Sync ${subject} even when the side being copied from holds no cards (Archidekt on a ` +
    'pull, the local files on a push) while the other side holds some, where mirroring it would ' +
    `remove every card. Without it that is refused before anything is written (dry runs ` +
    'too): a deck fails with reasonKey domain.sync.emptyRemoteDeck / emptyLocalDeck; a ' +
    'collection run fails with report.errorMessages key domain.sync.emptyRemoteCollection / ' +
    'emptyLocalCollection and every list outcome not-run. An empty source far more often means a new or ' +
    'emptied account or the wrong deck than real data, so set it only when the user has ' +
    'confirmed they want everything removed (the CLI’s --allow-remove-all). only: ' +
    '"additions" removes nothing and is never refused.'
  )
}

/**
 * The `only` filter, worded for the thing whose diff it narrows (`"each deck"`,
 * `"the collection"`).
 */
function changeFilterDescription(subject: string): string {
  return (
    `Apply only one side of ${subject}’s diff, relative to the sync destination: ` +
    '"additions" applies new cards and quantity increases, "removals" applies ' +
    'removed cards and quantity decreases. Omit to apply every change.'
  )
}

/**
 * The `ignoreUnreadableLines` escape hatch, worded for what fails without it
 * (`"decks"`, `"collection lists"`). Both directions lose those lines — a pull
 * rewrites the file, and a push treats the file as the truth — which is why this
 * is the tool’s stand-in for the CLI’s `--yes` prompt.
 */
function ignoreUnreadableDescription(plural: string): string {
  return (
    `Sync ${plural} whose files contain lines the parser cannot read, losing those lines. ` +
    `Such ${plural} fail by default; check the failure reason and confirm with the user ` +
    'before setting this.'
  )
}

/**
 * Register the destructive / administrative tools. rename_list changes a list’s
 * file and slug; delete_list requires a matching `confirmName`; rewrite_history
 * replaces a change log wholesale; update_config persists configuration;
 * build_site, sync_decks, sync_collection, refresh_cache, and refresh_buylist
 * trigger longer-running operations (both sync tools also write to Archidekt).
 * All are flagged with the SDK’s destructiveHint so clients can gate or confirm
 * them. The four long ones (build_site, both syncs, refresh_cache) are enabled
 * on `tasks`: a client that declares the Tasks extension gets them as tasks.
 */
export function registerDestructiveTools(
  server: McpServer,
  notifier: ListChangeNotifier,
  tasks: TaskSupport,
): void {
  server.registerTool(
    'rename_list',
    {
      title: 'Rename list',
      description:
        'Rename a deck, collection, or wanted list (changes its display name, slug, and file ' +
        'path). Refused when another list of that type already resolves under the new name; ' +
        'changing only the capitalization or punctuation of this list’s own name is allowed.',
      inputSchema: z.object({ listType: listTypeSchema, slug: slugField, newName: newNameField }),
      outputSchema: outputSchemaFor<RenameListResult>('rename_list'),
      annotations: { destructiveHint: true },
    },
    async ({ listType, slug, newName }) =>
      runTool(async (): Promise<RenameListResult> => {
        const data = await callApiData<ListRenameResponse>(
          'POST',
          `/api/${listType}/${encodeURIComponent(slug)}/rename`,
          { newName },
        )
        notifier.notifyListsChanged()
        return data
      }),
  )

  server.registerTool(
    'delete_list',
    {
      title: 'Delete list',
      description:
        'Delete a deck, collection, or wanted list and every sidecar it has, moving the files ' +
        'into a trash folder in the workspace. confirmName must match its display name exactly; ' +
        'the deleted paths come back in deletedFiles and the trash folder in trashDir.',
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        confirmName: confirmNameField,
      }),
      outputSchema: outputSchemaFor<DeleteListResult>('delete_list'),
      annotations: { destructiveHint: true, idempotentHint: true },
    },
    async ({ listType, slug, confirmName }) =>
      runTool(async (): Promise<DeleteListResult> => {
        const data = await callApiData<ListDeleteResponse>(
          'DELETE',
          `/api/${listType}/${encodeURIComponent(slug)}`,
          { confirmName },
        )
        notifier.notifyListsChanged()
        return data
      }),
  )

  server.registerTool(
    'rewrite_history',
    {
      title: 'Rewrite change history',
      description:
        'Replace a list’s entire change log with the supplied sets (newest or oldest order is ' +
        'preserved as given). Only the .changes.md file is rewritten; the list itself is untouched. ' +
        'Sets you did not author should be echoed back exactly as get_history returned them, ' +
        'including each set’s `trailing` array, or the hand-written text it holds is deleted. ' +
        'Fails with code "conflict" when entries were recorded since that get_history call.',
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        sets: z.array(changeSetSchema).describe('The full set of change sets to write.'),
        contentHash: z
          .string()
          .describe('The contentHash get_history returned with the sets this rewrite is based on.'),
      }),
      outputSchema: outputSchemaFor<HistoryRewriteResult>('rewrite_history'),
      annotations: { destructiveHint: true },
    },
    async ({ listType, slug, sets, contentHash }) =>
      runTool(async (): Promise<HistoryRewriteResult> => {
        const data = await callApiData<HistorySaveResponse>(
          'POST',
          `/api/history/${listType}/${encodeURIComponent(slug)}/save`,
          { sets, contentHash },
        )
        return data
      }, HISTORY_CONFLICT),
  )

  server.registerTool(
    'update_config',
    {
      title: 'Update config',
      description:
        'Merge a partial Ritual configuration into the current one, for example admin git settings or any of the following keys. ' +
        'defaultLanguage: the canonical Scryfall code stamped on newly added cards, whose ' +
        'non-"en" values switch cache downloads to the much larger all-cards bulk. ' +
        'uiLocale: the unrelated interface language, a BCP-47 tag such as "de-AT" with no ' +
        'download cost; do not reach for defaultLanguage when the user asks to change the ' +
        'interface language. site.bannedPrintings: "SET:COLLECTOR" printings barred from auto-selection as a ' +
        "card's default printing. priceSources: which stores the sites offer prices from " +
        '(any of "tcgplayer", "cardmarket", "cardkingdom", "cardhoarder"; the sites offer only ' +
        'the currencies an enabled store quotes in, so MTGO tix needs "cardhoarder"; [] hides ' +
        'all site prices; enabling ' +
        'cardkingdom makes builds/servers download the Card Kingdom feed like sell mode does). ' +
        'defaultCategories: the global category vocabulary new lists suggest and order by. ' +
        'updateCheck: a boolean turning the CLI\'s daily "newer Ritual available" notice on or off. ' +
        'cacheDir: where the card cache is stored, absolute or workspace-relative ("" returns to ' +
        'the per-user cache every workspace shares; RITUAL_CACHE_DIR outranks it; changing it does ' +
        'not move the existing cache; a leading "~", a root, the home folder, the workspace or a ' +
        'list folder is refused). ' +
        'site.theme: the theme the built public site opens on (a built-in such as "izzet" or ' +
        '"boros-inverted", or a custom theme name from the custom theme JSON files listed in ' +
        'site.themeFiles, workspace-relative paths); build_site reads both. ' +
        'Nested "admin" fields merge; other top-level keys replace ("site" too), so send the ' +
        'whole site object read from get_config with your change applied. ' +
        'Unknown keys (top-level or nested in "admin") are rejected. Writing a key a session ' +
        'flag overrides (get_config reports these under overrides) persists the value but does ' +
        'not change what this running server operates with (e.g. under --sell-mode, sell mode ' +
        'stays on whatever site.sellMode you store). The "managed" block is Ritual bookkeeping: ' +
        'accepted so a full config read by get_config can be sent back, but ignored. ' +
        'Workspace migration is the `ritual migrate` CLI command, not an MCP tool.',
      inputSchema: z.object({
        config: z.record(z.string(), z.unknown()).describe('Partial RitualConfig object to merge.'),
      }),
      outputSchema: outputSchemaFor<UpdateConfigResult>('update_config'),
      annotations: { destructiveHint: true },
    },
    async ({ config }) =>
      runTool(async (): Promise<UpdateConfigResult> => {
        const data = (await callApi('PUT', '/api/config', config)) as ConfigResponse
        return {
          config: data.config,
          ...(data.gitWarning === undefined ? {} : { gitWarning: data.gitWarning }),
        }
      }),
  )

  const buildSite = server.registerTool(
    'build_site',
    {
      title: 'Build site',
      description:
        'Rebuild the public static site from the current lists. Runs asynchronously in a child ' +
        'process and publishes atomically, so an interrupted build never leaves a broken site. ' +
        'It opens on the configured site.theme and loads site.themeFiles (see update_config). ' +
        "It runs with the server's --refresh mode, ask answered as auto (it cannot prompt), so " +
        'by default it may download the card cache (about 80 MB), fresh prices and tags the ' +
        'build needs; a server started with --refresh never downloads nothing. ' +
        'Emits progress notifications when the call supplies a progressToken, and honours ' +
        'cancellation.',
      inputSchema: z.object({}),
      outputSchema: outputSchemaFor<BuildSiteResult>('build_site'),
      annotations: { destructiveHint: true },
    },
    async (_args, ctx) =>
      runTool(async (): Promise<BuildSiteResult> => {
        const data = await callApiData<BuildSiteResponse>(
          'POST',
          '/api/build-site',
          undefined,
          toolCallOptions(ctx),
        )
        return data
      }),
  )
  tasks.enable('build_site', buildSite, () => {
    // Claimed before the task exists, so a task is never answered for a build
    // the route would then refuse; the route runs on (and releases) the claim.
    const claim = tryClaimBuild()
    return claim && { buildClaim: claim, release: claim.release }
  })

  const syncDecks = server.registerTool(
    'sync_decks',
    {
      title: 'Sync decks with Archidekt',
      description:
        'Sync Archidekt-linked decks: "pull" applies remote changes to the local deck files ' +
        '(recording them in each changelog; new copies of a card join a line only when it has ' +
        'no label, tags, condition, language, note or custom art of its own, else start one), "push" sends local changes to decks you own on ' +
        'Archidekt. Both directions diff per board (Commander, Main, Sideboard, Maybeboard) ' +
        'and always move a card that sits on a different board on each side, keeping the ' +
        'local line (and its ID) or the Archidekt entry rather than removing and re-adding ' +
        'it, but never onto a board already holding the card, where the copies are a quantity ' +
        'change instead. The "only" filter never drops a move (a move adds and removes no ' +
        'copies); each deck entry that moved cards carries boardMoves. Omit decks to sync every ' +
        'linked deck. Each deck entry with changes carries changes: every card change the run ' +
        'applied (or would apply on a dry run), narrowed by only: added, removed, quantity, ' +
        'move, printing and categories entries, discriminated by kind. It lists what went ' +
        'through; when the push itself failed (nothing was sent), what it attempted; when only the ' +
        'deck file could not be updated, the deck is failed though its changes were sent. The ' +
        'deck’s reason says which. ' +
        'A push whose remote deck changed ' +
        'since that deck’s recorded lastSynced fails rather than reverting those remote edits. ' +
        'Pull first, or pass force: true to overwrite them. Returns a per-deck report; ' +
        'a run with failures still reports success, so check report.failedCount. Branch on ' +
        'each deck’s outcome (changed, unchanged, dry-run, cancelled; absent on a failure or ' +
        'another kind of skip), never on its reason, which is English prose. ' +
        'A push whose list of owned decks Archidekt stopped serving part way carries ' +
        'report.ownedDecksIncomplete (a message saying why); a deck missing from that list is ' +
        'then skipped as domain.sync.ownershipUnknown rather than as a deck you do not own. ' +
        'Emits one progress notification per deck when the call supplies a progressToken, ' +
        'and honours cancellation between decks: the deck in flight finishes, the rest are ' +
        'reported skipped with outcome cancelled, and report.cancelled is true.',
      inputSchema: z.object({
        direction: z.enum(SYNC_DIRECTIONS).describe(SYNC_DIRECTION_DESCRIPTION),
        decks: z
          .array(z.string().min(1))
          .optional()
          .describe('Deck slugs or names; omit to sync every Archidekt-linked deck.'),
        dryRun: z.boolean().optional().describe(SYNC_DRY_RUN_DESCRIPTION),
        ignoreUnreadableLines: z
          .boolean()
          .optional()
          .describe(ignoreUnreadableDescription('decks')),
        only: z.enum(SYNC_CHANGE_FILTERS).optional().describe(changeFilterDescription('each deck')),
        allowRemoveAll: z.boolean().optional().describe(allowRemoveAllDescription('a deck')),
        force: z
          .boolean()
          .optional()
          .describe(
            'Push a deck whose remote copy changed since the remote updatedAt its last sync ' +
              'recorded (sourceUpdatedAt), overwriting those remote changes. Without it such a ' +
              'deck fails; a pull of that deck records the new baseline, even when it finds no ' +
              'card changes, after which the push succeeds. Ignored on a pull.',
          ),
        syncPrintings: z
          .boolean()
          .optional()
          .describe(
            'Also sync each card’s exact printing: set, collector number, and foil/etched ' +
              'finish (the CLI’s --sync-printings). Off by default, the diff compares names and ' +
              'quantities only. With it, a card held at several printings at once is reconciled ' +
              'printing by printing: copies are added, removed, or re-pinned so both sides hold ' +
              'the same printings in the same quantities. A local line naming no printing pushes ' +
              'nothing; a stated finish the printing does not offer on Archidekt fails that ' +
              'deck. The "only" filter does not apply to printing updates. Each deck’s report ' +
              'entry then carries printingsChanged; without the flag, a deck whose printings ' +
              'disagree between the two sides carries printingsUnaligned instead and its ' +
              'printings are left alone.',
          ),
        syncCategories: z
          .boolean()
          .optional()
          .describe(
            'Also sync each card’s categories: its role in the deck, such as Ramp or ' +
              'Removal (the CLI’s --sync-categories). Off by default. A pull makes the local ' +
              'categories file hold Archidekt’s categories for every card; a push makes each ' +
              'Archidekt card hold the local ones beside the board category of the board it ends ' +
              'up on (Commander, Sideboard, Maybeboard). Archidekt categories that name a board ' +
              'always decide the card’s section and are never categories. A push from a deck with no local ' +
              'categories leaves Archidekt’s alone. Each deck’s report entry then carries ' +
              'categoriesChanged.',
          ),
      }),
      outputSchema: outputSchemaFor<DeckSyncResult>('sync_decks'),
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (
      {
        direction,
        decks,
        dryRun,
        ignoreUnreadableLines,
        only,
        allowRemoveAll,
        force,
        syncPrintings,
        syncCategories,
      },
      ctx,
    ) => {
      // Typed against the endpoint's own contract, so a field renamed on either
      // side is a compile error here rather than an option silently dropped on
      // the way to the handler (which ignores keys it does not know) — the same
      // reason `sync_collection` below builds its body this way.
      const body: Partial<DeckSyncRequest> = {
        direction,
        decks,
        dryRun,
        ignoreUnreadableLines,
        only,
        allowRemoveAll,
        force,
        syncPrintings,
        syncCategories,
      }
      return runTool(async (): Promise<DeckSyncResult> => {
        const data = await callApiData<SyncRunSuccess<DeckSyncRunResponse>>(
          'POST',
          '/api/deck-sync',
          body,
          toolCallOptions(ctx),
        )
        return data
      })
    },
  )
  tasks.enable('sync_decks', syncDecks)

  const syncCollection = server.registerTool(
    'sync_collection',
    {
      title: 'Sync collection with Archidekt',
      description:
        'Sync collection lists with the signed-in Archidekt account’s collection: "pull" adds ' +
        'and removes local card lines (recording them in each changelog), "push" reshapes the ' +
        'remote records to match the local lists. An account has ONE collection while Ritual ' +
        'has many collection lists, so a run compares the union of the lists in scope against ' +
        'the whole remote collection. A pull that must take only SOME of a printing’s copies ' +
        'when they are held in several lists cannot know which list lost the card. Without a ' +
        'decision (removalPriority or removalAssignments) such a run ASKS: when the client ' +
        'declares the elicitation capability the call returns input_required with one form ' +
        'per ambiguous removal (how many copies each list gives up), and the answers rerun ' +
        'the sync with them; a client that cannot be asked gets the report back with ' +
        'unresolvedAmbiguity: true instead, having written nothing at all, not even the ' +
        'account’s lastSynced. report.ambiguous lists every ambiguity the planner found ' +
        'whether or not a strategy went on to place them, so read report.unresolvedAmbiguity ' +
        `to tell a run that stopped on them from a resolved one. A push adding more than ${CSV_UPLOAD_THRESHOLD} new printings likewise ` +
        'fails without pushing anything unless csv: true lets it upload them as one CSV import ' +
        '(report.csv then says what that import did). Each list entry with changes carries ' +
        'changes: every card it gained or lost (added, with via: "csv" when the CSV import ' +
        'created it, or removed), narrowed by only; the list’s counts are its totals. It ' +
        'lists what went through; a card whose write failed is left out and the list’s reason ' +
        'says so. On a push a card held in several lists is one key, listed under each with ' +
        'the key’s whole quantity. A push’s removals of cards no list holds any more are in ' +
        'report.unlisted. Returns a per-list report; a run with ' +
        'failures still reports success, so check report.failedCount and report.errors. Branch on each list’s ' +
        'outcome (changed, unchanged, dry-run, cancelled, or not-run for a list a ' +
        'refused run never reached; absent on a failure or another kind of skip), never on ' +
        'its reason, which is English prose. Emits one progress ' +
        'notification per list when the call supplies a progressToken, and honours ' +
        'cancellation between lists (the list in flight finishes, the rest are reported ' +
        'skipped with outcome cancelled, report.cancelled is true, and no lastSynced is ' +
        'recorded).',
      inputSchema: z.object({
        direction: z.enum(SYNC_DIRECTIONS).describe(SYNC_DIRECTION_DESCRIPTION),
        lists: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'Collection list slugs or names to scope the local side to; omit to compare every ' +
              'collection list. The remote side is always the whole Archidekt collection, so ' +
              'naming a subset declares that those lists are what it mirrors: cards held ' +
              'only in unnamed lists read as absent. Pair it with only: "additions" when the ' +
              'named lists do not hold the whole collection.',
          ),
        dryRun: z.boolean().optional().describe(SYNC_DRY_RUN_DESCRIPTION),
        ignoreUnreadableLines: z
          .boolean()
          .optional()
          .describe(ignoreUnreadableDescription('collection lists')),
        only: z
          .enum(SYNC_CHANGE_FILTERS)
          .optional()
          .describe(changeFilterDescription('the collection')),
        allowRemoveAll: z
          .boolean()
          .optional()
          .describe(allowRemoveAllDescription('the collection')),
        into: z
          .string()
          .min(1)
          .optional()
          .describe(
            'Collection list a pull adds new cards to, created if it does not exist. A name TWO ' +
              'lists answer to fails the run before anything is fetched or written. Defaults ' +
              'to the collectionSync.pullTarget config key ("Inbox" unless configured). A push ' +
              'ignores it, because it writes nothing locally.',
          ),
        removalPriority: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'Collection lists an ambiguous removal may take copies from, IN PRIORITY ORDER: ' +
              'copies come only from these lists, walking them in the order given. Names are ' +
              'matched exactly (never by the substring rule), and an unknown one fails the run. ' +
              'It applies to ambiguous removals only: taking every copy of a printing, or ' +
              'copies held in a single list, never needs it. A priority that cannot cover a ' +
              'removal fails the run and writes nothing, so ask the user which binders may ' +
              'lose cards rather than guessing. Given, the tool never elicits. A push ignores it.',
          ),
        removalAssignments: z
          .array(
            z.object({
              key: z.string().min(1).describe('The removal’s key, as report.ambiguous gives it.'),
              choices: z
                .array(
                  z.object({
                    list: z.string().min(1).describe('A collection list holding copies.'),
                    copies: z
                      .number()
                      .int()
                      .min(1)
                      // Bounded like every other count, so the advertised schema
                      // shows a ceiling an agent can read rather than MAX_SAFE_INTEGER.
                      .max(10_000)
                      .describe('Copies that list gives up.'),
                  }),
                )
                .min(1),
            }),
          )
          .optional()
          .describe(
            'An explicit decision per ambiguous removal: which lists lose copies and how many ' +
              'each (what a previous run’s report.ambiguous asked about, or what the user ' +
              'answered an elicitation with). Validated against the ambiguity the run finds: a ' +
              'list holding no copies, or counts that do not add up to the removal’s quantity, ' +
              'fail the run and write nothing. Cannot be combined with removalPriority. A push ' +
              'ignores it.',
          ),
        csv: z
          .boolean()
          .optional()
          .describe(
            'Send a push’s NEW cards to Archidekt as one CSV import (rows built from the local ' +
              'Scryfall cache) instead of resolving and creating them one at a time. Adding a ' +
              `printing costs a search plus a create, so a push with more than ${CSV_UPLOAD_THRESHOLD} ` +
              'new printings and no csv: true FAILS before writing anything remote rather than ' +
              'spending that many paced requests, because there is nobody to prompt over MCP. Set it for ' +
              'any large push (a dry run never needs it: it reports the upload it would make). ' +
              'The rows come from the local Scryfall cache, so an empty or day-old cache is ' +
              'refreshed automatically before the upload is built (there is nobody to ask). ' +
              'report.csv then says what the import did, including rows Archidekt refused. ' +
              'Quantity changes and removals are never sent in the CSV, and a pull ignores the field. ' +
              'Writing the CSV to a file instead of pushing it is CLI-only (--csv-file).',
          ),
      }),
      outputSchema: outputSchemaFor<CollectionSyncResult>('sync_collection'),
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (
      {
        direction,
        lists,
        dryRun,
        ignoreUnreadableLines,
        only,
        allowRemoveAll,
        into,
        removalPriority,
        removalAssignments,
        csv,
      },
      ctx,
    ) => {
      // A retried call carries the user's answers to the forms the previous
      // round asked; they become the assignments the route takes. Declined
      // forms leave the call without a decision, and the run then reports the
      // ambiguity exactly as it would for a client that could not be asked.
      const elicited = readRemovalAssignments(ctx.mcpReq.inputResponses)
      // Typed against the endpoint's own contract, so a field renamed on either
      // side is a compile error here rather than an option silently dropped on the
      // way to the handler (which ignores keys it does not know).
      const body: Partial<CollectionSyncRequest> = {
        direction,
        lists,
        dryRun,
        ignoreUnreadableLines,
        only,
        allowRemoveAll,
        into,
        removalPriority,
        removalAssignments:
          elicited.kind === 'assignments' ? elicited.assignments : removalAssignments,
        csv,
      }
      return runTool(async (): Promise<CollectionSyncResult | InputRequiredResult> => {
        const data = await callApiData<SyncRunSuccess<CollectionSyncRunResponse>>(
          'POST',
          '/api/collection-sync',
          body,
          toolCallOptions(ctx),
        )
        // Ask only on the first round, only when the caller left the decision
        // open, and only a client that can answer. A second unresolved round
        // (answers the engine refused) reports rather than asking again, so a
        // client can never be walked in a circle.
        const undecided = removalPriority === undefined && removalAssignments === undefined
        if (
          data.report.unresolvedAmbiguity &&
          undecided &&
          elicited.kind === 'none' &&
          clientSupportsElicitation(server, ctx)
        ) {
          return elicitRemovalAssignments(data.report.ambiguous)
        }
        return data
      })
    },
  )
  tasks.enable('sync_collection', syncCollection)

  const refreshCache = server.registerTool(
    'refresh_cache',
    {
      title: 'Refresh card cache',
      description:
        'Refresh the local Scryfall card cache (downloads bulk card data and oracle/art tags; ' +
        'may take a while). Fails with an error when the download or ingest fails. Emits ' +
        'progress notifications when the call supplies a progressToken, and honours ' +
        'cancellation: the download stops, the previous cache is left untouched, and the call ' +
        'answers with a tool error saying it was cancelled.',
      inputSchema: z.object({}),
      outputSchema: outputSchemaFor<CacheRefreshResult>('refresh_cache'),
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (_args, ctx) =>
      runTool(async (): Promise<CacheRefreshResult> => {
        const data = await callApiData<CacheRefreshResponse>(
          'POST',
          '/api/cache/refresh',
          undefined,
          toolCallOptions(ctx),
        )
        return data
      }),
  )
  tasks.enable('refresh_cache', refreshCache)

  server.registerTool(
    'refresh_buylist',
    {
      title: 'Refresh Card Kingdom buylist',
      description:
        'Download the Card Kingdom pricelist feed (~70 MB) when the cached copy is stale ' +
        '(older than a day) or missing; force redownloads regardless. get_sell_report reads ' +
        'strictly from this cache, so run this first when it errors or looks out of date. ' +
        'Gated like get_sell_report: with site.sellMode off, no "cardkingdom" in priceSources, ' +
        'and no --sell-mode flag on this server, this tool errors "Not found". refresh_cache ' +
        'never refreshes the buylist; only this tool and `ritual cache preload-all` do.',
      inputSchema: z.object({
        force: z
          .boolean()
          .optional()
          .describe('Redownload even when the cached feed is still fresh.'),
      }),
      outputSchema: outputSchemaFor<BuylistRefreshResult>('refresh_buylist'),
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async ({ force }) =>
      runTool(async (): Promise<BuylistRefreshResult> => {
        const data = await callApiData<SellRefreshResponse>(
          'POST',
          `/api/sell/refresh${force === true ? '?force=true' : ''}`,
        )
        return data
      }),
  )
}
