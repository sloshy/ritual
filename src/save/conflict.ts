import { syncMessage, SyncMessageError } from '../sync/message'

/**
 * A file the save read has changed on disk since: the save would undo that
 * change. Apart from `draft.ts`, which raises it, because the API's error
 * mapping reaches the browser bundles.
 */
export class SaveConflictError extends SyncMessageError {
  /** `file` as a message shows it: relative to the workspace. */
  constructor(file: string) {
    super(syncMessage('domain.list.save.changedOnDisk', { file }))
    this.name = 'SaveConflictError'
  }
}
