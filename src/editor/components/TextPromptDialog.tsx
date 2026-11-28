import { type Component, createMemo, createSignal, Show } from 'solid-js'
import { focusAndSelectOnOpen } from '../../ui/focus-on-open'
import { Modal } from '../../ui/Modal'
import { useT } from '../../ui/i18n'

type TextPromptDialogProps = {
  open: boolean
  title: string
  label: string
  initialValue: string
  confirmLabel: string
  /** Returns an error message for an invalid value, or null when acceptable. */
  validate?: (value: string) => string | null
  onConfirm: (value: string) => void
  onCancel: () => void
}

/**
 * A small styled text-input modal — the in-app replacement for `window.prompt`. Used for naming a
 * new section or renaming one, with live validation and a disabled confirm while invalid/empty.
 */
export const TextPromptDialog: Component<TextPromptDialogProps> = (props) => {
  let inputRef: HTMLInputElement | undefined
  // Gated on their values, so a re-evaluated `open` or `initialValue`
  // expression that gives the same answer leaves the typed draft alone.
  const opened = createMemo(() => props.open)
  const initialValue = createMemo(() => props.initialValue)
  // The initial value on each open; a close keeps the draft for the exit animation.
  const [value, setValue] = createSignal<string>((prev) =>
    opened() ? initialValue() : (prev ?? ''),
  )
  const t = useT()

  const error = createMemo(() => props.validate?.(value()) ?? null)
  const canConfirm = () => error() === null && value().trim() !== ''
  // Surface the message only once the user has typed, so an empty field isn't pre-flagged.
  const showError = () => error() !== null && value().trim() !== ''

  const confirm = () => {
    if (canConfirm()) props.onConfirm(value())
  }

  return (
    <Modal
      open={props.open}
      onClose={props.onCancel}
      size="md"
      panelClass="modal-panel--prompt text-prompt"
      onOpen={() => focusAndSelectOnOpen(() => inputRef)}
    >
      <h3>{props.title}</h3>
      <div class="text-prompt-field">
        <label class="text-prompt-label" for="text-prompt-input">
          {props.label}
        </label>
        <input
          id="text-prompt-input"
          ref={inputRef}
          type="text"
          class={['form-input', { 'form-input--invalid': showError() }]}
          value={value()}
          aria-invalid={showError() ? 'true' : undefined}
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              confirm()
            }
          }}
        />
        <Show when={showError()}>
          <p class="form-error">{error()}</p>
        </Show>
      </div>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" onClick={() => props.onCancel()}>
          {t('ui.dialog.cancel')}
        </button>
        <button type="button" class="btn btn-primary" disabled={!canConfirm()} onClick={confirm}>
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
