import { formatTokenTail } from '../card/card-line-tail'
import { resolvePrinting } from '../card/card-line'
import type { CopyGrowth, GrowthLine, GrowthTarget } from '../deck-sync/diff'
import { ask, type AskPrompt } from '../cli/prompts'
import { sectionDisplayName } from '../list/deck-format'
import { t } from '../i18n/t'

/** A card line as the deck writes it, `1 Sol Ring (C21:263) [proxy] {signed} &4`, and whether it wears art. */
function lineTitle({ card, wearsArt }: GrowthLine): string {
  const { set, collectorNumber, ...tokens } = card
  const tail = formatTokenTail({ ...tokens, printing: resolvePrinting(set, collectorNumber) })
  const line = `${card.quantity} ${card.name}${tail}`
  return wearsArt ? t('cli.deckSync.growthLineWithArt', { line }) : line
}

/**
 * Ask where a pull's new copies go when no line of their card is exactly the card
 * Archidekt states. A line of their own is the first choice, and what backing out of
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
