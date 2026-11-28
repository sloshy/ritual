/**
 * An editing session's pending edits and its undo stack, as one immutable
 * value. Every function takes a log and returns the next one; nothing here
 * writes to a log it was given. The editor model (`editor-model.ts`) keeps the
 * log beside the data it describes.
 *
 * The gone-card category fold ({@link foldGoneCardCategories}, an entry's
 * `displacedChanges` and `revivedChanges`) is the `useCardChanges` shell's
 * path, for the hosts that call it. The editor model never folds: it keeps a
 * gone card's `set-categories` in the pending list, dormant, so those fields
 * are never set on a model state.
 */

import type { ArtRestore } from './pending-art'
import {
  type CardTagChange,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateManyResult,
  type ConsolidateResult,
  areOppositeChanges,
  createChangeId,
  isSetCategoriesFor,
} from '../changes/change-event'
import { foldCategoryCardName } from '../card/card-categories'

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
   * `set-categories` events folded out of the pending list because this
   * operation took the last line of their card's name — the web half of the
   * CLI's `FoldOptions.goneCardName` (`src/commands/session/edit-undo.ts`).
   * Restored verbatim when this entry is undone. Set only by the shell's fold
   * ({@link foldGoneCardCategories}); the editor model keeps such events
   * pending, dormant.
   */
  displacedChanges?: ChangeEvent[]
  /**
   * The events this operation brought back into the pending list from the
   * displaced changes of the change it cancelled (a re-add that cancels a
   * removal brings back what the removal folded). Undoing this entry takes
   * them out again and files them back on that change's entry. The shell's
   * path only, as for `displacedChanges`.
   */
  revivedChanges?: ChangeEvent[]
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
   * (a category fold, a replay's drop), and an index would drift.
   */
  cancelledBefore?: string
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

/**
 * Append `input` (stamped with an id and timestamp), or remove the pending
 * opposite instead (`areOppositeChanges`). Either way one undo entry is pushed,
 * naming both halves. A change whose id is in `frozen` (one a save is sending)
 * is never taken out: an opposite of it is appended like any other edit. A
 * cancelled change whose own undo entry holds displaced events (a removal that
 * folded its card's `set-categories` on the shell's path) gives them back:
 * they return to the pending list where the cancelled change stood, and leave
 * that entry (`revivedChanges`). Known gap on that path: they come back after
 * anything recorded between them and the removal (a category rename), not
 * before it. The editor model never folds, so its entries hold none.
 */
export function recordChange<T>(
  log: ChangeLog<T>,
  input: ChangeInput,
  removedCardData?: T,
  frozen: ReadonlySet<string> = NO_FROZEN_CHANGES,
): RecordedChange<T> {
  const newEvent: ChangeEvent = { ...input, id: createChangeId(), timestamp: Date.now() }
  const oppositeIndex = log.changes.findIndex(
    (existing) => !frozen.has(existing.id) && areOppositeChanges(existing, newEvent),
  )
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
  const ownerIndex = log.undoStack.findLastIndex(
    (existing) => existing.addedChange?.id === cancelled.id,
  )
  const owner = log.undoStack[ownerIndex]
  const revived = owner?.displacedChanges ?? []
  const entry: UndoEntry<T> = {
    addedChange: null,
    cancelledChange: cancelled,
    removedCardData,
    ...neighbourAfter(log.changes, oppositeIndex),
    ...(revived.length > 0 ? { revivedChanges: revived } : {}),
  }
  const undoStack =
    owner === undefined || revived.length === 0
      ? log.undoStack
      : log.undoStack.with(ownerIndex, withoutDisplaced(owner))
  return {
    kind: 'cancelled',
    cancelled,
    log: {
      changes: log.changes
        .filter((_, index) => index !== oppositeIndex)
        .toSpliced(oppositeIndex, 0, ...revived),
      undoStack: [...undoStack, entry],
    },
    entry,
  }
}

/** `entry` without its displaced changes ("absent means none"). */
function withoutDisplaced<T>(entry: UndoEntry<T>): UndoEntry<T> {
  const { displacedChanges: _displaced, ...rest } = entry
  return rest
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
 * added change leaves, its revived changes leave and are filed back on the
 * entry of the change it cancelled, its cancelled change returns in front of
 * the event that followed it (`cancelledBefore`; appended when the entry names
 * none or that event is no longer pending), and any displaced changes return,
 * appended: undo is last-in-first-out, so nothing recorded after this entry is
 * still pending. Known gap on the shell's path, the only one that folds: they
 * come back after anything recorded between them and this entry's change (a
 * category rename), not before it. Null when the stack is empty.
 */
export function popUndo<T>(log: ChangeLog<T>): Recorded<T> | null {
  const entry = log.undoStack.at(-1)
  if (entry === undefined) return null
  const added = entry.addedChange
  const revivedIds = new Set((entry.revivedChanges ?? []).map((change) => change.id))
  let changes: readonly ChangeEvent[] = log.changes.filter(
    (change) => change.id !== added?.id && !revivedIds.has(change.id),
  )
  let undoStack = log.undoStack.slice(0, -1)
  const cancelledId = entry.cancelledChange?.id
  const ownerIndex =
    entry.revivedChanges === undefined
      ? -1
      : undoStack.findLastIndex((existing) => existing.addedChange?.id === cancelledId)
  const owner = undoStack[ownerIndex]
  if (owner !== undefined && entry.revivedChanges !== undefined) {
    undoStack = undoStack.with(ownerIndex, {
      ...owner,
      displacedChanges: [...(owner.displacedChanges ?? []), ...entry.revivedChanges],
    })
  }
  if (entry.cancelledChange !== null) {
    const before = entry.cancelledBefore
    const neighbour = before === undefined ? -1 : changes.findIndex((c) => c.id === before)
    changes = changes.toSpliced(
      neighbour === -1 ? changes.length : neighbour,
      0,
      entry.cancelledChange,
    )
  }
  if (entry.displacedChanges !== undefined) changes = [...changes, ...entry.displacedChanges]
  return { log: { changes, undoStack }, entry }
}

/**
 * Drop pending changes by id — the ones a replay could not apply, or a landed
 * save's still-dormant category events. Undo entries naming a dropped change
 * in either slot go with it, and a dropped change is taken out of every
 * entry's displaced and revived changes (set on the shell's path only).
 * Returns `log` itself for an empty set.
 */
export function dropChanges<T>(log: ChangeLog<T>, changeIds: ReadonlySet<string>): ChangeLog<T> {
  if (changeIds.size === 0) return log
  const changes = log.changes.filter((change) => !changeIds.has(change.id))
  // Both sides: undoing an entry re-adds its `cancelledChange`, so an entry
  // naming a dropped change on either side would resurrect one the engine
  // refused.
  const undoStack = log.undoStack
    .filter(
      (entry) =>
        (entry.addedChange === null || !changeIds.has(entry.addedChange.id)) &&
        (entry.cancelledChange === null || !changeIds.has(entry.cancelledChange.id)),
    )
    // A folded `set-categories` sits outside those two slots, so it would slip
    // past the filter and be re-added by an undo. An entry is never dropped for
    // its displaced half — the removal it belongs to is still undoable.
    .map((entry) =>
      withoutChangesIn(
        withoutChangesIn(entry, 'displacedChanges', changeIds),
        'revivedChanges',
        changeIds,
      ),
    )
  return { changes, undoStack }
}

/** `entry` with the changes in `changeIds` taken out of one of its event lists. */
function withoutChangesIn<T>(
  entry: UndoEntry<T>,
  key: 'displacedChanges' | 'revivedChanges',
  changeIds: ReadonlySet<string>,
): UndoEntry<T> {
  const list = entry[key]
  if (list === undefined) return entry
  const kept = list.filter((change) => !changeIds.has(change.id))
  if (kept.length === list.length) return entry
  const next: UndoEntry<T> = { ...entry }
  // An entry whose events were all dropped keeps no empty array: "absent
  // means none" is the shape every reader assumes.
  if (kept.length > 0) next[key] = kept
  else delete next[key]
  return next
}

/**
 * The `useCardChanges` shell's path: fold the pending `set-categories` events
 * for `cardName` out of the pending list, attaching them to the last undo
 * entry — the removal or move that took the list's last line of that name.
 * The editor model never calls it: it keeps those events pending, dormant. A
 * `set-categories` carries no `cardId`, so an id-keyed cancel can never reach
 * it. With no entry to attach to, the events still leave (the card is gone);
 * they simply cannot be restored. Returns `log` itself when nothing matches.
 */
export function foldGoneCardCategories<T>(log: ChangeLog<T>, cardName: string): ChangeLog<T> {
  const key = foldCategoryCardName(cardName)
  const displaced: ChangeEvent[] = []
  const kept: ChangeEvent[] = []
  for (const change of log.changes) {
    if (isSetCategoriesFor(change, key)) displaced.push(change)
    else kept.push(change)
  }
  if (displaced.length === 0) return log
  const last = log.undoStack.at(-1)
  if (last === undefined) return { changes: kept, undoStack: log.undoStack }
  // Merged, not replaced: an entry restores everything folded onto it, so a
  // gesture that takes the last line of two names keeps both.
  const merged: UndoEntry<T> = {
    ...last,
    displacedChanges: [...(last.displacedChanges ?? []), ...displaced],
  }
  return { changes: kept, undoStack: [...log.undoStack.slice(0, -1), merged] }
}

/**
 * Replace the pending list wholesale (no auto-cancel) and clear the undo
 * history: the prior pending edits are gone.
 */
export function loadChanges(changes: readonly ChangeEvent[]): ChangeLog<never> {
  return { changes: [...changes], undoStack: [] }
}
