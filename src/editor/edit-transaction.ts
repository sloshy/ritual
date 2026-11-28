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
import { cardCategoriesOf } from '../list/card-categories-record'
import type { CardCategory } from '../card/card-categories'
import type { CardLabel, LabelOverride, SignedCardLabel } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { Finish } from '../card/finish-condition'
import {
  type ChangeEvent,
  type ChangeInput,
  type ListRef,
  type PrintingTuple,
  consolidateSetCategories,
  consolidateSetFinish,
  consolidateSetLabel,
  consolidateSetLanguage,
  consolidateSetPrinting,
  consolidateSetSection,
  movedCopyOf,
  printingOptionsFrom,
} from '../changes/change-event'
import type { CardTagsEdit } from './tag-edits'
import type { UndoEntry } from './change-log'
import type { ArtStagingAction } from './pending-art'
import { applyArtActions, artWritten, stageArt } from './editor-art'
import {
  adoptMetadata,
  allocateCardId,
  categoriesRecordOf,
  discard,
  importChanges,
  recordEvent,
  recordLatest,
  recordTags,
  restoreSession,
  sectionOrderOf,
  undo,
  type AddCardOptions,
  type ApplyInput,
  type EditorModelOps,
  type EditorState,
  type EventOutcome,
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
  /** What to apply to the live data instead of the recorded event (a flat removal by file position). */
  apply?: ApplyInput
}

export type EditTransaction<TData, TCardEntry = unknown> = {
  /** The state as this transaction has left it so far. */
  readonly state: EditorState<TData, TCardEntry>
  readonly ops: EditorModelOps<TData>
  readonly data: TData
  readonly baseline: TData
  readonly changes: readonly ChangeEvent[]
  readonly listLabels: readonly CardLabel[] | undefined
  sectionOrder(): readonly string[]
  categoriesRecord(): CardCategoriesRecord

  allocateId(): number
  /** Record `change` (cancelling a pending opposite instead) and apply it. Its set code is stored lowercase. */
  addChange(change: ChangeInput, apply?: ApplyInput): EventOutcome
  addCard(cardName: string, options?: AddCardOptions, apply?: ApplyInput): EventOutcome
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
   * `ops.findCardId(data, cardName)` before it consolidates. The on-disk value
   * here is `ops.findFinish(baseline, …)`.
   */
  setFinish(cardName: string, finish: Finish, cardId?: number): LatestOutcome
  /** The on-disk value is `ops.findLanguage(baseline, …)`. */
  setLanguage(cardName: string, language: CardLanguage, cardId?: number): LatestOutcome
  setPrinting(
    cardName: string,
    target: PrintingTuple,
    original: PrintingTuple,
    cardId?: number,
  ): LatestOutcome
  setSection(
    cardName: string,
    section: string,
    originalSection: string,
    cardId?: number,
  ): LatestOutcome
  setLabel(
    cardName: string,
    labels: LabelOverride,
    originalLabels: readonly SignedCardLabel[] | undefined,
    cardId?: number,
  ): LatestOutcome
  /** The on-disk value is `cardCategoriesOf(state.baselineCategories, cardName)`. */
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

/** Anything that may name a printing's set. */
type WithSet = { set?: string }

/**
 * `value` with its set code lowercased: the transaction is the model's write
 * boundary, so every printing it records or matches on is stored lowercase.
 */
function withLowerSet<T extends WithSet>(value: T): T {
  return value.set === undefined ? value : { ...value, set: value.set.toLowerCase() }
}

/** A change (or apply override) with its set code lowercased, when it carries one. */
function changeWithLowerSet<T extends ApplyInput>(change: T): T {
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
    cardId ?? ops.findCardId(current.data, cardName)

  const record = (change: ChangeInput, extras: RecordExtras<TCardEntry> = {}): EventOutcome =>
    take(
      recordEvent(current, ops, {
        record: changeWithLowerSet(change),
        apply: extras.apply === undefined ? undefined : changeWithLowerSet(extras.apply),
        removedCardData: extras.removedCardData,
      }),
    )

  const latest = (consolidate: Parameters<typeof recordLatest>[2]): LatestOutcome =>
    take(recordLatest(current, ops, consolidate))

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
    get listLabels() {
      return current.listLabels
    },
    sectionOrder: () => sectionOrderOf(current, ops),
    categoriesRecord: () => categoriesRecordOf(current),

    allocateId: () => take(allocateCardId(current)),
    addChange: (change, apply) => record(change, { apply }),
    addCard: (cardName, options, apply) =>
      record({ action: 'add', cardName, ...options }, { apply }),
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
      const original = ops.findFinish(current.baseline, cardName, id)
      return latest((changes) => consolidateSetFinish(changes, cardName, finish, original, id))
    },
    setLanguage: (cardName, language, cardId) => {
      const id = idFor(cardName, cardId)
      const original = ops.findLanguage(current.baseline, cardName, id)
      return latest((changes) => consolidateSetLanguage(changes, cardName, language, original, id))
    },
    setPrinting: (cardName, target, original, cardId) => {
      const id = idFor(cardName, cardId)
      return latest((changes) =>
        consolidateSetPrinting(changes, cardName, withLowerSet(target), withLowerSet(original), id),
      )
    },
    setSection: (cardName, section, originalSection, cardId) => {
      const id = idFor(cardName, cardId)
      return latest((changes) =>
        consolidateSetSection(changes, cardName, section, originalSection, id),
      )
    },
    setLabel: (cardName, labels, originalLabels, cardId) => {
      const id = idFor(cardName, cardId)
      return latest((changes) => consolidateSetLabel(changes, cardName, labels, originalLabels, id))
    },
    setCategories: (cardName, categories) => {
      const original = cardCategoriesOf(current.baselineCategories, cardName)
      return latest((changes) => consolidateSetCategories(changes, cardName, categories, original))
    },
    setTags: (edit) =>
      take(recordTags(current, ops, { ...edit, cardId: idFor(edit.cardName, edit.cardId) })),

    undo: () => take(undo(current, ops)),
    importChanges: (changes) => take(importChanges(current, ops, changes)),
    restore: (changes) => take(restoreSession(current, ops, changes)),
    discard: () => {
      current = discard(current, ops)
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
