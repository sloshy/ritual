import type { Accessor } from 'solid-js'
import { createLatestSignal } from '../ui/latest-signal'
import type { Finish } from '../card/finish-condition'
import {
  type CardTagChange,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateManyResult,
  type ConsolidateResult,
  type PrintingTuple,
  type ListRef,
  type RemoveChange,
  movedCopyOf,
  printingOptionsFrom,
  consolidateSetFinish,
  consolidateSetLabel,
  consolidateSetLanguage,
  consolidateSetPrinting,
  consolidateSetSection,
  consolidateSetCategories,
  consolidateTagEdits,
} from '../changes/change-event'
import type { LabelOverride, SignedCardLabel } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { CardCategory } from '../card/card-categories'
import {
  dropChanges as dropChangesFrom,
  foldGoneCardCategories as foldGoneCardCategoriesIn,
  loadChanges,
  popUndo,
  recordChange,
  recordConsolidation,
  recordTagEdit,
  type ChangeLog,
  type UndoEntry,
} from './change-log'
import type { AddCardOptions, MoveCardOptions } from './editor-model'

/**
 * What a "set the tags to …" gesture recorded: the per-tag events that became
 * pending, and the pending opposites it cancelled instead. Returned so the
 * caller can see exactly what the session now holds (the live data is updated
 * from the tag *delta*, which is the same whether an event was recorded or
 * cancelled a pending one).
 */
export type TagEditResult = Omit<ConsolidateManyResult<CardTagChange>, 'changes'>

/**
 * What an {@link UseCardChangesResult.addCard} did.
 *
 * `cancelled` is not merely "no change was recorded": the pending removal it
 * annulled names, through its `cardId`, the line that therefore survives — the
 * only handle a caller has on the card the add actually landed on. Art picked
 * at add time belongs on *that* line (a re-add that specifies art is one of the
 * two ways art comes back after a removal), so the counterpart is surfaced
 * rather than folded into a bare `null`.
 */
export type AddCardResult = (
  { kind: 'added'; change: ChangeEvent } | { kind: 'cancelled'; cancelled: RemoveChange | null }
) & {
  /** The undo entry the add pushed — what a caller files the add's side effects under. */
  entry: UndoEntry
}

export type UndoResult<T = unknown> = {
  entry: UndoEntry<T>
  remainingChanges: ChangeEvent[]
}

export type UseCardChangesResult<T = unknown> = {
  changes: Accessor<ChangeEvent[]>
  changeCount: Accessor<number>
  addChange: (change: ChangeInput, removedCardData?: T) => ChangeEvent | null
  /** Replace the entire pending-change stack (e.g. when importing a change file). Clears undo history. */
  loadChanges: (changes: ChangeEvent[]) => void
  /**
   * Drop specific pending changes by id — the ones a replay could not apply.
   * Undo entries naming a dropped change go with it: the edit they would take
   * back is not in the data any more.
   */
  dropChanges: (changeIds: ReadonlySet<string>) => void
  discardAll: () => void
  canUndo: Accessor<boolean>
  undo: () => UndoResult<T> | null
  undoStack: Accessor<UndoEntry<T>[]>
  /**
   * Drop one copy. `labels` is the override the line being decremented carries,
   * recorded on the change so a re-add under a different override does not
   * cancel it (see {@link RemoveChange.labels}).
   */
  decrementCard: (
    cardName: string,
    cardId?: number,
    removedCardData?: T,
    labels?: LabelOverride,
    tags?: CardTag[],
  ) => void
  /**
   * Add a copy, optionally under a label override the new line starts with.
   *
   * Reports the recorded `add`, or the pending removal it cancelled instead
   * (see {@link areOppositeChanges}) — in which case the session leaves the line
   * exactly as the file has it, and a caller staging anything against the id it
   * allocated (custom art) must take that back and aim it at the surviving line
   * named by the cancelled removal.
   */
  addCard: (cardName: string, options?: AddCardOptions) => AddCardResult
  removeCard: (cardName: string, options?: AddCardOptions, removedCardData?: T) => void
  /**
   * Record a move of a card out of this list into another list (`to`); its
   * tags, carried labels (`carriedLabels`) and note ride along.
   */
  moveCardToList: (
    cardName: string,
    to: ListRef,
    options?: MoveCardOptions,
    removedCardData?: T,
  ) => void
  setFinish: (cardName: string, finish: Finish, originalFinish: Finish, cardId?: number) => void
  setPrinting: (
    cardName: string,
    target: PrintingTuple,
    original: PrintingTuple,
    cardId?: number,
  ) => void
  setSection: (cardName: string, section: string, originalSection: string, cardId?: number) => void
  /**
   * Set a card's language with "latest wins" semantics. `originalLanguage` is the
   * on-disk value (undefined for a bare line, which means `en`); restoring it
   * cancels the pending change, so undo lands back on the prior language.
   */
  setLanguage: (
    cardName: string,
    language: CardLanguage,
    originalLanguage: CardLanguage | undefined,
    cardId?: number,
  ) => void
  /** Set (or, with `[]`, clear) a deck or collection card's label override — latest wins. */
  setLabel: (
    cardName: string,
    labels: LabelOverride,
    originalLabels: readonly SignedCardLabel[] | undefined,
    cardId?: number,
  ) => void
  /**
   * Set a card's tags to exactly `tags`, recorded as one `add-tag` /
   * `remove-tag` event per tag that differs from `currentTags` — the card's
   * *live* tags, so a tag added earlier this session and removed now cancels
   * the pending add outright instead of stacking a remove on top of it.
   */
  setTags: (
    cardName: string,
    tags: readonly CardTag[],
    currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ) => TagEditResult
  /**
   * Set a card's categories to exactly `categories` — one whole-list,
   * latest-wins `set-categories` event with **no `cardId`** (categories are
   * keyed by card name and cover every line of it). `originalCategories` is the
   * on-disk value; restoring it cancels the pending change outright, exactly as
   * `setLabel` does. One undo entry, not one per category.
   */
  setCategories: (
    cardName: string,
    categories: CardCategory[],
    originalCategories: readonly CardCategory[] | undefined,
  ) => void
  /**
   * Fold the pending `set-categories` events for `cardName` out of the session,
   * attaching them to the undo entry the immediately preceding removal or move
   * pushed. Call it **directly after** the `remove` / `move-from` that took the
   * list's last line of that name; the events come back if that operation is
   * undone. A `set-categories` carries no `cardId`, so an id-keyed cancel can
   * never reach it — this is the web half of `FoldOptions.goneCardName`
   * (`src/commands/session/edit-undo.ts`), and the surviving-line test is the
   * caller's, exactly as it is in the CLI.
   */
  foldGoneCardCategories: (cardName: string) => void
}

/**
 * The session's pending edits and undo stack as a hook: one latest-valued
 * {@link ChangeLog}, each method a call into `change-log.ts`.
 */
export function useCardChanges<T = unknown>(): UseCardChangesResult<T> {
  // Latest-valued: callers record several changes in one synchronous frame and
  // read the list straight back (a save's replay-and-drop, an undo's pool
  // reconciliation), before a plain signal would show the writes.
  const [log, setLog] = createLatestSignal<ChangeLog<T>>(loadChanges([]))

  // The hook's accessors keep their mutable array types. The log's arrays are
  // built fresh on every write and no log function writes to one.
  const changes = (): ChangeEvent[] => log().changes as ChangeEvent[]
  const undoStack = (): UndoEntry<T>[] => log().undoStack as UndoEntry<T>[]

  /** Write `next` unless it is the log already held (a no-op returns it). */
  const adopt = (next: ChangeLog<T>): void => {
    if (next !== log()) setLog(next)
  }

  /** Record one change and return the entry it pushed, whose halves the callers read. */
  function record(partial: ChangeInput, removedCardData?: T): UndoEntry<T> {
    const recorded = recordChange(log(), partial, removedCardData)
    setLog(recorded.log)
    return recorded.entry
  }

  function addChange(partial: ChangeInput, removedCardData?: T): ChangeEvent | null {
    return record(partial, removedCardData).addedChange
  }

  function undo(): UndoResult<T> | null {
    const popped = popUndo(log())
    if (popped === null) return null
    setLog(popped.log)
    return { entry: popped.entry, remainingChanges: changes() }
  }

  function decrementCard(
    cardName: string,
    cardId?: number,
    removedCardData?: T,
    labels?: LabelOverride,
    tags?: CardTag[],
  ) {
    addChange({ action: 'remove', cardName, cardId, labels, tags }, removedCardData)
  }

  function addCard(cardName: string, options?: AddCardOptions): AddCardResult {
    const entry = record({ action: 'add', cardName, ...options })
    const { addedChange, cancelledChange } = entry
    if (addedChange !== null) return { kind: 'added', change: addedChange, entry }
    // Only a `remove` is ever the opposite of an `add` (see areOppositeChanges),
    // so the narrowing here can never actually discard a cancellation.
    const removed = cancelledChange?.action === 'remove' ? cancelledChange : null
    return { kind: 'cancelled', cancelled: removed, entry }
  }

  function removeCard(cardName: string, options?: AddCardOptions, removedCardData?: T) {
    addChange({ action: 'remove', cardName, ...options }, removedCardData)
  }

  function moveCardToList(
    cardName: string,
    to: ListRef,
    options: MoveCardOptions = {},
    removedCardData?: T,
  ) {
    // The payload goes through the one normalization every move event does, so
    // an empty note or label set is absent rather than a value that could beat
    // a real one when the editor pairs a move's halves.
    addChange(
      {
        action: 'move-from',
        cardName,
        ...printingOptionsFrom(options),
        ...movedCopyOf(options),
        to,
      },
      removedCardData,
    )
  }

  /** Adopt a "latest wins" consolidation; a true no-op writes nothing. */
  function commit(result: ConsolidateResult): void {
    const recorded = recordConsolidation(log(), result)
    if (recorded !== null) setLog(recorded.log)
  }

  function setTags(
    cardName: string,
    tags: readonly CardTag[],
    currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ): TagEditResult {
    const result = consolidateTagEdits(log().changes, cardName, tags, currentTags, cardId)
    adopt(recordTagEdit(log(), result))
    return { addedChanges: result.addedChanges, cancelledChanges: result.cancelledChanges }
  }

  return {
    changes,
    // Plain accessors over the latest-valued log, so a handler that just
    // recorded a change (and then asks whether the editor is dirty) sees it.
    changeCount: () => log().changes.length,
    addChange,
    // Imported changes arrive as a curated event log: replaced wholesale, undo reset.
    loadChanges: (loaded) => setLog(loadChanges(loaded)),
    dropChanges: (changeIds) => adopt(dropChangesFrom(log(), changeIds)),
    discardAll: () => setLog(loadChanges([])),
    canUndo: () => log().undoStack.length > 0,
    undo,
    undoStack,
    decrementCard,
    addCard,
    removeCard,
    moveCardToList,
    setCategories: (cardName, categories, originalCategories) =>
      commit(consolidateSetCategories(log().changes, cardName, categories, originalCategories)),
    foldGoneCardCategories: (cardName) => adopt(foldGoneCardCategoriesIn(log(), cardName)),
    setFinish: (cardName, finish, originalFinish, cardId) =>
      commit(consolidateSetFinish(log().changes, cardName, finish, originalFinish, cardId)),
    setPrinting: (cardName, target, original, cardId) =>
      commit(consolidateSetPrinting(log().changes, cardName, target, original, cardId)),
    setSection: (cardName, section, originalSection, cardId) =>
      commit(consolidateSetSection(log().changes, cardName, section, originalSection, cardId)),
    setLanguage: (cardName, language, originalLanguage, cardId) =>
      commit(consolidateSetLanguage(log().changes, cardName, language, originalLanguage, cardId)),
    setLabel: (cardName, labels, originalLabels, cardId) =>
      commit(consolidateSetLabel(log().changes, cardName, labels, originalLabels, cardId)),
    setTags,
  }
}
