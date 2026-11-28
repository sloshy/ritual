/**
 * The list editor's working state as one immutable value, and every operation
 * on it as a pure function: `(state, ops, input) => { state, outcome }`.
 *
 * A state holds the list as the file has it (`baseline`), the list as edited
 * (`data`), the pending changes and undo stack (`log`), the `&N` pool, the
 * section-order and category baselines, the list's default labels, its content
 * hash and its custom art. After every operation:
 *
 * - `data` and `log` have changed together or not at all. A refused edit
 *   returns the very state it was given.
 * - `data` is either the previous data with the one recorded event applied, or
 *   the replay of the pending list over the baseline. Every operation that takes
 *   a pending change away replays.
 * - **I1** every `&N` on a live line is claimed in the pool.
 * - **I2** an id is free only when no live line holds it and no pending
 *   `add`/`move-to` carries it. A reserved gap is allowed; a duplicate never is.
 * - **I3** every staged-art id is on a live line: staged art follows its line,
 *   and comes back with it on undo.
 *
 * The pool is only ever read through {@link ReadonlyCardIdPool}; every write
 * goes to a fresh clone, so an older state never sees ids from a later one.
 *
 * Plain TypeScript: no reactive imports. `useEditor` publishes these states.
 */

import {
  type CardPrintingOptions,
  type CardTagChange,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateResult,
  type MovedCopySource,
  consolidateTagEdits,
  replaySectionOrder,
} from '../changes/change-event'
import {
  applyChangesCollectingMisses,
  type ApplyChange,
  type MissReason,
  type UnmatchedChange,
} from '../changes/apply-batch'
import { ID_LANDING, type IdReplayOps } from '../changes/replay-ids'
import {
  allocateId,
  claimId,
  clonePool,
  createIdPool,
  releaseId,
  type ReadonlyCardIdPool,
} from '../card/card-id'
import type { CardLabel, LabelOverride } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { Finish } from '../card/finish-condition'
import { foldCategoryCardName } from '../card/card-categories'
import type { CardArtRecord } from '../list/card-art'
import {
  applyCategoryChangesToRecord,
  recordFromJson,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import type { ListType } from '../list/list-type'
import type { CardContextInfo } from '../list-view/card-context'
import {
  EMPTY_CHANGE_LOG,
  dropChanges,
  foldGoneCardCategories,
  loadChanges,
  popUndo,
  recordChange,
  recordConsolidation,
  recordTagEdit,
  type ChangeLog,
  type UndoEntry,
} from './change-log'
import { tagEditInputs, type CardTagsEdit } from './tag-edits'
import { importIntoList, type ImportConflict } from './import-changes'
import { addedCardNamesFrom } from './session-changes'
import { artUndoActions, type ArtRestore } from './pending-art'
import {
  NO_STAGED_ART,
  applyArtActions,
  artStateFromLoad,
  stagedArtForLines,
  stagedArtOf,
  stagedArtOnLines,
  type EditorArtState,
} from './editor-art'

/**
 * How a list models multiple copies of the same printing. Decks keep one entry
 * carrying a quantity, so every copy shares a single card ID; collections and
 * wanted lists store one entry per copy, so each copy needs its own ID.
 */
export type CopyModel = 'quantity' | 'per-entry'

/**
 * What an add (or the record of what a remove took away) may carry beyond the
 * printing: the line's label override and its tags. Both ride the
 * `add`/`remove` event itself so they land on the copy the change is about —
 * and so a remove and a re-add under different overrides or tags are not read
 * as opposites (see `RemoveChange.labels` and `areOppositeChanges`).
 */
export type AddCardOptions = CardPrintingOptions & {
  labels?: LabelOverride
  tags?: CardTag[]
  /** The section an add lands in (a deck split stays in its line's section); ignored by a remove. */
  section?: string
}

/**
 * What a cross-list move records about the copy leaving: its printing and its
 * `MovedCopySource` payload — tags, **carried** labels (the line's override
 * applied to the list's default, as that list states them — `carriedLabels`)
 * and note, everything `ritual move` carries. The destination keeps them as its
 * type and default allow (`arrivalLabels`).
 */
export type MoveCardOptions = CardPrintingOptions & MovedCopySource

/** A change as the reducers take it: a flat list may aim a removal at one entry by file position. */
export type ApplyInput = ChangeInput & { fileOrder?: number }

/** What a list's load hands the editor. Hosts extend it with what they show beside the list. */
export type ListLoad<TData> = {
  slug: string
  data: TData
  contentHash: string
  /** A flat list's section order as the file has it. A deck derives its order from the data: `[]`. */
  sectionOrder: readonly string[]
  categories: CardCategoriesJson | null
  /** Sidecar trouble the load route reported, already rendered server-side. */
  categoryWarnings: readonly string[]
  /** The list's front-matter default labels. */
  labels: readonly CardLabel[] | undefined
  customArt: CardArtRecord | undefined
}

/** What the model knows about the list type it edits. Fixed for an editor's life; nothing reactive in it. */
export type EditorModelOps<TData> = {
  listType: ListType
  copyModel: CopyModel
  /**
   * The list type's reducer, unwrapped. The model supplies `listLabels` and
   * `onMiss` on every call. It must return new data and never mutate `data`:
   * older states share it.
   */
  applyChange: ApplyChange<TData, ApplyInput>
  /** `&N` → card name for every line that has an id. */
  cardNamesById: (data: TData) => ReadonlyMap<number, string>
  /** The card name on every line, with or without an id. */
  cardNames: (data: TData) => string[]
  mergeLine?: IdReplayOps<TData>['mergeLine']
  hasData: (data: TData) => boolean
  findCardId: (data: TData, cardName: string) => number | undefined
  /** One resolver for the live and the on-disk side. */
  findFinish: (data: TData, cardName: string, cardId?: number) => Finish
  findLanguage: (data: TData, cardName: string, cardId?: number) => CardLanguage | undefined
  /** A line's tags as the data holds them. */
  findTags: (data: TData, cardName: string, cardId?: number) => readonly CardTag[] | undefined
  sectionsOf?: (data: TData) => string[]
  cardCountsBySection?: (data: TData) => Record<string, number>
  cardSectionOf?: (data: TData, target: CardContextInfo) => string | undefined
}

/** Identifies one load (and the list it is of). A save answer for another load is dropped. Compared by identity. */
export type LoadMarker = { readonly slug: string }

export type EditorState<TData, TCardEntry = unknown> = {
  /** The load this state descends from; `load.slug` is the list it edits. */
  readonly load: LoadMarker
  /** The list as the file holds it: the load, advanced by each landed save. Replays start here. */
  readonly baseline: TData
  /** The list as edited. */
  readonly data: TData
  readonly log: ChangeLog<TCardEntry>
  /** Read-only here: every operation that changes it writes a fresh clone. */
  readonly pool: ReadonlyCardIdPool
  readonly baselineSectionOrder: readonly string[]
  readonly baselineCategories: CardCategoriesRecord
  readonly listLabels: readonly CardLabel[] | undefined
  readonly contentHash: string
  /** True once this load has saved; later saves fold into the same changelog entry. */
  readonly hasSavedThisSession: boolean
  /** A save's request is out: set by `beginSave`, cleared by the `settleSave` for this load. */
  readonly saving: boolean
  /**
   * A save renumbered a line while edits were still pending: the list owes a
   * re-read, reported by the first later settle that leaves nothing pending.
   */
  readonly reloadOwed: boolean
  /**
   * The ids the out-going save's `add`/`move-to` events carry. The save is
   * about to give them lines in the file, so until it settles they count as
   * carried (I2) even after an in-flight edit takes their line or event away.
   * Empty while no save is out.
   */
  readonly inFlightIds: ReadonlySet<number>
  readonly art: EditorArtState
}

/** The in-flight set while no save is out: one shared, never-written instance. */
export const NO_IN_FLIGHT_IDS: ReadonlySet<number> = Object.freeze(new Set<number>())

/** One operation's result: the next state and what happened. */
export type Step<TData, TCardEntry, O> = { state: EditorState<TData, TCardEntry>; outcome: O }

/** The ids every line of `data` carries. */
function lineIds<TData>(ops: EditorModelOps<TData>, data: TData): number[] {
  return [...ops.cardNamesById(data).keys()]
}

/**
 * Whether `cardId` is still carried: a pending `add` or `move-to` names it, or
 * the save that is out is about to give it a line (`inFlight`).
 */
function idIsCarried(
  changes: readonly ChangeEvent[],
  inFlight: ReadonlySet<number>,
  cardId: number,
): boolean {
  return (
    inFlight.has(cardId) ||
    changes.some(
      (change) =>
        (change.action === 'add' || change.action === 'move-to') && change.cardId === cardId,
    )
  )
}

/** The ids the `add`/`move-to` events among `changes` carry. Shared with `editor-save.ts`. */
export function carriedLineIds(changes: readonly ChangeEvent[]): number[] {
  return changes.flatMap((change) =>
    (change.action === 'add' || change.action === 'move-to') && change.cardId !== undefined
      ? [change.cardId]
      : [],
  )
}

/**
 * A pool rebuilt for `data` and `changes`: the line ids plus every id a pending
 * add carries or the save that is out (`inFlight`) is sending (I1, I2).
 */
function poolFor<TData>(
  ops: EditorModelOps<TData>,
  data: TData,
  changes: readonly ChangeEvent[],
  inFlight: ReadonlySet<number>,
): ReadonlyCardIdPool {
  return createIdPool([
    ...new Set([...lineIds(ops, data), ...carriedLineIds(changes), ...inFlight]),
  ])
}

export function createEditorState<TData, TCardEntry>(
  load: ListLoad<TData>,
  ops: EditorModelOps<TData>,
): EditorState<TData, TCardEntry> {
  return {
    load: { slug: load.slug },
    baseline: load.data,
    data: load.data,
    log: EMPTY_CHANGE_LOG,
    pool: poolFor(ops, load.data, [], NO_IN_FLIGHT_IDS),
    baselineSectionOrder: load.sectionOrder,
    baselineCategories: recordFromJson(load.categories),
    listLabels: load.labels,
    contentHash: load.contentHash,
    hasSavedThisSession: false,
    saving: false,
    reloadOwed: false,
    inFlightIds: NO_IN_FLIGHT_IDS,
    art: artStateFromLoad(load.customArt, lineIds(ops, load.data)),
  }
}

// ---------------------------------------------------------------------------
// Selectors

/** Section names in display order: the deck's own, or the flat baseline replayed. */
export function sectionOrderOf<TData>(
  state: EditorState<TData>,
  ops: EditorModelOps<TData>,
): readonly string[] {
  return ops.sectionsOf
    ? ops.sectionsOf(state.data)
    : replaySectionOrder(state.baselineSectionOrder, state.log.changes)
}

/** The categories record: the on-disk one with the pending category events replayed. */
export function categoriesRecordOf(state: EditorState<unknown>): CardCategoriesRecord {
  return applyCategoryChangesToRecord(state.baselineCategories, state.log.changes)
}

/** Card names added this session that the on-disk list does not hold. */
export function addedCardNamesOf<TData>(
  state: EditorState<TData>,
  ops: EditorModelOps<TData>,
): string[] {
  return addedCardNamesFrom(state.log.changes, (name) => ops.findCardId(state.baseline, name))
}

/** Whether anything is pending. */
export function isDirty(state: EditorState<unknown>): boolean {
  return state.log.changes.length > 0
}

/**
 * Whether the list owes a re-read now: a save renumbered a line while edits
 * were pending, and nothing is pending any more. What a host checks after
 * `undo` and `discard`, which can empty the pending list without a settle (a
 * settle reports it as `needsReload`).
 */
export function reloadDue(state: EditorState<unknown>): boolean {
  return state.reloadOwed && !isDirty(state)
}

// ---------------------------------------------------------------------------
// Outcomes

/** What an applied step did to the list's lines. */
export type LineEffects = {
  /** `&N`s whose line left the list in this step; each was released to the pool. */
  releasedIds: readonly number[]
  /** Card names whose last line left; their pending `set-categories` were folded onto this step's undo entry. */
  goneCardNames: readonly string[]
}

/** The engine would not take the edit: nothing was recorded and the state is unchanged. */
export type Refused = { kind: 'refused'; reason: MissReason }

/** A save's request is out, so the step would re-issue ids the save is about to report on. */
export type SavingRefusal = { kind: 'refused'; reason: 'saving' }

/** Pending changes a replay refused; they were dropped from the pending list and the undo stack. */
export type ReplayDrop = { refused: readonly UnmatchedChange<ChangeEvent>[] }

export type EventOutcome =
  | ({ kind: 'recorded'; change: ChangeEvent } & LineEffects)
  /** The pending opposite was removed instead; the data was rebuilt by replay. */
  | ({ kind: 'cancelled'; cancelled: ChangeEvent } & LineEffects & ReplayDrop)
  | Refused

export type LatestOutcome =
  /**
   * A new event is pending; `replaced` is the older pending one it displaced
   * (the data was then rebuilt by replay, which may have refused others).
   */
  | ({ kind: 'recorded'; change: ChangeEvent; replaced: ChangeEvent | null } & LineEffects &
      ReplayDrop)
  /** The value is back at the on-disk one: the pending event was removed and the data rebuilt by replay. */
  | ({ kind: 'cancelled'; cancelled: ChangeEvent } & LineEffects & ReplayDrop)
  /** Nothing pending and the value equals the on-disk one: nothing changed. */
  | { kind: 'unchanged' }
  | Refused

export type TagEditOutcome =
  | { kind: 'recorded'; added: CardTagChange[]; cancelled: CardTagChange[] }
  | { kind: 'unchanged' }
  | Refused

export type UndoOutcome<TCardEntry = unknown> =
  | ({
      kind: 'undone'
      entry: UndoEntry<TCardEntry>
      releasedIds: readonly number[]
      claimedIds: readonly number[]
    } & ReplayDrop)
  | { kind: 'nothing-to-undo' }
  | SavingRefusal

export type ImportOutcome =
  | {
      kind: 'imported'
      loaded: number
      conflicts: ImportConflict[]
      /** Cards the import added that the on-disk list does not hold (display data to fetch). */
      addedCardNames: string[]
    }
  | SavingRefusal

export type RestoreOutcome = ({ kind: 'restored'; restored: number } & ReplayDrop) | SavingRefusal

// ---------------------------------------------------------------------------
// Shared internals

/** The live data with one input applied. */
type Applied<TData> = { kind: 'applied'; data: TData }

/** Apply one input to the live data; the first miss the reducer reports refuses it. */
function applyOne<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  input: ApplyInput,
): Applied<TData> | Refused {
  const misses: MissReason[] = []
  const data = ops.applyChange(state.data, input, {
    listLabels: state.listLabels,
    onMiss: (miss) => misses.push(miss),
  })
  const [reason] = misses
  return reason === undefined ? { kind: 'applied', data } : { kind: 'refused', reason }
}

/** The data a pending list replays to over `baseline`, with the refused changes dropped from it. */
export type Replayed<TData, TCardEntry> = {
  data: TData
  log: ChangeLog<TCardEntry>
  refused: UnmatchedChange<ChangeEvent>[]
}

/**
 * Replay `log` over `baseline` and drop what the engine refused from the log.
 * Shared with `editor-save.ts`, whose settle replays over the saved baseline.
 */
export function replayOver<TData, TCardEntry>(
  baseline: TData,
  listLabels: readonly CardLabel[] | undefined,
  ops: EditorModelOps<TData>,
  log: ChangeLog<TCardEntry>,
): Replayed<TData, TCardEntry> {
  const { data, unmatched } = applyChangesCollectingMisses(baseline, log.changes, ops.applyChange, {
    listLabels,
  })
  return {
    data,
    log: dropChanges(log, new Set(unmatched.map((item) => item.change.id))),
    refused: unmatched,
  }
}

/** The pool after the list moved from one set of lines to another, and the ids that moved. */
export type PoolAfterLines = {
  readonly pool: ReadonlyCardIdPool
  readonly releasedIds: readonly number[]
  readonly claimedIds: readonly number[]
}

/**
 * Reconcile the pool with what happened to the lines: release every `&N` that
 * was on a line before and is on none after — unless a pending `add`/`move-to`
 * (`pending`) still carries it or the save that is out sends it (`inFlight`)
 * (I2) — and claim every one that appeared (I1).
 * The rule every step that changes the lines without rebuilding the pool goes
 * through. Clones before writing; returns `pool` itself when no id moved.
 * Shared with `editor-save.ts`.
 */
export function poolAfterLines<TData>(
  ops: EditorModelOps<TData>,
  before: TData,
  after: TData,
  pool: ReadonlyCardIdPool,
  pending: readonly ChangeEvent[],
  inFlight: ReadonlySet<number>,
): PoolAfterLines {
  const beforeIds = ops.cardNamesById(before)
  const afterIds = ops.cardNamesById(after)
  const releasedIds = [...beforeIds.keys()].filter(
    (id) => !afterIds.has(id) && !idIsCarried(pending, inFlight, id),
  )
  const claimedIds = [...afterIds.keys()].filter((id) => !beforeIds.has(id))
  if (releasedIds.length === 0 && claimedIds.length === 0) {
    return { pool, releasedIds, claimedIds }
  }
  const next = clonePool(pool)
  for (const id of releasedIds) releaseId(next, id)
  for (const id of claimedIds) claimId(next, id)
  return { pool: next, releasedIds, claimedIds }
}

/**
 * The pool with `cardId` released when it names nothing: no line of `data`
 * holds it, no pending `add`/`move-to` carries it and the save that is out
 * does not send it (`inFlight`) — an id drawn for an add whose line never came
 * to be under it. Null when it still names something or was free already.
 */
function releaseOrphan<TData>(
  ops: EditorModelOps<TData>,
  pool: ReadonlyCardIdPool,
  cardId: number,
  data: TData,
  changes: readonly ChangeEvent[],
  inFlight: ReadonlySet<number>,
): ReadonlyCardIdPool | null {
  if (!pool.usedIds.has(cardId)) return null
  if (ops.cardNamesById(data).has(cardId) || idIsCarried(changes, inFlight, cardId)) return null
  const next = clonePool(pool)
  releaseId(next, cardId)
  return next
}

/** The undo stack with `restores` added to its last entry's art restores. */
function fileArtRestores<TCardEntry>(
  log: ChangeLog<TCardEntry>,
  restores: readonly ArtRestore[],
): ChangeLog<TCardEntry> {
  const last = log.undoStack.at(-1)
  if (last === undefined || restores.length === 0) return log
  const filed: UndoEntry<TCardEntry> = {
    ...last,
    artRestores: [...(last.artRestores ?? []), ...restores],
  }
  return { changes: log.changes, undoStack: log.undoStack.with(-1, filed) }
}

/** The pool, log and art after a step moved the list from `before` to `after`, and what it did. */
type LineEffectsResult<TCardEntry> = {
  pool: ReadonlyCardIdPool
  log: ChangeLog<TCardEntry>
  art: EditorArtState
  effects: LineEffects
}

/**
 * Account for the lines a step changed: reconcile the pool with them
 * ({@link poolAfterLines}, against `log`'s pending list), drop the staged art
 * of every id that left (I3), and fold the pending `set-categories` of every
 * card name whose last line left onto the log's last undo entry. With
 * `fileOnEntry` the step pushed that entry, and the dropped art is filed on it
 * too, so undoing the step brings the art back with the line.
 */
function lineEffects<TData, TCardEntry>(
  ops: EditorModelOps<TData>,
  before: TData,
  after: TData,
  state: EditorState<TData, TCardEntry>,
  log: ChangeLog<TCardEntry>,
  fileOnEntry: boolean,
): LineEffectsResult<TCardEntry> {
  const { pool, releasedIds } = poolAfterLines(
    ops,
    before,
    after,
    state.pool,
    log.changes,
    state.inFlightIds,
  )
  const art = stagedArtOnLines(state.art, ops.cardNamesById(after))
  const remaining = new Set(ops.cardNames(after).map(foldCategoryCardName))
  const goneCardNames: string[] = []
  const gone = new Set<string>()
  for (const name of ops.cardNames(before)) {
    const key = foldCategoryCardName(name)
    if (remaining.has(key) || gone.has(key)) continue
    gone.add(key)
    goneCardNames.push(name)
  }
  let nextLog = log
  for (const name of goneCardNames) nextLog = foldGoneCardCategories(nextLog, name)
  if (fileOnEntry) nextLog = fileArtRestores(nextLog, art.restores)
  return { pool, log: nextLog, art: art.art, effects: { releasedIds, goneCardNames } }
}

/** The state with `data` and `log` replaced by a replay of `log`, and the step's line effects. */
export type ReplayStep<TData, TCardEntry> = {
  state: EditorState<TData, TCardEntry>
  effects: LineEffects
  refused: UnmatchedChange<ChangeEvent>[]
}

/**
 * Replay `log` over the baseline (with `listLabels`, by default the state's),
 * then account for the lines that came and went. `fileOnEntry` as for
 * {@link lineEffects}. Shared with `editor-save.ts`.
 */
export function replayStep<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  log: ChangeLog<TCardEntry>,
  fileOnEntry: boolean,
  listLabels: readonly CardLabel[] | undefined = state.listLabels,
): ReplayStep<TData, TCardEntry> {
  const replayed = replayOver(state.baseline, listLabels, ops, log)
  const lines = lineEffects(ops, state.data, replayed.data, state, replayed.log, fileOnEntry)
  return {
    state: {
      ...state,
      listLabels,
      data: replayed.data,
      log: lines.log,
      pool: lines.pool,
      art: lines.art,
    },
    effects: lines.effects,
    refused: replayed.refused,
  }
}

// ---------------------------------------------------------------------------
// Step primitives

export type RecordEventInput<TCardEntry> = {
  /** The event to record. */
  record: ChangeInput
  /** What to apply to the live data. Defaults to `record`. */
  apply?: ApplyInput
  removedCardData?: TCardEntry
}

/**
 * Apply an edit and record it, or — when it is the opposite of a pending
 * change — take that change back instead and rebuild the data by replay.
 */
export function recordEvent<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  input: RecordEventInput<TCardEntry>,
): Step<TData, TCardEntry, EventOutcome> {
  const applied = applyOne(state, ops, input.apply ?? input.record)
  if (applied.kind === 'refused') return { state, outcome: applied }
  const recorded = recordChange(state.log, input.record, input.removedCardData)
  if (recorded.kind === 'added') {
    const lines = lineEffects(ops, state.data, applied.data, state, recorded.log, true)
    return {
      state: { ...state, data: applied.data, log: lines.log, pool: lines.pool, art: lines.art },
      outcome: { kind: 'recorded', change: recorded.change, ...lines.effects },
    }
  }
  const step = replayStep(state, ops, recorded.log, true)
  let next = step.state
  // An id drawn for an add that ended up restoring a line under another id
  // (or under none) names nothing now: give it back.
  const recordedId = 'cardId' in input.record ? input.record.cardId : undefined
  const orphaned =
    recordedId === undefined
      ? null
      : releaseOrphan(ops, next.pool, recordedId, next.data, next.log.changes, next.inFlightIds)
  if (orphaned !== null) next = { ...next, pool: orphaned }
  return {
    state: next,
    outcome: {
      kind: 'cancelled',
      cancelled: recorded.cancelled,
      ...step.effects,
      refused: step.refused,
    },
  }
}

/**
 * Record a "latest wins" edit. `consolidate` is one of change-event's
 * `consolidateSet*`, closed over its arguments. The event the consolidation
 * built is the one applied, so the screen holds exactly what the save replays.
 * When the consolidation took a pending event out (replaced or cancelled), the
 * data is rebuilt by replay: the event it replaced may have targeted another
 * line than the new one does.
 */
export function recordLatest<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  consolidate: (changes: readonly ChangeEvent[]) => ConsolidateResult,
): Step<TData, TCardEntry, LatestOutcome> {
  const recorded = recordConsolidation(state.log, consolidate(state.log.changes))
  if (recorded === null) return { state, outcome: { kind: 'unchanged' } }
  if (recorded.kind === 'added' && recorded.replaced === null) {
    const applied = applyOne(state, ops, recorded.change)
    if (applied.kind === 'refused') return { state, outcome: applied }
    const lines = lineEffects(ops, state.data, applied.data, state, recorded.log, true)
    return {
      state: { ...state, data: applied.data, log: lines.log, pool: lines.pool, art: lines.art },
      outcome: {
        kind: 'recorded',
        change: recorded.change,
        replaced: null,
        ...lines.effects,
        refused: [],
      },
    }
  }
  const step = replayStep(state, ops, recorded.log, true)
  if (recorded.kind === 'cancelled') {
    return {
      state: step.state,
      outcome: {
        kind: 'cancelled',
        cancelled: recorded.cancelled,
        ...step.effects,
        refused: step.refused,
      },
    }
  }
  const { change } = recorded
  const own = step.refused.find((item) => item.change.id === change.id)
  if (own !== undefined) return { state, outcome: { kind: 'refused', reason: own.reason } }
  return {
    state: step.state,
    outcome: {
      kind: 'recorded',
      change,
      replaced: recorded.replaced,
      ...step.effects,
      refused: step.refused,
    },
  }
}

/**
 * Set a card's tags. The per-tag inputs apply in order to the live data — a
 * miss on any refuses the whole edit — and the events consolidate against the
 * live tag set, so a tag added and removed again in one session leaves nothing
 * pending. No replay is needed: the live data takes the same delta either way,
 * and tags move no line.
 */
export function recordTags<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  edit: CardTagsEdit,
): Step<TData, TCardEntry, TagEditOutcome> {
  const inputs = tagEditInputs(edit)
  if (inputs.length === 0) return { state, outcome: { kind: 'unchanged' } }
  let data = state.data
  for (const input of inputs) {
    const applied = applyOne({ ...state, data }, ops, input)
    if (applied.kind === 'refused') return { state, outcome: applied }
    data = applied.data
  }
  const result = consolidateTagEdits(
    state.log.changes,
    edit.cardName,
    edit.tags,
    edit.currentTags,
    edit.cardId,
  )
  if (result.addedChanges.length === 0 && result.cancelledChanges.length === 0) {
    return { state, outcome: { kind: 'unchanged' } }
  }
  return {
    state: { ...state, data, log: recordTagEdit(state.log, result) },
    outcome: { kind: 'recorded', added: result.addedChanges, cancelled: result.cancelledChanges },
  }
}

/**
 * Draw the next free `&N`. An id drawn for an edit that is then refused stays
 * reserved until a load, import, restore or discard rebuilds the pool: a gap,
 * never a duplicate.
 */
export function allocateCardId<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
): Step<TData, TCardEntry, number> {
  const pool = clonePool(state.pool)
  const id = allocateId(pool)
  return { state: { ...state, pool }, outcome: id }
}

// ---------------------------------------------------------------------------
// Undo, import, restore, discard, metadata

/**
 * Take back the last undo entry: the pending list as it was before it, the
 * data replayed over the baseline, the pool reconciled with the lines that
 * came back and went ({@link poolAfterLines}), the staged art the entry
 * changed restored where nothing since has replaced it, and the staged art of
 * ids its replay took off the lines dropped. An undone `add` or `move-to`
 * whose id ends up on no line and in no pending add also frees that id: it
 * was drawn for a line that no longer comes to be. Refused while a save is
 * out: the entry may name a change the save is sending.
 */
export function undo<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): Step<TData, TCardEntry, UndoOutcome<TCardEntry>> {
  if (state.saving) return { state, outcome: { kind: 'refused', reason: 'saving' } }
  const popped = popUndo(state.log)
  if (popped === null) return { state, outcome: { kind: 'nothing-to-undo' } }
  const { entry } = popped
  const replayed = replayOver(state.baseline, state.listLabels, ops, popped.log)
  const lines = poolAfterLines(
    ops,
    state.data,
    replayed.data,
    state.pool,
    replayed.log.changes,
    state.inFlightIds,
  )
  let pool = lines.pool
  const releasedIds = [...lines.releasedIds]
  const added = entry.addedChange
  if ((added?.action === 'add' || added?.action === 'move-to') && added.cardId !== undefined) {
    const orphaned = releaseOrphan(
      ops,
      pool,
      added.cardId,
      replayed.data,
      replayed.log.changes,
      state.inFlightIds,
    )
    if (orphaned !== null) {
      pool = orphaned
      releasedIds.push(added.cardId)
    }
  }
  const restores = entry.artRestores
  const restored =
    restores === undefined
      ? state.art
      : applyArtActions(
          state.art,
          artUndoActions(restores, (cardId) => stagedArtOf(state.art, cardId)),
        ).art
  const art = stagedArtOnLines(restored, ops.cardNamesById(replayed.data)).art
  return {
    state: { ...state, data: replayed.data, log: replayed.log, pool, art },
    outcome: {
      kind: 'undone',
      entry,
      releasedIds,
      claimedIds: lines.claimedIds,
      refused: replayed.refused,
    },
  }
}

/**
 * Load an imported change file's events as the pending list: re-aimed at the
 * on-disk list's ids, each new line given the id it gets in apply order, and
 * the pool rebuilt from the lines the import leaves and the ids its pending
 * adds carry. Refused while a save is out: the save's answer is about to
 * report the ids the import would re-issue.
 */
export function importChanges<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  imported: readonly ChangeEvent[],
): Step<TData, TCardEntry, ImportOutcome> {
  if (state.saving) return { state, outcome: { kind: 'refused', reason: 'saving' } }
  const result = importIntoList({
    data: state.baseline,
    changes: [...imported],
    currentNames: ops.cardNamesById(state.baseline),
    ops: {
      apply: ops.applyChange,
      cardIds: (data) => lineIds(ops, data),
      mergeLine: ops.mergeLine,
      ...ID_LANDING[ops.listType],
    },
    listLabels: state.listLabels,
  })
  return {
    state: {
      ...state,
      data: result.data,
      log: loadChanges(result.applied),
      pool: poolFor(ops, result.data, result.applied, state.inFlightIds),
      art: stagedArtForLines(
        state.art,
        ops.cardNamesById(state.data),
        ops.cardNamesById(result.data),
        ops.cardNamesById(state.baseline),
      ),
    },
    outcome: {
      kind: 'imported',
      loaded: result.applied.length,
      conflicts: result.conflicts,
      addedCardNames: addedCardNamesFrom(result.applied, (name) =>
        ops.findCardId(state.baseline, name),
      ),
    },
  }
}

/**
 * Resume a change list captured from this same baseline, verbatim: every id
 * is kept as recorded. Changes the replay refuses are dropped; the pool is
 * rebuilt from the replayed lines and the ids the pending adds carry. Refused
 * while a save is out, as an import is.
 */
export function restoreSession<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  restored: readonly ChangeEvent[],
): Step<TData, TCardEntry, RestoreOutcome> {
  if (state.saving) return { state, outcome: { kind: 'refused', reason: 'saving' } }
  if (restored.length === 0) {
    return { state, outcome: { kind: 'restored', restored: 0, refused: [] } }
  }
  const replayed = replayOver(state.baseline, state.listLabels, ops, loadChanges(restored))
  return {
    state: {
      ...state,
      data: replayed.data,
      log: replayed.log,
      pool: poolFor(ops, replayed.data, replayed.log.changes, state.inFlightIds),
      art: stagedArtForLines(
        state.art,
        ops.cardNamesById(state.data),
        ops.cardNamesById(replayed.data),
        ops.cardNamesById(state.baseline),
      ),
    },
    outcome: {
      kind: 'restored',
      restored: replayed.log.changes.length,
      refused: replayed.refused,
    },
  }
}

/**
 * Drop every pending edit: back to the baseline, the pool rebuilt from it (and
 * from the ids a save that is out still sends), staged art gone. Returns the
 * state itself when there is nothing to drop.
 */
export function discard<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): EditorState<TData, TCardEntry> {
  if (
    state.data === state.baseline &&
    state.log.changes.length === 0 &&
    state.log.undoStack.length === 0 &&
    state.art.staged.size === 0
  ) {
    return state
  }
  return {
    ...state,
    data: state.baseline,
    log: EMPTY_CHANGE_LOG,
    pool: poolFor(ops, state.baseline, [], state.inFlightIds),
    art: { ...state.art, staged: NO_STAGED_ART },
  }
}

/** An out-of-band write to the same file (the Labels or Cover Image modal) returned these. */
export type MetadataAdoption = { contentHash: string; labels?: readonly CardLabel[] | undefined }

/** Whether two default-label lists name the same labels in the same order. */
function sameLabels(
  a: readonly CardLabel[] | undefined,
  b: readonly CardLabel[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((label, i) => label === right[i])
}

/**
 * Adopt what an out-of-band metadata write returned: the file's new hash and,
 * when the write set them, its default labels. New defaults change how pending
 * adds and arrivals land, so the pending list is replayed over the baseline
 * under them: the screen shows what the save will write.
 */
export function adoptMetadata<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  adoption: MetadataAdoption,
  setsLabels: boolean,
): EditorState<TData, TCardEntry> {
  const hashed = { ...state, contentHash: adoption.contentHash }
  if (!setsLabels || sameLabels(state.listLabels, adoption.labels)) return hashed
  return replayStep(hashed, ops, state.log, false, adoption.labels).state
}
