import type { ListSaveRequest } from '../../changes/wire-changes'
import {
  combineIdenticalDeckLines,
  deckCombineRenumbers,
  type DeckCombineOptions,
  type DeckLineCombine,
  type LineCombine,
} from '../../changes/deck-combine'
import type { WornArt } from '../../changes/deck-changes'
import { loadCardArt, reconcileCardArtMap } from '../../list/card-art'
import path from 'node:path'
import type { CardLabel } from '../../card/card-labels'
import type { SaveEffect } from '../../changes/save-effects'
import { apiMessage, isApiMessage, type ApiMessage } from '../../api/result'
import type { ChangeAction, ChangeEvent } from '../../changes/change-event'
import type { DeckData } from '../../list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import type { ListType } from '../../list/list-type'
import type { LineQuantities } from '../../changes/line-copies'
import type { ParsedListContent } from '../../list/unreadable-content'
import type { FlatListFrontMatter } from '../../list/flat-list-front-matter'
import { assignDeckCardIds, assignEntryIds, type EntryWithCardId } from '../../card/card-id'
import { serializeDeckToMarkdown, validateDeckFrontMatter } from '../../list/deck-file'
import { readFrontMatterMapping } from '../../list/front-matter-write'
import { computeDeckSaveEffects, computeEntrySaveEffects } from '../../changes/save-effects'
import { isRecord } from '../../util/json'
import { dirForType } from '../../list/resolve-list'
import {
  parseNumbered,
  parseNumberedDeckText,
  type ListParseReport,
} from '../../list/numbered-lines'
import { parseCollectionFile } from '../../list/collection-file'
import { parseWantedListFile } from '../../list/wanted-file'
import { toWantedCardEntries } from '../../list/wanted-entries'
import { collectionToMarkdown, wantedToMarkdown } from '../../list/list-export'
import { parseTitleFromContent } from '../../list/section-format'
import { loadLandingArt } from '../../list/landing-art'
import {
  findCollectionPrintingError,
  toCollectionCardEntries,
} from '../../changes/collection-changes'
import { replaySectionOrder } from '../../changes/change-event'
import {
  COLLECTION_ID_OPS,
  DECK_ID_OPS,
  replayAssigningIds,
  WANTED_ID_OPS,
  type IdReplayOps,
} from '../../changes/replay-ids'
import { describeUnmatchedChanges, listUnmatchedChanges } from '../../changes/apply-batch'
import { deckLineQuantities, entryLineQuantities } from '../../changes/line-copies'
import { decodeWireChanges } from '../../changes/wire-changes'
import { isPlaceholderId } from '../../changes/change-event-decode'
import { MAX_SAVE_CHANGES } from '../../changes/save-limits'
import { normalizeNote } from '../../card/note-helpers'
import { changeCardNames, refuseUnknownCardNames } from './card-name-check'
import { applyCrossListMoves } from '../../list/move-prepare'
import {
  apiError,
  badRequest,
  errorResponse,
  nestedRefusal,
  readJsonObjectBody,
  type ApiErrorResponse,
} from '../../api/http'
import { changeProblemMessage } from '../../changes/change-problem-message'
import { isNonEmpty, nestSync, syncMessage, type SyncMessage } from '../../sync/message'
import {
  validateContentHash,
  autoCommitAndPush,
  stageListSave,
  type StagedListSave,
  listSaveOutcome,
  listSaveResponse,
  refuseLineBreaks,
  refuseUnreadableBaseline,
  artReconcile,
  type ListSaveTail,
  type GitWarningFields,
} from './save-helpers'
import {
  resolveDeckFile,
  resolveFlatListFile,
  resolveListFileOrRefuse,
  type ResolveListFile,
} from './list-file'
import { parseSlugFromUrl } from './target'
import { MAX_EDIT_BODY_SIZE } from '../validation'
import { saveDraftRetrying } from '../../save/draft'
import type { ListFiles, ReadFiles } from '../../save/files'

export type { ListSaveRequest }

/**
 * Success body of `POST /api/{deck|collection|wanted}/:slug/save`.
 */
export type ListSaveResponse = ApiMessage &
  GitWarningFields & {
    success: true
    contentHash: string
    /**
     * What the save did to individual entries, with the `&N` ids it allocated.
     *
     * The response is the only place these can appear: an add sent without an
     * id is given one as the save replays the batch, so a client that added a
     * card learns its id here rather than by re-reading the list.
     */
    effects: SaveEffect[]
    /**
     * The `&N` each placeholder of the request ended up naming: its own new line,
     * or the deck line its copy merged onto or was combined with. A placeholder
     * whose line the same save took away again is left out. Omitted when none.
     */
    assignedIds?: AssignedId[]
    /**
     * Identical deck lines this save combined: `foldedId` is gone (its effect says
     * `removed`) and its copies are on `survivorId`. A client holding edits made
     * while the save was out re-aims those naming a folded line. Omitted when none.
     */
    linesCombined?: LineCombine[]
    /**
     * Custom-art sidecars this save could not re-file — its own, or a move
     * destination's. The card lines were written either way, which is why this is
     * a warning channel and not a failure: the same field name the load routes
     * use, so a client reads sidecar trouble out of one place in both directions.
     * Omitted when every reconcile was clean.
     */
    artWarnings?: string[]
    /**
     * The categories sidecar this save could not read. The card lines
     * were written either way — a warning channel like {@link artWarnings}.
     * Omitted when the sidecar was written (or left alone) cleanly.
     */
    categoryWarnings?: string[]
    /**
     * Card names whose category assignments this save dropped, because the list no
     * longer holds a line of that name. Omitted when nothing was pruned.
     */
    prunedCategories?: string[]
  }

/** One placeholder of a save request and the `&N` of the line it came to name. */
export type AssignedId = { placeholder: number; cardId: number }

/**
 * The 400 a save answers when a change does not apply to the list as it stands:
 * nothing is written, and `unmatched` names each change that missed (described
 * in English, plus the reason), so a client can say which edit is stale. The
 * summary's params nest (each change description is a message of its own), so
 * this is the nested refusal envelope.
 */
export type ListSaveRefusal = ApiErrorResponse & {
  unmatched: string[]
}

/** The list on disk, parsed: the baseline the events are replayed over. */
type ListBaseline<TData> = {
  parsed: ParsedListContent
  data: TData
  /** The subject of the changelog entry, commit and response: a deck's name, a flat list's slug. */
  subject: string
  /**
   * The list's display name — a deck's name, a flat list's `# Title` — which is
   * how a cross-list move names this list in the *other* list's events, and how
   * those refs resolve back (`findList` matches on it), so never the slug.
   */
  displayName: string
  /** Serialize the replayed list, ids already assigned. */
  serialize: (data: TData) => string
  /**
   * The list's front-matter default labels, read from the file: what an
   * incoming `move-to` measures the labels it carries against
   * (`ApplyChangeOptions.listLabels`).
   */
  listLabels?: CardLabel[]
}

/** A refusal raised while reading the baseline. */
type BaselineResult<TData> =
  { ok: true; baseline: ListBaseline<TData> } | { ok: false; response: Response }

/** Where the baseline comes from, beyond its text. */
type BaselineSource = {
  content: string
  slug: string
  /**
   * The name a list without a `# Title` goes by: its file name, as the load
   * route reports it — never the request's slug, which a loose lookup may have
   * matched (`winota-stax` → `Winota Stax.md`).
   */
  fallbackName: string
  changes: readonly ChangeEvent[]
}

/**
 * What differs between the three list types; everything else is the shared
 * route. The reducer and the id rules are the list type's {@link IdReplayOps}.
 */
interface ListSaveAdapter<TData> extends IdReplayOps<TData> {
  type: ListType
  resolveFile: ResolveListFile
  readBaseline: (source: BaselineSource) => BaselineResult<TData>
  lineQuantities: (data: TData) => LineQuantities
  cardNames: (data: TData) => string[]
  /** Assign ids to every line, reporting what each line ended up with. */
  finalize: (before: TData, after: TData) => FinalizedList<TData>
  /** Fold the identical lines of a finalized deck. Flat lists hold one copy per line. */
  combine?: (input: CombineInput<TData>) => FinalizedList<TData>
  /** Refuse a batch this list type cannot take before any file is read. */
  refuseChanges?: (changes: readonly ChangeEvent[]) => SyncMessage | null
}

type FinalizedList<TData> = {
  data: TData
  effects: SaveEffect[]
  cardNames: string[]
  combines?: readonly DeckLineCombine[]
}

/** What {@link ListSaveAdapter.combine} folds a finalized list's lines by. */
type CombineInput<TData> = {
  before: TData
  finalized: FinalizedList<TData>
  options: DeckCombineOptions
}

function deckCardNames(deck: DeckData): string[] {
  return deck.sections.flatMap((section) => section.cards.map((card) => card.name))
}

const deckAdapter: ListSaveAdapter<DeckData> = {
  type: 'deck',
  resolveFile: resolveDeckFile,
  readBaseline: ({ content, fallbackName }) => {
    // Front matter first: the deck parse throws on unreadable YAML, and that
    // must be this refusal rather than an unexplained 500. It is the file's own,
    // never the client's — an editor session that saved a stale snapshot would
    // delete a cover image or default labels the metadata route wrote
    // mid-session — and unreadable front matter is refused rather than dropped,
    // which is what re-serializing without it would do.
    const frontMatter = readFrontMatterMapping(content)
    if (!frontMatter.ok) {
      const refusal =
        frontMatter.reason === 'invalid-yaml'
          ? apiMessage('admin.api.save.frontMatterUnreadable', { reason: frontMatter.detail })
          : apiMessage('admin.api.save.frontMatterNotMapping')
      return { ok: false, response: badRequest(refusal) }
    }
    const validated = validateDeckFrontMatter(frontMatter.data)
    const parsed = parseNumberedDeckText(content, fallbackName)
    return {
      ok: true,
      baseline: {
        parsed,
        data: parsed.deck,
        subject: parsed.deck.name,
        displayName: parsed.deck.name,
        serialize: (deck) => serializeDeckToMarkdown(deck, validated),
        listLabels: validated.labels,
      },
    }
  },
  // The replay hands every apply the file's own default (`baseline.listLabels`).
  ...DECK_ID_OPS,
  lineQuantities: deckLineQuantities,
  cardNames: deckCardNames,
  finalize: (before, after) => {
    const { deck, assignments } = assignDeckCardIds(after)
    return {
      data: deck,
      effects: computeDeckSaveEffects({ before, after: deck, assignments }),
      cardNames: deckCardNames(deck),
    }
  },
  combine: ({ before, finalized, options }) => {
    const { deck, combines } = combineIdenticalDeckLines(finalized.data, options)
    if (combines.length === 0) return finalized
    // The renumberings the ids were settled with still explain a kept line.
    const assignments = finalized.effects.flatMap(({ cardId, previousCardId }) =>
      previousCardId === undefined ? [] : [{ cardId, previousCardId }],
    )
    return {
      ...finalized,
      data: deck,
      effects: computeDeckSaveEffects({ before, after: deck, assignments }),
      combines,
    }
  },
}

/** A flat list's line, as far as the shared steps read it. */
type FlatEntry = EntryWithCardId & { name: string }

/** A flat list file as its parser returns it, as far as the save reads it. */
type ParsedFlatList<TParsedEntry> = ParsedListContent &
  ListParseReport & {
    entries: TParsedEntry[]
    sectionOrder: string[]
    frontMatter?: FlatListFrontMatter
    /** The list's default card labels (collections), when legally declared. */
    labels?: CardLabel[]
  }

/** What tells one flat list type from the other. */
type FlatListSpec<TParsedEntry, TEntry extends FlatEntry> = {
  type: Exclude<ListType, 'deck'>
  parse: (content: string) => ParsedFlatList<TParsedEntry>
  toEntries: (parsed: TParsedEntry[]) => TEntry[]
  toMarkdown: (
    title: string,
    entries: TEntry[],
    sectionOrder: string[],
    frontMatter?: FlatListFrontMatter,
  ) => string
  ids: IdReplayOps<TEntry[]>
  refuseChanges?: (changes: readonly ChangeEvent[]) => SyncMessage | null
}

function entryCardNames(entries: readonly FlatEntry[]): string[] {
  return entries.map((entry) => entry.name)
}

/** The adapter both flat lists share: one entry per copy, sectioned, titled. */
function flatListAdapter<TParsedEntry, TEntry extends FlatEntry>(
  spec: FlatListSpec<TParsedEntry, TEntry>,
): ListSaveAdapter<TEntry[]> {
  return {
    type: spec.type,
    resolveFile: resolveFlatListFile,
    readBaseline: ({ content, slug, fallbackName, changes }) => {
      const parsed = parseNumbered(spec.type, content, spec.parse)
      const title = parseTitleFromContent(content) ?? fallbackName
      // The file's order with the events' add/rename/remove-section replayed over
      // it — which is how an empty section the session added survives the write.
      const order = replaySectionOrder(parsed.sectionOrder, changes)
      return {
        ok: true,
        baseline: {
          parsed,
          data: spec.toEntries(parsed.entries),
          subject: slug,
          displayName: title,
          serialize: (entries) => spec.toMarkdown(title, entries, order, parsed.frontMatter),
          listLabels: parsed.labels,
        },
      }
    },
    ...spec.ids,
    lineQuantities: entryLineQuantities,
    cardNames: entryCardNames,
    finalize: (before, after) => {
      const { entries, assignments } = assignEntryIds(after)
      return {
        data: entries,
        effects: computeEntrySaveEffects({ before, after: entries, assignments }),
        cardNames: entryCardNames(entries),
      }
    },
    refuseChanges: spec.refuseChanges,
  }
}

const collectionAdapter: ListSaveAdapter<CollectionCardEntry[]> = flatListAdapter({
  type: 'collection',
  parse: parseCollectionFile,
  toEntries: toCollectionCardEntries,
  toMarkdown: collectionToMarkdown,
  ids: COLLECTION_ID_OPS,
  refuseChanges: findCollectionPrintingError,
})

const wantedAdapter: ListSaveAdapter<WantedListCardEntry[]> = flatListAdapter({
  type: 'wanted',
  parse: parseWantedListFile,
  toEntries: toWantedCardEntries,
  toMarkdown: wantedToMarkdown,
  ids: WANTED_ID_OPS,
})

/** The fields of a save request that are not the events themselves, checked. */
type SaveOptions = Required<Omit<ListSaveRequest, 'changes'>>

function readSaveOptions(body: Record<string, unknown>): SaveOptions | ApiMessage {
  // The refusal says why a client may have no hash: a filtered or paged load
  // carries none, because only a full load shows the whole list the changes are
  // replayed over, so a client that did not realise its load was narrowed is
  // told how to get one.
  if (body.changes === undefined || typeof body.contentHash !== 'string') {
    return apiMessage('admin.api.save.fieldsRequired')
  }
  const { pendingArt = [] } = body
  if (!Array.isArray(pendingArt) || !pendingArt.every((id) => Number.isInteger(id))) {
    return apiMessage('admin.api.field.notIntegerArray', { field: 'pendingArt' })
  }
  for (const flag of ['continueSession', 'validateCardNames'] as const) {
    if (body[flag] !== undefined && typeof body[flag] !== 'boolean') {
      return apiMessage('admin.api.field.notBoolean', { field: flag })
    }
  }
  return {
    contentHash: body.contentHash,
    continueSession: body.continueSession === true,
    validateCardNames: body.validateCardNames === true,
    pendingArt: pendingArt as number[],
  }
}

/** The actions whose `note` lands on a card line: a `set-note`, and the moved copy's note on either half of a move. */
const NOTE_CARRYING_ACTIONS = [
  'set-note',
  'move-from',
  'move-to',
] as const satisfies readonly ChangeAction[]

/**
 * Trim each raw note-carrying change's note in place — a pasted trailing
 * newline is not part of the note — refusing one that holds control characters.
 * Runs before the line-break check, which would otherwise refuse that newline.
 */
function normalizeRawNotes(changes: unknown): Response | null {
  if (!Array.isArray(changes)) return null
  const items: readonly unknown[] = changes
  for (const change of items) {
    if (
      !isRecord(change) ||
      !(NOTE_CARRYING_ACTIONS as readonly unknown[]).includes(change.action) ||
      typeof change.note !== 'string'
    ) {
      continue
    }
    const result = normalizeNote(change.note)
    if (!result.ok) return nestedRefusal(result.error)
    change.note = result.note
  }
  return null
}

/**
 * Refuse an `add` / `move-to` id beyond what a save is allowed: the list's
 * highest id plus the most changes one save may carry. An id is a hint the
 * reducers honour, and the id pool fills every number up to the highest one in
 * the file, so `&2000000000` would cost the next load of this list that many
 * entries. The allowance is the save limit rather than this batch's length
 * because an editor's ids are not dense: a card added and then taken back
 * frees its id, and the cards added after it keep theirs.
 */
function refuseRunawayIds(
  changes: readonly ChangeEvent[],
  baselineIds: readonly number[],
): ApiMessage | null {
  // A loop, not a spread: a spread passes one argument per line of the list.
  const highest = baselineIds.reduce((max, id) => Math.max(max, id), 0)
  const ceiling = highest + MAX_SAVE_CHANGES
  for (const [index, change] of changes.entries()) {
    if (change.action !== 'add' && change.action !== 'move-to') continue
    if (change.cardId !== undefined && change.cardId > ceiling) {
      return apiMessage('admin.api.save.idPastCeiling', { index, id: change.cardId, ceiling })
    }
  }
  return null
}

/** What {@link combineFinalized} folds a list by: the list, and the art the save leaves it wearing. */
type CombineFinalizedInput<TData> = {
  filePath: string
  before: TData
  finalized: FinalizedList<TData>
  listLabels: readonly CardLabel[] | undefined
  pendingArt: readonly number[]
  art: Parameters<typeof artReconcile>[0]
}

/** The finalized list with its identical lines folded, or why they were left apart. */
type CombineFinalizedResult<TData> = { finalized: FinalizedList<TData>; artWarning?: string }

/**
 * Fold a finalized deck's identical lines before it is written, judged by the
 * art the save is about to leave: the sidecar re-filed as the save re-files it.
 * A line whose art the client is still to write is left alone.
 */
async function combineFinalized<TData>(
  files: ReadFiles,
  { combine }: Pick<ListSaveAdapter<TData>, 'combine'>,
  { filePath, before, finalized, listLabels, pendingArt, art }: CombineFinalizedInput<TData>,
): Promise<CombineFinalizedResult<TData>> {
  if (combine === undefined) return { finalized }
  const probe = combine({ before, finalized, options: { listLabels, art: undefined } })
  if (probe.combines === undefined) return { finalized }
  const loaded = await loadCardArt(files, filePath)
  if (!loaded.ok) {
    const { message } = syncMessage('domain.list.linesNotCombined', {
      reason: nestSync(loaded.message),
    })
    return { finalized, artWarning: message }
  }
  const worn = new Map<number, WornArt>(reconcileCardArtMap(loaded.art, artReconcile(art)).art)
  for (const id of pendingArt) worn.set(id, 'unknown')
  return { finalized: combine({ before, finalized, options: { listLabels, art: worn } }) }
}

/** How an in-process caller may run a save. */
export type ListSaveMode = {
  /**
   * Leave identical deck lines as they are and collect the files of the decks
   * written (the other side of the save's moves included), for a caller making
   * several saves that name lines by `&N` to combine once at the end.
   */
  deferCombine?: Set<string>
}

/** A save whose request has been read and decoded, ready to be made against the files. */
type ListSaveInput = {
  slug: string
  filePath: string
  options: SaveOptions
  changes: readonly ChangeEvent[]
}

/** A staged save, with the response to give once it is saved. */
type StagedListSaveResponse = Pick<StagedListSave, 'commit'> & { response: ListSaveResponse }

async function saveList<TData>(
  req: Request,
  adapter: ListSaveAdapter<TData>,
  mode: ListSaveMode,
): Promise<Response> {
  const { type } = adapter
  const parsedSlug = parseSlugFromUrl(req)
  if (!parsedSlug.ok) return apiError(parsedSlug.refusal, 400)
  const { slug } = parsedSlug

  const parsedBody = await readJsonObjectBody(req, MAX_EDIT_BODY_SIZE)
  if (!parsedBody.ok) return parsedBody.response
  const body = parsedBody.body
  const options = readSaveOptions(body)
  if (isApiMessage(options)) return apiError(options, 400)

  // Over the raw events, before decoding: the decoder refuses a line break
  // too, but in plain words, and this refusal carries a message key and the
  // JSON path for the editor to show in the reader's language.
  const noteError = normalizeRawNotes(body.changes)
  if (noteError) return noteError
  const lineBreakError = refuseLineBreaks({ changes: body.changes })
  if (lineBreakError) return lineBreakError

  const decoded = decodeWireChanges(body.changes, type, Date.now())
  if (!decoded.ok) return nestedRefusal(changeProblemMessage(decoded.problem))
  const rawChanges = decoded.value
  const refusal = adapter.refuseChanges?.(rawChanges) ?? null
  if (refusal) return nestedRefusal(refusal)

  const resolved = await resolveListFileOrRefuse(adapter.resolveFile, {
    slug,
    dir: dirForType(type),
    listType: type,
  })
  if (!resolved.ok) return resolved.response
  const input: ListSaveInput = { slug, filePath: resolved.filePath, options, changes: rawChanges }

  // Everything the save reads and writes goes through one draft, so it is saved
  // whole or not at all, the other side of its moves included. Prepared again when
  // something else wrote one of the files meanwhile, it either still applies or is
  // refused for the reason it no longer does.
  const staged = await saveDraftRetrying((files) => stageSave(files, adapter, input, mode))
  if (staged instanceof Response) return staged
  const { dir, files, message } = staged.commit
  const git = await autoCommitAndPush(dir, files, message)
  const response: ListSaveResponse = { ...staged.response, ...git }
  return Response.json(response)
}

/** Make a list save in `files`, or refuse it before writing anything there. */
async function stageSave<TData>(
  files: ListFiles,
  adapter: ListSaveAdapter<TData>,
  { slug, filePath, options, changes: rawChanges }: ListSaveInput,
  { deferCombine }: ListSaveMode,
): Promise<StagedListSaveResponse | Response> {
  const { type } = adapter
  const hashCheck = await validateContentHash(files, filePath, options.contentHash, type)
  if (!hashCheck.valid) return hashCheck.response

  const read = adapter.readBaseline({
    content: hashCheck.content,
    slug,
    fallbackName: path.basename(filePath, '.md'),
    changes: rawChanges,
  })
  if (!read.ok) return read.response
  const { baseline } = read
  // A line this parse could not read is a line the save would delete, because
  // the write re-serializes the whole list — refuse instead.
  const unreadable = refuseUnreadableBaseline(filePath, baseline.parsed)
  if (unreadable) return unreadable

  const runaway = refuseRunawayIds(rawChanges, adapter.cardIds(baseline.data))
  if (runaway) return apiError(runaway, 400)

  // Checked against the file, never the replayed list: that already holds the
  // change and would vouch for the very name being added.
  const nameError = await refuseUnknownCardNames(
    options.validateCardNames,
    changeCardNames(rawChanges),
    () => adapter.cardNames(baseline.data),
  )
  if (nameError) return nameError

  // A miss means the caller's view of the list is wrong (the content hash only
  // guards against concurrent *file* edits). Refusing is the only honest
  // answer: a save that reported success while dropping changes would also
  // write a changelog entry for edits that never happened.
  // Replayed against the file's own default labels, so an incoming move writes
  // the minimal override.
  //
  // Ids are given out during the replay, in apply order (`replayAssigningIds`):
  // an `add` that arrived without one takes the smallest id free at that point
  // — one a removal earlier in the batch released included — and the event
  // carries it from here on, so the changelog records the id the line got. One
  // carrying a placeholder is given its id the same way, and the changes naming
  // that placeholder follow.
  const replayed = replayAssigningIds(baseline.data, rawChanges, adapter, {
    listLabels: baseline.listLabels,
    isProvisional: isPlaceholderId,
    strictPlaceholders: true,
    pendingArt: options.pendingArt,
    // Only a deck merges copies, and only its merge rule reads art.
    ...(type === 'deck' ? { art: await loadLandingArt(files, filePath, rawChanges) } : {}),
  })
  if (isNonEmpty(replayed.unmatched)) {
    const refused: ListSaveRefusal = {
      success: false,
      ...describeUnmatchedChanges(replayed.unmatched, { type, slug }),
      unmatched: listUnmatchedChanges(replayed.unmatched),
    }
    return Response.json(refused, { status: 400 })
  }
  // The events as applied, ids stamped — what the changelog records.
  const changes = replayed.changes

  // The other side of any cross-list moves goes first — the destination of each
  // `move-from`, the source of each `move-to`: a bad destination or a source
  // with no copy to take abandons the save.
  const previousLineQuantities = adapter.lineQuantities(baseline.data)
  const moves = await applyCrossListMoves(
    files,
    { type, name: baseline.displayName },
    filePath,
    changes,
    previousLineQuantities,
    deferCombine,
  )

  const settled = adapter.finalize(baseline.data, replayed.data)
  if (type === 'deck') deferCombine?.add(filePath)
  const { finalized, artWarning } = await combineFinalized(files, deferCombine ? {} : adapter, {
    filePath,
    before: baseline.data,
    finalized: settled,
    listLabels: baseline.listLabels,
    // By the ids the lines now have; a placeholder with no line left wears nothing.
    pendingArt: options.pendingArt.flatMap((id) => {
      const cardId = isPlaceholderId(id) ? replayed.assigned.get(id) : id
      return cardId === undefined ? [] : [cardId]
    }),
    art: {
      changes,
      previousLineQuantities,
      effects: settled.effects,
      adoptedArt: moves.adoptedArt,
    },
  })
  const tail: ListSaveTail = {
    listType: type,
    filePath,
    content: baseline.serialize(finalized.data),
    changelogName: baseline.subject,
    changes,
    // Computed before the write: the tail re-files the list's custom art
    // against the ids these effects report as freed or renumbered.
    effects: finalized.effects,
    previousLineQuantities,
    combines: finalized.combines,
    continueSession: options.continueSession,
    extraFiles: moves.writtenFiles,
    adoptedArt: moves.adoptedArt,
    // The names the written content holds — what the categories sidecar (keyed
    // by card name) is pruned against.
    cardNames: finalized.cardNames,
  }
  const { outcome, commit } = await stageListSave(files, tail)
  if (artWarning !== undefined) outcome.artWarnings = [...(outcome.artWarnings ?? []), artWarning]
  const assignedIds = assignedIdsOf(replayed.assigned, finalized.combines ?? [])
  return {
    commit,
    response: {
      ...listSaveResponse(tail, listSaveOutcome(outcome, moves)),
      ...(assignedIds.length > 0 ? { assignedIds } : {}),
    },
  }
}

/** `assigned` as the response reports it, a folded line's placeholder naming its survivor. */
function assignedIdsOf(
  assigned: ReadonlyMap<number, number>,
  combines: readonly DeckLineCombine[],
): AssignedId[] {
  const folds = deckCombineRenumbers(combines)
  return [...assigned].map(([placeholder, cardId]) => ({
    placeholder,
    cardId: folds.get(cardId) ?? cardId,
  }))
}

/**
 * `POST /api/{deck|collection|wanted}/:slug/save` — apply a batch of changes.
 *
 * The request carries only the changes (`ListSaveRequest`); the list never
 * travels. The route parses the file, replays the events over it with the same
 * reducers the editors use, and writes the result, so a save scales with the
 * edit rather than the list and a client cannot write content its events do not
 * describe. Front matter, the title, and the section order come from the file
 * (the order replayed over the events' section changes); front matter is edited
 * through the metadata route.
 */
export async function handleListSave(
  req: Request,
  type: ListType,
  mode: ListSaveMode = {},
): Promise<Response> {
  try {
    switch (type) {
      case 'deck':
        return await saveList(req, deckAdapter, mode)
      case 'collection':
        return await saveList(req, collectionAdapter, mode)
      case 'wanted':
        return await saveList(req, wantedAdapter, mode)
    }
  } catch (error) {
    return errorResponse(error)
  }
}
