import { combineDeckFile } from '../../list/deck-combine-file'
import { loadAllLists } from '../../list/list-info'
import { autoCommitAndPush, type GitWarningFields } from './save-helpers'
import type { LineCombine } from '../../changes/deck-combine'
import path from 'node:path'
import type { ListInfo } from '../../list/list-identity'
import { printingTupleOf, type ChangeEvent, type MoveFromChange } from '../../changes/change-event'
import type { DeckData } from '../../list/deck'
import type { ListType } from '../../list/list-type'
import {
  dirForType,
  resolveListErrorMessage,
  isResolveListError,
  resolveList,
} from '../../list/resolve-list'
import { isPathWithinDir } from '../../util/path-validation'
import {
  type ChangeBundle,
  type ChangeBundleListRef,
  listChangesFromBundle,
  parseChangeBundle,
} from '../../changes/change-bundle'
import { planImportBatches, type MoveSource } from './import-batches'
import {
  createRetargetState,
  givesCopy,
  importIntoList,
  isProvisionalId,
  provisionalIdAllocator,
  refusedToConflicts,
  retargetImportedChanges,
  retargetLines,
  settleRetargetState,
  type RetargetParams,
  type ImportConflict,
  type RetargetLine,
  type RetargetState,
} from '../../editor/import-changes'
import { deckRetargetLines } from '../../editor/deck-config'
import {
  COLLECTION_ID_OPS,
  DECK_ID_OPS,
  WANTED_ID_OPS,
  renumberedChange,
  type IdReplayOps,
} from '../../changes/replay-ids'
import { toCollectionCardEntries } from '../../changes/collection-changes'
import type { CardLabel } from '../../card/card-labels'
import { toWantedCardEntries } from '../../list/wanted-entries'
import { buildSyntheticRequest } from '../../util/synthetic-request'
import type { CollectionLoadResult, DeckLoadResult, WantedLoadResult } from './load-results'
import { apiMessage } from '../../api/result'
import { ExitCode, localizedCommandError } from '../../util/errors'
import {
  prefixedFields,
  readSyncMessage,
  syncMessage,
  syncRef,
  type PrefixedMessage,
  type SyncMessage,
} from '../../sync/message'
import { apiHandler } from '../utils'
import { nestedRefusal, readBodyText } from '../../api/http'
import { changeProblemMessage } from '../../changes/change-problem-message'
import { handleDeckLoad } from './deck-load'
import { handleCollectionLoad } from './collection-load'
import { handleWantedListLoad } from './wanted-load'
import { handleListSave } from './list-save'
import { listSavePath, listSaveRequest, toWireChange } from '../../changes/wire-changes'
import { MAX_SAVE_CHANGES } from '../../changes/save-limits'
import type { ListSaveResponse } from './list-save'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import { loadLandingArt } from '../../list/landing-art'
import { resolveDeckFilePath } from '../../list/deck-file'
import { MAX_EDIT_BODY_SIZE, MAX_UPLOAD_BODY_SIZE } from '../validation'
import { saveDraftRetrying } from '../../save/draft'
import { diskFiles } from '../../save/files'

/** Origin for synthetic in-process request URLs; nothing leaves the process. */
const SYNTHETIC_ORIGIN = 'http://ritual-import'

/**
 * The outcome of applying a bundle's changes to one list — its own entry's
 * changes plus every move arriving in it — aggregated across the batches the
 * timestamp order split them into.
 */
/**
 * The list is a {@link ListInfo} (the report vocabulary; the bundle file itself
 * spells the type `kind`). Its `slug` is the bundle's slug for the list, or the
 * file basename it resolved to when the bundle only named the list as a move
 * destination (no entry, no slug); empty when neither is known — the list could
 * not be resolved, or was named only as a move *source* and so never needed
 * resolving.
 */
export type ListImportOutcome = ListInfo &
  GitWarningFields & {
    /**
     * Changes applied to the list (after dropping conflicts), moves included. A
     * list the bundle names only as a move source reports `0`: its copy leaves
     * through the destination's save, so it has no batch of its own — it is
     * listed so the report names every list the import touched.
     */
    applied: number
    /** Changes skipped: target card no longer exists, or the action cannot apply to the list. */
    conflicts: ImportConflict[]
    /** Identical deck lines the list's saves combined; absent when none. */
    linesCombined?: LineCombine[]
  }

/**
 * The failure of a list that could not be resolved, loaded, or saved: English
 * `error`, plus `errorKey` / `errorParams` when it has a catalog entry. The
 * failing batch applied nothing and the list's later batches were skipped (they
 * would replay onto a file the earlier batch left unchanged); batches already
 * applied stay applied and are counted.
 */
export type ListImportFailure = PrefixedMessage<'error'>

/** A list's outcome: what applied, plus its failure fields when it failed. */
export type ListImportResult = ListImportOutcome & ListImportFailure

/** The outcome of applying a whole change bundle. */
export type BundleImportResult = {
  /**
   * Lists that could not be loaded or saved (conflicts are not errors). Each
   * one's reason is on its own {@link ListImportResult.error}; this is the count
   * a caller branches on. It is deliberately **not** a `success: false` flag on
   * the response: a partially-failed import is still a processed request whose
   * per-list report is the whole point, and folding it into the envelope is what
   * made every client that treats `success: false` as "throw" discard that
   * report exactly when it mattered.
   */
  failedCount: number
  lists: ListImportResult[]
}

/**
 * `POST /api/import-changes` body: the engine's result plus its summary line.
 *
 * Declared rather than assembled inline at the `return`, so the CLI's
 * `--output json` payload and the MCP `import_change_bundle` result can be typed
 * against the same shape instead of each restating it. `success` is the envelope
 * flag every admin route carries and is always `true` here — read `failedCount`
 * (and each list's `error`) to tell a clean import from a partial one.
 */
export type BundleImportResponse = BundleImportResult & SyncMessage & { success: true }

type ApiCallResult<T> = { ok: true; data: T } | { ok: false; error: SyncMessage }

/**
 * Invoke an admin route handler in-process with a synthetic request and return
 * its parsed JSON body, normalizing HTTP failures and `success: false` bodies to
 * an error string. This reuses the exact load/save code paths the admin editors
 * (and the MCP server) go through — content hashing, changelogs, and cross-list
 * moves behave identically. Git auto-commit depends on the surface: the admin
 * route and the MCP `import_change_bundle` tool honor the `admin.git*` keys, while the
 * `ritual import-changes` CLI wraps its apply in `suppressAutoCommit` so the CLI
 * never creates commits.
 */
async function call<T>(
  handler: (req: Request) => Promise<Response>,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<ApiCallResult<T>> {
  const response = await handler(buildSyntheticRequest(SYNTHETIC_ORIGIN, method, path, body))
  const data = (await response.json()) as Record<string, unknown>
  if (!response.ok || data.success === false) {
    const error =
      readSyncMessage(data) ??
      apiMessage('admin.api.importChanges.requestFailed', { status: response.status })
    return { ok: false, error }
  }
  return { ok: true, data: data as T }
}

type ApplyOutcome = GitWarningFields & {
  retargeted: ChangeEvent[]
  conflicts: ImportConflict[]
  error?: SyncMessage
}

/**
 * The git warning to report for a list after two writes: an import writes a list
 * several times and reports it once. A commit that failed is the one the user has
 * to act on, so a later push failure does not replace it.
 */
function listGitWarning(earlier: GitWarningFields, later: GitWarningFields): GitWarningFields {
  const gitWarning =
    earlier.gitWarning?.messageKey === 'admin.api.git.commitFailed'
      ? earlier.gitWarning
      : (later.gitWarning ?? earlier.gitWarning)
  return gitWarning === undefined ? {} : { gitWarning }
}

/** How many of a list's changes landed, and why the rest did not. */
type SaveChangesOutcome = GitWarningFields & {
  applied: number
  /** The `&N` each placeholder's line got, while the list still holds it. */
  assigned: ReadonlyMap<number, number>
  error?: SyncMessage
}

/**
 * Split `changes` into save-sized batches: no more events than one save may
 * carry, and no more bytes than its body budget (less room for the envelope).
 * Exported for its unit test: its limits are too large to reach through a real import cheaply.
 */
export function saveChunks(changes: readonly ChangeEvent[]): ChangeEvent[][] {
  const byteLimit = MAX_EDIT_BODY_SIZE - 64 * 1024
  const chunks: ChangeEvent[][] = []
  let chunk: ChangeEvent[] = []
  let bytes = 0
  for (const change of changes) {
    // Bytes, not string length: the budget is measured in UTF-8, and a note in
    // Japanese is three bytes a character.
    const size = Buffer.byteLength(JSON.stringify(toWireChange(change))) + 1
    if (chunk.length > 0 && (chunk.length >= MAX_SAVE_CHANGES || bytes + size > byteLimit)) {
      chunks.push(chunk)
      chunk = []
      bytes = 0
    }
    chunk.push(change)
    bytes += size
  }
  if (chunk.length > 0) chunks.push(chunk)
  return chunks
}

/**
 * Post one list's applicable changes to its save route — the changes alone: the
 * route replays them over the file it reads, so neither the list nor its
 * section order travels. A batch larger than one save may carry goes as
 * several, in order, each continuing the last one's changelog entry, so the
 * list still gets one entry, and naming the lines the earlier ones started by the
 * `&N` those saves assigned. A failed batch stops the rest; what landed before
 * it is reported as applied, since it is on disk.
 */
async function saveChanges(
  type: ListType,
  slug: string,
  changes: readonly ChangeEvent[],
  contentHash: string | undefined,
  writtenDecks: Set<string>,
): Promise<SaveChangesOutcome> {
  let hash = contentHash
  let applied = 0
  let git: GitWarningFields = {}
  const assigned = new Map<number, number>()
  for (const planned of saveChunks(changes)) {
    const chunk = planned.map((change) => renumberedChange(change, assigned))
    const saved = await call<ListSaveResponse>(
      (req) => handleListSave(req, type, { deferCombine: writtenDecks }),
      'POST',
      listSavePath(type, slug),
      // A list loaded without a hash is posted without one, for the route to
      // refuse with its partial-load hint.
      hash === undefined
        ? { changes: chunk.map(toWireChange) }
        : listSaveRequest(chunk, hash, { continueSession: applied > 0 }),
    )
    if (!saved.ok) return { applied, assigned, error: saved.error, ...git }
    git = listGitWarning(git, saved.data)
    hash = saved.data.contentHash
    applied += chunk.length
    for (const { placeholder, cardId } of saved.data.assignedIds ?? []) {
      assigned.set(placeholder, cardId)
    }
  }
  return { applied, assigned, ...git }
}

/** A list as the import engine reads it: its data, its lines that carry an id, its hash. */
type LoadedForImport<TData> = {
  data: TData
  lines: readonly RetargetLine[]
  contentHash: string | undefined
  /** The list's front-matter default labels, which the save route replays an arriving move against. */
  listLabels?: CardLabel[]
}

/**
 * What the import engine needs to know about one list type: how to load it,
 * plus the save route's own reducer and id rules (the list type's
 * {@link IdReplayOps}), so the dry run applies — and numbers — exactly what
 * the save will.
 */
type ImportTarget<TData> = IdReplayOps<TData> & {
  type: ListType
  load: (slug: string) => Promise<ApiCallResult<LoadedForImport<TData>>>
}

/**
 * Load a list through its load route. `view=cards` for the same reason the MCP
 * mutations use it: this reads only the lines and the content hash, never the
 * Scryfall payload.
 */
async function loadForImport<TBody, TData>(
  handler: (req: Request) => Promise<Response>,
  type: ListType,
  slug: string,
  read: (body: TBody) => LoadedForImport<TData>,
): Promise<ApiCallResult<LoadedForImport<TData>>> {
  const loaded = await call<TBody>(
    handler,
    'GET',
    `/api/${type}/${encodeURIComponent(slug)}?view=cards`,
  )
  return loaded.ok ? { ok: true, data: read(loaded.data) } : loaded
}

const DECK_TARGET: ImportTarget<DeckData> = {
  type: 'deck',
  load: (slug) =>
    loadForImport<DeckLoadResult, DeckData>(handleDeckLoad, 'deck', slug, (body) => ({
      data: body.deck,
      lines: deckRetargetLines(body.deck),
      contentHash: body.contentHash,
      listLabels: body.labels,
    })),
  // The batch hands every apply the target's own default (`listLabels` above).
  ...DECK_ID_OPS,
}

const COLLECTION_TARGET: ImportTarget<CollectionCardEntry[]> = {
  type: 'collection',
  load: (slug) =>
    loadForImport<CollectionLoadResult, CollectionCardEntry[]>(
      handleCollectionLoad,
      'collection',
      slug,
      (body) => {
        const entries = toCollectionCardEntries(body.entries)
        return {
          data: entries,
          lines: retargetLines(entries),
          contentHash: body.contentHash,
          listLabels: body.labels,
        }
      },
    ),
  ...COLLECTION_ID_OPS,
}

const WANTED_TARGET: ImportTarget<WantedListCardEntry[]> = {
  type: 'wanted',
  load: (slug) =>
    loadForImport<WantedLoadResult, WantedListCardEntry[]>(
      handleWantedListLoad,
      'wanted',
      slug,
      (body) => {
        const entries = toWantedCardEntries(body.entries)
        return { data: entries, lines: retargetLines(entries), contentHash: body.contentHash }
      },
    ),
  ...WANTED_ID_OPS,
}

async function applyToList<TData>(
  target: ImportTarget<TData>,
  slug: string,
  changes: ChangeEvent[],
  state: RetargetState,
  writtenDecks: Set<string>,
): Promise<ApplyOutcome> {
  const loaded = await target.load(slug)
  if (!loaded.ok) return { retargeted: [], conflicts: [], error: loaded.error }
  const { data, lines, contentHash, listLabels } = loaded.data

  // Only a deck merges copies, and only its merge rule reads art; the load has
  // already found the file.
  const file = target.type === 'deck' ? await resolveDeckFilePath(dirForType('deck'), slug) : null
  const art = file === null ? undefined : await loadLandingArt(diskFiles, file, changes)

  // The save route replays the changes against the file itself and refuses the
  // whole batch when any change does not apply, so the inapplicable ones are
  // split off here first — with the route's own reducer — and only the rest
  // are sent, each new line under a placeholder the save answers with its id.
  const { applied: applicable, conflicts: allConflicts } = importIntoList({
    data,
    changes,
    lines,
    ops: target,
    state,
    listLabels,
    art,
  })
  if (applicable.length === 0) {
    return { retargeted: applicable, conflicts: allConflicts }
  }

  const saved = await saveChanges(target.type, slug, applicable, contentHash, writtenDecks)
  // What the next batch may name: the lines this one started, by their real ids.
  settleRetargetState(state, (id) => (isProvisionalId(id) ? saved.assigned.get(id) : id))
  return {
    retargeted: applicable.slice(0, saved.applied),
    conflicts: allConflicts,
    ...listGitWarning({}, saved),
    ...(saved.error === undefined ? {} : { error: saved.error }),
  }
}

function applyByKind(
  kind: ListType,
  slug: string,
  changes: ChangeEvent[],
  state: RetargetState,
  writtenDecks: Set<string>,
): Promise<ApplyOutcome> {
  switch (kind) {
    case 'deck':
      return applyToList(DECK_TARGET, slug, changes, state, writtenDecks)
    case 'collection':
      return applyToList(COLLECTION_TARGET, slug, changes, state, writtenDecks)
    case 'wanted':
      return applyToList(WANTED_TARGET, slug, changes, state, writtenDecks)
    default: {
      kind satisfies never
      throw localizedCommandError(
        'runtime_error',
        ExitCode.RuntimeError,
        'admin.api.importChanges.unhandledKind',
      )
    }
  }
}

/**
 * Resolve a bundle list ref to the file basename the load/save handlers key on.
 * Two export surfaces produce different slugs: the admin editor and MCP server
 * use the file basename verbatim (e.g. `Red Binder`), while the public site
 * slugifies the display name for its URLs (e.g. `red-binder`). A basename that
 * exists on disk is used directly (admin/MCP round-trip); otherwise — or when
 * the ref carries no slug at all, as a move endpoint may — the display `name`
 * is resolved against the on-disk files via the shared list resolver, which
 * reverses the public site's slugging by matching case- and
 * diacritic-insensitively.
 */
async function resolveListBasename(list: ChangeBundleListRef): Promise<ApiCallResult<string>> {
  const dir = dirForType(list.kind)
  if (list.slug !== undefined) {
    const direct = path.join(dir, `${list.slug}.md`)
    if (isPathWithinDir(direct, dir) && (await Bun.file(direct).exists())) {
      return { ok: true, data: list.slug }
    }
  }

  const resolved = await resolveList(list.name, list.kind)
  if (isResolveListError(resolved))
    return { ok: false, error: resolveListErrorMessage(resolved, 'none') }
  return { ok: true, data: resolved.name }
}

/** A target's running result while its batches are applied. */
type TargetProgress = {
  /** The bundle's ref for the list — `slug` absent, not empty, when unknown. */
  ref: ChangeBundleListRef
  result: ListImportResult
  /** Resolved once per target: the basename, or the resolution failure. */
  basename?: ApiCallResult<string>
  /**
   * The re-target's memory across this target's batches: a copy added in an
   * earlier batch is what a later batch's edit may name, and the list loaded
   * fresh for that batch cannot say which exported id it was.
   */
  retarget: RetargetState
}

/** A batch's changes with each move naming the line its copy leaves, and the moves that have none. */
type PlacedBatch = { changes: ChangeEvent[]; conflicts: ImportConflict[] }

/**
 * Name the line each move of `changes` takes its copy from, as that list has it
 * now, by the rules a move out of a list is re-targeted by
 * ({@link retargetImportedChanges}): the save on its own would look past a number
 * that means nothing here and take another copy of the card. A move without a
 * number is left to that search. So is one whose list cannot be read, for the save
 * to report.
 */
async function placeMoves(
  changes: readonly ChangeEvent[],
  sources: ReadonlyMap<string, MoveSource>,
  progress: readonly TargetProgress[],
): Promise<PlacedBatch> {
  const bySource = new Map<number, MoveFromChange[]>()
  for (const change of changes) {
    const source = sources.get(change.id)
    if (change.action !== 'move-to' || source === undefined) continue
    const { id, timestamp, cardName, tags, labels, note } = change
    const leaving: MoveFromChange = {
      id,
      timestamp,
      action: 'move-from',
      cardName,
      ...printingTupleOf(change),
      tags,
      labels,
      note,
      cardId: source.cardId,
      to: change.from,
    }
    bySource.set(source.target, [...(bySource.get(source.target) ?? []), leaving])
  }

  const placed = new Map<string, number | 'none'>()
  for (const [target, leaving] of bySource) {
    const source = progress[target]!
    source.basename ??= await resolveListBasename(source.ref)
    if (!source.basename.ok) continue
    const loaded = await loadLines(source.result.listType, source.basename.data)
    if (loaded === null) continue
    const { retargeted } = retargetImportedChanges({
      changes: leaving,
      allocateId: provisionalIdAllocator(),
      state: source.retarget,
      ...loaded,
    })
    const lines = new Map(loaded.lines.map((line) => [line.cardId, line]))
    for (const move of leaving) placed.set(move.id, 'none')
    for (const move of retargeted) {
      if (move.action !== 'move-from' || move.cardId === undefined) continue
      const line = lines.get(move.cardId)
      if (line !== undefined && givesCopy(line, move)) placed.set(move.id, move.cardId)
    }
  }

  const batch: PlacedBatch = { changes: [], conflicts: [] }
  for (const change of changes) {
    const line = placed.get(change.id)
    if (change.action !== 'move-to' || line === undefined) batch.changes.push(change)
    else if (line !== 'none') batch.changes.push({ ...change, sourceCardId: line })
    else batch.conflicts.push(...refusedToConflicts([{ change, reason: 'no-target' }]))
  }
  return batch
}

/** The lines of a list and how its type lands changes on them, or null when it cannot be read. */
async function loadLines(
  type: ListType,
  slug: string,
): Promise<Pick<RetargetParams, 'lines' | 'pins' | 'joinsLiveLine' | 'listLabels'> | null> {
  const target =
    type === 'deck' ? DECK_TARGET : type === 'collection' ? COLLECTION_TARGET : WANTED_TARGET
  const loaded = await target.load(slug)
  if (!loaded.ok) return null
  const { lines, listLabels } = loaded.data
  return { lines, listLabels, pins: target.pins, joinsLiveLine: target.targetsLiveLine }
}

/**
 * Apply one batch onto its target, folding the outcome into the target's
 * running result. Resolution happens on the target's first batch and is
 * remembered; a failure (resolution, load, or save) marks the target and stops
 * its later batches.
 */
async function applyBatch(
  progress: TargetProgress,
  changes: ChangeEvent[],
  writtenDecks: Set<string>,
): Promise<void> {
  const { result } = progress
  if (result.error !== undefined) return
  progress.basename ??= await resolveListBasename(progress.ref)
  const resolved = progress.basename
  if (!resolved.ok) {
    Object.assign(result, prefixedFields('error', resolved.error))
    return
  }
  if (result.slug === '') result.slug = resolved.data

  const outcome = await applyByKind(
    result.listType,
    resolved.data,
    changes,
    progress.retarget,
    writtenDecks,
  )
  // What landed before a failure stays, and is on disk.
  result.applied += outcome.retargeted.length
  result.conflicts.push(...outcome.conflicts)
  Object.assign(result, listGitWarning(result, outcome))
  if (outcome.error) Object.assign(result, prefixedFields('error', outcome.error))
}

/**
 * Combine the identical lines of every deck an import wrote, onto that list's
 * result. The bundle names every list its saves touch, so each deck has one.
 */
async function combineImportedDecks(
  decks: ReadonlySet<string>,
  results: readonly ListImportResult[],
): Promise<void> {
  if (decks.size === 0) return
  const written = (await loadAllLists()).filter(({ filePath }) => decks.has(filePath))
  for (const { filePath, ref } of written) {
    const combine = await saveDraftRetrying((files) =>
      combineDeckFile(files, filePath, { joinLastEntry: true }),
    )
    if (combine.linesCombined.length === 0) continue
    const slug = path.basename(filePath, '.md')
    const result = results.find(
      (list) => list.listType === 'deck' && (list.slug === slug || list.name === ref.name),
    )
    const count = combine.linesCombined.length
    const git = await autoCommitAndPush(
      path.dirname(filePath),
      combine.writtenFiles,
      `Combine identical lines in deck: ${ref.name} (${count} combined)`,
    )
    if (result !== undefined) {
      result.linesCombined = combine.linesCombined
      Object.assign(result, listGitWarning(result, git))
    }
  }
}

/**
 * Apply a change bundle to the underlying list files: every list's changes and
 * every move, merged into one timestamp-ordered stream and applied batch by
 * batch (see {@link planImportBatches}). Each batch loads its list fresh
 * immediately before saving it — necessary because an earlier batch's
 * cross-list move may have rewritten the file since (a move lands as a
 * `move-to` on its destination, whose save takes the copy out of the source).
 * A batch that fails to load or save is reported on its list's result, stops
 * that list's remaining batches, and does not stop the other lists'. Shared by
 * the admin `POST /api/import-changes` route and the `ritual import-changes`
 * CLI.
 */
export async function applyChangeBundle(bundle: ChangeBundle): Promise<BundleImportResult> {
  const plan = planImportBatches(bundle)
  const progress: TargetProgress[] = plan.targets.map((target): TargetProgress => ({
    ref: target,
    retarget: createRetargetState(listChangesFromBundle(bundle, target) ?? []),
    result: {
      listType: target.kind,
      slug: target.slug ?? '',
      name: target.name,
      applied: 0,
      conflicts: [],
    },
  }))
  // Combined once, after every batch: the bundle names lines by the `&N` they had
  // when it was made, so folding one between batches would send a later change
  // meant for it to every copy of the line it folded into.
  const writtenDecks = new Set<string>()
  for (const batch of plan.batches) {
    const target = progress[batch.target]!
    if (target.result.error !== undefined) continue
    const { changes, conflicts } = await placeMoves(batch.changes, plan.moveSources, progress)
    target.result.conflicts.push(...conflicts)
    if (changes.length > 0) await applyBatch(target, changes, writtenDecks)
  }
  await combineImportedDecks(
    writtenDecks,
    progress.map(({ result }) => result),
  )
  const lists = progress.map((p) => p.result)
  return { failedCount: lists.filter((l) => l.error !== undefined).length, lists }
}

/**
 * Build the one-line summary of a bundle import ("Applied 3 changes across 2
 * lists"). Shared verbatim by the admin `POST /api/import-changes` response, the
 * MCP `import_change_bundle` tool (which calls that route), and the CLI's
 * `--output json` payload, so all three surfaces report identically.
 *
 * A {@link SyncMessage}, not an `ApiMessage`: each count is a plural noun of its
 * own, nested as a param so a reader's locale pluralizes it rather than English
 * being glued into a translated sentence.
 */
export function bundleImportMessage(result: BundleImportResult): SyncMessage {
  const changes = syncRef('domain.count.changes', {
    count: result.lists.reduce((sum, l) => sum + l.applied, 0),
  })
  if (result.failedCount === 0) {
    return syncMessage('admin.api.importChanges.applied', {
      changes,
      lists: syncRef('domain.count.lists', { count: result.lists.length }),
    })
  }
  return syncMessage('admin.api.importChanges.appliedWithFailures', {
    changes,
    count: result.failedCount,
  })
}

/**
 * `POST /api/import-changes` — apply an exported change bundle. The body is the
 * raw exported JSON; the response reports per-list
 * applied counts, skipped conflicts, and errors.
 */
export function handleImportChanges(req: Request): Promise<Response> {
  // `readJsonObjectBody` does not fit here: the body is the bundle's raw text,
  // which `parseChangeBundle` parses and validates itself.
  return apiHandler(async () => {
    const read = await readBodyText(req, MAX_UPLOAD_BODY_SIZE)
    if (!read.ok) return read.response

    const parsed = parseChangeBundle(read.text)
    if (!parsed.ok) return nestedRefusal(changeProblemMessage(parsed.problem))

    const result = await applyChangeBundle(parsed.value)
    const body: BundleImportResponse = {
      success: true,
      ...result,
      ...bundleImportMessage(result),
    }
    return Response.json(body)
  })
}
