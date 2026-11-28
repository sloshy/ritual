import type { ParameterlessKey } from '../i18n/t'
import { SyncMessageError, syncMessage } from '../sync/message'
import { isAbortError } from '../util/errors'

/**
 * What a public fetcher throws when a load fails. Its `message` is worded in
 * the UI locale when it is thrown (for the console); it carries the message
 * unrendered, so `LoadFailed` words it again at render and a failure on screen
 * follows a language switch.
 */
export class LoadError extends SyncMessageError {
  constructor(messageKey: ParameterlessKey, cause?: unknown) {
    super(syncMessage(messageKey), cause === undefined ? undefined : { cause })
    this.name = 'LoadError'
  }
}

/**
 * What a fetcher's `catch` rethrows. An abort passes through untouched, and so
 * does any `SyncMessageError`: it already carries a message `LoadFailed` can
 * word, and a more specific one than `messageKey`. Anything else is wrapped.
 */
export function asLoadError(error: unknown, messageKey: ParameterlessKey): unknown {
  return isAbortError(error) || error instanceof SyncMessageError
    ? error
    : new LoadError(messageKey, error)
}
