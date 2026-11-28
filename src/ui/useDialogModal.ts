import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'

export type DialogModalControls = {
  /** Ref setter for the native `<dialog>` element. */
  setDialog: (el: HTMLDialogElement) => void
  /** `onClick` handler that requests a close when the backdrop (the element itself) is clicked. */
  onBackdropClick: (e: MouseEvent) => void
  /**
   * Ask to close. Reports a user dismissal through `onDismiss` rather than
   * closing the element directly, so the owner stays the single source of truth
   * for `open` and the exit animation always gets to run.
   */
  requestClose: () => void
  /**
   * True while the dialog is animating out: still `[open]`, but on its way
   * closed. Bind it to an `is-closing` class on the dialog so CSS can drive the
   * exit.
   */
  exiting: Accessor<boolean>
  /**
   * Whether the dialog's content should be rendered: true while open, and for
   * the length of the exit animation afterwards so the closing animation has
   * content to animate. Gate children on this rather than on `open` directly.
   */
  mounted: Accessor<boolean>
  /**
   * Ref setter for the animating panel inside the dialog. Its box is pinned to
   * its last open size for the duration of the exit: callers routinely null out
   * the data a dialog renders from at the same moment they close it (e.g.
   * `<CardModal open={Boolean(card())} card={card()} />`), which empties the
   * panel and collapses it mid-animation. Keeping content mounted isn't enough
   * on its own — the content is there, it just has nothing to draw.
   */
  setPanel: (el: HTMLElement) => void
}

/** The panel's rendered box, captured while open to pin it during the exit. */
type PanelSize = { width: number; height: number }

/** Where the dialog is in its open/close cycle: `leaving` is true from a close until the exit timer. */
type DialogPhase = { open: boolean; leaving: boolean }

type DialogModalOptions = {
  /**
   * Runs right after the dialog is shown, to focus its first field. It is a DOM
   * callback, not a place to seed state: a field that starts afresh on each
   * open is a writable derivation keyed on the open flag. Invoked from the
   * effect at open time, not tracked: pass a stable wrapper (as `Modal` does
   * with `() => props.onOpen?.()`).
   */
  onOpen?: () => void
  /**
   * Reports a user dismissal (Escape, backdrop, the close button). Conventionally
   * wired to the caller's `onClose` prop, whose owner then flips `open` to false;
   * this hook animates the element out and closes it once that lands.
   */
  onDismiss: () => void
  /**
   * How long this dialog's exit animation runs, matching its CSS transition —
   * see `.modal-panel` / `.sheet-panel` in modal.css. The element is held open
   * (and its content mounted) for this long after `open` goes false.
   */
  exitMs: number
}

/**
 * Drive a native `<dialog>` element from a reactive `open` accessor, with an
 * animated close.
 *
 * The element is *not* closed the moment `open` goes false. Instead it keeps its
 * `open` attribute, gains `exiting()` (bound to an `is-closing` class) for
 * `exitMs`, and only then actually closes. That ordering matters: a closed
 * `<dialog>` leaves the top layer immediately, and the CSS-only alternative for
 * animating it out — transitioning `display`/`overlay` with `allow-discrete` —
 * relies on the `overlay` property, which only Chromium implements. Holding the
 * element open instead animates identically in every browser, and keeps
 * `[open]`-scoped layout rules applying so the panel can't jump mid-flight.
 *
 * Dismissals never close the element directly; they report through `onDismiss`
 * so the owner of `open` stays in charge and the exit always plays.
 */
export function useDialogModal(
  open: Accessor<boolean>,
  options: DialogModalOptions,
): DialogModalControls {
  let dialog: HTMLDialogElement | undefined

  // Gate the owner's expression on its value: a prop such as
  // `open={flow()?.step === 'quantity'}` re-evaluates on every change of
  // `flow`, and only a real open/close may move the phase or re-run the effect.
  const isOpen = createMemo(open)
  const phase = createMemo<DialogPhase>((prev) => {
    const nowOpen = isOpen()
    return { open: nowOpen, leaving: prev !== undefined && prev.open && !nowOpen }
  })
  // True from the close until the exit timer clears it. It is derived from the
  // phase, so it turns true in the same flush `open` turns false and the
  // content never unmounts between the two; the timer's write is the end of
  // the animation, and the next open or close recomputes it.
  const [exiting, setExiting] = createSignal<boolean>(() => phase().leaving)

  // The panel's last measured size while open. Tracked with a ResizeObserver
  // rather than read at close time because by then Solid has already applied the
  // same update's DOM changes, so the panel may have collapsed already.
  let panel: HTMLElement | undefined
  let openSize: PanelSize | undefined

  // One observer for the hook's lifetime, created with the first panel (a ref
  // callback cannot register a cleanup of its own): each new panel element
  // replaces the one being watched.
  let observer: ResizeObserver | undefined
  onCleanup(() => observer?.disconnect())

  const setPanel = (el: HTMLElement): void => {
    panel = el
    observer ??= new ResizeObserver((entries) => {
      if (!isOpen()) return
      const rect = entries[0]?.target.getBoundingClientRect()
      if (rect && rect.height > 0) openSize = { width: rect.width, height: rect.height }
    })
    observer.disconnect()
    observer.observe(el)
  }

  const freezePanel = (frozen: boolean): void => {
    if (!panel) return
    if (frozen && openSize) {
      panel.style.width = `${openSize.width}px`
      panel.style.height = `${openSize.height}px`
    } else {
      panel.style.removeProperty('width')
      panel.style.removeProperty('height')
    }
  }

  createEffect(isOpen, (nowOpen, wasOpen) => {
    if (nowOpen) {
      if (!dialog) return
      freezePanel(false)
      // Reopening mid-exit leaves the element open; the exit timer is cleared
      // with this effect's previous cleanup and `exiting` is already false.
      if (!dialog.open) dialog.showModal()
      // Once per closed-to-open transition, including a reopen mid-exit.
      if (!wasOpen) options.onOpen?.()
      return
    }
    if (!wasOpen) return
    // An element that is showing animates out for `exitMs`; one that never
    // opened (or was already closed) ends its exit on the next task.
    const shown = dialog?.open === true
    if (shown) freezePanel(true)
    const timer = setTimeout(
      () => {
        if (shown) dialog?.close()
        setExiting(false)
        freezePanel(false)
      },
      shown ? options.exitMs : 0,
    )
    return () => clearTimeout(timer)
  })

  return {
    exiting,
    mounted: () => isOpen() || exiting(),
    setPanel,
    setDialog: (el) => {
      dialog = el
    },
    onBackdropClick: (e) => {
      if (e.target === dialog) options.onDismiss()
    },
    requestClose: () => options.onDismiss(),
  }
}
