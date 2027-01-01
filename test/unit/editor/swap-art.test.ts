import { expect, test } from 'bun:test'
import { applySwapOps } from '../../../src/editor/swap-apply'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { DECK_SWAP_OP_DEPS } from '../../../src/editor/swap-targets'
import type { Card } from '../../../src/card/card'
import type { DeckData } from '../../../src/list/deck'
import type { SwapMove } from '../../../src/editor/swap-printings'
import { DECK, deckLoad, deckOf, stateOf } from '../../helpers/editor-model'

/** Copies of one printing from as many source lines, the ones wearing art marked. */
const arriving = (...wearsArt: boolean[]): SwapMove => ({
  direction: 'in',
  cardName: 'Opt',
  set: 'lea',
  collectorNumber: '1',
  from: { type: 'collection', name: 'Box', slug: 'box' },
  to: { type: 'deck', name: 'Test Deck', slug: 'test-deck' },
  count: wearsArt.length,
  card: null,
  section: 'Main',
  sourceCardIds: wearsArt.map((_, index) => index + 1),
  payloads: wearsArt.map((wears) => (wears ? { wearsArt: true } : {})),
})

const linesAfter = (...swaps: SwapMove[]): (number | undefined)[][] => {
  const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(deckOf({ Main: [] }))), DECK)
  for (const move of swaps) expect(applySwapOps(tx, [move], DECK_SWAP_OP_DEPS)).toBe(true)
  return tx.data.sections.flatMap((s) => s.cards.map((card) => [card.cardId, card.quantity]))
}

test('a plain copy swapped in never joins one that wears art, as the save keeps them apart', () => {
  expect(linesAfter(arriving(true, false, false))).toEqual([
    [-1, 1],
    [-2, 2],
  ])
  expect(linesAfter(arriving(false, true, false))).toEqual([
    [-1, 2],
    [-2, 1],
  ])
  // What an earlier swap's copies wore is not known any more.
  expect(linesAfter(arriving(true), arriving(false))).toEqual([
    [-1, 1],
    [-2, 1],
  ])
})
