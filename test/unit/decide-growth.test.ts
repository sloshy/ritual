import { describe, expect, test } from 'bun:test'
import prompts from 'prompts'
import { decideCopyGrowth } from '../../src/commands/decide-growth'
import type { AskPrompt } from '../../src/cli/prompts'
import type { CopyGrowth } from '../../src/deck-sync/diff'

const GROWTH: CopyGrowth = {
  name: 'Lightning Bolt',
  board: 'Main',
  copies: 3,
  lines: [
    {
      card: {
        quantity: 1,
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        labels: ['proxy'],
        tags: ['Burn'],
        note: 'signed',
        cardId: 4,
      },
      wearsArt: true,
    },
  ],
}

/** Answer the prompt with `answer`, keeping the question asked. */
function answering(answer: unknown): { ask: AskPrompt; asked: prompts.PromptObject[] } {
  const asked: prompts.PromptObject[] = []
  const ask = ((question: prompts.PromptObject) => {
    asked.push(question)
    return Promise.resolve(answer)
  }) as unknown as AskPrompt
  return { ask, asked }
}

describe('decideCopyGrowth', () => {
  test('offers a new line first, then each line as the deck writes it', async () => {
    const { ask, asked } = answering(0)
    expect(await decideCopyGrowth(GROWTH, 'Burn', ask)).toBe(0)
    expect(asked[0]?.message).toContain('3 more copies of Lightning Bolt in Burn (Main)')
    expect(asked[0]?.choices).toEqual([
      { title: 'On a line of their own, as Archidekt lists them', value: 'new-line' },
      { title: 'With 1 Lightning Bolt (LEA:161) [proxy] #Burn {signed} &4 (custom art)', value: 0 },
    ])
  })

  test('backing out means a new line', async () => {
    expect(await decideCopyGrowth(GROWTH, 'Burn', answering(undefined).ask)).toBe('new-line')
  })
})
