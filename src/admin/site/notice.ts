/**
 * One form's outcome alerts and busy flag, for the actions that submit it.
 *
 * `busy` is optimistic: `begin()` raises it at once and it drops by itself when
 * the action settles. The outcome lines are plain writes, which an action holds
 * until it settles, so the last outcome is hidden while `busy` is up and the new
 * one appears together with the result. `begin()` also clears the last outcome,
 * held with the action, so an action that ends without one (an abort) does not
 * bring the earlier line back when `busy` drops.
 */

import { createOptimistic, createSignal, type Accessor } from 'solid-js'
import type { ApiActionMessage } from '../../api/result'
import type { SyncMessage } from '../../sync/message'
import { isAbortError } from '../../util/errors'
import { failureMessage } from './api-client'

export type Notice = {
  /** The last outcome's success line; null while an action that called `begin` is in flight. */
  status: Accessor<ApiActionMessage | null>
  /** The last outcome's error line; null while an action that called `begin` is in flight. */
  error: Accessor<ApiActionMessage | null>
  /** True from `begin()` until that action settles. The form's "Saving…" and `disabled` read this. */
  busy: Accessor<boolean>
  /** First statement of an action (before its first `yield`): clear the last outcome, raise `busy`. */
  begin: () => void
  /** The action succeeded; `null` shows nothing. */
  succeed: (message: ApiActionMessage | null) => void
  /** The action failed: the server's words when it gave any, else `fallback`. An abort shows nothing. */
  fail: (error: unknown, fallback: SyncMessage) => void
  /** Show an error that came from no request (client-side validation, a stream frame). */
  failWith: (message: ApiActionMessage) => void
  /** Drop both lines (a handler, outside any action). Does nothing while an action that called `begin` is in flight. */
  clear: () => void
}

/** The two outcome lines, written together. */
type NoticeLines = { status: ApiActionMessage | null; error: ApiActionMessage | null }

/**
 * A {@link Notice}. `begin` is only valid inside an action (an optimistic write
 * outside one is discarded); the other writers are valid anywhere a write is.
 */
export function createNotice(): Notice {
  const [lines, setLines] = createSignal<NoticeLines>({ status: null, error: null })
  const [busy, setBusy] = createOptimistic(false)
  return {
    status: () => (busy() ? null : lines().status),
    error: () => (busy() ? null : lines().error),
    busy,
    begin: () => {
      setBusy(true)
      setLines({ status: null, error: null })
    },
    succeed: (message) => setLines({ status: message, error: null }),
    fail: (error, fallback) => {
      // A cancelled request is not an outcome to show.
      if (isAbortError(error)) return
      setLines({ status: null, error: failureMessage(error, fallback) })
    },
    failWith: (message) => setLines({ status: null, error: message }),
    clear: () => {
      // The action that called `begin()` already cleared the lines, held with it. A
      // handler write to them now would join that hold and take the frame's other
      // writes with it.
      if (!busy()) setLines({ status: null, error: null })
    },
  }
}
