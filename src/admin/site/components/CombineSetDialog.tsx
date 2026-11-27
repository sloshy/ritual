import { type Component, For, Show } from 'solid-js'
import { Modal } from '../../../ui/Modal'
import { useT } from '../../../ui/i18n'
import { formatChangeTimestamp } from '../../../ui/format'

/** A candidate change set to combine into, paired with its index in the full set list. */
export type CombineCandidate = {
  index: number
  timestamp: string
  changeCount: number
}

type CombineSetDialogProps = {
  open: boolean
  /** Timestamp of the set that survives the combine, keeping its timestamp. */
  targetTimestamp: string
  candidates: CombineCandidate[]
  onSelect: (index: number) => void
  onCancel: () => void
}

/**
 * Picks which other change set to merge into the target set: the chosen set's
 * entries are appended to the target (which keeps its timestamp) and the chosen
 * set is then deleted. Mirrors the CLI `history` command's combine prompt.
 */
export const CombineSetDialog: Component<CombineSetDialogProps> = (props) => {
  const t = useT()
  return (
    <Modal open={props.open} onClose={props.onCancel} size="md" panelClass="modal-panel--prompt">
      <h3>{t('admin.combine.title')}</h3>
      <p class="dialog-message">
        {t('admin.combine.message', { timestamp: formatChangeTimestamp(props.targetTimestamp) })}
      </p>
      <div class="history-combine-list">
        <Show
          when={props.candidates.length > 0}
          fallback={<p class="dialog-message text-muted">{t('admin.combine.noCandidates')}</p>}
        >
          <For each={props.candidates}>
            {(candidate) => (
              <button
                type="button"
                class="history-combine-option"
                onClick={() => props.onSelect(candidate.index)}
              >
                <span class="history-set-time" title={candidate.timestamp}>
                  {formatChangeTimestamp(candidate.timestamp)}
                </span>
                <span class="history-set-count">
                  {t('domain.count.changes', { count: candidate.changeCount })}
                </span>
              </button>
            )}
          </For>
        </Show>
      </div>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" onClick={() => props.onCancel()}>
          {t('ui.dialog.cancel')}
        </button>
      </div>
    </Modal>
  )
}
