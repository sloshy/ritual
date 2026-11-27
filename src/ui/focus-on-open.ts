/**
 * Focus an input and select its contents once a dialog has opened, so the seeded
 * default is overwritten by whatever the user types first.
 *
 * Deferred a microtask so the dialog is in the top layer before the focus call, and
 * so a draft the same `onOpen` handler seeds has been flushed to the input before
 * it is selected (that write's flush was queued first). A draft derived from the
 * request itself has landed already. Takes a getter rather than the element so the ref is
 * read at focus time — never captured while the previous open's node is still around.
 */
export function focusAndSelectOnOpen(getInput: () => HTMLInputElement | undefined): void {
  queueMicrotask(() => {
    const el = getInput()
    el?.focus()
    el?.select()
  })
}
