/**
 * The admin editors' custom art: opening the art dialog for a tile, and the
 * flush that writes the art a landed save released.
 *
 * The art itself is part of the editor model (`state.art`, see
 * `src/editor/editor-art.ts`): the sidecar's references, the session's staged
 * edits and the ids the file holds. Art is written by its own route into a
 * sidecar no card save touches. For a line already in the file the dialog
 * writes at once; for one this session added it cannot, because the route
 * refuses an `&N` no card line carries, so the edit is staged and the save's
 * flush writes it once the save reports which id the line got.
 */

import { apiMessage, type ApiActionMessage } from '../../api/result'
import type { CardContextInfo } from '../../list-view/card-context'
import type { ListType } from '../../list/list-type'
import type { CardArtRef } from '../../list/card-art'
import { lineIsInFile, type LoadMarker } from '../../editor/editor-model'
import { artDisplay } from '../../editor/editor-art'
import type { ArtFlushSink, UseEditorResult } from '../../editor/editor-config'
import type { PendingArt } from '../../editor/pending-art'
import { nestSync, syncMessage, type SyncText } from '../../sync/message'
import { CARD_ART_PROMPT } from './card-art-prompt'
import * as api from './api'
import { AdminApiError, errorText } from './api-client'
import { statusMessage } from '../../editor/editor-status'

/** The line the dialog was opened for, read from the session when it opened. */
type ArtTarget = {
  /** The load it belongs to: the answer is adopted into that load only. */
  load: LoadMarker
  /** The version of the file the line's id was read from. */
  contentHash: string
  /** The line is not in the saved file yet, so its art is staged for the next save. */
  staged: boolean
  current: CardArtRef | null
}

/** One staged write that did not reach the sidecar, and why — held unrendered. */
type ArtWriteFailure = { cardId: number; reason: SyncText }

/**
 * Write one answer the dialog would have staged through the art route, now
 * that its line is in the file, and adopt it into the load it was opened for;
 * a failure is reported in the editor's status.
 */
async function writeArtNow<TData, TCardEntry>(
  editor: UseEditorResult<TData, TCardEntry>,
  type: ListType,
  load: LoadMarker,
  write: PendingArt,
): Promise<void> {
  const flushed = await createArtFlush(type)(load.slug, [write])
  if (flushed.failure !== null) {
    // Shown only while the list that asked is still the one loaded, as the
    // write itself is adopted only into that load.
    const asking = editor.read((state) => state.load === load) === true
    if (asking) editor.raise(flushed.failure)
    return
  }
  void editor.transact((tx) => {
    if (tx.state.load === load) tx.artWritten(write.cardId, write.art)
  })
}

/** A held message as a nestable param: its reference when keyed, literal prose as it is. */
function heldMessageParam(message: ApiActionMessage): SyncText {
  return typeof message === 'string' ? message : nestSync(message)
}

/** What the dialog's answer came to, decided when it arrives. */
type ArtAnswer =
  /** Another list replaced the one the dialog opened on: the answer belongs to no list on screen. */
  | { kind: 'stale' }
  /**
   * A staged answer whose line is gone, or whose list was re-read.
   */
  | { kind: 'gone' }
  /**
   * Staged for the save that gives the line its `&N`, or the dialog's own write
   * recorded as the sidecar's wherever the id still names its card.
   */
  | { kind: 'adopted' }
  /** Opened as staged, but a save gave the line its `&N` meanwhile: write it now. */
  | { kind: 'write'; cardId: number }

/**
 * Open the art dialog for a tile: its first copy, since art is per card line
 * and a tile grouping identical copies renders the first one's. A tile with no
 * `&N`, or an editor with no list loaded and selected, is ignored.
 *
 * The answer is adopted only into the load the dialog was opened for: an
 * answer for a load that was replaced meanwhile (a reload after a renumbering
 * save, a discard in place) is dropped. Whether it is staged or written is
 * decided when it arrives: a save that landed while the dialog was open may
 * have given the line its `&N`, and then the answer is written through the
 * art route. A staged answer whose id no longer names its card is reported.
 *
 * A line already in the file was written by the dialog itself before the
 * answer arrives, so its answer is never an error: it is recorded into the
 * load it was opened for, or into a re-read of the same list while the id
 * still names the card, and otherwise left for the next load to show.
 */
export function openCardArt<TData, TCardEntry>(
  editor: UseEditorResult<TData, TCardEntry>,
  type: ListType,
  target: CardContextInfo,
): void {
  const cardId = target.cardIds[0]
  if (cardId === undefined) return
  const at = editor.read((state, modelOps): ArtTarget => ({
    load: state.load,
    contentHash: state.contentHash,
    // A line the saved file does not have yet cannot be written to: the art
    // route refuses an id the list does not hold, and a number the file still
    // holds for a removed line would file the art under that line, which the
    // save then deletes. The dialog says so and the edit joins the staged
    // ones instead.
    staged: !lineIsInFile(state, modelOps, cardId),
    current: artDisplay(state.art).get(cardId) ?? null,
  }))
  if (at === undefined) return
  editor.prompts.open(CARD_ART_PROMPT, {
    listType: type,
    slug: at.load.slug,
    contentHash: at.contentHash,
    cardId,
    cardName: target.cardName,
    current: at.current,
    staged: at.staged,
    onSaved: (ref, listNumbered) => {
      const run = editor.transact((tx): ArtAnswer => {
        const sameLoad = tx.state.load === at.load
        if (!sameLoad && tx.state.load.slug !== at.load.slug) return { kind: 'stale' }
        // The write numbered the lines of the very version this session stands
        // on, as the load already showed them: only the hash moves. Over any
        // other version the next save must still report the conflict.
        if (listNumbered?.previousContentHash === tx.state.contentHash) {
          tx.adoptMetadata({ contentHash: listNumbered.contentHash }, false)
        }
        // A save that landed meanwhile may have given the line its `&N`, or
        // taken the line away. A placeholder means nothing to another load.
        const lineId = sameLoad ? tx.currentId(cardId) : cardId
        const namesCard = tx.ops.cardNamesById(tx.data).get(lineId) === target.cardName
        if (!at.staged) {
          if (namesCard) tx.artWritten(lineId, ref)
          return { kind: 'adopted' }
        }
        // A reload of the same list gave the line a number this dialog never
        // learned: reported, not dropped silently.
        if (!sameLoad || !namesCard) return { kind: 'gone' }
        if (lineIsInFile(tx.state, tx.ops, lineId)) return { kind: 'write', cardId: lineId }
        tx.stageArt(lineId, ref)
        return { kind: 'adopted' }
      })
      // Not run: the list is being re-read, or another list is selected. A
      // staged answer for the same list is reported as for a re-read that
      // landed; any other is the stale answer it is.
      const answer: ArtAnswer =
        run.kind === 'ran'
          ? run.result
          : at.staged && editor.slug() === at.load.slug
            ? { kind: 'gone' }
            : { kind: 'stale' }
      if (answer.kind === 'gone') {
        editor.raise(statusMessage('admin.art.lineGone', { name: target.cardName }))
      } else if (answer.kind === 'write') {
        const { cardId: lineId } = answer
        void writeArtNow(editor, type, at.load, { cardId: lineId, stagedId: lineId, art: ref })
      }
    },
  })
}

/**
 * Why one art write failed: the request's own text when no answer arrived, the
 * route's refusal (or `saveCardArt`'s fallback) when one did.
 */
function artWriteReason(error: unknown): ApiActionMessage {
  return error instanceof AdminApiError && error.status !== 0
    ? error.syncMessage
    : apiMessage('admin.art.requestFailed', { reason: errorText(error) })
}

/**
 * The admin's art flush (`EditorConfig.flushArt`): every write is attempted
 * in turn, and the first failure is worded for the editor's banner. Writes
 * nothing of its own; never rejects.
 */
export function createArtFlush(type: ListType): ArtFlushSink {
  return async (slug, writes) => {
    const landed: PendingArt[] = []
    let failures = 0
    let first: ArtWriteFailure | null = null
    for (const write of writes) {
      try {
        await api.saveCardArt(type, slug, write.cardId, write.art)
        landed.push(write)
      } catch (error) {
        failures++
        // Held unrendered and nested in the banner's message, so the route's
        // refusal relabels with the sentence around it on a language switch.
        first ??= { cardId: write.cardId, reason: heldMessageParam(artWriteReason(error)) }
      }
    }
    if (first === null) return { landed, failure: null }
    return {
      landed,
      failure: {
        kind: 'message',
        message: syncMessage('admin.art.pendingFailed', {
          count: failures,
          // As a string: the `&N` is the line's own token, never a formatted number.
          cardId: String(first.cardId),
          reason: first.reason,
        }),
      },
    }
  }
}
