import { action, type Component, createSignal, For, Show } from 'solid-js'
import { Modal } from '../../../ui/Modal'
import { useT } from '../../../ui/i18n'
import type { ListType } from '../../../list/list-type'
import {
  isListImageRefError,
  isSameListImageRef,
  listImageMode,
  parseListImage,
  type ListImageMode,
  type ListImageRef,
} from '../../../list/list-image'
import type { ListImageCardOption } from '../list-image-cards'
import * as api from '../api'
import { errorText } from '../api-client'
import { useApiText } from '../api-text'
import { createNotice } from '../notice'
import { call } from '../../../ui/action'
import { apiMessage } from '../../../api/result'
import type { MetadataResponse } from '../../api/metadata'
import { nestSync, syncMessage } from '../../../sync/message'
import { ArtRefField, createArtRefField, type CardArtMode } from './ArtRefField'

type ListImageModalProps = {
  open: boolean
  onClose: () => void
  /** Which list type is being edited — it decides the route this writes to. */
  type: ListType
  /** Slug of the list whose front matter the save targets. */
  slug: string | null
  /** The list's current cover override (from the load body); absent means automatic. */
  image: ListImageRef | undefined
  /** The cards the cover may point at, from the *saved* list (see `list-image-cards.ts`). */
  cards: readonly ListImageCardOption[]
  /** The editor session's content hash — the metadata write's concurrency token. */
  contentHash: string
  /**
   * Adopt the write: the new cover and the file's new content hash, so the
   * editor's next card save does not 409 against a write it made itself.
   */
  onSaved: (image: ListImageRef | undefined, contentHash: string) => void
}

/** The modes in the order the radio group offers them. */
const MODES: readonly ListImageMode[] = ['default', 'card', 'file', 'url']

/**
 * Choose the image a list shows as its cover on the site — the `image:` key in
 * its front matter — via `PUT /api/metadata/:type/:slug`.
 *
 * The same four modes the front matter, the CLI's `set-list-image` and the MCP
 * tool speak: automatic (no key at all), one of the list's own cards by its `&N`,
 * a file in the art directory, or a URL. Front matter and card lines are
 * disjoint, so the write is safe alongside pending card edits — the returned
 * hash is adopted into the session so the next card save doesn't 409.
 *
 * The reference is parsed here before it is sent, through the very same grammar
 * module the route parses it with, so a path that escapes the art directory is
 * refused in the dialog rather than a round trip later. The route still has the
 * final word: only it can tell whether a chosen card id still exists on disk.
 */
export const ListImageModal: Component<ListImageModalProps> = (props) => {
  const t = useT()
  // Every field below re-seeds from the list's stored cover each time the modal
  // opens, the list changes, or the stored cover itself changes — the panel's
  // contents are unmounted while it is closed, but the state above it is not,
  // and a load landing while the dialog is open would otherwise leave the
  // previous list's cover on screen. `subject` is that trigger set, read in one
  // place by every seed.
  const subject = (): ListImageRef | undefined => {
    void props.open
    void props.slug
    return props.image
  }
  const [mode, setMode] = createSignal<ListImageMode>(() => listImageMode(subject()))
  const [cardId, setCardId] = createSignal<number | null>(() => {
    const image = subject()
    return image !== undefined && 'card' in image ? image.card : null
  })
  const notice = createNotice()
  const heldText = useApiText()
  // The file/url half is shared with the custom-art dialog; it reads the same
  // text through whichever of the two modes is selected. Its seed reads the
  // subject too, so reopening the dialog also drops a commit the field's
  // debounce still holds for text typed before it closed.
  const artMode = (): CardArtMode => (mode() === 'url' ? 'url' : 'file')
  const field = createArtRefField(artMode, () => {
    const image = subject()
    return image === undefined ? '' : 'file' in image ? image.file : 'url' in image ? image.url : ''
  })

  /** The card the picker is pointed at, for its preview. */
  const selectedCard = (): ListImageCardOption | undefined =>
    props.cards.find((c) => c.cardId === cardId())

  /**
   * The cover the form currently describes: `null` for automatic (which removes
   * the key), `undefined` while it describes nothing usable yet — which is what
   * keeps Save disabled rather than sending a value the route would refuse.
   */
  const chosen = (): ListImageRef | null | undefined => {
    const current = mode()
    if (current === 'default') return null
    if (current === 'card') {
      const id = cardId()
      return id === null ? undefined : { card: id }
    }
    const parsed = field.parsed()
    return parsed.state === 'valid' ? parsed.art : undefined
  }

  /** True when the form still describes exactly what the file already says. */
  const unchanged = (image: ListImageRef | null): boolean => {
    const current = props.image
    if (image === null) return current === undefined
    return current !== undefined && isSameListImageRef(image, current)
  }

  // The dialog makes no check of its own after the write: the host's
  // `onSaved` decides whether the answer still applies to the list it shows
  // (the dialog cannot be dismissed while the write is out).
  const save = action(function* (
    type: ListType,
    slug: string,
    image: ListImageRef | null,
    contentHash: string,
  ) {
    notice.begin()
    let saved: MetadataResponse
    try {
      saved = yield* call(api.saveListMetadata(type, slug, { image, contentHash }))
    } catch (error) {
      notice.fail(error, apiMessage('admin.metadata.requestFailed', { reason: errorText(error) }))
      return
    }
    props.onSaved(image ?? undefined, saved.contentHash)
    props.onClose()
  })

  // A dismissal drops the last failure, so the next opening starts without it.
  const close = (): void => {
    notice.clear()
    props.onClose()
  }

  const handleSave = (): void => {
    const slug = props.slug
    const image = chosen()
    if (!slug || image === undefined || notice.busy()) return
    // A dialog opened and closed on Save writes nothing: the write would rotate
    // the file's content hash (and its git history) to say the same thing.
    if (unchanged(image)) {
      close()
      return
    }
    // Parsed once more as the route will parse it: the field validates the file
    // and URL halves, and this covers the card branch by the same grammar.
    const parsed = image === null ? null : parseListImage(image)
    if (parsed !== null && isListImageRefError(parsed)) {
      notice.failWith(syncMessage('admin.listImage.invalid', { reason: nestSync(parsed.error) }))
      return
    }
    void save(props.type, slug, parsed, props.contentHash)
  }

  const modeLabel = (value: ListImageMode): string => {
    if (value === 'default') return t('admin.listImage.modeDefault')
    if (value === 'card') return t('admin.listImage.modeCard')
    if (value === 'file') return t('admin.art.modeFile')
    return t('admin.art.modeUrl')
  }

  return (
    <Modal
      open={props.open}
      onClose={close}
      dismissable={!notice.busy()}
      size="md"
      panelClass="modal-panel--prompt"
    >
      <h3>{t('admin.listImage.title')}</h3>
      <p class="dialog-message">{t('admin.listImage.desc')}</p>
      <div class="card-art-modes" role="radiogroup" aria-label={t('admin.listImage.modeLabel')}>
        <For each={MODES}>
          {(value) => (
            <label class="labels-modal-choice">
              <input
                type="radio"
                name="list-image-mode"
                value={value}
                checked={mode() === value}
                onChange={() => setMode(value)}
              />
              {modeLabel(value)}
            </label>
          )}
        </For>
      </div>
      <Show when={mode() === 'default'}>
        <p class="dialog-message text-muted">{t('admin.listImage.modeDefaultNote')}</p>
      </Show>
      <Show when={mode() === 'card'}>
        <Show
          when={props.cards.length > 0}
          fallback={<p class="dialog-message text-muted">{t('admin.listImage.noCards')}</p>}
        >
          <div class="text-prompt-field">
            <label class="text-prompt-label" for="list-image-card">
              {t('admin.listImage.cardLabel')}
            </label>
            <select
              id="list-image-card"
              class="form-input"
              value={cardId() === null ? '' : String(cardId())}
              onChange={(e) =>
                setCardId(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))
              }
            >
              <option value="" />
              <For each={props.cards}>
                {(card) => (
                  // `selected` is load-bearing: rebuilding the option list (a
                  // fresh load) resets the element to its first option, and the
                  // `value` binding above does not re-run when the id it holds
                  // did not change.
                  <option value={String(card.cardId)} selected={card.cardId === cardId()}>
                    {card.label}
                  </option>
                )}
              </For>
            </select>
          </div>
          <Show when={selectedCard()?.image}>
            {(url) => (
              <div class="card-art-preview">
                <img src={url()} alt={t('admin.listImage.previewAlt')} />
              </div>
            )}
          </Show>
        </Show>
      </Show>
      <Show when={mode() === 'file' || mode() === 'url'}>
        <ArtRefField
          field={field}
          mode={artMode()}
          inputId="list-image-value"
          previewAlt={t('admin.listImage.previewAlt')}
          invalidMessage={(reason) => t('admin.listImage.invalid', { reason })}
        />
      </Show>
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
          disabled={notice.busy() || props.slug === null || chosen() === undefined}
          onClick={handleSave}
        >
          {notice.busy() ? t('admin.listImage.saving') : t('admin.listImage.save')}
        </button>
      </div>
    </Modal>
  )
}
