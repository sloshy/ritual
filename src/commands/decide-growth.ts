import type { CopyGrowth, GrowthLine, GrowthTarget } from '../deck-sync/diff'
import { ask, type AskPrompt } from '../cli/prompts'
import { formatPrintingAnnotation } from '../changes/change-event'
import { sectionDisplayName } from '../list/deck-format'
import { t } from '../i18n/t'

/** A card line as the prompt shows it: `1 Sol Ring (C21:263) {signed} &4`, and whether it wears art. */
function lineTitle({ card, wearsArt }: GrowthLine): string {
  const note = card.note === undefined ? '' : ` {${card.note}}`
  const id = card.cardId === undefined ? '' : ` &${card.cardId}`
  const line = `${card.quantity} ${card.name}${formatPrintingAnnotation(card)}${note}${id}`
  return wearsArt ? t('cli.deckSync.growthLineWithArt', { line }) : line
}

/**
 * Ask where a pull's new copies go when every line of their card carries a note
 * or custom art. A line of their own is the first choice, and what backing out of
 * the prompt means.
 */
export async function decideCopyGrowth(
  growth: CopyGrowth,
  deckName: string,
  prompt: AskPrompt = ask,
): Promise<GrowthTarget> {
  const choice = await prompt<GrowthTarget>({
    type: 'select',
    message: t('cli.deckSync.growthPrompt', {
      count: growth.copies,
      name: growth.name,
      deck: deckName,
      board: sectionDisplayName(growth.board),
    }),
    choices: [
      { title: t('cli.deckSync.growthNewLine'), value: 'new-line' },
      ...growth.lines.map((line, index) => ({
        title: t('cli.deckSync.growthOntoLine', { line: lineTitle(line) }),
        value: index,
      })),
    ],
  })
  return choice ?? 'new-line'
}
