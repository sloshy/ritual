import type { Finish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import type { ListRef, PrintingTuple } from '../changes/change-event'
import { scryfallCardLanguage, storedLanguage, type CardLanguage } from '../card/card-language'
import type { SelectedCard } from './useCardSelection'
import { promptKey, type PromptHost } from '../ui/prompt-host'

/**
 * A sequential, one-at-a-time printing chooser shared by every flow that needs the
 * user to pin a name-only card to a specific printing: the bulk "Add to Trade"
 * (`addSelectionToTrade` in `site/useSelectionTrade`) and moving a
 * printing-less card into a printing-required list (a collection). Each app renders
 * a single picker for {@link PRINTING_PROMPT}; callers await
 * {@link promptForPrinting}.
 */
export interface SelectionPrintingPrompt {
  cardName: string
  printings: ScryfallCard[]
  /**
   * The finish the card already carries. The picker starts a printing on it
   * where that printing offers it (`startingFinishFor`).
   */
  preferredFinish?: Finish
  /** Apply the user's chosen printing/finish and advance the queue. */
  onSelect: (printing: ScryfallCard, finish: Finish) => void
  /** Skip this card (closing the picker) and advance the queue. */
  onSkip: () => void
}

/** The printing picker's key. Both apps render it at their root. */
export const PRINTING_PROMPT = promptKey<SelectionPrintingPrompt>('printing')

export type PickedPrinting = { printing: ScryfallCard; finish: Finish }

/**
 * Open the shared printing picker for one card and resolve with the chosen
 * printing/finish, or null if the user skipped/closed it. Awaiting this serializes
 * prompts so several name-only cards are resolved one at a time. `preferredFinish`
 * is the finish the card already carries, which the picker starts on.
 */
export function promptForPrinting(
  prompts: PromptHost,
  cardName: string,
  printings: ScryfallCard[],
  preferredFinish?: Finish,
): Promise<PickedPrinting | null> {
  return new Promise((resolve) => {
    prompts.open(
      PRINTING_PROMPT,
      {
        cardName,
        printings,
        preferredFinish,
        onSelect: (printing, finish) => {
          prompts.close(PRINTING_PROMPT)
          resolve({ printing, finish })
        },
        onSkip: () => {
          prompts.close(PRINTING_PROMPT)
          resolve(null)
        },
      },
      // Dropped with its opener: the card is skipped.
      () => resolve(null),
    )
  })
}

/**
 * The picked card object's language as a change-pipeline value: `undefined` for
 * English (or an unrecognized code), so a default-language pick never stamps a
 * token. The single translation from Scryfall's `lang` field on this path.
 */
export function pickedPrintingLanguage(printing: ScryfallCard): CardLanguage | undefined {
  return storedLanguage(scryfallCardLanguage(printing))
}

/**
 * What a move records for a line: the line's own printing (`own`), or a
 * printing picked for it (`picked`). The gesture applies it to the line as
 * the list holds it then (`movePrintingOf` in `editor/move-printing.ts`).
 */
export type MovePrinting = { kind: 'own' } | { kind: 'picked'; tuple: PrintingTuple }

/**
 * Decide the printing to record when moving a card into `dest`, from
 * `current`, the printing of the line as the list holds it when the move is
 * made. Moving into a collection requires a concrete printing, so a name-only
 * line opens the picker (above), started on the line's own finish; every other move takes the line's own
 * printing (`own`) — language included, so a `[ja]` line stays `[ja]` across
 * the move. Returns null when the user skips a required prompt — the caller
 * should abort that card's move.
 *
 * Set codes are normalized to lowercase here, the single boundary where a picked
 * printing enters the change pipeline. A picked alternate-language object (one
 * only offered non-English, confirmed via the picker's notice) stamps its
 * language on the picked printing.
 */
export async function printingForMove(
  prompts: PromptHost,
  cardName: string,
  dest: ListRef,
  current: PrintingTuple,
  printings: ScryfallCard[],
): Promise<MovePrinting | null> {
  const hasPrinting = Boolean(current.set && current.collectorNumber)
  if (dest.type !== 'collection' || hasPrinting) return { kind: 'own' }
  const picked = await promptForPrinting(prompts, cardName, printings, current.finish)
  if (!picked) return null
  return {
    kind: 'picked',
    tuple: {
      set: picked.printing.set.toLowerCase(),
      collectorNumber: picked.printing.collector_number,
      finish: picked.finish,
      condition: current.condition,
      language: pickedPrintingLanguage(picked.printing),
    },
  }
}

/**
 * What `emit` made of one card in {@link bulkMoveToList}: applied (`moved`),
 * nothing to apply so the run goes on (`skipped`), or the list changed since
 * the move began so the run stops (`stale`).
 */
export type BulkMoveStep = 'moved' | 'skipped' | 'stale'

/**
 * Move a multi-select out to `dest` one card at a time, prompting for a
 * printing wherever {@link printingForMove} needs one and handing each
 * resolved card to `emit`. Each card's printing is decided from `currentOf`,
 * read when that card's turn comes (the line as the list holds it then, not
 * the selection's snapshot). A skipped prompt or a `skipped` step drops that
 * card and moves on; a `stale` step stops the run, so no further printing is
 * asked for. Resolves with the cards `emit` moved, in order.
 */
export async function bulkMoveToList(
  prompts: PromptHost,
  cards: readonly SelectedCard[],
  dest: ListRef,
  currentOf: (card: SelectedCard) => PrintingTuple,
  emit: (card: SelectedCard, dest: ListRef, printing: MovePrinting) => BulkMoveStep,
): Promise<readonly SelectedCard[]> {
  const moved: SelectedCard[] = []
  for (const c of cards) {
    const printing = await printingForMove(prompts, c.name, dest, currentOf(c), c.printings ?? [])
    if (!printing) continue
    const step = emit(c, dest, printing)
    if (step === 'stale') break
    if (step === 'moved') moved.push(c)
  }
  return moved
}
