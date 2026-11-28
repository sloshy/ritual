/**
 * The "marked To keep — add anyway?" guard on trade adds.
 *
 * A keep-labeled collection card can still be traded, but the first attempt to
 * put one in a trade raises a confirmation dialog. Confirming stores a flag in
 * localStorage, so the dialog appears **once ever** (per browser); declining
 * stores nothing, so the reminder returns next time. The KEEP badge on the
 * trade row shows regardless of the flag.
 *
 * Mechanics follow the two established patterns: the storage access is guarded
 * like `editor/edit-session-storage.ts` (private mode / disabled storage
 * degrades to "never acknowledged"), and the dialog is a prompt-host request
 * awaited as a promise like `printing-prompt.ts`, rendered once in the public
 * `app.tsx`. Trade-URL decoding writes the card signals directly and never
 * calls {@link confirmKeepAdd}, so restoring a shared trade stays silent.
 */

import type { CardLabel } from '../card/card-labels'
import { promptKey, type PromptHost } from '../ui/prompt-host'

const STORAGE_KEY = 'ritual:site:keep-trade-ack'

/** localStorage, or null when unavailable (SSR, disabled, private mode). */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/** True once the user has confirmed a keep-labeled add and been told it won't ask again. */
export function keepPromptAcknowledged(): boolean {
  try {
    return storage()?.getItem(STORAGE_KEY) != null
  } catch {
    return false
  }
}

/** Record the acknowledgement; a storage failure degrades to asking again next time. */
export function acknowledgeKeepPrompt(): void {
  try {
    storage()?.setItem(STORAGE_KEY, '1')
  } catch {
    // Nothing to do — the dialog will simply show again.
  }
}

/** The pending dialog's contract, consumed by the app-level ConfirmDialog. */
export interface KeepTradePrompt {
  cardName: string
  onConfirm: () => void
  onCancel: () => void
}

/** The keep confirmation's key. Only the public site offers it. */
export const KEEP_TRADE_PROMPT = promptKey<KeepTradePrompt>('keep-trade')

/**
 * Gate one trade add on the keep confirmation. Resolves `true` immediately when
 * the entry is not keep-labeled or the dialog was already acknowledged;
 * otherwise opens the dialog and resolves with the user's answer. Confirming
 * sets the forever flag — cancelling does not.
 */
export function confirmKeepAdd(
  prompts: PromptHost,
  cardName: string,
  labels: readonly CardLabel[] | undefined,
): Promise<boolean> {
  if (!labels?.includes('keep') || keepPromptAcknowledged()) return Promise.resolve(true)
  return new Promise((resolve) => {
    // One dialog at a time: a second keep add while one is showing (or was
    // opened earlier in the same frame) must not replace it, which would leave
    // the first promise unresolved forever. It resolves false instead.
    const opened = prompts.tryOpen(KEEP_TRADE_PROMPT, {
      cardName,
      onConfirm: () => {
        acknowledgeKeepPrompt()
        prompts.close(KEEP_TRADE_PROMPT)
        resolve(true)
      },
      onCancel: () => {
        prompts.close(KEEP_TRADE_PROMPT)
        resolve(false)
      },
    })
    if (!opened) resolve(false)
  })
}
