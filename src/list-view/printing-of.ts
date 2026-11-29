/**
 * A tile's or a selection snapshot's printing as the change pipeline takes it.
 * Plain: the editor model's gestures read it, so it imports nothing reactive.
 */

import type { PrintingTuple } from '../changes/change-event'

/** The four printing fields a tile or a selection snapshot carries. */
export type PrintingFields = Pick<PrintingTuple, 'set' | 'collectorNumber' | 'finish' | 'condition'>

/**
 * The printing a card currently has, as `printingForMove`'s `current` (`printing-prompt.ts`).
 * Deliberately without `language`: the move resolves each copy's language
 * from the live entry itself, so a snapshot's stale token never rides along.
 */
export function printingOf(card: PrintingFields): PrintingTuple {
  return {
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish,
    condition: card.condition,
  }
}
