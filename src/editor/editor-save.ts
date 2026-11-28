/**
 * The save half of the editor model: what a save posts (`beginSave`) and how
 * its answer is adopted (`settleSave`). Pure functions over `EditorState`.
 *
 * The save route replays the posted events over the file rather than writing
 * what is on screen, so begin replays them over the baseline first and leaves
 * out any the engine refuses. Edits made while the request is out stay pending
 * and are replayed over what was saved; a save is an undo boundary.
 */

import type { ChangeEvent } from '../changes/change-event'
import { replaySectionOrder } from '../changes/change-event'
import { applyChangesCollectingMisses, type UnmatchedChange } from '../changes/apply-batch'
import type { SaveEffect } from '../changes/save-effects'
import { claimId, clonePool } from '../card/card-id'
import { applyCategoryChangesToRecord } from '../list/card-categories-record'
import { recordWithoutCardNames } from './category-edits'
import { dropChanges, loadChanges } from './change-log'
import { settleArtAfterSave, stagedArtOnLines, type ArtFlush } from './editor-art'
import {
  NO_IN_FLIGHT_IDS,
  carriedLineIds,
  poolAfterLines,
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
  /** The events posted: the pending list at begin minus what the replay refused. Never empty. */
  readonly sent: readonly ChangeEvent[]
  /** The baseline with `sent` applied: the next baseline when the save lands. */
  readonly replayed: TData
  /** Pending changes the engine refused at begin. Dropped at settle. */
  readonly refused: readonly UnmatchedChange<ChangeEvent>[]
}

export type BeginSaveOutcome<TData> =
  | { kind: 'ready'; ticket: SaveTicket<TData> }
  /** Nothing is pending, or everything pending was refused (and has been dropped from the returned state). */
  | ({ kind: 'nothing-to-save' } & ReplayDrop)
  /** A save of this load is already out: the state is returned as it was. */
  | { kind: 'saving' }

/**
 * Start a save. With something to post, the state comes back marked `saving`,
 * with the ids the sent `add`/`move-to` events carry held in `inFlightIds`
 * until the settle, and otherwise as it was (data, log, pool and art by identity: the caller
 * publishes nothing else before its request) beside a ticket; the changes the
 * replay refused are dropped at settle, whatever the answer. With nothing to
 * post, the refused changes are dropped from the returned state now. While a
 * save is out, another does not begin.
 */
export function beginSave<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): Step<TData, TCardEntry, BeginSaveOutcome<TData>> {
  if (state.saving) return { state, outcome: { kind: 'saving' } }
  if (!ops.hasData(state.data) || state.log.changes.length === 0) {
    return { state, outcome: { kind: 'nothing-to-save', refused: [] } }
  }
  const checked = applyChangesCollectingMisses(state.baseline, state.log.changes, ops.applyChange, {
    listLabels: state.listLabels,
  })
  const refusedIds = new Set(checked.unmatched.map((item) => item.change.id))
  const sent = state.log.changes.filter((change) => !refusedIds.has(change.id))
  if (sent.length === 0) {
    const step = replayStep(state, ops, state.log, false)
    return { state: step.state, outcome: { kind: 'nothing-to-save', refused: step.refused } }
  }
  return {
    state: { ...state, saving: true, inFlightIds: new Set(carriedLineIds(sent)) },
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
      },
    },
  }
}

/** The commit's answer, as far as the model reads it. */
export type SaveResult =
  | {
      kind: 'saved'
      contentHash: string
      effects: readonly SaveEffect[]
      prunedCategories: readonly string[]
    }
  | { kind: 'failed' }

export type SettleSaveOutcome =
  /** The list was reloaded or replaced while the request was out: nothing was adopted. */
  | { kind: 'stale' }
  /** Hash, baseline and pending list are as before, minus the changes refused at begin. */
  | { kind: 'failed'; droppedRefused: number }
  | ({
      kind: 'saved'
      /** Edits made while the request was out; still pending, replayed over the new baseline. */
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
 * edit that cancelled a change already sent leaves nothing pending, so the
 * saved state shows. Every answer for this load clears `saving` and empties
 * `inFlightIds`.
 */
export function settleSave<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  result: SaveResult,
  artFlush: ArtFlush,
): Step<TData, TCardEntry, SettleSaveOutcome> {
  if (state.load !== ticket.load) return { state, outcome: { kind: 'stale' } }
  const sentIds = new Set(ticket.sent.map((change) => change.id))
  const refusedIds = new Set(ticket.refused.map((item) => item.change.id))
  const droppedRefused = state.log.changes.filter((change) => refusedIds.has(change.id)).length
  const settled: EditorState<TData, TCardEntry> = {
    ...state,
    saving: false,
    inFlightIds: NO_IN_FLIGHT_IDS,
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

  const remaining = state.log.changes.filter(
    (change) => !sentIds.has(change.id) && !refusedIds.has(change.id),
  )
  const baseline = ticket.replayed
  const replayed = replayOver(baseline, state.listLabels, ops, loadChanges(remaining))
  const claimed = clonePool(state.pool)
  // Every id the file now holds is spoken for, including ones the server gave
  // lines this editor never numbered (a hand-added line without an `&N`).
  for (const effect of result.effects) {
    if (effect.action !== 'removed') claimId(claimed, effect.cardId)
  }
  // Lines the replay over the saved baseline no longer holds give their ids back.
  const pool = clonePool(
    poolAfterLines(ops, state.data, replayed.data, claimed, replayed.log.changes, NO_IN_FLIGHT_IDS)
      .pool,
  )
  for (const id of ops.cardNamesById(replayed.data).keys()) claimId(pool, id)
  const stillPending = replayed.log.changes.length
  // The server renumbers a line only when two claimed one `&N`; the editor's
  // copy still holds the old number, and only a re-read with nothing pending
  // fixes it — so a renumbering with edits pending is owed to a later settle.
  const owed = state.reloadOwed || result.effects.some((e) => e.previousCardId !== undefined)
  const needsReload = owed && stillPending === 0
  const art = settleArtAfterSave(state.art, result.effects, artFlush)
  return {
    state: {
      ...settled,
      baseline,
      data: replayed.data,
      log: replayed.log,
      pool,
      baselineSectionOrder: replaySectionOrder(state.baselineSectionOrder, ticket.sent),
      // The server's word wins on pruning: names it dropped are gone from the file.
      baselineCategories: recordWithoutCardNames(
        applyCategoryChangesToRecord(state.baselineCategories, ticket.sent),
        result.prunedCategories,
      ),
      contentHash: result.contentHash,
      hasSavedThisSession: true,
      reloadOwed: owed && !needsReload,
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
