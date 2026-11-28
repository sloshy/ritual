import type { JSX } from '@solidjs/web'
import { createEffect } from 'solid-js'
import type { ParameterlessKey } from '../i18n/t'
import { renderSyncMessage, SyncMessageError } from '../sync/message'
import { useI18n, useTKey } from './i18n'

/** Props of {@link LoadFailed}. */
export type LoadFailedProps = {
  /** What the failed read threw. */
  error: unknown
  /** Asks for the data again. */
  onRetry: () => void
  /** What failed, when the error carries no message of its own. Default `ui.load.failed`. */
  messageKey?: ParameterlessKey
  /** Replaces the default `load-failed--default` class. */
  class?: string
}

/**
 * A failed load, with a Try again button: the shared error fallback of
 * `LoadBoundary`. An error in the `SyncMessageError` family shows the message
 * it carries, rendered here in the reader's locale, so the text relabels on a
 * language switch. Any other error is a bug that reached the boundary: it shows
 * `messageKey`'s text and is logged.
 */
export function LoadFailed(props: LoadFailedProps): JSX.Element {
  const i18n = useI18n()
  const tKey = useTKey()
  // One fallback stays up across retries, so each new error is logged as it arrives.
  createEffect(
    () => props.error,
    (error) => {
      if (!(error instanceof SyncMessageError)) console.error(error)
    },
  )
  return (
    <div class={['load-failed', props.class ?? 'load-failed--default']} role="alert">
      <span class="load-failed-text">
        {props.error instanceof SyncMessageError
          ? renderSyncMessage(props.error.syncMessage, i18n.locale())
          : tKey(props.messageKey ?? 'ui.load.failed')}
      </span>
      <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onRetry()}>
        {i18n.t('ui.load.retry')}
      </button>
    </div>
  )
}
