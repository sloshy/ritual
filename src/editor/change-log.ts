/**
 * An editing session's pending edits and its undo stack, as one immutable
 * value. Every function takes a log and returns the next one; nothing here
 * writes to a log it was given. The editor model (`editor-model.ts`) keeps the
 * log beside the data it describes.
 */

import type { ArtRestore } from './pending-art'
import {
  type CardTagChange,
  type ChangeAction,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateManyResult,
  type ConsolidateResult,
  areOppositeChanges,
  createChangeId,
} from '../changes/change-event'

/**
 * Stores enough context to fully reverse a single user action.
 * - addedChange: the ChangeEvent that was pushed to the changes array (null if auto-cancelled)
 * - cancelledChange: a previously existing ChangeEvent removed by auto-cancel (null if none)
 * - removedCardData: full card data stored by the editor for removal undo restoration
 */
export type UndoEntry<T = unknown> = {
  addedChange: ChangeEvent | null
  cancelledChange: ChangeEvent | null
  removedCardData?: T
  /**
   * The staged custom art this operation changed, before and after (an Add
   * Card copy's art; see `addCardArtPlan`). Undo puts back exactly that.
   */
  artRestores?: ArtRestore[]
  /**
   * The id of the event that directly followed `cancelledChange` in the
   * pending list when this operation took it out, so undo puts it back in
   * front of that neighbour rather than at the end. Absent when it was last.
   * A neighbour rather than an index: other steps reshape the list in between
   * (a replay's drop), and an index would drift.
   */
  cancelledBefore?: string
}

/**
 * What identifies an undo entry across copies of it: the ids of its added and
 * cancelled changes (`''` for a missing one), joined by `/`. Steps that file
 * art on an entry replace it with a copy, but its changes keep their ids, so
 * the key of an entry and of every copy of it is the same.
 */
export function undoEntryKey(entry: UndoEntry<unknown>): string {
  return `${entry.addedChange?.id ?? ''}/${entry.cancelledChange?.id ?? ''}`
}

/** The actions that land a line under the id they carry. */
export const LINE_LANDING_ACTIONS = ['add', 'move-to'] as const satisfies readonly ChangeAction[]

/** An action of {@link LINE_LANDING_ACTIONS}. */
export type LineLandingAction = (typeof LINE_LANDING_ACTIONS)[number]

/** Anything with an action: an event, or an input before it is stamped. */
type WithAction = { readonly action: ChangeAction }

/** The members of `C` whose action lands a line. */
type LandingOf<C> = Extract<C, { readonly action: LineLandingAction }>

/** Whether `change` lands a line (an `add` or a `move-to`) rather than naming one that is there. */
export function landsALine<C extends WithAction>(change: C): change is LandingOf<C> {
  return (LINE_LANDING_ACTIONS as readonly ChangeAction[]).includes(change.action)
}

/** The session's pending edits and how to take each back. Treated as immutable. */
export type ChangeLog<T = unknown> = {
  readonly changes: readonly ChangeEvent[]
  readonly undoStack: readonly UndoEntry<T>[]
}

export const EMPTY_CHANGE_LOG: ChangeLog<never> = Object.freeze({
  changes: Object.freeze([]),
  undoStack: Object.freeze([]),
})

/** A log after one operation, with the entry it pushed (or, for undo, popped). */
export type Recorded<T> = { log: ChangeLog<T>; entry: UndoEntry<T> }

/** What a record did: added its event, or took a pending opposite out instead. */
export type RecordedChange<T> = Recorded<T> &
  ({ kind: 'added'; change: ChangeEvent } | { kind: 'cancelled'; cancelled: ChangeEvent })

/** What a latest-wins consolidation did: a new event (replacing an older one, or not), or only a cancel. */
export type RecordedConsolidation<T> = Recorded<T> &
  (
    | { kind: 'added'; change: ChangeEvent; replaced: ChangeEvent | null }
    | { kind: 'cancelled'; cancelled: ChangeEvent }
  )

/** No pending change is frozen: what a log outside a save is recorded against. */
export const NO_FROZEN_CHANGES: ReadonlySet<string> = Object.freeze(new Set<string>())

/** What {@link recordChange} takes beside the change. */
export type RecordChangeOptions<T> = {
  removedCardData?: T
  /** The ids of the changes that may not be taken out (the ones a save is sending); none by default. */
  frozen?: ReadonlySet<string>
  /**
   * The id of the pending change this one takes back, or null for none, when the
   * caller has decided it: an `add` that starts a line says nothing by its id about
   * which removed line it might be. Omitted, the first pending opposite is.
   */
  opposite?: string | null
}

/** Where in `changes` the pending opposite of `event` is, or -1. */
function oppositeOf(
  changes: readonly ChangeEvent[],
  event: ChangeEvent,
  { frozen = NO_FROZEN_CHANGES, opposite }: RecordChangeOptions<unknown>,
): number {
  return changes.findIndex(
    (existing) =>
      !frozen.has(existing.id) &&
      (opposite === undefined ? areOppositeChanges(existing, event) : existing.id === opposite),
  )
}

/**
 * Append `input` (stamped with an id and timestamp), or remove the pending
 * opposite instead (`areOppositeChanges`). Either way one undo entry is pushed,
 * naming both halves. A frozen change is never taken out: an opposite of it is
 * appended like any other edit.
 */
export function recordChange<T>(
  log: ChangeLog<T>,
  input: ChangeInput,
  options: RecordChangeOptions<T> = {},
): RecordedChange<T> {
  const { removedCardData } = options
  const newEvent: ChangeEvent = { ...input, id: createChangeId(), timestamp: Date.now() }
  const oppositeIndex = oppositeOf(log.changes, newEvent, options)
  const cancelled = log.changes[oppositeIndex]
  if (cancelled === undefined) {
    const entry: UndoEntry<T> = { addedChange: newEvent, cancelledChange: null, removedCardData }
    return {
      kind: 'added',
      change: newEvent,
      log: { changes: [...log.changes, newEvent], undoStack: [...log.undoStack, entry] },
      entry,
    }
  }
  const entry: UndoEntry<T> = {
    addedChange: null,
    cancelledChange: cancelled,
    removedCardData,
    ...neighbourAfter(log.changes, oppositeIndex),
  }
  return {
    kind: 'cancelled',
    cancelled,
    log: {
      changes: log.changes.filter((_, index) => index !== oppositeIndex),
      undoStack: [...log.undoStack, entry],
    },
    entry,
  }
}

/** `cancelledBefore` for the event at `index` of `changes`: the id of the one after it, when there is one. */
function neighbourAfter(
  changes: readonly ChangeEvent[],
  index: number,
): Pick<UndoEntry, 'cancelledBefore'> {
  const next = index === -1 ? undefined : changes[index + 1]
  return next === undefined ? {} : { cancelledBefore: next.id }
}

/** The actions that make, take or carry a line. */
const LINE_ACTIONS: ReadonlySet<ChangeEvent['action']> = new Set([
  'add',
  'remove',
  'move-to',
  'move-from',
])

/** The actions that reshape a deck's or list's sections. */
const SECTION_ACTIONS: ReadonlySet<ChangeEvent['action']> = new Set([
  'add-section',
  'rename-section',
  'remove-section',
])

/** Whether two card events aim at the same line: by `cardId` when both carry one, otherwise by `cardName`. */
function sameLine(a: ChangeEvent, b: ChangeEvent): boolean {
  if (!('cardName' in a) || !('cardName' in b)) return false
  const aId = 'cardId' in a ? a.cardId : undefined
  const bId = 'cardId' in b ? b.cardId : undefined
  return aId !== undefined && bId !== undefined ? aId === bId : a.cardName === b.cardName
}

/**
 * Whether `replacement` may take the place of the event it replaces, given
 * the events that followed that one (`later`, from the list before the
 * consolidation). It may not when anything in between depends on the old
 * line: (a) a later `add`, `remove`, `move-to` or `move-from` for the line
 * `replacement` targets — the same `cardId` when both events carry one,
 * otherwise the same `cardName` — since moved in front of it, the replacement
 * would be applied before that line was made or after it was taken, to the
 * wrong line or to none; or (b) a later section-structural event
 * (`add-section`, `rename-section`, `remove-section`) when `replacement` is a
 * `set-section`, since moved in front of it, it would aim at the sections as
 * they stood before that event.
 */
function replacementMayTakePlace(replacement: ChangeEvent, later: readonly ChangeEvent[]): boolean {
  return !later.some(
    (event) =>
      (LINE_ACTIONS.has(event.action) && sameLine(event, replacement)) ||
      (replacement.action === 'set-section' && SECTION_ACTIONS.has(event.action)),
  )
}

/** What a consolidation hands back: at least the change list it leaves. */
type Consolidated = { changes: ChangeEvent[] }

/**
 * Run `consolidate` over the pending changes that are not `frozen` (the ones a
 * save is sending), so it can neither replace nor cancel a frozen one, and put
 * the frozen changes back where they stood. A consolidation only takes events
 * out and appends new ones, so every kept event keeps its place and the new
 * ones follow them all.
 */
export function consolidateUnfrozen<R extends Consolidated>(
  changes: readonly ChangeEvent[],
  frozen: ReadonlySet<string>,
  consolidate: (unfrozen: readonly ChangeEvent[]) => R,
): R {
  if (frozen.size === 0) return consolidate(changes)
  const unfrozen = changes.filter((change) => !frozen.has(change.id))
  const result = consolidate(unfrozen)
  const kept = new Set(result.changes)
  const before = new Set(unfrozen)
  return {
    ...result,
    changes: [
      ...changes.filter((change) => frozen.has(change.id) || kept.has(change)),
      ...result.changes.filter((change) => !before.has(change)),
    ],
  }
}

/** Where `recordConsolidation` puts an event that replaces a pending one. */
export type ConsolidationPlacement = {
  /**
   * `'in-place'`: where the replaced event stood, when nothing between depends
   * on the old line ({@link replacementMayTakePlace}); appended otherwise.
   * `'appended'`: at the end (the editor model's fallback when the in-place
   * replay does not take effect).
   */
  readonly placement: 'in-place' | 'appended'
}

/** The default placement: in place when safe. */
const IN_PLACE: ConsolidationPlacement = { placement: 'in-place' }

/** A consolidation that added an event. */
export type AddingConsolidation = ConsolidateResult & { addedChange: ChangeEvent }

/** A consolidation adopted that added its event. */
export type RecordedAddition<T> = Extract<RecordedConsolidation<T>, { kind: 'added' }>

/**
 * Adopt a "latest wins" consolidation: its change list and one undo entry,
 * the replacing event placed as `options` says. Null when it added and
 * cancelled nothing, so a true no-op leaves no undo step behind.
 */
export function recordConsolidation<T>(
  log: ChangeLog<T>,
  result: AddingConsolidation,
  options?: ConsolidationPlacement,
): RecordedAddition<T>
export function recordConsolidation<T>(
  log: ChangeLog<T>,
  result: ConsolidateResult,
  options?: ConsolidationPlacement,
): RecordedConsolidation<T> | null
export function recordConsolidation<T>(
  log: ChangeLog<T>,
  result: ConsolidateResult,
  options: ConsolidationPlacement = IN_PLACE,
): RecordedConsolidation<T> | null {
  const { addedChange, cancelledChange } = result
  const cancelledIndex = cancelledChange === null ? -1 : log.changes.indexOf(cancelledChange)
  // A replacement takes the place of the event it replaces when it safely
  // can. The consolidation appends it, and at the end of the list it would be
  // replayed after the events that depend on it (a foil after the pin that
  // allows it).
  const inPlace =
    options.placement === 'in-place' &&
    addedChange !== null &&
    cancelledIndex !== -1 &&
    replacementMayTakePlace(addedChange, log.changes.slice(cancelledIndex + 1))
  const changes = inPlace
    ? result.changes
        .filter((change) => change !== addedChange)
        .toSpliced(cancelledIndex, 0, addedChange)
    : result.changes
  const entry: UndoEntry<T> = {
    addedChange,
    cancelledChange,
    ...neighbourAfter(log.changes, cancelledIndex),
  }
  const next: ChangeLog<T> = { changes, undoStack: [...log.undoStack, entry] }
  if (addedChange !== null) {
    return { kind: 'added', change: addedChange, replaced: cancelledChange, log: next, entry }
  }
  if (cancelledChange !== null) {
    return { kind: 'cancelled', cancelled: cancelledChange, log: next, entry }
  }
  return null
}

/**
 * Adopt a tag consolidation. One undo entry per event, not one per gesture:
 * `UndoEntry` holds a single added *or* cancelled change, so a three-tag edit
 * is three undo steps and Undo reverts one tag at a time (the most recent
 * first). Returns `log` itself when the edit added and cancelled nothing.
 */
export function recordTagEdit<T>(
  log: ChangeLog<T>,
  result: ConsolidateManyResult<CardTagChange>,
): ChangeLog<T> {
  const { changes, addedChanges, cancelledChanges } = result
  if (addedChanges.length === 0 && cancelledChanges.length === 0) return log
  const entries: UndoEntry<T>[] = [
    ...addedChanges.map((addedChange) => ({ addedChange, cancelledChange: null })),
    ...cancelledChanges.map((cancelledChange) => ({ addedChange: null, cancelledChange })),
  ]
  return { changes, undoStack: [...log.undoStack, ...entries] }
}

/**
 * Pop the last entry and put the pending list back as it was before it: its
 * added change leaves, and its cancelled change returns in front of the event
 * that followed it (`cancelledBefore`; appended when the entry names none or
 * that event is no longer pending). Null when the stack is empty.
 */
export function popUndo<T>(log: ChangeLog<T>): Recorded<T> | null {
  const entry = log.undoStack.at(-1)
  if (entry === undefined) return null
  const added = entry.addedChange
  let changes: readonly ChangeEvent[] = log.changes.filter((change) => change.id !== added?.id)
  if (entry.cancelledChange !== null) {
    const before = entry.cancelledBefore
    const neighbour = before === undefined ? -1 : changes.findIndex((c) => c.id === before)
    changes = changes.toSpliced(
      neighbour === -1 ? changes.length : neighbour,
      0,
      entry.cancelledChange,
    )
  }
  return { log: { changes, undoStack: log.undoStack.slice(0, -1) }, entry }
}

/**
 * Drop pending changes by id — the ones a replay could not apply, or a landed
 * save's still-dormant category events. Undo entries naming a dropped change
 * in either slot go with it. Returns `log` itself for an empty set.
 */
export function dropChanges<T>(log: ChangeLog<T>, changeIds: ReadonlySet<string>): ChangeLog<T> {
  if (changeIds.size === 0) return log
  const changes = log.changes.filter((change) => !changeIds.has(change.id))
  // Both sides: undoing an entry re-adds its `cancelledChange`, so an entry
  // naming a dropped change on either side would resurrect one the engine
  // refused.
  const undoStack = log.undoStack.filter(
    (entry) =>
      (entry.addedChange === null || !changeIds.has(entry.addedChange.id)) &&
      (entry.cancelledChange === null || !changeIds.has(entry.cancelledChange.id)),
  )
  return { changes, undoStack }
}

/**
 * Replace the pending list wholesale (no auto-cancel) and clear the undo
 * history: the prior pending edits are gone.
 */
export function loadChanges(changes: readonly ChangeEvent[]): ChangeLog<never> {
  return { changes: [...changes], undoStack: [] }
}
