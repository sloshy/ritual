import type { JSX } from '@solidjs/web'
import { createSignal, onSettled, Show } from 'solid-js'
import type { SyncMessage } from '../../../sync/message'
import { useT } from '../../../ui/i18n'
import { useApiText } from '../api-text'
import { onGitWarning } from '../git-warning'

/**
 * The last save's git warning, on whichever page it was made. It stays until the
 * reader closes it or a later one replaces it: what was not committed or pushed
 * stays that way after the page has moved on.
 */
export function GitWarningNotice(): JSX.Element {
  const t = useT()
  const text = useApiText()
  const [warning, setWarning] = createSignal<SyncMessage | null>(null)
  onSettled(() => onGitWarning((reported) => setWarning(reported)))

  return (
    <Show when={warning()}>
      <div class="alert alert-warning git-warning" role="alert">
        <span class="git-warning-text">{text(warning())}</span>
        <button type="button" class="btn btn-secondary btn-xs" onClick={() => setWarning(null)}>
          {t('ui.dialog.close')}
        </button>
      </div>
    </Show>
  )
}
