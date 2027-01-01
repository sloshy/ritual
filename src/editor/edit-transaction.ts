/**
 * A cursor over the editor model for one gesture. It holds a local state,
 * applies each model operation to it, and returns that operation's outcome,
 * so a multi-step gesture is plain imperative code that decides from return
 * values. The caller publishes `tx.state` once at the end.
 *
 * A transaction touches only itself: no setters, no other editor calls,
 * nothing asynchronous.
 */

import type { CardArtRef } from '../list/card-art'
import type { CardCategoriesRecord } from '../list/card-categories-record'
import { applyCategoryChangesToRecord, cardCategoriesOf } from '../list/card-categories-record'
import { sameCardCategories, type CardCategory } from '../card/card-categories'
import { sameLabelOverride, type CardLabel, type LabelOverride } from '../card/card-labels'
import { displayLanguage, type CardLanguage } from '../card/card-language'
import type { Finish } from '../card/finish-condition'
import { DEFAULT_SECTION } from '../list/deck'
import {
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateResult,
  type ListRef,
  type PrintingTuple,
  consolidateSetCategories,
  consolidateSetFinish,
  consolidateSetLabel,
  consolidateSetLanguage,
  consolidateSetPrinting,
  consolidateSetSection,
  isSamePrinting,
  movedCopyOf,
  printingOptionsFrom,
} from '../changes/change-event'
import type { CardTagsEdit } from './tag-edits'
import type { UndoEntry } from './change-log'
import type { ArtStagingAction } from './pending-art'
import { applyArtActions, artOnLine, artWritten, stageArt } from './editor-art'
import {
  adoptMetadata,
  allocateCardId,
  changesWithoutLatestEdit,
  discard,
  importChanges,
  liveCategoriesOf,
  currentLineId,
  liveChangesOf,
  recordEvent,
  recordLatest,
  recordTags,
  originalDataFor,
  replayedCategoriesOf,
  restoreSession,
  sectionOrderOf,
  undo,
  type AddCardOptions,
  type EditorModelOps,
  type EditorState,
  type EventOutcome,
  type LatestWinsAction,
  type ImportOutcome,
  type LatestOutcome,
  type MetadataAdoption,
  type MoveCardOptions,
  type RestoreOutcome,
  type Step,
  type TagEditOutcome,
  type UndoOutcome,
} from './editor-model'

/** What `removeCard` and `moveCardToList` may carry beside the event. */
export type RecordExtras<TCardEntry> = {
  /** The line as it was, kept on the undo entry for an editor that restores it. */
  removedCardData?: TCardEntry
}

/** What `addCard` may be told beside the event (`RecordEventInput.bringsArt`). */
export type AddExtras = { bringsArt?: boolean }

export type EditTransaction<TData, TCardEntry = unknown> = {
  /** The state as this transaction has left it so far. */
  readonly state: EditorState<TData, TCardEntry>
  readonly ops: EditorModelOps<TData>
  readonly data: TData
  readonly baseline: TData
  /** The whole pending list, dormant category events included. */
  readonly changes: readonly ChangeEvent[]
  /** The pending changes without the dormant ones (`liveChangesOf`): what the badge counts and a save sends. */
  readonly liveChanges: readonly ChangeEvent[]
  readonly listLabels: readonly CardLabel[] | undefined
  /** The custom art the line `cardId` shows, staged edits included. */
  artOnLine(cardId: number): CardArtRef | undefined
  sectionOrder(): readonly string[]
  /** The record the list shows and a save writes (`liveCategoriesOf`): cards with a line only. */
  liveCategories(): CardCategoriesRecord
  /** The record with every pending category event replayed, gone cards included (`replayedCategoriesOf`). */
  replayedCategories(): CardCategoriesRecord

  /** Name a line this transaction starts: a placeholder, until a save gives the line its `&N`. */
  allocateId(): number
  /**
   * What the line held as `cardId` is called now (`currentLineId`). Every
   * gesture that reads a line out of `data` by an id it was handed asks this
   * first; the recording methods below do so themselves.
   */
  currentId(cardId: number): number
  currentId(cardId: number | undefined): number | undefined
  /** Record `change` (cancelling a pending opposite instead) and apply it. Its set code is stored lowercase. */
  addChange(change: ChangeInput): EventOutcome
  addCard(cardName: string, options?: AddCardOptions, extras?: AddExtras): EventOutcome
  removeCard(
    cardName: string,
    options?: AddCardOptions,
    extras?: RecordExtras<TCardEntry>,
  ): EventOutcome
  moveCardToList(
    cardName: string,
    to: ListRef,
    options?: MoveCardOptions,
    extras?: RecordExtras<TCardEntry>,
  ): EventOutcome
  /**
   * Every latest-wins setter fills a missing `cardId` with
   * `ops.findCardId(data, cardName)`, and reads its own original: the field
   * as the line would hold it had the session never edited that field on that
   * line (`originalDataFor`, read with the matching `ops.find*`). So a line on
   * disk compares with its on-disk value, a line the session added with the
   * value it was added with, and, while a save is out, a line with the value
   * the save is sending. Setting the original back cancels the pending edit.
   */
  setFinish(cardName: string, finish: Finish, cardId?: number): LatestOutcome
  setLanguage(cardName: string, language: CardLanguage, cardId?: number): LatestOutcome
  setPrinting(cardName: string, target: PrintingTuple, cardId?: number): LatestOutcome
  /** A line no reader finds a section for compares with `DEFAULT_SECTION`. */
  setSection(cardName: string, section: string, cardId?: number): LatestOutcome
  setLabel(cardName: string, labels: LabelOverride, cardId?: number): LatestOutcome
  /**
   * Name-keyed: the original is the card's categories in the record replayed
   * without the pending `set-categories` this edit would replace or cancel,
   * and the edit holds when the replayed record (`replayedCategoriesOf`, gone
   * cards included) gives the card the categories asked for. A card with no
   * line takes the edit too, as a dormant event.
   */
  setCategories(cardName: string, categories: readonly CardCategory[]): LatestOutcome
  /** `edit.cardId` is filled as for the latest-wins setters. */
  setTags(edit: CardTagsEdit): TagEditOutcome

  undo(): UndoOutcome<TCardEntry>
  importChanges(changes: readonly ChangeEvent[]): ImportOutcome
  restore(changes: readonly ChangeEvent[]): RestoreOutcome
  discard(): void
  adoptMetadata(adoption: MetadataAdoption, setsLabels: boolean): void
  /** Stage art for a line. An id no live line holds is ignored: staged art follows its line. */
  stageArt(cardId: number, ref: CardArtRef | null): void
  artWritten(cardId: number, ref: CardArtRef | null): void
  /**
   * Make an add's art plan and file what it replaced on the undo entry of the
   * change `changeId` names (added or cancelled; see `addCopies`). An entry
   * that no longer exists files nothing.
   */
  applyArtPlan(actions: readonly ArtStagingAction[], changeId: string | undefined): void
}

/** How a setter reads one field of a line and compares two readings. */
type LineField<TData, V> = {
  readonly read: (data: TData) => V
  readonly same: (a: V, b: V) => boolean
}

/** One latest-wins edit of a line field, as `lineFieldEdit` takes it. */
type LineFieldEdit<TData, A extends LatestWinsAction, V> = {
  readonly action: A
  readonly cardName: string
  readonly cardId: number | undefined
  /** The event the consolidation builds, as the reducer applies it. */
  readonly event: ChangeInput
  readonly field: LineField<TData, V>
  /** The value to tell the consolidator is the original when the edit goes back to it. */
  readonly target: V
  /**
   * The consolidation, given the original to compare with (`target` itself
   * when the edit goes back to it) and what the edit folds into.
   */
  readonly consolidate: (
    changes: readonly ChangeEvent[],
    original: V,
    fold: FieldFold<V>,
  ) => ConsolidateResult
}

/** What a line-field edit's consolidation may need beside the original. */
type FieldFold<V> = {
  /** Whether the edit replaces a pending event of the field. */
  readonly folds: boolean
  /** Whether the edit goes back to the original (the field reads `expected` without it). */
  readonly returns: boolean
  /** The field as the new event makes it read on the data the user sees. */
  readonly expected: V
}

/** Anything that may name a printing's set. */
type WithSet = { set?: string }

/**
 * `value` with its set code lowercased: the transaction is the model's write
 * boundary, so every printing it records or matches on is stored lowercase.
 */
function withLowerSet<T extends WithSet>(value: T): T {
  return value.set === undefined ? value : { ...value, set: value.set.toLowerCase() }
}

/** A change with its set code lowercased, when it carries one. */
function changeWithLowerSet<T extends ChangeInput>(change: T): T {
  if (!('set' in change) || change.set === undefined) return change
  return { ...change, set: change.set.toLowerCase() }
}

export function createEditTransaction<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): EditTransaction<TData, TCardEntry> {
  let current = state

  /** Adopt a step's state and hand back its outcome. */
  const take = <O>(step: Step<TData, TCardEntry, O>): O => {
    current = step.state
    return step.outcome
  }

  const idFor = (cardName: string, cardId: number | undefined): number | undefined =>
    currentLineId(current, cardId) ?? ops.findCardId(current.data, cardName)

  function currentId(cardId: number): number
  function currentId(cardId: number | undefined): number | undefined
  function currentId(cardId: number | undefined): number | undefined {
    return currentLineId(current, cardId)
  }

  const record = (
    change: ChangeInput,
    extras: RecordExtras<TCardEntry> & AddExtras = {},
  ): EventOutcome =>
    take(
      recordEvent(current, ops, {
        record: changeWithLowerSet(change),
        removedCardData: extras.removedCardData,
        bringsArt: extras.bringsArt,
      }),
    )

  /** `data` with `event` applied, or null when the reducer refuses it there. */
  const applied = (data: TData, event: ChangeInput): TData | null => {
    let missed = false
    const next = ops.applyChange(data, event, {
      listLabels: current.listLabels,
      onMiss: () => (missed = true),
    })
    return missed ? null : next
  }

  /**
   * Record a latest-wins edit of one field of a line, the new event being
   * `event`. Both decisions are read off the reducer, against `expected`: the
   * field as `event` makes it read on the data the user sees. The edit goes
   * back to the original exactly when `expected` is the field as it reads
   * without the edit it folds into (`originalDataFor`) — then the consolidator
   * is told the target is the original — and a candidate order holds when the
   * field reads `expected`. Nothing restates a reducer's rule (a deck's section
   * aliases, a collection's omitted finish).
   */
  const lineFieldEdit = <A extends LatestWinsAction, V>(
    edit: LineFieldEdit<TData, A, V>,
  ): LatestOutcome => {
    const { field, event } = edit
    const shown = applied(current.data, event)
    const expected = field.read(shown ?? current.data)
    return take(
      recordLatest(current, ops, {
        action: edit.action,
        cardName: edit.cardName,
        cardId: edit.cardId,
        consolidate: (changes, latestEdit) => {
          const original = field.read(originalDataFor(current, ops, latestEdit))
          const returns = shown !== null && field.same(expected, original)
          const fold: FieldFold<V> = {
            folds: latestEdit.foldable !== undefined,
            returns,
            expected,
          }
          return edit.consolidate(changes, returns ? edit.target : original, fold)
        },
        holds: (after) => field.same(field.read(after.data), expected),
      }),
    )
  }

  const finishField = (cardName: string, id: number | undefined): LineField<TData, Finish> => ({
    read: (data) => ops.findFinish(data, cardName, id),
    same: (a, b) => a === b,
  })
  /** The latest undo entry naming `changeId` in either slot (a cancel names the change it took back). */
  const entryIndexOf = (changeId: string | undefined): number =>
    changeId === undefined
      ? -1
      : current.log.undoStack.findLastIndex(
          (entry: UndoEntry<TCardEntry>) =>
            entry.addedChange?.id === changeId || entry.cancelledChange?.id === changeId,
        )

  return {
    get state() {
      return current
    },
    ops,
    get data() {
      return current.data
    },
    get baseline() {
      return current.baseline
    },
    get changes() {
      return current.log.changes
    },
    get liveChanges() {
      return liveChangesOf(current, ops)
    },
    get listLabels() {
      return current.listLabels
    },
    artOnLine: (cardId) => artOnLine(current.art, cardId),
    sectionOrder: () => sectionOrderOf(current, ops),
    liveCategories: () => liveCategoriesOf(current, ops),
    replayedCategories: () => replayedCategoriesOf(current),

    allocateId: () => take(allocateCardId(current)),
    currentId,
    addChange: (change) => record(change),
    addCard: (cardName, options, extras) => record({ action: 'add', cardName, ...options }, extras),
    removeCard: (cardName, options, extras) =>
      record({ action: 'remove', cardName, ...options }, extras),
    moveCardToList: (cardName, to, options = {}, extras) =>
      record(
        {
          // The payload goes through the one normalization every move event
          // does, so an empty note or label set is absent.
          action: 'move-from',
          cardName,
          ...printingOptionsFrom(options),
          ...movedCopyOf(options),
          to,
        },
        extras,
      ),

    setFinish: (cardName, finish, cardId) => {
      const id = idFor(cardName, cardId)
      return lineFieldEdit({
        action: 'set-finish',
        cardName,
        cardId: id,
        event: { action: 'set-finish', cardName, finish, cardId: id },
        field: finishField(cardName, id),
        target: finish,
        consolidate: (changes, original) =>
          consolidateSetFinish(changes, cardName, finish, original, id),
      })
    },
    setLanguage: (cardName, language, cardId) => {
      const id = idFor(cardName, cardId)
      return lineFieldEdit<'set-language', CardLanguage | undefined>({
        action: 'set-language',
        cardName,
        cardId: id,
        event: { action: 'set-language', cardName, language, cardId: id },
        field: {
          read: (data) => ops.findLanguage(data, cardName, id),
          same: (a, b) => displayLanguage(a) === displayLanguage(b),
        },
        target: language,
        consolidate: (changes, original) =>
          consolidateSetLanguage(changes, cardName, language, original, id),
      })
    },
    setPrinting: (cardName, target, cardId) => {
      const id = idFor(cardName, cardId)
      const lowered = withLowerSet(target)
      return lineFieldEdit<'set-printing', PrintingTuple | undefined>({
        action: 'set-printing',
        cardName,
        cardId: id,
        event: { action: 'set-printing', cardName, ...lowered, cardId: id },
        field: {
          read: (data) => ops.findPrinting(data, cardName, id),
          same: (a, b) => (a === undefined || b === undefined ? a === b : isSamePrinting(a, b)),
        },
        target: lowered,
        consolidate: (changes, original, fold) => {
          // A replacement carries the printing as the reducer resolved it: the
          // event it replaces may have set fields this target leaves out. The
          // comparison is the resolved printing against the original.
          const recorded =
            fold.folds && fold.expected !== undefined ? withLowerSet(fold.expected) : lowered
          const compared = fold.returns ? recorded : withLowerSet(original ?? {})
          return consolidateSetPrinting(changes, cardName, recorded, compared, id)
        },
      })
    },
    setSection: (cardName, section, cardId) => {
      const id = idFor(cardName, cardId)
      return lineFieldEdit<'set-section', string | undefined>({
        action: 'set-section',
        cardName,
        cardId: id,
        event: { action: 'set-section', cardName, section, cardId: id },
        field: { read: (data) => ops.findSection(data, cardName, id), same: (a, b) => a === b },
        target: section,
        consolidate: (changes, original) =>
          consolidateSetSection(changes, cardName, section, original ?? DEFAULT_SECTION, id),
      })
    },
    setLabel: (cardName, labels, cardId) => {
      const id = idFor(cardName, cardId)
      return lineFieldEdit<'set-label', LabelOverride | undefined>({
        action: 'set-label',
        cardName,
        cardId: id,
        event: { action: 'set-label', cardName, labels, cardId: id },
        field: { read: (data) => ops.findLabels(data, cardName, id), same: sameLabelOverride },
        target: labels,
        consolidate: (changes, original) =>
          consolidateSetLabel(changes, cardName, labels, original, id),
      })
    },
    setCategories: (cardName, categories) =>
      take(
        recordLatest(current, ops, {
          action: 'set-categories',
          cardName,
          cardId: undefined,
          consolidate: (changes, edit) => {
            const record = applyCategoryChangesToRecord(
              current.baselineCategories,
              changesWithoutLatestEdit(current, edit),
            )
            // The match is by folded name; the consolidation matches by
            // spelling, so it is given the spelling of the event it folds into.
            return consolidateSetCategories(
              changes,
              edit.foldable?.cardName ?? cardName,
              categories,
              cardCategoriesOf(record, cardName),
            )
          },
          holds: (after) =>
            sameCardCategories(cardCategoriesOf(replayedCategoriesOf(after), cardName), categories),
        }),
      ),
    setTags: (edit) =>
      take(recordTags(current, ops, { ...edit, cardId: idFor(edit.cardName, edit.cardId) })),

    undo: () => take(undo(current, ops)),
    importChanges: (changes) => take(importChanges(current, ops, changes)),
    restore: (changes) => take(restoreSession(current, ops, changes)),
    discard: () => {
      current = discard(current)
    },
    adoptMetadata: (adoption, setsLabels) => {
      current = adoptMetadata(current, ops, adoption, setsLabels)
    },
    stageArt: (cardId, ref) => {
      if (!ops.cardNamesById(current.data).has(cardId)) return
      const art = stageArt(current.art, cardId, ref)
      if (art !== current.art) current = { ...current, art }
    },
    artWritten: (cardId, ref) => {
      const art = artWritten(current.art, cardId, ref)
      if (art !== current.art) current = { ...current, art }
    },
    applyArtPlan: (actions, changeId) => {
      const { art, restores } = applyArtActions(current.art, actions)
      let log = current.log
      const at = entryIndexOf(changeId)
      const entry = log.undoStack[at]
      if (entry !== undefined && restores.length > 0) {
        const filed: UndoEntry<TCardEntry> = {
          ...entry,
          artRestores: [...(entry.artRestores ?? []), ...restores],
        }
        log = { changes: log.changes, undoStack: log.undoStack.with(at, filed) }
      }
      if (art !== current.art || log !== current.log) current = { ...current, art, log }
    },
  }
}

/** What a transaction may be told beside its gesture. */
export type TransactOptions<R> = {
  /**
   * Whether to keep what the gesture did, given its result. Omitted, it always
   * keeps; answering false leaves the state as it was, so a gesture of several
   * steps lands whole or not at all.
   */
  keep?: (result: R) => boolean
}

/** A gesture run over a state: its result, and the state to publish (`prev` itself when nothing is kept). */
export type TransactionRun<TData, TCardEntry, R> = {
  result: R
  next: EditorState<TData, TCardEntry>
}

/**
 * Run one gesture over `prev`: the callback, then `keep` on its result. The
 * next state is the transaction's, or `prev` itself when `keep` answers false
 * or the gesture changed nothing.
 */
export function runTransaction<TData, TCardEntry, R>(
  prev: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  fn: (tx: EditTransaction<TData, TCardEntry>) => R,
  options?: TransactOptions<R>,
): TransactionRun<TData, TCardEntry, R> {
  const tx = createEditTransaction(prev, ops)
  const result = fn(tx)
  const keep = options?.keep?.(result) ?? true
  return { result, next: keep ? tx.state : prev }
}
