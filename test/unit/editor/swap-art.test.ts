import { expect, test } from 'bun:test'
import { applySwapOps } from '../../../src/editor/swap-apply'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { DECK_SWAP_OP_DEPS } from '../../../src/editor/swap-targets'
import type { Card } from '../../../src/card/card'
import type { DeckData } from '../../../src/list/deck'
import type { SwapMove } from '../../../src/editor/swap-printings'
import { NO_ART_FLUSH } from '../../../src/editor/editor-art'
import { beginSave, settleSave } from '../../../src/editor/editor-save'
import { toggleFoil } from '../../../src/editor/edit-gestures'
import { incrementDeckCard } from '../../../src/editor/deck-gestures'
import { DECK_ID_OPS, replayAssigningIds } from '../../../src/changes/replay-ids'
import { DECK, deckLoad, deckOf, saved, stateOf } from '../../helpers/editor-model'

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

test('a copy joins a standing line, but not one with a pending edit, so taking the edit back still saves', () => {
  const opt = { quantity: 1, name: 'Opt', set: 'lea', collectorNumber: '1', cardId: 3 }
  const deck = deckOf({ Main: [opt] })
  const open = () => createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck)), DECK)
  const swapIn = (tx: ReturnType<typeof open>, finish?: 'foil') =>
    expect(applySwapOps(tx, [{ ...arriving(false), finish }], DECK_SWAP_OP_DEPS)).toBe(true)

  const plain = open()
  swapIn(plain)
  expect(plain.data.sections[0]?.cards).toMatchObject([{ cardId: 3, quantity: 2 }])

  const edited = open()
  toggleFoil(edited, 'Opt', 3)
  swapIn(edited, 'foil')
  toggleFoil(edited, 'Opt', 3)
  const begun = beginSave(edited.state, DECK)
  if (begun.outcome.kind !== 'ready') throw new Error('nothing to save')
  const replayed = replayAssigningIds(deck, begun.outcome.ticket.sent, DECK_ID_OPS, {
    strictIds: true,
  })
  expect(replayed.unmatched).toEqual([])
  expect(replayed.data.sections[0]?.cards).toMatchObject([
    { cardId: 3, quantity: 1 },
    { cardId: 1, quantity: 1, finish: 'foil' },
  ])
  expect(replayed.data.sections[0]?.cards[0]?.finish).not.toBe('foil')
})

test('an imported move naming a line that has changed since lands apart from it, on screen and in the save', () => {
  const opt = { quantity: 1, name: 'Opt', set: 'lea', collectorNumber: '1', cardId: 3 }
  const deck = deckOf({ Main: [{ ...opt, note: 'signed' }] })
  const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck)), DECK)
  const move = {
    id: 'm',
    timestamp: 1,
    action: 'move-to',
    cardName: 'Opt',
    set: 'lea',
    collectorNumber: '1',
    cardId: 3,
    section: 'Main',
    from: { type: 'collection', name: 'Box' },
  } as const
  expect(tx.importChanges([move])).toMatchObject({ kind: 'imported', conflicts: [] })
  const shown = tx.data.sections[0]?.cards
  expect(shown).toMatchObject([{ cardId: 3, quantity: 1, note: 'signed' }, { quantity: 1 }])
  expect(shown).toHaveLength(2)
})

test('a pin made while a save folds another line onto its target is dropped, not spread over both copies', () => {
  const nameOnly = (cardId: number) => ({ quantity: 1, name: 'Opt', cardId })
  const shock = { quantity: 1, name: 'Shock', cardId: 3 }
  const deck = deckOf({ Main: [nameOnly(1), nameOnly(2), shock] })
  const tx = createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck)), DECK)
  incrementDeckCard(tx, 'Shock', 3)
  const begun = beginSave(tx.state, DECK)
  if (begun.outcome.kind !== 'ready') throw new Error('nothing to save')

  const during = createEditTransaction(begun.state, DECK)
  const pin = { ...arriving(false), pinsCardIds: [1] }
  expect(applySwapOps(during, [pin], DECK_SWAP_OP_DEPS)).toBe(true)
  const fold = { cardName: 'Opt', section: 'Main', survivorId: 1, foldedId: 2, quantity: 1 }
  const answer = saved([], { linesCombined: [fold] })
  const settled = settleSave(during.state, DECK, begun.outcome.ticket, answer, NO_ART_FLUSH)
  expect(settled.outcome).toMatchObject({ kind: 'saved', droppedCombined: 1 })
  expect(settled.state.data.sections[0]?.cards[0]).toMatchObject({ cardId: 1, quantity: 2 })
  expect(settled.state.data.sections[0]?.cards[0]?.set).toBeUndefined()
})
