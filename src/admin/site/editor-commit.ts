/**
 * The admin editors' {@link CommitSink}: a save through the admin client, and
 * what it came to as the editor's {@link CommitResult}. Plain module, no Solid.
 */

import { listSaveRequest } from '../../changes/wire-changes'
import type { ListType } from '../../list/list-type'
import type { CommitResult, CommitSink, LandedCommit } from '../../editor/commit'
import { statusMessage, type EditorStatusMessage } from '../../editor/editor-status'
import { isAbortError } from '../../util/errors'
import * as api from './api'
import { AdminApiError, isSaveConflict } from './api-client'

/**
 * The admin editors' `CommitSink`: posts the pending changes in wire form to
 * the list's save route. Never rejects: a save that does not land is
 * `{ kind: 'failed' }`, with the message to show.
 *
 * Only the changes travel, without the session envelope, because the route
 * replays them over the file itself. The list never does, so a save's size
 * follows the edit rather than the list.
 */
export function createAdminCommit(listType: ListType): CommitSink {
  return async (ctx): Promise<CommitResult> => {
    try {
      const request = listSaveRequest(ctx.changes, ctx.contentHash, {
        continueSession: ctx.continueSession,
        ...(ctx.pendingArt.length > 0 ? { pendingArt: [...ctx.pendingArt] } : {}),
      })
      return landedCommit(await api.saveListChanges(listType, ctx.slug, request))
    } catch (error) {
      return { kind: 'failed', message: failureStatus(error) }
    }
  }
}

/** Whether the save wrote a new line none of the placeholders it assigned stands for. */
function writesAnUnnamedLine({ effects = [], assignedIds = [] }: api.ListSaveAnswer): boolean {
  const named = new Set(assignedIds.map(({ cardId }) => cardId))
  return effects.some((effect) => effect.action === 'added' && !named.has(effect.cardId))
}

/** A landed save's answer as the model adopts it. */
function landedCommit(answer: api.ListSaveAnswer): LandedCommit {
  return {
    kind: 'saved',
    contentHash: answer.contentHash,
    assignedIds: answer.assignedIds ?? [],
    hasUnnamedLine: writesAnUnnamedLine(answer),
    linesCombined: answer.linesCombined ?? [],
    prunedCategories: answer.prunedCategories ?? [],
    // The notices are held as data and rendered with the status, so a
    // language switch relabels them with the sentence around them. The
    // server's own sidecar warnings arrive as English sentences and stay so.
    notices: {
      linesCombined: answer.linesCombined,
      prunedCategories: answer.prunedCategories,
      categoryWarnings: answer.categoryWarnings,
    },
  }
}

/**
 * What a save that did not land shows. The server's own sentence is held as
 * the whole message it sent (a refusal's params may nest: each change it names
 * is a message of its own), so it relabels on a language switch and falls back
 * to the English for a key this bundle does not know.
 */
function failureStatus(error: unknown): EditorStatusMessage {
  if (!(error instanceof AdminApiError)) {
    // Not a refusal: a bug on this side of the wire. An abort is not a failure.
    if (!isAbortError(error)) console.error(error)
    return statusMessage('ui.editor.saveRequestFailed')
  }
  const server: EditorStatusMessage | null = error.worded
    ? { kind: 'message', message: error.syncMessage }
    : null
  if (isSaveConflict(error)) {
    return server ?? statusMessage('ui.editor.saveConflict')
  }
  if (error.status === 0) return statusMessage('ui.editor.saveRequestFailed')
  return server ?? statusMessage('ui.editor.saveFailed')
}
