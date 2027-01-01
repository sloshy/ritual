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
 *   a pending change away replays. A replay applies a card event other than an
 *   `add` or `move-to` only to the line its `cardId` names, and drops one whose
 *   line is gone as a miss ({@link replayApply}), never landing it on another
 *   line of the same card. It applies such an event only when every line
 *   carrying its id is its card, so it never lands on another card either.
 * - **I1** every `&N` on a live line is claimed in the pool.
 * - **I2** an id is free only when no live line holds it and no pending
 *   `add`/`move-to` carries it. A reserved gap is allowed; a duplicate never is.
 * - **I3** every staged-art id is on a live line: staged art follows its line,
 *   and comes back with it on undo.
 *
 * While a save is out, the changes it sends are frozen (`sentChangeIds`): an
 * edit can neither cancel nor replace one, so an edit that takes a sent change
 * back is recorded as an event of its own, and the next save sends it.
 *
 * Cancelling a pending change instead of recording its opposite is a shortcut,
 * taken only when the pending list without that change replays to what the
 * user sees. An opposite event cancels only when that replay refuses no other
 * pending change; otherwise it is recorded as it is ({@link recordEvent}). A
 * tag edit cancels only when that replay gives the same lines as the data with
 * the edit applied, since tags decide which deck lines merge; otherwise the
 * opposite tag events are recorded ({@link recordTags}).
 *
 * A `set-categories` whose card has no line in `data` is **dormant**: it stays
 * in the pending list where it was recorded, but it is not one of the pending
 * changes ({@link liveChangesOf}): it does not make the list dirty, a save does
 * not send it, and the categories record leaves it out. Dormancy is read off
 * the data ({@link dormantChangeIds}), never stored, so however a line of that
 * name comes back (a re-add, an undo, a cancelled removal), the event counts
 * again from where it stands. A landed save does not change the categories of
 * any card with a line on screen: a card's events stay while the saved file
 * has a line of it, go when neither the file nor the screen has one (the save
 * pruned the name), and a card back on screen that the file no longer holds
 * gets one event carrying what it shows (`settledCategoryLog`).
 *
 * The pool is only ever read through {@link ReadonlyCardIdPool}; every write
 * goes to a fresh clone, so an older state never sees ids from a later one.
 *
 * Plain TypeScript: no reactive imports. `useEditor` publishes these states.
 */

import type { UnnumberedLines } from '../list/numbered-lines'
import type { LineCombine } from '../changes/deck-combine'
import {
  type BaseChange,
  type CardPrintingOptions,
  type CardTagChange,
  type ChangeAction,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateResult,
  type MovedCopySource,
  type PrintingTuple,
  consolidateTagEdits,
  isSetCategoriesFor,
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
  pruneCardCategories,
  recordFromJson,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import type { ListType } from '../list/list-type'
import {
  EMPTY_CHANGE_LOG,
  NO_FROZEN_CHANGES,
  consolidateUnfrozen,
  dropChanges,
  landsALine,
  loadChanges,
  popUndo,
  recordChange,
  recordConsolidation,
  recordTagEdit,
  type ChangeLog,
  type RecordedChange,
  type UndoEntry,
} from './change-log'
import { tagEditInputs, type CardTagsEdit } from './tag-edits'
import {
  importIntoList,
  refusedToConflicts,
  type ImportConflict,
  type RetargetLine,
} from './import-changes'
import { addedCardNamesFrom } from './session-changes'
import { artUndoActions, type ArtRestore } from './pending-art'
import {
  NO_STAGED_ART,
  applyArtActions,
  artOnLine,
  artStateFromLoad,
  stagedArtForLines,
  stagedArtOf,
  stagedArtOnLines,
  type EditorArtState,
} from './editor-art'

import type { CopyModel } from './copy-model'

export type { CopyModel } from './copy-model'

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

/** What a list's load hands the editor. Hosts extend it with what they show beside the list. */
export type ListLoad<TData> = {
  slug: string
  data: TData
  contentHash: string
  /** The lines the file has not numbered yet; omitted when it numbers them all. */
  unnumbered?: UnnumberedLines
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
  applyChange: ApplyChange<TData, ChangeInput>
  /** `&N` → card name for every line that has an id. */
  cardNamesById: (data: TData) => ReadonlyMap<number, string>
  /** The card name on every line, with or without an id. */
  cardNames: (data: TData) => string[]
  /** Every line that carries an id, with its card and printing, in file order: what an import is re-aimed at. */
  retargetLines: (data: TData) => readonly RetargetLine[]
  /** The card name of every line carrying `cardId`, in file order (a file may hold a number twice). */
  namesWithId: (data: TData, cardId: number) => readonly string[]
  /**
   * Whether two values of the list hold the same multiset of lines: neither
   * their order nor a flat entry's `fileOrder` is content, so two identical
   * id-less lines are interchangeable (`same-lines.ts` has the flat and deck
   * rules).
   */
  sameLines: (a: TData, b: TData) => boolean
  mergeLine?: IdReplayOps<TData>['mergeLine']
  findCardId: (data: TData, cardName: string) => number | undefined
  /**
   * The line readers. Each reads the line whose id is `cardId` AND whose name
   * is `cardName`, else the first line named `cardName`. The reducers' first
   * targeting tier matches the id alone, so the two agree only while a number
   * names one card: the model refuses an event whose id another card's line
   * carries ({@link idNamesAnotherCard}), and one whose id no line carries
   * while a line of the name remains ({@link idNamesNoLine}), which a reader
   * and a reducer would both take for that other line. The latest-wins edits
   * read their originals, and what an event did, through them.
   */
  /** The line's finish; `'nonfoil'` for a line without one, or when no line matches. */
  findFinish: (data: TData, cardName: string, cardId?: number) => Finish
  /** The line's written language; undefined means English (a bare line), or no line. */
  findLanguage: (data: TData, cardName: string, cardId?: number) => CardLanguage | undefined
  /**
   * The line's printing (set, collector number, finish, condition, language);
   * an absent field is the line's default. Undefined when no line matches.
   */
  findPrinting: (data: TData, cardName: string, cardId?: number) => PrintingTuple | undefined
  /** The section the line sits in; undefined when no line matches. */
  findSection: (data: TData, cardName: string, cardId?: number) => string | undefined
  /** The line's label override; undefined when it carries none (or no line matches). */
  findLabels: (data: TData, cardName: string, cardId?: number) => LabelOverride | undefined
  /** A line's tags as the data holds them. */
  findTags: (data: TData, cardName: string, cardId?: number) => readonly CardTag[] | undefined
  sectionsOf?: (data: TData) => string[]
  cardCountsBySection?: (data: TData) => Record<string, number>
  /**
   * `data` with the line carrying `from` that names `cardName` carrying `to`
   * instead (a settle calls it only when one line carries `from`). Pure: new
   * data, `data` untouched.
   */
  renumberLine: (data: TData, from: number, to: number, cardName: string) => TData
  /**
   * `data` with the line `foldedId` gone and its copies on the line `survivorId`,
   * as the save that combined them wrote it; `null` when `data` does not hold
   * both as lines of the card. Omitted on a flat list, whose lines never combine.
   */
  foldLine?: (data: TData, combine: LineCombine) => TData | null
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
  /**
   * The load's {@link ListLoad.unnumbered}, following a front-matter write to its
   * new hash. A save numbers every line, and leaves this on the hash before it.
   */
  readonly unnumbered: UnnumberedLines | undefined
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
   * How many landed saves of this load renumbered a line. A number held from
   * before one may name another line now, whatever is pending.
   */
  readonly renumberings: number
  /**
   * The ids the out-going save's `add`/`move-to` events carry. The save is
   * about to give them lines in the file, so until it settles they count as
   * carried (I2) even after an in-flight edit takes their line or event away.
   * Empty while no save is out.
   */
  readonly inFlightIds: ReadonlySet<number>
  /**
   * The ids of the changes the out-going save sends. Frozen until it settles:
   * no edit cancels or replaces one of them. Empty while no save is out.
   */
  readonly sentChangeIds: ReadonlySet<string>
  readonly art: EditorArtState
}

/**
 * What a callback that answers later than its gesture holds of the list it
 * was opened on: the load, and how many renumbering saves it had seen.
 */
export type TransactBinding = { readonly load: LoadMarker; readonly renumberings: number }

/** The binding of a callback opened on `state`. */
export function bindingOf(state: EditorState<unknown, unknown>): TransactBinding {
  return { load: state.load, renumberings: state.renumberings }
}

/**
 * Whether `state` is still the list `binding` was opened on: the same load,
 * and no landed save has renumbered a line since.
 */
export function bindingIsCurrent(
  binding: TransactBinding,
  state: EditorState<unknown, unknown>,
): boolean {
  return state.load === binding.load && state.renumberings === binding.renumberings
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
 * How many lines of `data` carry no `&N`: all the lines but those carrying one
 * (a number held twice counts each line). Shared with `editor-save.ts`.
 */
export function idlessLineCount<TData>(ops: EditorModelOps<TData>, data: TData): number {
  let numbered = 0
  for (const id of ops.cardNamesById(data).keys()) numbered += ops.namesWithId(data, id).length
  return ops.cardNames(data).length - numbered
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
    inFlight.has(cardId) || changes.some((change) => landsALine(change) && change.cardId === cardId)
  )
}

/** The ids the `add`/`move-to` events among `changes` carry. Shared with `editor-save.ts`. */
export function carriedLineIds(changes: readonly ChangeEvent[]): number[] {
  return changes.flatMap((change) =>
    landsALine(change) && change.cardId !== undefined ? [change.cardId] : [],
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
    unnumbered: load.unnumbered,
    hasSavedThisSession: false,
    saving: false,
    reloadOwed: false,
    renumberings: 0,
    inFlightIds: NO_IN_FLIGHT_IDS,
    sentChangeIds: NO_FROZEN_CHANGES,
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

/** The folded card name of every line of `data`. Shared with `editor-save.ts`. */
export function foldedLineNames<TData>(
  ops: EditorModelOps<TData>,
  data: TData,
): ReadonlySet<string> {
  return new Set(ops.cardNames(data).map(foldCategoryCardName))
}

/** The ids of the `set-categories` events among `changes` whose folded card name is not in `onLines`. */
function dormantAmong(
  onLines: ReadonlySet<string>,
  changes: readonly ChangeEvent[],
): ReadonlySet<string> {
  return new Set(
    changes
      .filter(
        (change) =>
          change.action === 'set-categories' && !onLines.has(foldCategoryCardName(change.cardName)),
      )
      .map((change) => change.id),
  )
}

/** `changes` without the ones `dormant` names; `changes` itself when it names none. */
function withoutDormant(
  changes: readonly ChangeEvent[],
  dormant: ReadonlySet<string>,
): readonly ChangeEvent[] {
  return dormant.size === 0 ? changes : changes.filter((change) => !dormant.has(change.id))
}

/**
 * The ids of the `set-categories` events among `changes` whose card has no
 * line in `data` (by folded name): the dormant ones.
 */
export function dormantChangeIds<TData>(
  ops: EditorModelOps<TData>,
  data: TData,
  changes: readonly ChangeEvent[],
): ReadonlySet<string> {
  return dormantAmong(foldedLineNames(ops, data), changes)
}

/**
 * The pending changes: the pending list without its dormant events. What the
 * changes badge counts, an export writes and a save sends. The pending list
 * itself when none is dormant.
 */
export function liveChangesOf<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): readonly ChangeEvent[] {
  return withoutDormant(state.log.changes, dormantChangeIds(ops, state.data, state.log.changes))
}

/**
 * The categories record the list shows and a save writes: the on-disk one
 * with the live category events replayed, and every stored card name with no
 * line in the data left out, as the server's prune does (the vocabulary
 * `order` is untouched). What the Manage list and a new category order read.
 */
export function liveCategoriesOf<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): CardCategoriesRecord {
  const onLines = foldedLineNames(ops, state.data)
  const live = withoutDormant(state.log.changes, dormantAmong(onLines, state.log.changes))
  const record = applyCategoryChangesToRecord(state.baselineCategories, live)
  return pruneCardCategories(record, onLines).categories
}

/**
 * The categories record with every pending category event replayed, dormant
 * ones included: what each card holds, a gone card's line once it comes back.
 * What a category edit consolidates against and enumerates, and what the
 * rename guard validates against.
 */
export function replayedCategoriesOf<TData>(
  state: EditorState<TData, unknown>,
): CardCategoriesRecord {
  return applyCategoryChangesToRecord(state.baselineCategories, state.log.changes)
}

/** Card names added this session that the on-disk list does not hold. */
export function addedCardNamesOf<TData>(
  state: EditorState<TData>,
  ops: EditorModelOps<TData>,
): string[] {
  return addedCardNamesFrom(state.log.changes, (name) => ops.findCardId(state.baseline, name))
}

/** Whether anything is pending ({@link liveChangesOf}). */
export function isDirty<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): boolean {
  return liveChangesOf(state, ops).length > 0
}

/**
 * Whether the list owes a re-read now: a save renumbered a line while edits
 * were pending, and nothing is pending any more. What a host checks after
 * `undo` and `discard`, which can empty the pending list without a settle (a
 * settle reports it as `needsReload`).
 */
export function reloadDue<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): boolean {
  return state.reloadOwed && !isDirty(state, ops)
}

// ---------------------------------------------------------------------------
// Outcomes

/** What an applied step did to the list's lines. */
export type LineEffects = {
  /** `&N`s whose line left the list in this step; each was released to the pool. */
  releasedIds: readonly number[]
}

/** The engine would not take the edit: nothing was recorded and the state is unchanged. */
export type Refused = { kind: 'refused'; reason: MissReason }

/** A gesture found no line to act on: refused before any edit, the state unchanged. */
export const NO_LINE: Refused = Object.freeze({ kind: 'refused', reason: 'no-target' })

/**
 * Whether a gesture's result is a refusal for want of the line it names, as it
 * was shown: `no-target` (no such line) or `not-applicable` (the event would
 * reach another line).
 */
export function isLineRefusal(result: unknown): result is Refused {
  return (
    typeof result === 'object' &&
    result !== null &&
    'kind' in result &&
    result.kind === 'refused' &&
    'reason' in result &&
    (result.reason === 'no-target' || result.reason === 'not-applicable')
  )
}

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
  /**
   * The value is back at its original (`originalDataFor`): the pending event
   * was removed and the data rebuilt by replay.
   */
  | ({ kind: 'cancelled'; cancelled: ChangeEvent } & LineEffects & ReplayDrop)
  /** Nothing pending to fold into and the value equals its original: nothing changed. */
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
      /**
       * How many of the `loaded` events are dormant in the resulting state (a
       * `set-categories` whose card has no line): loaded, but not pending
       * changes ({@link liveChangesOf}).
       */
      dormant: number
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
  input: ChangeInput,
): Applied<TData> | Refused {
  const misses: MissReason[] = []
  const data = ops.applyChange(state.data, input, {
    listLabels: state.listLabels,
    onMiss: (miss) => misses.push(miss),
  })
  const [reason] = misses
  return reason === undefined ? { kind: 'applied', data } : { kind: 'refused', reason }
}

/** An input that carries a `cardId`. */
type WithCardId = { cardId: number }

/** A card event that names a line: it carries the card's name and the line's `cardId`. */
type LineBoundInput = ChangeInput & Pick<BaseChange, 'cardName'> & WithCardId

/** A card event bound to the line its `cardId` names: every one but an `add` or `move-to`, which land their id. */
function namesItsLine(input: ChangeInput): input is LineBoundInput {
  return (
    'cardName' in input && 'cardId' in input && input.cardId !== undefined && !landsALine(input)
  )
}

/**
 * The list type's reducer as every replay of pending events applies it: a card
 * event other than an `add` or `move-to` applies only to the line its `cardId`
 * names. When no line of `data` carries that id it is a miss (`no-target`),
 * whatever the reducer would do by name; when a line carrying it names another
 * card it is refused (`not-applicable`), since the reducers match the id alone
 * and would edit that card (the replay's mirror of
 * {@link idNamesAnotherCard}). An event without a `cardId` goes to the reducer
 * as it is. So an edit of a line whose line went away (its add cancelled, an
 * undo) is dropped by the replay rather than landing on another line of the
 * same card, and an edit replayed over a list whose number now names another
 * card is dropped rather than landing on that card. Shared with
 * `editor-save.ts`.
 */
export function replayApply<TData>(ops: EditorModelOps<TData>): ApplyChange<TData, ChangeInput> {
  return (data, input, options) => {
    if (namesItsLine(input)) {
      const names = ops.namesWithId(data, input.cardId)
      if (names.length === 0) {
        options?.onMiss?.('no-target')
        return data
      }
      if (names.some((name) => name !== input.cardName)) {
        options?.onMiss?.('not-applicable')
        return data
      }
    }
    return ops.applyChange(data, input, options)
  }
}

/** The data a pending list replays to over `baseline`, with the refused changes dropped from it. */
export type Replayed<TData, TCardEntry> = {
  data: TData
  log: ChangeLog<TCardEntry>
  refused: UnmatchedChange<ChangeEvent>[]
}

/**
 * Replay `log` over `baseline` ({@link replayApply}) and drop what the engine
 * refused, or what missed its line, from the log. Shared with `editor-save.ts`,
 * whose settle replays over the saved baseline.
 */
export function replayOver<TData, TCardEntry>(
  baseline: TData,
  listLabels: readonly CardLabel[] | undefined,
  ops: EditorModelOps<TData>,
  log: ChangeLog<TCardEntry>,
): Replayed<TData, TCardEntry> {
  const { data, unmatched } = applyChangesCollectingMisses(
    baseline,
    log.changes,
    replayApply(ops),
    { listLabels },
  )
  return {
    data,
    log: dropChanges(log, new Set(unmatched.map((item) => item.change.id))),
    refused: unmatched,
  }
}

/**
 * The actions whose edits are "latest wins": one pending event per field and
 * line, consolidated by the transaction's setters. A note is not one: it is
 * recorded with `addChange` and does not consolidate.
 */
export type LatestWinsAction = Extract<
  ChangeAction,
  'set-finish' | 'set-language' | 'set-printing' | 'set-section' | 'set-label' | 'set-categories'
>

/** The pending event of a latest-wins action. */
export type LatestWinsEvent<A extends LatestWinsAction> = ChangeEvent & { action: A }

/**
 * Whether `change` is a pending event of a latest-wins edit of `action` for
 * `cardName` / `cardId`: the consolidator's own rule (`consolidateLatestWins`
 * in `change-event.ts`) — same action and card name, and the same `cardId`
 * unless either side has none — except that a `set-categories`, which is keyed
 * by name, matches by folded name (`isSetCategoriesFor`), as the categories
 * record does.
 */
function isLatestEditFor<A extends LatestWinsAction>(
  change: ChangeEvent,
  action: A,
  cardName: string,
  cardId: number | undefined,
): change is LatestWinsEvent<A> {
  if (change.action !== action) return false
  if (change.action === 'set-categories') {
    return isSetCategoriesFor(change, foldCategoryCardName(cardName))
  }
  return (
    'cardName' in change &&
    change.cardName === cardName &&
    (cardId === undefined ||
      !('cardId' in change) ||
      change.cardId === undefined ||
      change.cardId === cardId)
  )
}

/**
 * Whether a line of the live data carries `cardId` under a name other than
 * `cardName` — a file holding a number twice. The reducers target by id first
 * and the readers by id and name together, so an event aimed at such a number
 * could land on another card than the one the gesture shows: every entry point
 * that records a card event refuses it (`not-applicable`). Never true in a
 * list where every number names one line.
 */
export function idNamesAnotherCard<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardName: string,
  cardId: number | undefined,
): boolean {
  return (
    cardId !== undefined && ops.namesWithId(state.data, cardId).some((name) => name !== cardName)
  )
}

/**
 * Whether `cardId` names no line of the live data while a line named
 * `cardName` is still there. The deck lookup and both reducers (here and on
 * the server) fall back to the first line of the card's name when the id
 * matches none, so an event aimed at a gone number (a selection or a menu
 * snapshot taken before its line left) would edit another line of the same
 * card: every entry point that records a card event refuses it
 * (`not-applicable`). With no line of the name left the edit goes on, and the
 * reducer refuses it for want of a target (`no-target`). An `add` or `move-to`
 * lands its id and is never asked.
 */
export function idNamesNoLine<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardName: string,
  cardId: number | undefined,
): boolean {
  return (
    cardId !== undefined &&
    ops.namesWithId(state.data, cardId).length === 0 &&
    ops.cardNames(state.data).includes(cardName)
  )
}

/** A list line as the selection names it: its card and its `&N`. */
export type EndedLine = { readonly name: string; readonly cardId: number }

/**
 * The lines of `before` that `after` no longer holds: an `&N` that is gone,
 * or that now names another card. Both maps are `ops.cardNamesById` of a
 * list's data.
 */
export function endedLines(
  before: ReadonlyMap<number, string>,
  after: ReadonlyMap<number, string>,
): EndedLine[] {
  const ended: EndedLine[] = []
  for (const [cardId, name] of before) {
    if (after.get(cardId) !== name) ended.push({ name, cardId })
  }
  return ended
}

/**
 * Whether a card event aimed at `cardId` would miss its line
 * ({@link idNamesAnotherCard}, {@link idNamesNoLine}).
 */
function missesItsLine<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardName: string,
  cardId: number | undefined,
): boolean {
  return (
    idNamesAnotherCard(state, ops, cardName, cardId) || idNamesNoLine(state, ops, cardName, cardId)
  )
}

/**
 * Where the line `cardId` now names was made: the index of the last pending
 * event before which no line of the replay carried `cardId` and after which
 * one does. -1 when the id's line is the baseline's and was never re-made.
 * Read from the replay itself, so an `add` that joins a line, an in-place pin
 * and a decrement never count. A pending event before that index is an
 * earlier holder's: the edits of this line never fold into it.
 */
export function lineMadeAt<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardId: number,
): number {
  const apply = replayApply(ops)
  let data = state.baseline
  let carried = ops.cardNamesById(data).has(cardId)
  let madeAt = -1
  for (const [index, change] of state.log.changes.entries()) {
    data = apply(data, change, { listLabels: state.listLabels })
    const carries = ops.cardNamesById(data).has(cardId)
    if (!carried && carries) madeAt = index
    carried = carries
  }
  return madeAt
}

/**
 * Whether the line `cardId` names on screen is the file's own line: a line on
 * screen carries the number, the file holds it (`state.art.savedIds`, which
 * counts the numbers a save gave lines that had none), and no pending `add` or
 * `move-to` made the line under it ({@link lineMadeAt}). A card added onto a
 * number a removed line freed is not: art written for it now would be filed
 * under the line the file still has, and the save that removes that line would
 * delete it.
 */
export function lineIsInFile<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardId: number,
): boolean {
  return (
    ops.cardNamesById(state.data).has(cardId) &&
    state.art.savedIds.has(cardId) &&
    lineMadeAt(state, ops, cardId) === -1
  )
}

/**
 * The ids of the pending changes an edit of the line `cardId` must leave
 * alone: the ones a save is sending, and every one recorded before the line
 * was made ({@link lineMadeAt}) — a recycled `&N`'s earlier holder's.
 */
export function frozenForLine<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  cardId: number | undefined,
): ReadonlySet<string> {
  const madeAt = cardId === undefined ? -1 : lineMadeAt(state, ops, cardId)
  if (madeAt <= 0) return state.sentChangeIds
  const frozen = new Set(state.sentChangeIds)
  for (const change of state.log.changes.slice(0, madeAt)) frozen.add(change.id)
  return frozen
}

/** A latest-wins edit of one field on one line, and the pending event it folds into. */
export type LatestEdit<A extends LatestWinsAction> = {
  readonly action: A
  readonly cardName: string
  readonly cardId: number | undefined
  /** The one pending event the edit may replace or cancel; undefined when none may be. */
  readonly foldable: LatestWinsEvent<A> | undefined
  /**
   * The ids of the pending changes the edit's consolidation must not see: the
   * ones a save is sending, the ones before the line was made, and every other
   * match of the edit.
   */
  readonly frozen: ReadonlySet<string>
}

/**
 * The latest-wins edit of `action` on this line: the event it folds into is
 * the LAST event {@link isLatestEditFor} matches that is not frozen for the
 * line ({@link frozenForLine}: not sent, not an earlier holder's). Every other
 * match is frozen like a sent change: after a failed save a field can hold two
 * pending events, and only the later one is the edit to take back.
 */
export function latestEditFor<TData, A extends LatestWinsAction>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  action: A,
  cardName: string,
  cardId: number | undefined,
): LatestEdit<A> {
  const lineFrozen = frozenForLine(state, ops, cardId)
  const matches = state.log.changes.filter((change): change is LatestWinsEvent<A> =>
    isLatestEditFor(change, action, cardName, cardId),
  )
  const foldable = matches.findLast((change) => !lineFrozen.has(change.id))
  const frozen = new Set(lineFrozen)
  for (const change of matches) if (change !== foldable) frozen.add(change.id)
  return { action, cardName, cardId, foldable, frozen }
}

/** The pending list without the event `edit` folds into; the list itself when there is none. */
export function changesWithoutLatestEdit<A extends LatestWinsAction>(
  state: EditorState<unknown, unknown>,
  edit: LatestEdit<A>,
): readonly ChangeEvent[] {
  const { foldable } = edit
  return foldable === undefined
    ? state.log.changes
    : state.log.changes.filter((change) => change !== foldable)
}

/**
 * The data a latest-wins edit reads its original from: the list as it would be
 * had the session never made that edit on that line — the pending list
 * replayed without the event the edit folds into, or the data itself when
 * there is none. The changes a save is sending stay in, so while one is out
 * the value it sends is the original; a line the session added has the value
 * it was added with.
 */
export function originalDataFor<TData, A extends LatestWinsAction>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  edit: LatestEdit<A>,
): TData {
  const changes = changesWithoutLatestEdit(state, edit)
  if (changes === state.log.changes) return state.data
  return applyChangesCollectingMisses(state.baseline, changes, replayApply(ops), {
    listLabels: state.listLabels,
  }).data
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

/** The pool, log and art after a step moved the list from `state.data` to `after`, and what it did. */
type LineEffectsResult<TCardEntry> = {
  pool: ReadonlyCardIdPool
  log: ChangeLog<TCardEntry>
  art: EditorArtState
  effects: LineEffects
}

/**
 * Account for the lines a step changed, from `state.data` to `after`:
 * reconcile the pool with them ({@link poolAfterLines}, against `log`'s
 * pending list) and drop the staged art of every id that left (I3). With
 * `fileArtOnEntry` the step pushed the log's last undo entry: the dropped art
 * is filed on it, so undoing the step brings it back with the line. The
 * pending `set-categories` of a card whose last line left stay where they
 * are, dormant.
 */
function lineEffects<TData, TCardEntry>(
  ops: EditorModelOps<TData>,
  state: EditorState<TData, TCardEntry>,
  after: TData,
  log: ChangeLog<TCardEntry>,
  fileArtOnEntry: boolean,
): LineEffectsResult<TCardEntry> {
  const { pool, releasedIds } = poolAfterLines(
    ops,
    state.data,
    after,
    state.pool,
    log.changes,
    state.inFlightIds,
  )
  const art = stagedArtOnLines(state.art, ops.cardNamesById(after))
  const nextLog = fileArtOnEntry ? fileArtRestores(log, art.restores) : log
  return { pool, log: nextLog, art: art.art, effects: { releasedIds } }
}

/** The state with `data` and `log` replaced by a replay of `log`, and the step's line effects. */
export type ReplayStep<TData, TCardEntry> = {
  state: EditorState<TData, TCardEntry>
  effects: LineEffects
  refused: UnmatchedChange<ChangeEvent>[]
}

/**
 * Replay `log` over the baseline (with `listLabels`, by default the state's),
 * then account for the lines that came and went. `fileArtOnEntry` as for
 * {@link lineEffects}. Shared with `editor-save.ts`.
 */
export function replayStep<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  log: ChangeLog<TCardEntry>,
  fileArtOnEntry: boolean,
  listLabels: readonly CardLabel[] | undefined = state.listLabels,
): ReplayStep<TData, TCardEntry> {
  const replayed = replayOver(state.baseline, listLabels, ops, log)
  const lines = lineEffects(ops, state, replayed.data, replayed.log, fileArtOnEntry)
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
  /** The event to record and apply. */
  record: ChangeInput
  removedCardData?: TCardEntry
}

/**
 * Apply an edit and record it, or — when it is the opposite of a pending
 * change a save is not sending and the line it names has held since — take
 * that change back instead and rebuild the data by replay. The take-back is
 * only a shortcut: when the replay without that change would refuse another
 * pending change (an edit of the line an add made, which the add's removal
 * would orphan), the edit is recorded as an event of its own instead.
 */
export function recordEvent<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  input: RecordEventInput<TCardEntry>,
): Step<TData, TCardEntry, EventOutcome> {
  const recordedId = 'cardId' in input.record ? input.record.cardId : undefined
  if ('cardName' in input.record) {
    const lands = landsALine(input.record)
    const misses = lands
      ? idNamesAnotherCard(state, ops, input.record.cardName, recordedId)
      : missesItsLine(state, ops, input.record.cardName, recordedId)
    if (misses) return { state, outcome: notApplicable }
  }
  const shown = applyOne(state, ops, input.record)
  if (shown.kind === 'refused') return { state, outcome: shown }
  const recorded = recordChange(
    state.log,
    input.record,
    input.removedCardData,
    frozenForLine(state, ops, recordedId),
  )
  const appended = (added: AddedChange<TCardEntry>): Step<TData, TCardEntry, EventOutcome> => {
    const lines = lineEffects(ops, state, shown.data, added.log, true)
    return {
      state: { ...state, data: shown.data, log: lines.log, pool: lines.pool, art: lines.art },
      outcome: { kind: 'recorded', change: added.change, ...lines.effects },
    }
  }
  if (recorded.kind === 'added') return appended(recorded)
  const step = replayStep(state, ops, recorded.log, true)
  if (step.refused.length > 0) {
    // Taking the change back would drop another: record the edit as it is.
    const kept = recordChange(state.log, input.record, input.removedCardData, allChangeIds(state))
    if (kept.kind === 'added') return appended(kept)
  }
  let next = step.state
  // An id drawn for an add that ended up restoring a line under another id
  // (or under none) names nothing now: give it back.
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

/** A record that appended its event. */
type AddedChange<TCardEntry> = Extract<RecordedChange<TCardEntry>, { kind: 'added' }>

/** The ids of every pending change: frozen, they leave a record nothing to cancel. */
function allChangeIds(state: EditorState<unknown, unknown>): ReadonlySet<string> {
  return new Set(state.log.changes.map((change) => change.id))
}

/** A latest-wins edit as {@link recordLatest} takes it. */
export type LatestEditRequest<TData, TCardEntry, A extends LatestWinsAction> = {
  readonly action: A
  readonly cardName: string
  readonly cardId: number | undefined
  /**
   * The consolidation (one of change-event's `consolidateSet*`), given the
   * pending changes it may see and the edit (`latestEditFor`) to read the
   * original from.
   */
  readonly consolidate: (changes: readonly ChangeEvent[], edit: LatestEdit<A>) => ConsolidateResult
  /**
   * Whether a state holds what the edit asked for. A replacement put where
   * the event it replaces stood is kept only when its replay passes this;
   * otherwise it is appended, and refused when that fails too.
   */
  readonly holds?: (state: EditorState<TData, TCardEntry>) => boolean
}

/**
 * Record a "latest wins" edit. The consolidation sees only the pending event
 * the edit folds into ({@link latestEditFor}: everything else is frozen). The
 * event it builds is the one applied, so the screen holds exactly what the
 * save replays. When it took a pending event out (replaced or cancelled), the
 * data is rebuilt by replay: the event it replaced may have targeted another
 * line than the new one does. A replacement goes where the event it replaces
 * stood when nothing between depends on the old line and its replay applies
 * it and `holds`; appended otherwise; refused when the appended order does not
 * apply it (its own reason) or does not hold (`not-applicable`).
 */
export function recordLatest<TData, TCardEntry, A extends LatestWinsAction>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  request: LatestEditRequest<TData, TCardEntry, A>,
): Step<TData, TCardEntry, LatestOutcome> {
  if (missesItsLine(state, ops, request.cardName, request.cardId)) {
    return { state, outcome: notApplicable }
  }
  const edit = latestEditFor(state, ops, request.action, request.cardName, request.cardId)
  const result = consolidateUnfrozen(state.log.changes, edit.frozen, (changes) =>
    request.consolidate(changes, edit),
  )
  const recorded = recordConsolidation(state.log, result)
  if (recorded === null) return { state, outcome: { kind: 'unchanged' } }
  if (recorded.kind === 'added' && recorded.replaced === null) {
    const applied = applyOne(state, ops, recorded.change)
    if (applied.kind === 'refused') return { state, outcome: applied }
    const lines = lineEffects(ops, state, applied.data, recorded.log, true)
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
  const { change, replaced } = recorded
  const takesEffect = (candidate: ReplayStep<TData, TCardEntry>): Refused | null => {
    const own = candidate.refused.find((item) => item.change.id === change.id)
    if (own !== undefined) return { kind: 'refused', reason: own.reason }
    return request.holds === undefined || request.holds(candidate.state) ? null : notApplicable
  }
  let taken = step
  if (takesEffect(step) !== null) {
    // In its predecessor's place the replacement did not take effect (a later
    // set-printing rewrote the finish it sets): append it instead.
    const appended = recordConsolidation(
      state.log,
      { ...result, addedChange: change },
      { placement: 'appended' },
    )
    taken = replayStep(state, ops, appended.log, true)
    const refusal = takesEffect(taken)
    if (refusal !== null) return { state, outcome: refusal }
  }
  return {
    state: taken.state,
    outcome: {
      kind: 'recorded',
      change,
      replaced,
      ...taken.effects,
      refused: taken.refused,
    },
  }
}

/** The refusal of an edit whose event would not do what it says where it goes. */
const notApplicable: Refused = { kind: 'refused', reason: 'not-applicable' }

/**
 * Set a card's tags. The per-tag inputs apply in order to the live data — a
 * miss on any refuses the whole edit — and the events consolidate against the
 * live tag set, so a tag added and removed again in one session leaves nothing
 * pending — unless the save that is out sends the add, or it was made for an
 * earlier holder of the line's `&N` ({@link frozenForLine}), which an edit
 * never cancels. Tags decide which deck lines an add merges onto, so a pending
 * tag event is cancelled only when the pending list without it replays to the
 * same lines as the data with the edit applied (`ops.sameLines`); otherwise
 * the opposite tag events are recorded. Either way the data is the live data
 * with the delta applied, which the check has just shown the replay to equal.
 */
export function recordTags<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  edit: CardTagsEdit,
): Step<TData, TCardEntry, TagEditOutcome> {
  if (missesItsLine(state, ops, edit.cardName, edit.cardId)) {
    return { state, outcome: notApplicable }
  }
  const inputs = tagEditInputs(edit)
  if (inputs.length === 0) return { state, outcome: { kind: 'unchanged' } }
  let data = state.data
  for (const input of inputs) {
    const applied = applyOne({ ...state, data }, ops, input)
    if (applied.kind === 'refused') return { state, outcome: applied }
    data = applied.data
  }
  const consolidate = (frozen: ReadonlySet<string>) =>
    consolidateUnfrozen(state.log.changes, frozen, (changes) =>
      consolidateTagEdits(changes, edit.cardName, edit.tags, edit.currentTags, edit.cardId),
    )
  let result = consolidate(frozenForLine(state, ops, edit.cardId))
  if (result.cancelledChanges.length > 0) {
    const replayed = applyChangesCollectingMisses(
      state.baseline,
      result.changes,
      replayApply(ops),
      {
        listLabels: state.listLabels,
      },
    )
    if (!ops.sameLines(replayed.data, data)) result = consolidate(allChangeIds(state))
  }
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
  if (added !== null && landsALine(added) && added.cardId !== undefined) {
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
 * Whether `change` edits one line but names it by no id: a card event other
 * than an `add` or `move-to` (which land a line) or a name-keyed
 * `set-categories`.
 */
function editsALineWithoutId(change: ChangeEvent): boolean {
  return (
    'cardName' in change &&
    !landsALine(change) &&
    change.action !== 'set-categories' &&
    (!('cardId' in change) || change.cardId === undefined)
  )
}

/**
 * Load an imported change file's events as the pending list: re-aimed at the
 * on-disk list's ids, each new line given the id it gets in apply order, and
 * the pool rebuilt from the lines the import leaves and the ids its pending
 * adds carry. A line edit the re-aim left without an id is not kept and is
 * reported as a conflict (by name it would reach whichever line the name
 * finds). The re-aimed events are then replayed over the baseline as
 * every replay does ({@link replayOver}): what that refuses is dropped and
 * reported among the conflicts, so the screen is the replay. Refused while a
 * save is out: the save's answer is about to report the ids the import would
 * re-issue.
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
    lines: ops.retargetLines(state.baseline),
    ops: {
      apply: ops.applyChange,
      cardIds: (data) => lineIds(ops, data),
      mergeLine: ops.mergeLine,
      ...ID_LANDING[ops.listType],
    },
    listLabels: state.listLabels,
    // An imported move's source is not at hand, so its copy's art is not known:
    // it takes its own line, and the save combines it with one wearing the same.
    art: {
      onLine: (cardId) => artOnLine(state.art, cardId),
      onArrival: (change) => (change.action === 'move-to' ? 'unknown' : undefined),
    },
  })
  // The import ends on the model's own replay, so what it shows is what every
  // later replay and the save give: an event the import applied by name to a
  // line other than the one it names is dropped here and reported.
  // A line edit that lost its id (it followed a copy the import merged onto a
  // line without one) would reach whichever line its name finds: not kept.
  const idless = result.applied.filter(editsALineWithoutId)
  const kept =
    idless.length === 0 ? result.applied : result.applied.filter((c) => !idless.includes(c))
  const replayed = replayOver(state.baseline, state.listLabels, ops, loadChanges(kept))
  const pending = replayed.log.changes
  return {
    state: {
      ...state,
      data: replayed.data,
      log: replayed.log,
      pool: poolFor(ops, replayed.data, pending, state.inFlightIds),
      art: stagedArtForLines(
        state.art,
        ops.cardNamesById(state.data),
        ops.cardNamesById(replayed.data),
        ops.cardNamesById(state.baseline),
      ),
    },
    outcome: {
      kind: 'imported',
      loaded: pending.length,
      dormant: dormantChangeIds(ops, replayed.data, pending).size,
      conflicts: [
        ...result.conflicts,
        ...refusedToConflicts(idless.map((change) => ({ change, reason: 'no-target' }))),
        ...refusedToConflicts(replayed.refused),
      ],
      addedCardNames: addedCardNamesFrom(pending, (name) => ops.findCardId(state.baseline, name)),
    },
  }
}

/**
 * How many pending changes importing `changes` into `state` would leave: the
 * live changes ({@link liveChangesOf}, what the changes badge counts) of the
 * state the import makes. An import refused (a save of this list is out) counts
 * as nothing to restore. A dry run: `state` is not changed.
 */
export function importableCount<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  changes: readonly ChangeEvent[],
): number {
  const step = importChanges(state, ops, changes)
  return step.outcome.kind === 'imported' ? liveChangesOf(step.state, ops).length : 0
}

/**
 * Resume a change list captured from this same baseline, verbatim: every id
 * is kept as recorded. Changes the replay refuses are dropped; the pool is
 * rebuilt from the replayed lines and the ids the pending adds carry.
 * `restored` counts the live changes ({@link liveChangesOf}): a dormant event
 * is restored but not counted. Refused while a save is out, as an import is.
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
  const next: EditorState<TData, TCardEntry> = {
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
  }
  return {
    state: next,
    outcome: {
      kind: 'restored',
      // What the changes badge counts: the dormant events are not pending changes.
      restored: liveChangesOf(next, ops).length,
      refused: replayed.refused,
    },
  }
}

/** A remembered pending list, and the list it was recorded against. */
export type RememberedSession<TData> = {
  readonly changes: readonly ChangeEvent[]
  /**
   * The baseline the changes were recorded against (the list itself); null
   * when they were recorded without one (a bulk action on a list that was not
   * open).
   */
  readonly baseline: TData | null
  /**
   * The list's default labels when the changes were recorded: whether an add
   * merges onto an existing line compares its labels against them, and a
   * deck's lines carry none.
   */
  readonly listLabels: readonly CardLabel[] | undefined
}

/** A session resumed by id, as it was recorded. */
export type VerbatimResume = { kind: 'resumed'; how: 'verbatim'; restored: number } & ReplayDrop

/** A session re-aimed at the lines of a list that is not the one it was recorded against. */
export type ReAimedResume = {
  kind: 'resumed'
  how: 're-aimed'
  restored: number
  /** What the re-aim could not place, as the import reports it. */
  conflicts: readonly ImportConflict[]
}

export type ResumeOutcome = VerbatimResume | ReAimedResume | SavingRefusal

/**
 * Whether a replay by id over `state` lands `remembered`'s changes as they
 * landed when recorded: the baseline holds the same lines (`ops.sameLines`)
 * under the same default labels, and no number is carried by two lines (the
 * reducers take the first in file order, which `sameLines` does not pin).
 */
function resumesVerbatim<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  remembered: RememberedSession<TData>,
): boolean {
  const { baseline } = state
  return (
    remembered.baseline !== null &&
    ops.sameLines(remembered.baseline, baseline) &&
    sameLabels(remembered.listLabels, state.listLabels) &&
    [...ops.cardNamesById(baseline).keys()].every(
      (id) => ops.namesWithId(baseline, id).length === 1,
    )
  )
}

/**
 * Resume a remembered session over a fresh load: verbatim
 * ({@link restoreSession}) when a replay by id lands it as recorded
 * ({@link resumesVerbatim}), re-aimed otherwise, as an import is
 * ({@link importChanges}) and with an import's limits (an edit whose id no
 * longer names its card goes to the one line of that card it can mean, and is
 * reported as a conflict when no line or several fit), so its edits find their
 * cards by name where the lines changed. `restored` counts the live
 * changes. Refused while a save is out.
 */
export function resumeSession<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  remembered: RememberedSession<TData>,
): Step<TData, TCardEntry, ResumeOutcome> {
  if (resumesVerbatim(state, ops, remembered)) {
    const step = restoreSession(state, ops, remembered.changes)
    if (step.outcome.kind === 'refused') return { state: step.state, outcome: step.outcome }
    const { restored, refused } = step.outcome
    return { state: step.state, outcome: { kind: 'resumed', how: 'verbatim', restored, refused } }
  }
  const step = importChanges(state, ops, remembered.changes)
  if (step.outcome.kind === 'refused') return { state: step.state, outcome: step.outcome }
  const restored = liveChangesOf(step.state, ops).length
  const { conflicts } = step.outcome
  return { state: step.state, outcome: { kind: 'resumed', how: 're-aimed', restored, conflicts } }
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
  // The write was made over the version this session holds and touches no card
  // line, so the numbers its load gave are still those of the new version.
  const unnumbered =
    state.unnumbered?.contentHash === state.contentHash
      ? { ...state.unnumbered, contentHash: adoption.contentHash }
      : state.unnumbered
  const hashed = { ...state, contentHash: adoption.contentHash, unnumbered }
  if (!setsLabels || sameLabels(state.listLabels, adoption.labels)) return hashed
  return replayStep(hashed, ops, state.log, false, adoption.labels).state
}
