/**
 * The save half of the editor model: what a save posts (`beginSave`) and how
 * its answer is adopted (`settleSave`). Pure functions over `EditorState`.
 *
 * The save route replays the posted events over the file rather than writing
 * what is on screen, so begin replays them over the baseline first and leaves
 * out any the engine refuses. While the request is out the sent changes are
 * frozen: an edit that takes one back is recorded as a change of its own. Edits
 * made meanwhile stay pending and are replayed over what was saved; a landed
 * save is an undo boundary for what it was begun with, and for everything when
 * it moved an id or an entry pushed since it began carries an art restore that
 * changes something (one names a number whose line and sidecar entry the save
 * may just have changed).
 * A dormant `set-categories` (its card has no line) is not sent; a landed save
 * leaves every on-screen card's categories as they were
 * ({@link settledCategoryLog}).
 */

import type { LineCombine } from '../changes/deck-combine'
import type { ChangeEvent } from '../changes/change-event'
import { createSetCategoriesChange, replaySectionOrder } from '../changes/change-event'
import { foldCategoryCardName } from '../card/card-categories'
import { applyChangesCollectingMisses, type UnmatchedChange } from '../changes/apply-batch'
import type { SaveEffect } from '../changes/save-effects'
import { allocateId, claimId, clonePool, type ReadonlyCardIdPool } from '../card/card-id'
import {
  applyCategoryChangesToRecord,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import { recordWithoutCardNames } from './category-edits'
import {
  NO_FROZEN_CHANGES,
  dropChanges,
  loadChanges,
  undoEntryKey,
  type ChangeLog,
  type UndoEntry,
} from './change-log'
import {
  foldStagedArt,
  planArtFlush,
  renumberStagedArt,
  settleArtAfterSave,
  stagedArtOnLines,
  type ArtFlush,
  type ArtFlushPlan,
} from './editor-art'
import {
  NO_IN_FLIGHT_IDS,
  carriedLineIds,
  dormantChangeIds,
  foldedLineNames,
  idlessLineCount,
  poolAfterLines,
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
 * with the ids the sent `add`/`move-to` events carry held in `inFlightIds` and
 * the sent changes frozen (`sentChangeIds`) until the settle, and otherwise as
 * it was (data, log, pool and art by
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
      inFlightIds: new Set(carriedLineIds(sent)),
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
 * `change` with every id `remap` renumbers (its `cardId`, and a `move-to`'s
 * `replacesCardId`) replaced by the new one. The change itself when it names
 * none.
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

/** One renumbered line a settle follows: the line carrying `from` that names `cardName` becomes `to`. */
export type LineRenumbering = {
  readonly from: number
  readonly to: number
  readonly cardName: string
}

/** How a landed save's renumberings are followed — by its art flush and its settle alike. */
export type RenumberingPlan = {
  /**
   * Old id → new id, applied once per id (never chained) to the pending
   * events (`cardId`, `replacesCardId`) and the staged art: every followed
   * p → c, and c → f for a still-pending line the save's numbering took.
   */
  readonly ids: ReadonlyMap<number, number>
  /** The baseline lines to renumber: the followed pairs. */
  readonly lines: readonly LineRenumbering[]
  /** The pool with every effect id, every `previousCardId` and every fresh id claimed. */
  readonly pool: ReadonlyCardIdPool
  /**
   * The effects as this editor follows them: a renumbering it does not follow
   * loses its `previousCardId` (its line stays under p as far as this editor
   * knows, until the owed reload).
   */
  readonly effects: readonly SaveEffect[]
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

/** `effect` without the renumbering this editor does not follow. */
function unfollowed(effect: SaveEffect): SaveEffect {
  const { previousCardId: _previous, ...rest } = effect
  return rest
}

/**
 * How a landed save's renumberings are followed. The server renumbers the
 * later claimant of a duplicated `&p` to the smallest gap `c` in the written
 * file and says so with an `updated` effect carrying `previousCardId` p and
 * the line's name; it cannot know the ids this editor handed out while the
 * request was out. In order:
 *
 * 1. Claim every id an effect reports on a line, and every `previousCardId`
 *    (the file may still hold a line under p).
 * 2. A still-pending `add`/`move-to` (`unsent`) carrying an id an effect
 *    reports and no line of `replayed` (the sent baseline) carries — a
 *    renumber target, or a number the server gave a line this editor never
 *    numbered — moves to a fresh id f, drawn now: the file holds that number.
 *    f is never a number a line of `replayed` holds either, even one the pool
 *    has free: a removal made while the request was out frees its line's
 *    number for adds recorded after it, and the moved add may stand before it.
 * 3. Follow a renumbering only when exactly one line of `replayed` carries p,
 *    it names the effect's card, and no line of `replayed` carries c.
 * 4. One map: c → f from step 2, p → c from step 3.
 *
 * Pure: `pool` is cloned, never written.
 */
export function renumberingPlan<TData>(
  ops: EditorModelOps<TData>,
  replayed: TData,
  unsent: readonly ChangeEvent[],
  effects: readonly SaveEffect[],
  pool: ReadonlyCardIdPool,
): RenumberingPlan {
  const claimed = clonePool(pool)
  for (const effect of effects) {
    if (effect.action !== 'removed') claimId(claimed, effect.cardId)
    if (effect.previousCardId !== undefined) claimId(claimed, effect.previousCardId)
  }
  const onLines = ops.cardNamesById(replayed)
  // Fresh ids are drawn from a pool that also holds every line of the saved
  // file. `claimed` itself does not gain those: a number a pending removal
  // freed stays free in the pool the settle goes on from.
  const drawing = clonePool(claimed)
  for (const id of onLines.keys()) claimId(drawing, id)
  const pendingLines = new Set(carriedLineIds(unsent))
  const ids = new Map<number, number>()
  for (const effect of effects) {
    const id = effect.cardId
    if (effect.action === 'removed' || onLines.has(id) || !pendingLines.has(id) || ids.has(id)) {
      continue
    }
    const fresh = allocateId(drawing)
    claimId(claimed, fresh)
    ids.set(id, fresh)
  }
  const lines: LineRenumbering[] = []
  for (const effect of effects) {
    const from = effect.previousCardId
    if (from === undefined) continue
    const names = ops.namesWithId(replayed, from)
    if (names.length !== 1 || names[0] !== effect.name || onLines.has(effect.cardId)) continue
    lines.push({ from, to: effect.cardId, cardName: effect.name })
  }
  for (const line of lines) ids.set(line.from, line.to)
  const followed = new Set(lines.map((line) => line.from))
  return {
    ids,
    lines,
    pool: claimed,
    effects: effects.map((effect) =>
      effect.previousCardId === undefined || followed.has(effect.previousCardId)
        ? effect
        : unfollowed(effect),
    ),
  }
}

/**
 * The combines the unsent changes leave standing. A folded line emptied while
 * the save was out gave its number up, and a card added since may hold it: that
 * line is not the folded one, so nothing recorded for it moves.
 */
function standingCombines(
  combines: readonly LineCombine[],
  unsent: readonly ChangeEvent[],
): LineCombine[] {
  return combines.filter(({ foldedId }) => {
    const emptied = reuseIndex(unsent, foldedId)
    if (emptied === 0) return true
    return !unsent
      .slice(emptied)
      .some(
        (change) =>
          (change.action === 'add' || change.action === 'move-to') && change.cardId === foldedId,
      )
  })
}

/** Where in `unsent` the number of a folded line went to another one: the first add after its last removal. */
function reuseIndex(unsent: readonly ChangeEvent[], foldedId: number): number {
  const emptied = unsent.findLastIndex(
    (change) =>
      (change.action === 'remove' || change.action === 'move-from') && change.cardId === foldedId,
  )
  return emptied + 1
}

/**
 * `effects` with each combined line as a renumbering onto its survivor, which is
 * what it is to art filed under its `&N`.
 */
function withFolds(
  effects: readonly SaveEffect[],
  combines: readonly LineCombine[],
): readonly SaveEffect[] {
  if (combines.length === 0) return effects
  const folds = combines.map(({ cardName, survivorId, foldedId, quantity }): SaveEffect => ({
    action: 'updated',
    cardId: survivorId,
    previousCardId: foldedId,
    name: cardName,
    quantity,
  }))
  return [...effects, ...folds]
}

/**
 * The art flush a landed save allows, planned from the same renumbering plan
 * the settle uses, so the two agree by construction: writes follow only the
 * followed renumberings, the staged art of a line still pending (unsent) is
 * never written, even when its id is one an effect reports, and art staged
 * under an unfollowed p is not written by this flush and stays staged (the
 * owed reload settles it). Art staged on a line the save folded away is written
 * to the line that took its copies.
 */
export function planSaveArtFlush<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  { effects, linesCombined }: Pick<LandedSave, 'effects' | 'linesCombined'>,
): ArtFlushPlan {
  const unsent = unsentChanges(state, ticket)
  const plan = renumberingPlan(ops, ticket.replayed, unsent, effects, state.pool)
  const standing = standingCombines(linesCombined, unsent)
  const followed = new Set(plan.lines.map((line) => line.from))
  const held = new Set(carriedLineIds(unsent))
  for (const effect of effects) {
    const from = effect.previousCardId
    if (from !== undefined && !followed.has(from)) held.add(from)
  }
  return planArtFlush(foldStagedArt(state.art, standing), withFolds(plan.effects, standing), held)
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

/** A landed save's answer, as far as the model reads it. */
export type LandedSave = {
  kind: 'saved'
  contentHash: string
  effects: readonly SaveEffect[]
  /** The identical deck lines the save combined. */
  linesCombined: readonly LineCombine[]
  prunedCategories: readonly string[]
}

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
      /**
       * Nothing is pending and a save of this load (this one, or an earlier one
       * that settled with edits pending) renumbered a line: the list must be
       * re-read.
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
 * back an in-flight edit over the new baseline, only when it moved no id
 * (`renumberings` counts one that did) and none of those entries carries an art
 * restore that changes something, which names a number whose line and sidecar
 * entry the save may just have changed; otherwise it clears the stack, all of
 * it. A failed save leaves
 * the sent changes pending beside the in-flight ones, as they were recorded,
 * and drops no dormant event. Every answer for this load clears `saving` and empties
 * `inFlightIds` and `sentChangeIds`.
 *
 * A failed save collapses nothing: an in-flight edit of a field the save was
 * sending leaves two pending events for it, both sent by the next save as
 * recorded (two gestures, two history lines); the next edit of the field folds
 * into the later one only (`latestEditFor`).
 *
 * A landed save that renumbered a line is followed where it can be
 * ({@link renumberingPlan}): the line in the new baseline, the still-pending
 * events naming its id and the art staged under it move to the new number.
 * The list still owes a re-read (`reloadOwed`) either way: the file may hold a
 * line this state does not know. So does a landed save of a list holding a
 * line without an id: the save gave it one, which this editor learns only by
 * re-reading; it counts as a renumbering (`renumberings`) too.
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
    inFlightIds: NO_IN_FLIGHT_IDS,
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

  const unsent = unsentChanges(state, ticket)
  // Every id the file now holds is spoken for, including ones the server gave
  // lines this editor never numbered (a hand-added line without an `&N`).
  const plan = renumberingPlan(ops, ticket.replayed, unsent, result.effects, state.pool)
  const ids = new Map(plan.ids)
  let baseline = ticket.replayed
  for (const line of plan.lines) {
    baseline = ops.renumberLine(baseline, line.from, line.to, line.cardName)
  }
  // A line the save folded away is its survivor's now, so an edit made to it
  // while the request was out is an edit of the survivor, on screen as in the
  // next save. Folded after the renumbering: a combine names the file's ids.
  for (const combine of result.linesCombined) {
    const folded = ops.foldLine?.(baseline, combine) ?? null
    if (folded === null) continue
    baseline = folded
    const { foldedId, survivorId } = combine
    for (const [from, to] of ids) if (to === foldedId) ids.set(from, survivorId)
    if (!ids.has(foldedId)) ids.set(foldedId, survivorId)
  }
  const standing = standingCombines(result.linesCombined, unsent)
  // Of a combine that no longer stands, only the changes up to the one that
  // reused the number were made to the folded line.
  const reused = new Map(
    result.linesCombined
      .filter((combine) => !standing.includes(combine))
      .map(({ foldedId }) => [foldedId, reuseIndex(unsent, foldedId)]),
  )
  const remaining = unsent.map((change, index) => {
    const own = [...reused].filter(([, from]) => index >= from).map(([id]) => id)
    if (own.length === 0) return renumberedChange(change, ids)
    return renumberedChange(change, new Map([...ids].filter(([id]) => !own.includes(id))))
  })
  for (const id of reused.keys()) ids.delete(id)
  // A save numbers every line it writes, so a line the sent list held without
  // an id has one in the file now that this editor's copy lacks. A combine is
  // re-read too: what the load brought beside the lines (the cover, by `&N`)
  // may name a line that is gone.
  const renumbered =
    result.linesCombined.length > 0 ||
    result.effects.some((e) => e.previousCardId !== undefined) ||
    idlessLineCount(ops, ticket.replayed) > 0
  // Every renumbering this editor follows counts, a still-pending line moved
  // off a number the server gave another line (c → f, no `previousCardId`)
  // included: an id held from before it may name another line now.
  const followsRenumbering = ids.size > 0 || renumbered
  const art = renumberStagedArt(
    settleArtAfterSave(
      foldStagedArt(state.art, standing),
      withFolds(plan.effects, standing),
      artFlush,
    ),
    ids,
  )
  // A landed save is an undo boundary for what it was begun with, and for
  // everything when it moved an id (an entry may hold a number the save gave
  // another line) or an entry pushed since carries an art restore that changes
  // something (it names a number whose line and sidecar entry the save may
  // just have changed).
  const since = undoEntriesSince(state.log, ticket)
  const keepsStack = !followsRenumbering && !since.some(restoresArt)
  const kept: ChangeLog<TCardEntry> = keepsStack
    ? dropChanges({ changes: remaining, undoStack: since }, refusedIds)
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
  // Lines the replay over the saved baseline no longer holds give their ids back.
  const pool = clonePool(
    poolAfterLines(ops, state.data, replayed.data, plan.pool, log.changes, NO_IN_FLIGHT_IDS).pool,
  )
  for (const id of ops.cardNamesById(replayed.data).keys()) claimId(pool, id)
  // Every number the file holds stays claimed, even when no line here carries
  // it (a hand-added line the server numbered, a pending line moved off its
  // number), and a renumbered line's old number may still name a line on disk.
  for (const effect of result.effects) {
    if (effect.action !== 'removed') claimId(pool, effect.cardId)
    if (effect.previousCardId !== undefined) claimId(pool, effect.previousCardId)
  }
  // The live changes: a kept dormant event is not pending until its card has a line.
  const stillPending = log.changes.filter((change) => !dormant.has(change.id)).length
  // The server renumbers a line only when two claimed one `&N`; the editor's
  // copy still holds the old number, and only a re-read with nothing pending
  // fixes it — so a renumbering with edits pending is owed to a later settle.
  // A line the save numbered (`renumbered`), too, only a re-read fixes.
  const owed = state.reloadOwed || renumbered
  const needsReload = owed && stillPending === 0
  return {
    state: {
      ...settled,
      baseline,
      data: replayed.data,
      log,
      pool,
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
      renumberings: state.renumberings + (followsRenumbering ? 1 : 0),
      art: stagedArtOnLines(art, ops.cardNamesById(replayed.data)).art,
    },
    outcome: {
      kind: 'saved',
      stillPending,
      droppedRefused,
      needsReload,
      refused: replayed.refused,
    },
  }
}

/**
 * Give up on a save whose answer could not be carried through (planning its
 * art flush or settling it threw): `saving` cleared and `inFlightIds` and
 * `sentChangeIds` emptied, everything else as it stands, so the sent changes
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
    inFlightIds: NO_IN_FLIGHT_IDS,
    sentChangeIds: NO_FROZEN_CHANGES,
  }
}
