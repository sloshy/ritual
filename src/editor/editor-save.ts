/**
 * The save half of the editor model: what a save posts (`beginSave`) and how
 * its answer is adopted (`settleSave`). Pure functions over `EditorState`.
 *
 * The save route replays the posted events over the file rather than writing
 * what is on screen, so begin replays them over the baseline first and leaves
 * out any the engine refuses. While the request is out the sent changes are
 * frozen: an edit that takes one back is recorded as a change of its own. Edits
 * made meanwhile stay pending and are replayed over what was saved. The save
 * gives the lines it wrote for the first time their `&N`, and everything this
 * session holds under a placeholder (the list, the pending changes, the undo
 * entries, the staged art) moves to it at once. A landed save is an undo
 * boundary for what it was begun with, and for everything when it changed lines
 * this copy cannot follow or an entry pushed since it began carries an art
 * restore that changes something (the save may just have changed that line's
 * sidecar entry).
 * A dormant `set-categories` (its card has no line) is not sent; a landed save
 * leaves every on-screen card's categories as they were
 * ({@link settledCategoryLog}).
 */

import type { LineCombine } from '../changes/deck-combine'
import type { ChangeEvent } from '../changes/change-event'
import { createSetCategoriesChange, replaySectionOrder } from '../changes/change-event'
import { foldCategoryCardName } from '../card/card-categories'
import { applyChangesCollectingMisses, type UnmatchedChange } from '../changes/apply-batch'
import { isPlaceholderId } from '../changes/change-event-decode'
import { resolvePendingArt, type PendingArt } from './pending-art'
import {
  applyCategoryChangesToRecord,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import { recordWithoutCardNames } from './category-edits'
import {
  NO_FROZEN_CHANGES,
  dropChanges,
  landsALine,
  loadChanges,
  undoEntryKey,
  type ChangeLog,
  type UndoEntry,
} from './change-log'
import {
  renumberStagedArt,
  settleArtAfterSave,
  stagedArtOnLines,
  type ArtFlush,
} from './editor-art'
import {
  dormantChangeIds,
  foldedLineNames,
  idlessLineCount,
  replayApply,
  replayedCategoriesOf,
  replayOver,
  replayStep,
  type EditorModelOps,
  type EditorState,
  type LoadMarker,
  type ReplayDrop,
  type Step,
} from './editor-model'

/** What one save attempt was started with. Never published; carried through the action. */
export type SaveTicket<TData> = {
  readonly load: LoadMarker
  readonly slug: string
  readonly contentHash: string
  readonly continueSession: boolean
  /**
   * The events posted: the pending list at begin minus what the replay refused
   * and minus the dormant events. Never empty.
   */
  readonly sent: readonly ChangeEvent[]
  /** The baseline with `sent` applied: the next baseline when the save lands. */
  readonly replayed: TData
  /** Pending changes the engine refused at begin. Dropped at settle. */
  readonly refused: readonly UnmatchedChange<ChangeEvent>[]
  /**
   * The keys ({@link undoEntryKey}) of the undo entries the session held when
   * the save began. A landed save is an undo boundary for them: the settle
   * drops them and keeps the entries pushed since, unless it clears the stack
   * ({@link settleSave}).
   */
  readonly undoAtBegin: ReadonlySet<string>
}

export type BeginSaveOutcome<TData> =
  | { kind: 'ready'; ticket: SaveTicket<TData> }
  /**
   * Nothing is pending (the state comes back by identity), or everything
   * pending was refused (and has been dropped from the returned state) or is
   * dormant (and stays).
   */
  | ({ kind: 'nothing-to-save' } & ReplayDrop)
  /** A save of this load is already out: the state is returned as it was. */
  | { kind: 'saving' }

/**
 * Start a save. With something to post, the state comes back marked `saving`,
 * with the sent changes frozen (`sentChangeIds`) until the settle, and otherwise as
 * it was (data, log and art by
 * identity: the caller publishes nothing else before its request) beside a
 * ticket; the changes the replay refused are dropped at settle, whatever the
 * answer. The dormant events are neither sent nor frozen: they stay pending.
 * With nothing to post, the refused changes are dropped from the returned
 * state now, and with none refused either the state comes back by identity.
 * While a save is out, another does not begin. A list with every line removed
 * saves like any other.
 */
export function beginSave<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): Step<TData, TCardEntry, BeginSaveOutcome<TData>> {
  if (state.saving) return { state, outcome: { kind: 'saving' } }
  const checked = applyChangesCollectingMisses(
    state.baseline,
    state.log.changes,
    replayApply(ops),
    { listLabels: state.listLabels },
  )
  const refusedIds = new Set(checked.unmatched.map((item) => item.change.id))
  const dormant = dormantChangeIds(ops, checked.data, state.log.changes)
  const sent = state.log.changes.filter(
    (change) => !refusedIds.has(change.id) && !dormant.has(change.id),
  )
  if (sent.length === 0) {
    if (refusedIds.size === 0) {
      return { state, outcome: { kind: 'nothing-to-save', refused: [] } }
    }
    const step = replayStep(state, ops, state.log, false)
    return { state: step.state, outcome: { kind: 'nothing-to-save', refused: step.refused } }
  }
  return {
    state: {
      ...state,
      saving: true,
      sentChangeIds: new Set(sent.map((change) => change.id)),
    },
    outcome: {
      kind: 'ready',
      ticket: {
        load: state.load,
        slug: state.load.slug,
        contentHash: state.contentHash,
        continueSession: state.hasSavedThisSession,
        sent,
        replayed: checked.data,
        refused: checked.unmatched,
        undoAtBegin: new Set(state.log.undoStack.map(undoEntryKey)),
      },
    },
  }
}

/**
 * Whether `state` still carries the save `ticket` began: it is of the ticket's
 * load and still holds every change the save sent. In the model a discard (in
 * place, or to leave the list) drops the sent changes while the request is
 * out, and `adoptMetadata`'s replay can refuse one. The editor's locks keep
 * both from happening on the list being saved, except the discard that leaves
 * it: the case this answers.
 */
export function carriesSave<TData>(
  state: EditorState<TData, unknown>,
  ticket: SaveTicket<TData>,
): boolean {
  if (state.load !== ticket.load) return false
  const pending = new Set(state.log.changes.map((change) => change.id))
  return ticket.sent.every((change) => pending.has(change.id))
}

/**
 * `change` with every line it names (its `cardId`, and a `move-to`'s
 * `replacesCardId`) under what `remap` calls that line now. The change itself
 * when it names none of them.
 */
function renumberedChange(change: ChangeEvent, remap: ReadonlyMap<number, number>): ChangeEvent {
  let next = change
  if ('cardId' in next && next.cardId !== undefined) {
    const to = remap.get(next.cardId)
    if (to !== undefined) next = { ...next, cardId: to }
  }
  if (next.action === 'move-to' && next.replacesCardId !== undefined) {
    const to = remap.get(next.replacesCardId)
    if (to !== undefined) next = { ...next, replacesCardId: to }
  }
  return next
}

/**
 * The undo entries of `log` pushed since the save `ticket` began, by
 * {@link undoEntryKey}: a step may have replaced an entry with a copy.
 */
function undoEntriesSince<T>(log: ChangeLog<T>, ticket: SaveTicket<unknown>): UndoEntry<T>[] {
  return log.undoStack.filter((entry) => !ticket.undoAtBegin.has(undoEntryKey(entry)))
}

/**
 * Whether `entry` carries an art restore that changes something (`before !==
 * after`). Every add of a new line files a restore for its id even when it
 * staged nothing (`{ before: undefined, after: undefined }`); undoing that one
 * puts nothing back, so it does not count.
 */
function restoresArt(entry: UndoEntry<unknown>): boolean {
  return (entry.artRestores ?? []).some((restore) => restore.before !== restore.after)
}

/**
 * `entry` with the lines its changes and art restores name under what `remap`
 * calls them now. The entry itself when it names none of them.
 */
function renumberedEntry<T>(entry: UndoEntry<T>, remap: ReadonlyMap<number, number>): UndoEntry<T> {
  const addedChange = entry.addedChange && renumberedChange(entry.addedChange, remap)
  const cancelledChange = entry.cancelledChange && renumberedChange(entry.cancelledChange, remap)
  const restores = entry.artRestores ?? []
  const movesArt = restores.some(({ cardId }) => remap.has(cardId))
  if (addedChange === entry.addedChange && cancelledChange === entry.cancelledChange && !movesArt) {
    return entry
  }
  const moved = restores.map((restore) => ({
    ...restore,
    cardId: remap.get(restore.cardId) ?? restore.cardId,
  }))
  return { ...entry, addedChange, cancelledChange, ...(movesArt ? { artRestores: moved } : {}) }
}

/** The list as a landed save wrote it, and what became of the ids this copy holds. */
export type SavedLines<TData> = {
  /** The ticket's `replayed` with every new line under its `&N` and the combined lines folded. */
  readonly baseline: TData
  /**
   * What the save calls the lines it renamed: each placeholder's `&N`, and the
   * line each folded one is part of now. Applied once per id, never chained.
   */
  readonly ids: ReadonlyMap<number, number>
  /** The ids of the lines folded into another: nothing may act on them any more. */
  readonly folded: readonly number[]
  /** Every id, old and new, of the lines now combined on one, the one that stayed included. */
  readonly combined: ReadonlySet<number>
  /** The file holds lines this copy cannot follow: only a re-read shows them. */
  readonly unfollowed: boolean
}

/**
 * Follow a landed save: give every line it wrote for the first time the `&N` the
 * answer names, and fold the lines it combined. A placeholder whose `&N` another
 * line of the list already has was combined with that line.
 *
 * `unfollowed` when the save combined lines (what the load brought beside them,
 * such as the cover, may name one that is gone), numbered a line this copy holds
 * without an id, left a new line unanswered, or wrote a line this copy did not ask
 * for (`hasUnnamedLine`).
 */
export function savedLinesOf<TData>(
  ops: EditorModelOps<TData>,
  replayed: TData,
  { assignedIds, linesCombined, hasUnnamedLine }: SavedLinesAnswer,
): SavedLines<TData> {
  const assigned = new Map(assignedIds.map(({ placeholder, cardId }) => [placeholder, cardId]))
  const ids = new Map<number, number>()
  const folded: number[] = []
  let baseline = replayed
  const combined = new Set<number>()
  let unfollowed = hasUnnamedLine || linesCombined.length > 0 || idlessLineCount(ops, replayed) > 0
  const fold = (cardName: string, foldedId: number, survivorId: number): boolean => {
    const next = ops.foldLine?.(baseline, { cardName, foldedId, survivorId }) ?? null
    if (next === null) return false
    baseline = next
    for (const [from, to] of ids) {
      if (to === foldedId) ids.set(from, survivorId)
      if (to === foldedId || to === survivorId) combined.add(from)
    }
    ids.set(foldedId, survivorId)
    combined.add(foldedId).add(survivorId)
    folded.push(foldedId)
    return true
  }
  // In file order, so of two new lines combined the one that stayed comes first.
  for (const [placeholder, cardName] of ops.cardNamesById(replayed)) {
    if (!isPlaceholderId(placeholder)) continue
    const cardId = assigned.get(placeholder)
    if (cardId === undefined) {
      unfollowed = true
    } else if (ops.cardNamesById(baseline).has(cardId)) {
      if (!fold(cardName, placeholder, cardId)) unfollowed = true
    } else {
      baseline = ops.renumberLine(baseline, placeholder, cardId, cardName)
      ids.set(placeholder, cardId)
    }
  }
  // The file's own lines; a line this save started was folded above.
  for (const { cardName, foldedId, survivorId } of linesCombined) {
    fold(cardName, foldedId, survivorId)
  }
  return { baseline, ids, folded, combined, unfollowed }
}

/**
 * The pending changes a landed save leaves pending: neither sent nor refused
 * at begin (those the settle drops). What the art flush and the settle both
 * plan from.
 */
export function unsentChanges(
  state: EditorState<unknown, unknown>,
  ticket: SaveTicket<unknown>,
): readonly ChangeEvent[] {
  const gone = new Set([
    ...ticket.sent.map((change) => change.id),
    ...ticket.refused.map((item) => item.change.id),
  ])
  return state.log.changes.filter((change) => !gone.has(change.id))
}

/**
 * The art writes a landed save allows, aimed by the same {@link savedLinesOf} the
 * settle adopts: whatever is staged for a line the file now holds. The art of a
 * line still unsaved stays staged. Art staged on a line the save folded away is
 * written to the line that took its copies.
 */
export function planSaveArtFlush<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  answer: SavedLinesAnswer,
): PendingArt[] {
  const { baseline, ids } = savedLinesOf(ops, ticket.replayed, answer)
  const { staged } = state.art
  // One image per line, chosen as `renumberStagedArt` chooses it.
  const claimed = new Set([...staged.keys()].filter((id) => !ids.has(id)))
  const own = new Map(
    [...staged].filter(([id]) => {
      const to = ids.get(id)
      if (to === undefined) return true
      if (claimed.has(to)) return false
      claimed.add(to)
      return true
    }),
  )
  // A line the answer left out has no `&N` to write to yet.
  const inFile = [...ops.cardNamesById(baseline).keys()].filter((id) => !isPlaceholderId(id))
  return resolvePendingArt(own, ids, new Set(inFile))
}

/**
 * The pending list a landed save leaves, with its category events settled.
 * The invariant: a landed save does not change the categories of any card
 * that has a line on screen, and what stays pending is the least that keeps it
 * so over the new baseline. By folded card name, for the `set-categories`
 * events of `log` (the pending list replayed over the saved file):
 *
 * - a name with a line in the saved file (`inFile`, its folded line names):
 *   its events stay as they are. They were all recorded after the sent ones;
 *   a name off the screen only through a removal the save did not send keeps
 *   its events, dormant.
 * - a name with no line in the file nor on screen (`data`): its events go.
 *   The save pruned the name and nothing shows it.
 * - a name with no line in the file but a line on screen (removed, the
 *   removal sent, re-added while the save was out): to the server it is a new
 *   card holding nothing. Its events go, and when it holds categories in
 *   `before` (the replayed record of the state the save is settled on) one
 *   new `set-categories` carrying them, spelled as `before` spells the name,
 *   is appended at the end. This holds for a name with no pending event too.
 *
 * Pure apart from the new event's id and timestamp.
 */
export function settledCategoryLog<TData, TCardEntry>(
  ops: EditorModelOps<TData>,
  before: CardCategoriesRecord,
  inFile: ReadonlySet<string>,
  data: TData,
  log: ChangeLog<TCardEntry>,
): ChangeLog<TCardEntry> {
  const onScreen = foldedLineNames(ops, data)
  const dropped = new Set(
    log.changes
      .filter(
        (change) =>
          change.action === 'set-categories' && !inFile.has(foldCategoryCardName(change.cardName)),
      )
      .map((change) => change.id),
  )
  const appended: ChangeEvent[] = []
  for (const key of onScreen) {
    if (inFile.has(key)) continue
    const entry = before.cards.get(key)
    if (entry === undefined || entry.categories.length === 0) continue
    appended.push(createSetCategoriesChange(entry.name, entry.categories))
  }
  const kept = dropChanges(log, dropped)
  return appended.length === 0
    ? kept
    : { changes: [...kept.changes, ...appended], undoStack: kept.undoStack }
}

/**
 * `settled` after a save of `replayed` that calls its renamed lines `ids`: a line
 * the save took out takes its entry along, since a new line may be given its
 * number, and a folded line's entry follows its copies.
 */
function settledAfter<TData>(
  ops: EditorModelOps<TData>,
  settled: ReadonlyMap<number, number>,
  replayed: TData,
  ids: ReadonlyMap<number, number>,
): ReadonlyMap<number, number> {
  const held = ops.cardNamesById(replayed)
  const next = new Map<number, number>()
  for (const [placeholder, cardId] of settled) {
    if (held.has(cardId)) next.set(placeholder, ids.get(cardId) ?? cardId)
  }
  for (const [id, cardId] of ids) if (isPlaceholderId(id)) next.set(id, cardId)
  return next
}

/** The `&N` a save gave the line of one placeholder (the save route's `assignedIds`). */
export type AssignedId = { readonly placeholder: number; readonly cardId: number }

/** Whether `change` edits a line of `combined` otherwise than by a copy. */
function editsACombinedLine(change: ChangeEvent, combined: ReadonlySet<number>): boolean {
  if (!('cardId' in change) || change.cardId === undefined || !combined.has(change.cardId)) {
    return false
  }
  return change.action !== 'remove' && change.action !== 'move-from' && !landsALine(change)
}

/** A landed save's answer, as far as the model reads it. */
export type LandedSave = {
  kind: 'saved'
  contentHash: string
  /** The `&N` each placeholder of the save came to name. */
  assignedIds: readonly AssignedId[]
  /** The identical deck lines the save combined. */
  linesCombined: readonly LineCombine[]
  /**
   * The save wrote a new line no placeholder asked for: a copy moved onto a line
   * that had come to wear other art by then got a line of its own.
   */
  hasUnnamedLine: boolean
  prunedCategories: readonly string[]
}

/** What {@link savedLinesOf} reads of an answer. */
export type SavedLinesAnswer = Pick<LandedSave, 'assignedIds' | 'linesCombined' | 'hasUnnamedLine'>

/** The commit's answer. */
export type SaveResult = LandedSave | { kind: 'failed' }

export type SettleSaveOutcome =
  /** The list was reloaded or replaced while the request was out: nothing was adopted. */
  | { kind: 'stale' }
  /** Hash, baseline and pending list are as before, minus the changes refused at begin. */
  | { kind: 'failed'; droppedRefused: number }
  | ({
      kind: 'saved'
      /**
       * The live changes left pending (edits made while the request was out,
       * replayed over the new baseline); a kept dormant event is not counted.
       */
      stillPending: number
      droppedRefused: number
      /** Edits made while the save was out to a line it combined with another: dropped. */
      droppedCombined: number
      /**
       * Nothing is pending and a save of this load (this one, or an earlier one
       * that settled with edits pending) changed lines this copy cannot follow:
       * the list must be re-read.
       */
      needsReload: boolean
    } & ReplayDrop)

/**
 * Adopt a save's answer. A landed save makes `ticket.replayed` the baseline and
 * replays whatever is still pending over it — the edits made while the request
 * was out — so with nothing left the data is the new baseline. An in-flight
 * edit that took a sent change back is one of them, and the next save sends
 * it. The category events left are then settled so that no card with a line
 * on screen changes what it holds ({@link settledCategoryLog}). `stillPending`
 * counts the live changes. A landed save is an undo boundary for what it was
 * begun with; it keeps the undo entries pushed since it began, so an undo takes
 * back an in-flight edit over the new baseline, only when this copy could follow
 * every line of it (`renumberings` counts one it could not) and none of those
 * entries carries an art restore that changes something, whose line's sidecar
 * entry the save may just have changed; otherwise it clears the stack, all of
 * it. A failed save leaves
 * the sent changes pending beside the in-flight ones, as they were recorded,
 * and drops no dormant event. Every answer for this load clears `saving` and empties
 * `sentChangeIds`.
 *
 * A failed save collapses nothing: an in-flight edit of a field the save was
 * sending leaves two pending events for it, both sent by the next save as
 * recorded (two gestures, two history lines); the next edit of the field folds
 * into the later one only (`latestEditFor`).
 *
 * The lines the save wrote for the first time get their `&N`
 * ({@link savedLinesOf}) in one step: in the new baseline, the still-pending
 * events, the undo entries and the staged art, and in `settledIds` for whatever
 * was opened on a placeholder. A save this copy cannot follow in full owes a
 * re-read (`reloadOwed`).
 */
export function settleSave<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  result: SaveResult,
  artFlush: ArtFlush,
): Step<TData, TCardEntry, SettleSaveOutcome> {
  if (state.load !== ticket.load) return { state, outcome: { kind: 'stale' } }
  const refusedIds = new Set(ticket.refused.map((item) => item.change.id))
  const droppedRefused = state.log.changes.filter((change) => refusedIds.has(change.id)).length
  const settled: EditorState<TData, TCardEntry> = {
    ...state,
    saving: false,
    sentChangeIds: NO_FROZEN_CHANGES,
  }

  if (result.kind === 'failed') {
    if (refusedIds.size === 0) {
      return { state: settled, outcome: { kind: 'failed', droppedRefused: 0 } }
    }
    const step = replayStep(settled, ops, dropChanges(state.log, refusedIds), false)
    return {
      state: step.state,
      outcome: { kind: 'failed', droppedRefused: droppedRefused + step.refused.length },
    }
  }

  const saved = savedLinesOf(ops, ticket.replayed, result)
  const { baseline, ids } = saved
  // An edit made meanwhile to one of the lines now combined was not meant for the
  // other's copies: dropped and reported, rather than made to all of them. A copy
  // added or taken is the same on either.
  const unsent = unsentChanges(state, ticket)
  const mixed = unsent.filter((change) => editsACombinedLine(change, saved.combined))
  const remaining = unsent
    .filter((change) => !mixed.includes(change))
    .map((change) => renumberedChange(change, ids))
  // The sidecar followed the file's own lines: a line the save took out, or
  // folded into another, has no art any more.
  const folded = new Set(saved.folded)
  const filed = [...ops.cardNamesById(ticket.replayed).keys()].filter((id) => !folded.has(id))
  const art = renumberStagedArt(settleArtAfterSave(state.art, new Set(filed), artFlush), ids)
  const since = undoEntriesSince(state.log, ticket)
  const keepsStack = !saved.unfollowed && !since.some(restoresArt)
  const undoStack = since.map((entry) => renumberedEntry(entry, ids))
  const kept: ChangeLog<TCardEntry> = keepsStack
    ? dropChanges({ changes: remaining, undoStack }, refusedIds)
    : loadChanges(remaining)
  const replayed = replayOver(baseline, state.listLabels, ops, kept)
  const inFile = foldedLineNames(ops, baseline)
  const log = settledCategoryLog(
    ops,
    replayedCategoriesOf(state),
    inFile,
    replayed.data,
    replayed.log,
  )
  const dormant = dormantChangeIds(ops, replayed.data, log.changes)
  // The live changes: a kept dormant event is not pending until its card has a line.
  const stillPending = log.changes.filter((change) => !dormant.has(change.id)).length
  const owed = state.reloadOwed || saved.unfollowed
  const needsReload = owed && stillPending === 0
  return {
    state: {
      ...settled,
      baseline,
      data: replayed.data,
      log,
      settledIds: settledAfter(ops, state.settledIds, ticket.replayed, ids),
      baselineSectionOrder: replaySectionOrder(state.baselineSectionOrder, ticket.sent),
      // The answer's prunes also name what the other lists a cross-list move
      // rewrote pruned: only a name this saved file holds no line of leaves
      // this baseline.
      baselineCategories: recordWithoutCardNames(
        applyCategoryChangesToRecord(state.baselineCategories, ticket.sent),
        result.prunedCategories.filter((name) => !inFile.has(foldCategoryCardName(name))),
      ),
      contentHash: result.contentHash,
      hasSavedThisSession: true,
      reloadOwed: owed && !needsReload,
      renumberings: state.renumberings + (saved.unfollowed ? 1 : 0),
      art: stagedArtOnLines(art, ops.cardNamesById(replayed.data)).art,
    },
    outcome: {
      kind: 'saved',
      stillPending,
      droppedRefused,
      droppedCombined: mixed.length,
      needsReload,
      refused: replayed.refused,
    },
  }
}

/**
 * Give up on a save whose answer could not be carried through (planning its
 * art flush or settling it threw): `saving` cleared and `sentChangeIds`
 * emptied, everything else as it stands, so the sent changes
 * stay pending as recorded and edits, undo and discard work again. The state
 * itself, by identity, when it belongs to another load than the ticket's.
 */
export function abandonSave<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ticket: SaveTicket<TData>,
): EditorState<TData, TCardEntry> {
  if (state.load !== ticket.load) return state
  return {
    ...state,
    saving: false,
    sentChangeIds: NO_FROZEN_CHANGES,
  }
}
