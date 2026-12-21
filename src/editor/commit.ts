import type { ChangeEvent } from '../changes/change-event'
import type { SaveResult } from './editor-save'
import { statusMessage, type EditorStatusMessage } from './editor-status'
import { saveNoticeSentences, type SaveSuccessNotices } from './save-notices'

/** Everything a {@link CommitSink} needs to persist a set of edits. */
export type CommitContext = {
  slug: string
  changes: readonly ChangeEvent[]
  contentHash: string
  /**
   * True when this session has already saved at least once, so the changelog
   * should fold these changes into the existing session entry rather than open
   * a new one.
   */
  continueSession: boolean
  /** The lines whose staged art is written once this save lands (`ListSaveRequest.pendingArt`). */
  pendingArt: readonly number[]
}

/**
 * What a commit came to. A landed save carries the file's new `contentHash`
 * (the editor's next conflict baseline), the `effects` it reported on
 * individual card lines (how a client learns the `&N` its optimistic ids
 * became), the card names whose categories it pruned, and the notices the
 * success status adds. Anything else is `failed`, with the message to show.
 */
export type CommitResult = LandedCommit | FailedCommit

/** The model's half of a landed save. */
type SavedResult = Extract<SaveResult, { kind: 'saved' }>

/** A save that landed: what the model adopts, and the notices the success status adds. */
export type LandedCommit = SavedResult & { notices: SaveSuccessNotices }

/** A save that did not land, and why. */
export type FailedCommit = { kind: 'failed'; message: EditorStatusMessage }

/**
 * How an editor commits its edits: the admin editor POSTs them to the list's
 * save route (`createAdminCommit` in `src/admin/site/editor-commit.ts`). Never
 * rejects: a request that fails is `{ kind: 'failed' }`.
 */
export type CommitSink = (ctx: CommitContext) => Promise<CommitResult>

/** The status a landed save shows: its notices when it has any, the plain success otherwise. */
export function savedStatus(result: LandedCommit): EditorStatusMessage {
  return saveNoticeSentences(result.notices).length > 0
    ? { kind: 'saved', notices: result.notices }
    : statusMessage('ui.editor.saveSuccess')
}
