import { SyncMessageError } from '../sync/message'
import { isAbortError } from '../util/errors'

/**
 * The compute of an async source that is re-asked while its content is on
 * screen (after a run, on navigation, on a timer): `createMemo(keepingLast(() => api.status()))`.
 * A re-ask that fails answers the last value, so the content stays; only the
 * first load throws into the boundary. A failure the request layer did not
 * word (anything but a `SyncMessageError` or an abort) is a bug and is logged.
 */
export function keepingLast<T>(load: () => Promise<T>): (prev?: NoInfer<T>) => Promise<T> {
  return async (prev) => {
    try {
      return await load()
    } catch (error) {
      if (prev === undefined) throw error
      if (!(error instanceof SyncMessageError) && !isAbortError(error)) console.error(error)
      return prev
    }
  }
}
