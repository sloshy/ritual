import { action, type Component, createSignal, For, Show } from 'solid-js'
import { Modal } from '../../../ui/Modal'
import {
  cardLabelDefaultChoicesFor,
  sameCardLabels,
  type CardLabel,
  type CardLabelDefaultChoice,
} from '../../../card/card-labels'
import type { ListType } from '../../../list/list-type'
import { useT, useTKey } from '../../../ui/i18n'
import * as api from '../api'
import { errorText } from '../api-client'
import { useApiText } from '../api-text'
import { createNotice } from '../notice'
import { call } from '../../../ui/action'
import { apiMessage } from '../../../api/result'
import type { MetadataResponse } from '../../api/metadata'

type ListLabelsModalProps = {
  open: boolean
  onClose: () => void
  /** Which list type is being edited — it decides both the route and the choices. */
  type: ListType
  /** Slug of the list whose front matter the save targets. */
  slug: string | null
  /** The list's current default labels, as the editor's session holds them. */
  labels: readonly CardLabel[] | undefined
  /** The editor session's content hash — the metadata write's concurrency token. */
  contentHash: string
  /**
   * Adopt the write: the new default labels and the file's new content hash, so
   * the editor's next card save does not 409 against a write it made itself.
   */
  onSaved: (labels: CardLabel[] | undefined, contentHash: string) => void
}

/**
 * Edit a list's default card labels (`labels:` front matter) via
 * `PUT /api/metadata/:type/:slug`. Front matter and card lines are disjoint, so
 * the write is safe alongside pending card edits — the returned hash is adopted
 * into the session so the next card save doesn't 409.
 *
 * The choices are the ones the list type carries: everything for a collection,
 * `proxy` alone for a deck.
 */
export const ListLabelsModal: Component<ListLabelsModalProps> = (props) => {
  const t = useT()
  const tKey = useTKey()
  // Re-seeded from the list's stored labels each time the modal opens, the list
  // changes, or the stored labels change: the slug moves when a list is
  // selected and its data lands later, so seeding on the slug alone would keep
  // the previous list's labels.
  const [selected, setSelected] = createSignal<CardLabel[]>(() => {
    void props.open
    void props.slug
    return [...(props.labels ?? [])]
  })
  const notice = createNotice()
  const heldText = useApiText()

  const isSelected = (choice: CardLabelDefaultChoice): boolean =>
    sameCardLabels(choice.labels, selected())

  // The dialog makes no check of its own after the write: the host's
  // `onSaved` decides whether the answer still applies to the list it shows
  // (the dialog cannot be dismissed while the write is out).
  const save = action(function* (
    type: ListType,
    slug: string,
    labels: CardLabel[],
    contentHash: string,
  ) {
    notice.begin()
    const stored = labels.length > 0 ? labels : null
    let saved: MetadataResponse
    try {
      saved = yield* call(api.saveListMetadata(type, slug, { labels: stored, contentHash }))
    } catch (error) {
      notice.fail(error, apiMessage('admin.metadata.requestFailed', { reason: errorText(error) }))
      return
    }
    props.onSaved(stored ?? undefined, saved.contentHash)
    props.onClose()
  })

  const handleSave = (): void => {
    const slug = props.slug
    if (!slug || notice.busy()) return
    void save(props.type, slug, selected(), props.contentHash)
  }

  // A dismissal drops the last failure, so the next opening starts without it.
  const close = (): void => {
    notice.clear()
    props.onClose()
  }

  return (
    <Modal
      open={props.open}
      onClose={close}
      dismissable={!notice.busy()}
      size="md"
      panelClass="modal-panel--prompt"
    >
      <h3>{t('admin.labels.title')}</h3>
      <p class="dialog-message">{t('admin.labels.desc')}</p>
      <div class="labels-modal-choices" role="radiogroup" aria-label={t('admin.labels.groupLabel')}>
        <For each={cardLabelDefaultChoicesFor(props.type)}>
          {(choice) => (
            <label class="labels-modal-choice">
              <input
                type="radio"
                name="list-default-labels"
                checked={isSelected(choice)}
                onChange={() => setSelected([...choice.labels])}
              />
              {tKey(choice.label)}
            </label>
          )}
        </For>
      </div>
      <Show when={notice.error()}>
        {(message) => <p class="form-error">{heldText(message())}</p>}
      </Show>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" disabled={notice.busy()} onClick={close}>
          {t('ui.dialog.cancel')}
        </button>
        <button
          type="button"
          class="btn btn-primary"
          disabled={notice.busy() || props.slug === null}
          onClick={handleSave}
        >
          {notice.busy() ? t('admin.labels.saving') : t('admin.labels.save')}
        </button>
      </div>
    </Modal>
  )
}
