import { type Component, createMemo, createSignal } from 'solid-js'
import { focusAndSelectOnOpen } from './focus-on-open'
import { Modal } from './Modal'
import { clampQuantity } from './quantity'
import { useT } from './i18n'

export interface QuantityDialogProps {
  open: boolean
  title: string
  message: string
  /** Total number of copies the targeted tile represents (the input's max). */
  total: number
  confirmLabel: string
  /** DOM id for the number input, so callers/tests can target it. */
  inputId: string
  /** Confirm with the chosen number of copies (1..total). */
  onConfirm: (count: number) => void
  onCancel: () => void
}

/**
 * A small "how many copies?" prompt shown before a multi-copy action (change
 * printing, move). Defaults to all copies on open and clamps the entered value
 * to 1..total. Shared by the change-printing and move flows.
 */
export const QuantityDialog: Component<QuantityDialogProps> = (props) => {
  let inputRef: HTMLInputElement | undefined
  // Gated on their values, so a re-evaluated `open` or `total` expression that
  // gives the same answer leaves the typed count alone.
  const opened = createMemo(() => props.open)
  const total = createMemo(() => props.total)
  // All copies on each open; a close keeps the typed count for the exit animation.
  const [count, setCount] = createSignal<number>((prev) => (opened() ? total() : (prev ?? 1)))
  const t = useT()

  const clampedCount = (): number => clampQuantity(count(), 1, props.total)

  const confirm = (): void => props.onConfirm(clampedCount())

  return (
    <Modal
      open={props.open}
      onClose={props.onCancel}
      size="md"
      panelClass="modal-panel--prompt"
      onOpen={() => focusAndSelectOnOpen(() => inputRef)}
    >
      <h3>{props.title}</h3>
      <p class="dialog-message">{props.message}</p>
      <div class="change-printing-qty-field">
        <label for={props.inputId}>{t('ui.quantity.copies')}</label>
        <input
          id={props.inputId}
          ref={inputRef}
          class="form-input"
          type="number"
          min={1}
          max={props.total}
          value={count()}
          onInput={(e) => setCount(Number(e.currentTarget.value))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              confirm()
            }
          }}
        />
        <span class="text-muted">{t('ui.quantity.ofTotal', { total: props.total })}</span>
      </div>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-secondary" onClick={() => props.onCancel()}>
          {t('ui.dialog.cancel')}
        </button>
        <button type="button" class="btn btn-primary" onClick={confirm}>
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
