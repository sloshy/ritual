/**
 * How a git warning in a server answer reaches the shell's notice.
 *
 * Any route that writes files may answer success with a `gitWarning`: the files
 * were saved, but the auto-commit or auto-push after them failed. The transports
 * (`api-client.ts`, `sync-stream.ts`) hand every answer to
 * {@link reportGitWarning}, so no page has to look for the field, and
 * `GitWarningNotice` shows what is reported. Plain module, no Solid.
 */

import { isRecord } from '../../util/json'
import { readSyncMessage, type SyncMessage } from '../../sync/message'

const reports = new EventTarget()
const REPORT = 'git-warning'

/** Pass on the git warning of a success answer, when it carries one. */
export function reportGitWarning(body: unknown): void {
  if (!isRecord(body)) return
  const warning = readSyncMessage(body.gitWarning)
  if (warning !== null) reports.dispatchEvent(new CustomEvent(REPORT, { detail: warning }))
}

/** Call `listener` with each warning reported from now on. Returns the unsubscribe. */
export function onGitWarning(listener: (warning: SyncMessage) => void): () => void {
  const handle = (event: Event): void => listener((event as CustomEvent<SyncMessage>).detail)
  reports.addEventListener(REPORT, handle)
  return () => reports.removeEventListener(REPORT, handle)
}
