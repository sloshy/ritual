import { ProtocolError, ProtocolErrorCode, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  createAddChange,
  createChangeId,
  createRemoveChange,
  createSetPrintingChange,
  type CardChange,
  type CategoryChange,
  type ChangeEvent,
} from '../../changes/change-event'
import { parseChangeBundle } from '../../changes/change-bundle'
import { changeProblemMessage } from '../../changes/change-problem-message'
import {
  isToSectionInvalid,
  toSectionDeckOnlyMessage,
  type RemoveCommitItem,
  type RemoveCommitRequest,
  type SelectedMoveItem,
  type SelectedMoveRequest,
} from '../../admin/api/move'
import type { CardArtSaveRequest, CardArtSaveResponse } from '../../admin/api/art'
import type { DeckCreateRequest } from '../../admin/api/deck-create'
import type { BundleImportResponse } from '../../admin/api/import-changes'
import type { ImportCsvRequest, ImportCsvResponse } from '../../admin/api/import-csv'
import { CSV_FIELDS } from '../../importers/csv'
import type { ImportDeckResponse } from '../../admin/api/import-deck'
import type { ListCreateResponse } from '../../admin/api/list-lifecycle'
import type {
  DeckMetadataRequest,
  FlatListMetadataRequest,
  MetadataResponse,
} from '../../admin/api/metadata'
import type { MoveCommitResponse, RemoveCommitResponse } from '../../admin/api/move'
import type { GitWarningFields } from '../../admin/api/save-helpers'
import { callApi, callApiData } from '../dispatch'
import type { ListChangeNotifier } from '../notify'
import { applyMutation, type MutationResult } from '../mutations'
import { outputSchemaFor, runTool } from '../result'
import type { ListType } from '../../list/list-type'
import type { OmitSuccess } from '../types'
import {
  cardIdField,
  cardIdTargetField,
  cardNameField,
  collectorNumberField,
  conditionField,
  conditionSchema,
  conditionUpdateField,
  conditionUpdateSchema,
  cardLabelSchema,
  copyIndexField,
  deckFormatSchema,
  finishField,
  finishSchema,
  cardTagSchema,
  cardCategorySchema,
  categoriesField,
  categoryOrderField,
  labelsOverrideField,
  labelsUpdateField,
  tagsField,
  languageField,
  languageSchema,
  listImageSchema,
  listTypeSchema,
  quantityField,
  refineDeckOnlyFormat,
  refineLabelsForListType,
  sectionField,
  setField,
  slugField,
} from '../schemas'

/** `create_list` result: the new list's slug. */
export type CreateListResult = OmitSuccess<ListCreateResponse>

/** `import_deck` result: the deck that was written. */
export type ImportDeckResult = OmitSuccess<ImportDeckResponse>

/** `import_csv` result: rows imported, plus any that failed validation. */
export type ImportCsvResult = OmitSuccess<ImportCsvResponse>

/** `import_change_bundle` result: what each list in the bundle applied. */
export type ImportChangeBundleResult = OmitSuccess<BundleImportResponse>

/**
 * `set_list_metadata` result. The handler's `contentHash` is dropped: it is an
 * optimistic-concurrency token for a client that supplies one, and this tool takes none.
 */
export interface ListMetadataResult extends GitWarningFields {
  slug: string
  frontMatter: Record<string, unknown>
}

/** `set_card_art` result: the reference the card now carries, or `null`. */
export type SetCardArtResult = Omit<OmitSuccess<CardArtSaveResponse>, 'listNumbered'>

/** `move_selected_cards` result: what the batch moved, skipped, and dropped. */
export type MoveSelectedResult = OmitSuccess<MoveCommitResponse>

/** `remove_selected_cards` result: what the batch removed and skipped. */
export type RemoveSelectedResult = OmitSuccess<RemoveCommitResponse>

/**
 * `POST /api/import-deck` body as the MCP tool builds it. Looser than the
 * handler's `ImportDeckRequest` union on purpose: the tool schema leaves
 * `url`/`content` optional so a missing one surfaces as the handler's own
 * 400 rather than a schema rejection with less context. `syncPrintings` is
 * forwarded on the text branch too, deliberately: a text-mode call that
 * carries it gets the handler's explanation of why it does not apply,
 * instead of the tool silently dropping the field.
 */
type ImportDeckBody = {
  mode: 'url' | 'text'
  url?: string
  content?: string
  name?: string
  overwrite?: boolean
  syncPrintings?: boolean
}

/**
 * How the batch tools address one entry that already exists: the list holding
 * it, the card's exact name, its `&N` id, and the copy index that pins one copy
 * of a deck line. `get_list` and `find_cards` report the id of every entry that
 * can be moved or removed: an item without one is skipped, as is one whose id
 * belongs to a card of another name. An id the list file does not hold yet needs
 * the `contentHash` both report with it.
 *
 * Shared by `move_selected_cards`' source half and every `remove_selected_cards`
 * item, which is also why {@link toEntryTarget} exists: the two schemas and the
 * one mapping onto the admin routes' spelling have to move together.
 */
const entryTargetFields = {
  listType: listTypeSchema.describe('List type of the entry.'),
  slug: slugField.describe('Slug of the list holding the entry.'),
  cardName: cardNameField.describe('Exact card name of the entry.'),
  cardId: cardIdField.describe(
    'The entry’s persistent card ID (the &N suffix), as get_list or find_cards reports it. An item ' +
      'without it, or whose id belongs to another card than cardName, is skipped.',
  ),
  copyIndex: copyIndexField,
  contentHash: z
    .string()
    .optional()
    .describe(
      'Only for an entry whose line had no &N in its file when you read it: the contentHash of its ' +
        'find_cards row, or the one get_list reports under unnumbered. The item is skipped without ' +
        'it, or when the list has changed since; read the list again then. Omit it otherwise.',
    ),
}

/** An entry-addressing item as {@link entryTargetFields} parses one. */
export interface EntryTargetInput {
  listType: ListType
  slug: string
  cardName: string
  cardId?: number
  copyIndex?: number
  contentHash?: string
}

/**
 * Project the tool vocabulary onto the admin routes' (`listSlug`/`name`), which
 * `move_selected_cards` and `remove_selected_cards` both need and both used to
 * write out.
 */
export function toEntryTarget(item: EntryTargetInput): RemoveCommitItem {
  return {
    listType: item.listType,
    listSlug: item.slug,
    name: item.cardName,
    cardId: item.cardId,
    copyIndex: item.copyIndex,
    contentHash: item.contentHash,
  }
}

/**
 * One card move: an {@link entryTargetFields} source plus a destination list and
 * optional printing overrides applied on arrival.
 */
const moveItemSchema = z
  .object({
    ...entryTargetFields,
    toListType: listTypeSchema.describe('Destination list type.'),
    toSlug: z.string().min(1).describe('Destination list slug.'),
    toSection: z
      .string()
      .min(1)
      .optional()
      .describe('Destination deck section (deck destinations only; created when missing).'),
    set: setField,
    collectorNumber: collectorNumberField,
    finish: finishSchema.optional().describe('Override the finish on arrival.'),
    condition: conditionSchema.optional().describe('Override the condition on arrival.'),
    language: languageSchema
      .optional()
      .describe('Override the language on arrival ("en" = English).'),
  })
  .superRefine((val, ctx) => {
    if (isToSectionInvalid(val.toSection, val.toListType)) {
      ctx.addIssue({ code: 'custom', message: toSectionDeckOnlyMessage().message })
    }
  })

/** One card removal: an {@link entryTargetFields} target and nothing else. */
const removeItemSchema = z.object(entryTargetFields)

/**
 * A custom-art reference, exactly as `PUT /api/art/:type/:slug` takes one:
 * either a file under the configured art directory or an image URL, or `null`
 * to clear the card's art.
 *
 * Each arm is strict so a value carrying both keys is refused here rather than
 * parsed as whichever arm matched first — the route refuses it too, and the two
 * must agree.
 */
const cardArtSchema = z
  .union([
    z.strictObject({
      file: z
        .string()
        .min(1)
        .describe(
          'Image path relative to the configured art directory (the artDir config key), e.g. ' +
            '"proxies/sol-ring.jpg". Forward slashes; it may not escape that directory; it must ' +
            'end in .avif, .gif, .jpeg, .jpg, .png or .webp (the extensions the art route ' +
            'serves); and the file must already exist. Ritual never uploads or downloads art.',
        ),
    }),
    z.strictObject({
      url: z
        .string()
        .url()
        .describe(
          'http(s) URL of the image. Referenced verbatim; never downloaded or cached, and ' +
            'never extension-checked: the browser decides what it can render.',
        ),
    }),
    z.null(),
  ])
  .describe('The art to record, or null to clear whatever the card carries.')

/**
 * Fields shared by every card-level change in `apply_changes` that *targets* an
 * existing entry. The `add` branch spells its fields out instead: `cardId` is a
 * targeting field, and an add has nothing to target — and the three category
 * branches share none of it, since a category is keyed by card *name* or by the
 * list itself.
 *
 * A change's `id` and `timestamp` are deliberately absent: they are bookkeeping
 * the server generates, an agent has nothing better to put there, and the union
 * below expands to eight fully-written-out branches — so every field here costs
 * eight copies in the advertised schema.
 */
const changeBase = {
  cardName: cardNameField,
  cardId: cardIdField,
}

/**
 * The {@link ChangeEvent} actions `apply_changes` accepts. Cross-list moves
 * (`move-from`/`move-to`) belong to `move_selected_cards` and are rejected here;
 * *section*-structural events are not agent-facing. The three category actions
 * are, and two of them (`rename-category`, `set-category-order`) target the list
 * rather than a card, which makes this the one tool that takes a card-less
 * change.
 */
const applyChangeSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add'),
    // No `cardId`: an id identifies an entry that already exists, and an add is
    // the one change that creates one. The server allocates the new entry's id.
    cardName: cardNameField,
    set: setField,
    collectorNumber: collectorNumberField,
    finish: finishSchema.optional(),
    condition: conditionSchema.optional(),
    language: languageField,
    labels: labelsOverrideField,
    tags: tagsField,
    section: sectionField,
  }),
  z.object({
    action: z.literal('remove'),
    ...changeBase,
    set: setField,
    collectorNumber: collectorNumberField,
    finish: finishSchema.optional(),
    condition: conditionSchema.optional(),
    language: languageSchema
      .optional()
      .describe('Match only entries with this language ("en" matches bare lines).'),
  }),
  z.object({
    action: z.literal('set-finish'),
    ...changeBase,
    finish: finishSchema.describe(
      'The new finish. "foil"/"etched" require the entry to pin a printing, so set the ' +
        'printing first (a set-printing change earlier in the same batch counts). ' +
        '"nonfoil" always applies, and is how a finish token is cleared.',
    ),
  }),
  z.object({
    action: z.literal('set-printing'),
    ...changeBase,
    set: setField,
    collectorNumber: collectorNumberField,
    finish: finishSchema.optional(),
    // The only branch that accepts the `NONE` clear sentinel: an `add` records a
    // grade and has none to clear, and a `remove` matches on one.
    condition: conditionUpdateSchema.optional(),
    language: languageSchema
      .optional()
      .describe('Set the language along with the printing; omit to leave it alone.'),
  }),
  z.object({
    action: z.literal('set-language'),
    ...changeBase,
    language: languageSchema.describe(
      'The new language. "en" clears the line’s token (a bare line means English).',
    ),
  }),
  z.object({
    action: z.literal('set-note'),
    ...changeBase,
    note: z.string().describe('Note text. Empty string clears the note.'),
  }),
  z.object({
    action: z.literal('set-label'),
    ...changeBase,
    labels: labelsUpdateField,
  }),
  z.object({
    action: z.literal('add-tag'),
    ...changeBase,
    tag: cardTagSchema.describe('The tag to put on the card, without its "#".'),
  }),
  z.object({
    action: z.literal('remove-tag'),
    ...changeBase,
    tag: cardTagSchema.describe('The tag to take off the card, without its "#".'),
  }),
  z.object({ action: z.literal('set-commander'), ...changeBase }),
  z.object({ action: z.literal('unset-commander'), ...changeBase }),
  z.object({
    action: z.literal('set-section'),
    ...changeBase,
    section: z.string().min(1).describe('Target section (created when missing).'),
  }),
  z.object({
    action: z.literal('set-categories'),
    // No `cardId`: categories are keyed by card NAME — one assignment covers
    // every line of that name — so an id would name a line the sidecar does not
    // address. The save route refuses one too.
    cardName: cardNameField,
    categories: categoriesField,
  }),
  z.object({
    action: z.literal('rename-category'),
    category: cardCategorySchema.describe('The category to rename.'),
    newCategory: cardCategorySchema.describe('Its new name; every card using it is rewritten.'),
  }),
  z.object({
    action: z.literal('set-category-order'),
    order: categoryOrderField,
  }),
])

/** The `contentHash` of a single-list edit: needed by one kind of `cardId` only. */
const unnumberedHashField = z
  .string()
  .optional()
  .describe(
    'Only when a cardId is one get_list reports under unnumbered (its line has no &N in the file ' +
      'yet): the contentHash reported there. The call fails without it, or when the list has ' +
      'changed since; read the list again then. Omit it otherwise.',
  )

type ApplyChangeInput = z.infer<typeof applyChangeSchema>

/** True only when `A` and `B` are mutually assignable (i.e. the same union). */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// Compile-time exhaustiveness: every card-level ChangeEvent action must be either
// covered by applyChangeSchema or intentionally rejected here (the cross-list moves
// belong to move_selected_cards). A new card-level action added to change-event makes the
// Exclude<> below stop matching and fails this line until the action is classified.
void (true satisfies SameUnion<
  Exclude<CardChange['action'], ApplyChangeInput['action']>,
  'move-from' | 'move-to'
>)

// The three category actions are agent-facing too, and `CardChange` cannot
// enforce them: a name-keyed or list-level event is not a card-line change, so
// it is deliberately outside that union. A fourth category action fails this
// line until `applyChangeSchema` classifies it.
void (true satisfies SameUnion<
  Exclude<CategoryChange['action'], ApplyChangeInput['action']>,
  never
>)

/** Stamp the id and timestamp a change carries, yielding a full {@link ChangeEvent}. */
function toChangeEvent(input: ApplyChangeInput): ChangeEvent {
  return { ...input, id: createChangeId(), timestamp: Date.now() }
}

/**
 * Register the write tools: creating lists, importing decks/CSV/change bundles,
 * deck metadata, the common single-card edits (add/remove/set-printing), one
 * card's custom art, the batch `apply_changes` primitive, and cross-list
 * `move_selected_cards` / `remove_selected_cards`. Card edits go through
 * {@link applyMutation}, which loads then saves inside the one call so the agent
 * never manages content hashes; `set_card_art` writes a sidecar instead, which
 * is why it is not one of them.
 *
 * Note, section, and commander edits have no tool of their own: they are
 * `apply_changes` actions. `add_card`/`remove_card`/`set_card_printing` keep
 * theirs because a flat schema beats a tagged union for the common case, which
 * those three are and the others are not.
 *
 * Most of these are additive, but `import_deck` and `import_csv` can replace an
 * existing list of the same name, and `import_change_bundle`/`apply_changes` can remove
 * cards in bulk, so those carry the SDK's `destructiveHint` — the hint reflects
 * what the tool is capable of, not what its default mode does.
 */
export function registerWriteTools(server: McpServer, notifier: ListChangeNotifier): void {
  server.registerTool(
    'create_list',
    {
      title: 'Create list',
      description:
        'Create a new, empty deck, collection, or wanted list. A deck starts with the sections ' +
        'its format expects: `## Commander` then `## Main` for a format with a command zone ' +
        '(commander, oathbreaker, brawl, the Commander variants), otherwise `## Main`. Refused when a list of that ' +
        'type already exists under a name that resolves the same way (list names match ' +
        'ignoring case, accents, hyphens/underscores, apostrophes, and filename-illegal ' +
        'punctuation like `:`), so two lists can never share one addressable name.',
      inputSchema: z
        .object({
          listType: listTypeSchema,
          name: z.string().min(1).describe('Display name.'),
          format: deckFormatSchema
            .optional()
            .describe('Deck format (decks only; defaults to commander).'),
        })
        .superRefine(refineDeckOnlyFormat),
      outputSchema: outputSchemaFor<CreateListResult>('create_list'),
    },
    async ({ listType, name, format }) =>
      runTool(async (): Promise<CreateListResult> => {
        const body: DeckCreateRequest = listType === 'deck' ? { name, format } : { name }
        const data = await callApiData<ListCreateResponse>('POST', `/api/${listType}/create`, body)
        notifier.notifyListsChanged()
        return data
      }),
  )

  server.registerTool(
    'import_deck',
    {
      title: 'Import deck',
      description:
        "Import a deck from a supported URL or from pasted decklist text (Ritual's own " +
        'format and MTG Arena/MTGO exports). Text lines the parser cannot read are skipped and ' +
        'reported in `warnings`. Check it, because a non-empty array means part of the pasted ' +
        'text was not imported; `advisories` reports content that was read but is worth ' +
        'mentioning (a line that looked off, or an empty Maybeboard/Tokens section the write drops). ' +
        'Each entry of both is a message: English `message`, plus a `messageKey` to match on ' +
        'when present; a warning whose card ' +
        'was imported without its labels is marked `labelsDropped: true`. ' +
        'A URL import must state `syncPrintings`: the CLI asks the user interactively, and ' +
        'this call is that decision, so ask the user when their intent is unclear. A URL ' +
        'import from Archidekt or Moxfield also writes each card’s categories (its role in ' +
        'the deck: Archidekt categories that are not boards, Moxfield tags) to the deck’s ' +
        'categories file, replacing any a replaced deck had. A name/ID ' +
        'conflict without `overwrite`, or a deck name with no characters usable in a file ' +
        'name, fails with `code: "invalid-request"`, as does an Archidekt URL whose deck ' +
        'Archidekt does not show (missing or private). Archidekt failing any other way (a 5xx, ' +
        'a rate limit, a reply that cannot be read) fails with `code: "internal"`.',
      inputSchema: z.object({
        mode: z.enum(['url', 'text']).describe('Import source.'),
        url: z.string().optional().describe('Deck URL (mode "url").'),
        content: z.string().optional().describe('Decklist text (mode "text").'),
        name: z.string().optional().describe('Name for the imported deck (mode "text").'),
        overwrite: z.boolean().optional().describe('Overwrite an existing deck of the same name.'),
        syncPrintings: z
          .boolean()
          .optional()
          .describe(
            'Required for mode "url" (the handler refuses a URL import without it): true keeps ' +
              'the exact printings (set, collector number, foil/etched finish) the source ' +
              'lists; false imports bare card names. Not accepted for mode "text", whose ' +
              'printings come from the pasted lines themselves.',
          ),
      }),
      outputSchema: outputSchemaFor<ImportDeckResult>('import_deck'),
      annotations: { destructiveHint: true },
    },
    async ({ mode, url, content, name, overwrite, syncPrintings }) =>
      runTool(async (): Promise<ImportDeckResult> => {
        const body: ImportDeckBody =
          mode === 'url'
            ? { mode, url, overwrite, syncPrintings }
            : { mode, content, name, overwrite, syncPrintings }
        const data = await callApiData<ImportDeckResponse>('POST', '/api/import-deck', body)
        // An import can create a list, so the roster may have changed.
        notifier.notifyListsChanged()
        return data
      }),
  )

  server.registerTool(
    'import_csv',
    {
      title: 'Import CSV',
      description:
        'Import cards from CSV text into a deck, collection, or wanted list (creating a new list, ' +
        'overwriting one, or appending to an existing one). Columns map to card fields via a ' +
        `1-based spec like "name=1,set=2,collector-number=3" (fields: ${CSV_FIELDS.join(', ')}). ` +
        'Values are normalized (e.g. "Near Mint" ' +
        '→ NM, "F" → foil, "JP"/"Japanese" → ja; an empty language cell falls back to the ' +
        'configured defaultLanguage when that printing exists in it). A categories cell holds the ' +
        'card\'s categories comma-separated ("Ramp, Artifacts", first is primary) and is written to ' +
        'the list\'s categories sidecar; on a deck a value that names a board ("Sideboard", ' +
        '"Commander", "Tokens", ...) sets the row\'s section instead, and a value the category ' +
        'grammar refuses is dropped with a warning rather than failing the row. Rows that fail validation ' +
        'are reported back and the rest still import, so a ' +
        'partially-failed import still succeeds. Read failedCount and failures rather than ' +
        'treating the call as all-or-nothing. Each failure row has an English `reason` plus, ' +
        'when present, `reasonKey`/`reasonParams`; each `warnings` entry is a message (English ' +
        '`message`, plus `messageKey`/`messageParams` when present). Match on the key when it ' +
        'is there, never on the prose.',
      inputSchema: z
        .object({
          listType: listTypeSchema,
          name: z
            .string()
            .min(1)
            .describe(
              'New list name (create/overwrite) or an existing list (append). An overwrite ' +
                'replaces the list this name folds onto (trade-binder replaces "Trade Binder") ' +
                "and keeps that list's title, since a title and its file name are one name.",
            ),
          mode: z
            .enum(['create', 'overwrite', 'append'])
            .optional()
            .describe('Defaults to "create", which fails if the list already exists.'),
          format: deckFormatSchema
            .optional()
            .describe('Deck format; required when creating or overwriting a deck.'),
          content: z.string().min(1).describe('Raw CSV text.'),
          columns: z
            .string()
            .min(1)
            .describe('Column mapping spec, e.g. "name=1,set=2,collector-number=3,quantity=4".'),
          hasHeader: z
            .boolean()
            .optional()
            .describe(
              "Whether the first row is a header row. Defaults to true; the result's `warnings` state which row that skipped and whether it looked like one, so pass false for a headerless export rather than losing its first card.",
            ),
        })
        .superRefine(refineDeckOnlyFormat),
      outputSchema: outputSchemaFor<ImportCsvResult>('import_csv'),
      annotations: { destructiveHint: true },
    },
    async ({ listType, name, mode, format, content, columns, hasHeader }) =>
      runTool(async (): Promise<ImportCsvResult> => {
        const body: ImportCsvRequest = {
          listType,
          name,
          mode,
          format,
          content,
          columns,
          hasHeader,
        }
        const data = await callApiData<ImportCsvResponse>('POST', '/api/import-csv', body)
        // create/overwrite modes can add a list, so the roster may have changed.
        notifier.notifyListsChanged()
        return data
      }),
  )

  server.registerTool(
    'import_change_bundle',
    {
      title: 'Import change bundle',
      description:
        'Apply a change bundle exported from the site editor (format "ritual-change-bundle", ' +
        'version 2 (version 1 is refused): per-list "lists[].changes" plus a top-level normalized "moves" array, ' +
        'one entry per copy moved between two lists; labels are signed, adjusting each ' +
        "list's default) to the underlying lists. Each move is " +
        'applied to both its source and destination list, with a changelog entry on each; a ' +
        'move with "pinsCardId" pins a name-only line of the destination instead of adding a ' +
        'copy, and one with "replacement" adds that printing back to the source. ' +
        'Within a list a number means one line throughout: a positive "cardId" a line the ' +
        'exported list had, a negative one a card the session added (the "add" or move that ' +
        'brought it in carries it too). Changes are re-targeted to current card IDs (a deck ' +
        'copy added under the ID of a line that is still there joins it; an ID that no longer ' +
        'names its line falls back to the one line of the card the change can mean); ones whose target ' +
        'line is gone or cannot be told apart, whose action cannot apply to the list, or ' +
        'which would set a foil/etched ' +
        'finish on a card that pins no printing, are reported as skipped conflicts naming ' +
        'which of the three it was.',
      inputSchema: z.object({
        json: z.string().min(1).describe('The exported change JSON, verbatim.'),
      }),
      outputSchema: outputSchemaFor<ImportChangeBundleResult>('import_change_bundle'),
      annotations: { destructiveHint: true },
    },
    async ({ json }) =>
      runTool(async (): Promise<ImportChangeBundleResult> => {
        // Validate locally so a malformed payload surfaces as a clear message
        // instead of a generic HTTP 400; the route re-validates the same way.
        const parsed = parseChangeBundle(json)
        if (!parsed.ok) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Invalid change bundle: ${changeProblemMessage(parsed.problem).message}`,
          )
        }
        const data = await callApiData<BundleImportResponse>(
          'POST',
          '/api/import-changes',
          parsed.value,
        )
        return data
      }),
  )

  server.registerTool(
    'set_list_metadata',
    {
      title: 'Set list metadata',
      description:
        'Write a list’s front matter. Every list type takes description (the blurb the built ' +
        'site prints above the cards) and image. Decks add tags, format, the Archidekt source ' +
        'link, and labels ("proxy" alone). Collections add labels over the whole vocabulary ' +
        '("sale"/"trade" combine; "keep" and "proxy" each stand alone). Those labels are the default every ' +
        'entry inherits, adjusted by its own signed labels; a default is positive only. A wanted list carries description and image ' +
        'and nothing else (use rename_list to change its display name). Only the fields you ' +
        'send are touched; null (or "" for description) clears one. Setting sourceId together with an ' +
        'archidekt.com sourceUrl is what makes a deck sync-linked, so it is what sync_decks then ' +
        'operates on; the two must name the SAME Archidekt deck once merged over what the file ' +
        'already carries, or the call is rejected. image is the cover the built site shows for ' +
        'the list, overriding the built-in rule (a commander deck shows its commander, every ' +
        'other list its most expensive printing): {"card": N} names a line in THIS list by its ' +
        '&N id and is rejected outright when the list has no such line; {"file": "path"} names an ' +
        'image relative to the configured art directory, which (unlike set_card_art\u2019s file, ' +
        'which must already be there) need NOT exist yet (a missing one is only a build-time ' +
        'warning, so the art can be added later); {"url": "https://..."} is ' +
        'used verbatim and never validated. null restores the built-in rule. No changelog entry ' +
        'is recorded: the changelog is card-level, and metadata is not a card change.',
      inputSchema: z
        .object({
          listType: listTypeSchema.describe(
            'Deck fields for decks; labels for decks and collections; description and image for ' +
              'all three.',
          ),
          slug: slugField,
          description: z
            .string()
            .nullable()
            .optional()
            .describe('The list’s prose blurb; null or "" clears it. Every list type takes it.'),
          tags: z.array(z.string().min(1)).nullable().optional().describe('null clears every tag.'),
          format: deckFormatSchema.nullable().optional(),
          sourceId: z
            .string()
            .min(1)
            .nullable()
            .optional()
            .describe(
              'The deck’s id on the source service; null unlinks it. For Archidekt it must be the ' +
                'deck id sourceUrl names.',
            ),
          sourceUrl: z
            .string()
            .url()
            .nullable()
            .optional()
            .describe('The deck’s URL on the source service; null unlinks it.'),
          labels: z
            .array(cardLabelSchema)
            .nullable()
            .optional()
            .describe(
              'The list’s default card labels; null (or an empty array) clears them. ' +
                'Collections take the whole vocabulary, decks "proxy" alone; wanted lists ' +
                'carry no labels.',
            ),
          image: listImageSchema
            .nullable()
            .optional()
            .describe(
              'The list’s cover image: {"card": N} (an &N on this list), {"file": "art/rel/path"} ' +
                'or {"url": "https://..."}; null restores the built-in cover rule.',
            ),
        })
        .superRefine((val, ctx) => {
          // `null` is the clear, which every label-carrying type accepts, so
          // only a present array is checked against the type's vocabulary.
          if (val.labels != null) refineLabelsForListType({ ...val, labels: val.labels }, ctx)
        }),
      outputSchema: outputSchemaFor<ListMetadataResult>('set_list_metadata'),
    },
    async ({ listType, slug, ...patch }) =>
      runTool(async (): Promise<ListMetadataResult> => {
        // Deck-field-on-collection misuse (and vice versa) is left to the
        // route's own 400 — validation lives once, in the handler.
        const body: DeckMetadataRequest | FlatListMetadataRequest = patch
        const data = (await callApi(
          'PUT',
          `/api/metadata/${listType}/${encodeURIComponent(slug)}`,
          body,
        )) as MetadataResponse
        return {
          slug: data.slug,
          frontMatter: data.frontMatter,
          ...(data.gitWarning === undefined ? {} : { gitWarning: data.gitWarning }),
        }
      }),
  )

  server.registerTool(
    'add_card',
    {
      title: 'Add card',
      description:
        'Add a card to any list (decks add to an existing line of the same printing, labels and tags with no note or custom art, ' +
        'within the named section when section is given, anywhere in the deck otherwise). ' +
        'Supply set + collectorNumber to pin the printing. quantity adds that many copies in ' +
        'one save. Collections require set + collectorNumber together, and an add without one is ' +
        'rejected. labels gives the new card a signed label override adjusting the list default ' +
        '("trade", "no-sale"; decks take "proxy"/"no-proxy" alone); tags ' +
        'gives it tags (plain text in the owner\'s casing, sent without any "#"; any list type). language records a ' +
        'non-English copy; without it the configured defaultLanguage applies.',
      inputSchema: z
        .object({
          listType: listTypeSchema,
          slug: slugField,
          cardName: cardNameField,
          set: setField,
          collectorNumber: collectorNumberField,
          finish: finishField,
          condition: conditionField,
          language: languageField,
          labels: labelsOverrideField,
          tags: tagsField,
          section: sectionField,
          quantity: quantityField,
        })
        .superRefine((val, ctx) => {
          if (val.condition !== undefined && val.listType === 'wanted') {
            ctx.addIssue({
              code: 'custom',
              message: 'condition is not tracked on wanted lists.',
            })
          }
          refineLabelsForListType(val, ctx)
        }),
      outputSchema: outputSchemaFor<MutationResult>('add_card'),
    },
    async ({
      listType,
      slug,
      cardName,
      set,
      collectorNumber,
      finish,
      condition,
      language,
      labels,
      tags,
      section,
      quantity,
    }) =>
      runTool((): Promise<MutationResult> => {
        const changes: ChangeEvent[] = Array.from({ length: quantity }, () =>
          createAddChange(cardName, {
            set,
            collectorNumber,
            finish,
            condition,
            language,
            labels,
            tags,
            section,
          }),
        )
        return applyMutation(listType, slug, changes)
      }),
  )

  server.registerTool(
    'remove_card',
    {
      title: 'Remove card',
      description:
        'Remove a card from any list. Decks remove quantity copies (deleting the line at zero); ' +
        'collections and wanted lists keep one entry per physical card, so quantity must stay 1 ' +
        'there: remove entries individually (disambiguate with cardId). All-or-nothing: if any ' +
        'requested copy cannot be matched (names are exact and case-sensitive), the whole call ' +
        'fails and nothing is saved.',
      inputSchema: z
        .object({
          listType: listTypeSchema,
          slug: slugField,
          cardName: cardNameField,
          cardId: cardIdField,
          set: setField,
          collectorNumber: collectorNumberField,
          finish: finishSchema.optional().describe('Match only entries with this finish.'),
          condition: conditionSchema.optional().describe('Match only entries with this condition.'),
          language: languageSchema
            .optional()
            .describe('Match only entries with this language ("en" matches bare lines).'),
          quantity: quantityField.describe('Copies to remove (decks only; default 1).'),
          contentHash: unnumberedHashField,
        })
        .superRefine((val, ctx) => {
          if (val.quantity > 1 && val.listType !== 'deck') {
            ctx.addIssue({
              code: 'custom',
              message:
                'Collections and wanted lists keep one entry per physical card; remove entries ' +
                'one at a time, using cardId to pick the exact entry.',
            })
          }
        }),
      outputSchema: outputSchemaFor<MutationResult>('remove_card'),
    },
    async ({
      listType,
      slug,
      cardName,
      cardId,
      set,
      collectorNumber,
      finish,
      condition,
      language,
      quantity,
      contentHash,
    }) =>
      runTool((): Promise<MutationResult> => {
        const changes: ChangeEvent[] = Array.from({ length: quantity }, () =>
          createRemoveChange(cardName, {
            cardId,
            set,
            collectorNumber,
            finish,
            condition,
            language,
          }),
        )
        return applyMutation(listType, slug, changes, contentHash)
      }),
  )

  server.registerTool(
    'set_card_printing',
    {
      title: 'Set card printing',
      description:
        'Set the printing (set/collector number/finish/condition/language) of a card in any ' +
        'list. Omit set and collectorNumber to clear the specific printing on a deck or ' +
        'wanted-list card; collections require both together, so omitting them there is ' +
        'rejected. Clearing the printing while passing a "foil"/"etched" finish is rejected ' +
        'too, because a finish belongs to a printing; clear both together instead. ' +
        'condition accepts a grade or "NONE" to clear a recorded grade. language ' +
        'sets the card’s language alongside the printing ("en" = English, which clears the ' +
        'line’s token); omitting it leaves the current language alone.',
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        cardName: cardNameField,
        cardId: cardIdField,
        set: setField,
        collectorNumber: collectorNumberField,
        finish: finishField,
        condition: conditionUpdateField,
        language: languageSchema
          .optional()
          .describe('New language for the card; omit to leave the current language alone.'),
        contentHash: unnumberedHashField,
      }),
      outputSchema: outputSchemaFor<MutationResult>('set_card_printing'),
    },
    async ({
      listType,
      slug,
      cardName,
      cardId,
      set,
      collectorNumber,
      finish,
      condition,
      language,
      contentHash,
    }) =>
      runTool((): Promise<MutationResult> => {
        const change = createSetPrintingChange(cardName, {
          set,
          collectorNumber,
          finish,
          condition,
          language,
          cardId,
        })
        return applyMutation(listType, slug, [change], contentHash)
      }),
  )

  server.registerTool(
    'set_card_art',
    {
      title: 'Set card art',
      description:
        'Set or clear the custom art of one card in any list, the image the published site and ' +
        'the editors show in place of the printing’s own scan. The card is addressed by its &N ' +
        'id alone (get_list reports it), and art is either a file under the configured art ' +
        'directory (artDir) or an image URL; null clears it. A file must already exist there: ' +
        'Ritual references images, it never uploads or downloads them. Custom art is list ' +
        'metadata like the primer sidecar: it is written immediately to <list>.art.json, leaves ' +
        'the card line untouched, and records no changelog entry, so it neither needs nor ' +
        'affects a pending batch of card changes. A line added to the file by hand has no &N ' +
        'there until the next edit of the list, and is refused until then.',
      inputSchema: z.object({
        listType: listTypeSchema,
        slug: slugField,
        cardId: cardIdTargetField,
        art: cardArtSchema,
      }),
      outputSchema: outputSchemaFor<SetCardArtResult>('set_card_art'),
    },
    async ({ listType, slug, cardId, art }) =>
      runTool(async (): Promise<SetCardArtResult> => {
        const body: CardArtSaveRequest = { cardId, art }
        const data = await callApiData<CardArtSaveResponse>(
          'PUT',
          `/api/art/${listType}/${encodeURIComponent(slug)}`,
          body,
        )
        return data
      }),
  )

  server.registerTool(
    'apply_changes',
    {
      title: 'Apply changes',
      description:
        'Apply an ordered batch of changes (add/remove/set-finish/set-printing/' +
        'set-language/set-note/set-label/add-tag/remove-tag/set-commander/unset-commander/' +
        'set-section/set-categories/rename-category/set-category-order) to one list ' +
        'atomically: ' +
        'one load, one save, one changelog block. The batch is all-or-nothing: if any change ' +
        'fails to match (names are exact and case-sensitive), nothing is saved, but a later ' +
        'change may target a card an earlier change in the same batch added. Change ids and ' +
        'timestamps are stamped by the server. On a collection, add and ' +
        'set-printing require set + collectorNumber together. A set-finish of "foil"/"etched" ' +
        'requires the target entry to pin a printing (a set-printing earlier in the same batch ' +
        'satisfies it); "nonfoil" always applies. For cross-list moves use ' +
        'move_selected_cards. ' +
        'This is also the only way to set or clear a card note (set-note), change a card’s ' +
        'language on its own (set-language, where "en" clears the token, since a bare line means ' +
        'English), set or clear a card’s signed label override (set-label, taking "trade", "no-sale" ' +
        'and the rest of the vocabulary on a collection, "proxy"/"no-proxy" alone on a deck, ' +
        'never on a wanted list), put a tag on or take one ' +
        'off a card (add-tag / remove-tag: one event per tag, the tag as its owner writes it, without any "#", ' +
        'on any list type), move a card to a section ' +
        '(set-section), and set or clear a deck commander ' +
        '(set-commander/unset-commander); the commander actions apply to decks only and fail ' +
        'on a collection or wanted list. ' +
        'Categories are a card’s role in this one list, keyed by card NAME: one set-categories ' +
        'covers every line of that name, whatever its printing, section or quantity, and it ' +
        'carries no cardId. It replaces the card’s whole ordered list (first = primary); an ' +
        'empty categories array clears it. rename-category and set-category-order target the ' +
        'LIST, not a card, and are the only changes here that name none: rename-category ' +
        'rewrites every card that uses the name, set-category-order sets the display order. ' +
        'An empty order array clears the declared order, and the next write re-derives one from ' +
        'the categories the cards use, listing the configured defaultCategories first. ' +
        'Removing a category is those two together: clear it off its cards, then send an order ' +
        'without it. A set-categories naming a card this list does not hold applies and is then ' +
        'pruned at save time, so check the list first. ' +
        'A removal drops the card’s custom art even when a later change in the same batch adds ' +
        'the card back and the new line reuses its &N: re-add art explicitly (set_card_art after ' +
        'this call) if the new copy should have it. ' +
        'Only remove changes drop card lines (and with them custom art and, for a name’s last ' +
        'copy, its categories); every other action edits a card or the list’s category ' +
        'metadata in place.',
      inputSchema: z
        .object({
          listType: listTypeSchema,
          slug: slugField,
          changes: z.array(applyChangeSchema).min(1).describe('Changes to apply, in order.'),
          contentHash: unnumberedHashField,
        })
        .superRefine((val, ctx) => {
          // Both label-carrying actions are checked against the list type: an
          // `add` may start a card labeled, a `set-label` may relabel one.
          for (const change of val.changes) {
            const labels =
              change.action === 'add' || change.action === 'set-label' ? change.labels : undefined
            refineLabelsForListType({ listType: val.listType, labels }, ctx)
          }
        }),
      outputSchema: outputSchemaFor<MutationResult>('apply_changes'),
      // Like import_change_bundle: a change batch can remove cards in bulk.
      annotations: { destructiveHint: true },
    },
    async ({ listType, slug, changes, contentHash }) =>
      runTool((): Promise<MutationResult> => {
        const events: ChangeEvent[] = changes.map(toChangeEvent)
        return applyMutation(listType, slug, events, contentHash)
      }),
  )

  server.registerTool(
    'move_selected_cards',
    {
      title: 'Move selected cards',
      description:
        'Move cards between lists in one atomic batch. Each move names its source entry ' +
        '(listType + slug + cardName, with cardId/copyIndex to pin the exact entry) and a ' +
        'destination list; set/collectorNumber/finish/condition/language override the printing ' +
        'on arrival, and toSection picks a destination deck section. Unresolvable moves (a ' +
        'move whose cardId now belongs to a card of another name among them) are skipped and ' +
        'counted. ' +
        "A moved card's tags and note follow it onto the destination line (a deck line groups " +
        'identical copies, so a copy with another note or custom art gets a line of its own), and so ' +
        'do its labels: a proxy stays a proxy and a real card stays real wherever both lists ' +
        'carry "proxy"; a sale/trade/keep state the source list stated (by its default or on ' +
        "the card) is kept, and a label it never stated takes the destination's default, in both cases as far " +
        'as the destination type accepts them (proxy into a deck; sale/trade/keep into a ' +
        'collection only; nothing into a wanted list), written as the smallest override that ' +
        'says so. Its custom art ' +
        "follows too: the entry is re-filed under the destination line's new cardId, except for " +
        'a copy that merges ' +
        'onto a line the destination already had, which keeps its own art. ' +
        'Categories do NOT follow a moved card (a category belongs to a card name in one list), ' +
        'so a source list that loses its last copy of a name drops that name’s assignment and ' +
        'reports it in prunedCategories.',
      inputSchema: z.object({
        moves: z.array(moveItemSchema).min(1).describe('Moves to apply atomically.'),
      }),
      outputSchema: outputSchemaFor<MoveSelectedResult>('move_selected_cards'),
    },
    async ({ moves }) =>
      runTool(async (): Promise<MoveSelectedResult> => {
        const body: SelectedMoveRequest = {
          moves: moves.map((m): SelectedMoveItem => ({
            ...toEntryTarget(m),
            toListType: m.toListType,
            toSlug: m.toSlug,
            toSection: m.toSection,
            set: m.set,
            collectorNumber: m.collectorNumber,
            finish: m.finish,
            condition: m.condition,
            language: m.language,
          })),
          validateCardNames: true,
        }
        const data = await callApiData<MoveCommitResponse>('POST', '/api/move/selected', body)
        return data
      }),
  )

  server.registerTool(
    'remove_selected_cards',
    {
      title: 'Remove selected cards',
      description:
        'Remove a batch of cards across lists in one atomic pass. Each item names its entry by ' +
        'listType + slug + cardName, with cardId/copyIndex to pin the exact entry. Unresolvable ' +
        'items (an item whose cardId now belongs to a card of another name among them) are ' +
        "skipped and counted. A removed line's custom art is dropped with it; a deck " +
        'line that still has copies left keeps its cardId, and its art, unless linesCombined says it was folded. A removal that takes a ' +
        'list’s last copy of a name also drops that name’s categories, reported in ' +
        'prunedCategories.',
      inputSchema: z.object({
        removes: z.array(removeItemSchema).min(1).describe('Cards to remove atomically.'),
      }),
      outputSchema: outputSchemaFor<RemoveSelectedResult>('remove_selected_cards'),
    },
    async ({ removes }) =>
      runTool(async (): Promise<RemoveSelectedResult> => {
        const body: RemoveCommitRequest = {
          removes: removes.map(toEntryTarget),
          validateCardNames: true,
        }
        const data = await callApiData<RemoveCommitResponse>('POST', '/api/remove/commit', body)
        return data
      }),
  )
}
