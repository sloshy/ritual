import { describe, expect, test } from 'bun:test'
import type { Card } from '../../../src/card/card'
import {
  decrementDeckCard,
  deckLineOf,
  incrementDeckCard,
  isInCommanderSection,
  moveDeckLineToList,
  removeDeckLine,
  setDeckCommander,
  setDeckLabel,
} from '../../../src/editor/deck-gestures'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { NO_LINE } from '../../../src/editor/editor-model'
import { moveCardsToSection, setLanguageOn, toggleFoil } from '../../../src/editor/edit-gestures'
import { addTagsTo, setTagsOn } from '../../../src/editor/card-tags-edit'
import type { CardLabel } from '../../../src/card/card-labels'
import type { DeckData } from '../../../src/list/deck'
import type { ListRef, PrintingTuple } from '../../../src/changes/change-event'
import { printingOf } from '../../../src/list-view/printing-of'
import {
  PRINTING_PROMPT,
  printingForMove,
  type MovePrinting,
} from '../../../src/list-view/printing-prompt'
import { fakePromptHost } from '../../helpers/fake-prompt-host'
import { makeScryfallCard, makeSelectedCard } from '../../test-utils'
import { deckLineCopies } from '../../../src/list-view/useCardSelection'
import {
  BINDER,
  DECK,
  deckLoad,
  deckOf,
  expectModelInvariants,
  stateOf,
  withoutStamps,
} from '../../helpers/editor-model'

/**
 * The deck gestures: each line is read from the transaction by the tile's
 * `&N`. The fixtures hold the same card on two lines, so a lookup by name
 * and the lookup by id disagree.
 */

/** A move that takes the line's own printing. */
const OWN: MovePrinting = { kind: 'own' }

/** A move with `tuple` picked for the line. */
const picked = (tuple: PrintingTuple): MovePrinting => ({ kind: 'picked', tuple })

const deckTx = (deck: DeckData, labels?: readonly CardLabel[]) =>
  createEditTransaction(stateOf<DeckData, Card>(deckLoad(deck, { labels }), DECK), DECK)

/** Two lines of Lightning Bolt: `&1` in Main (×2) and `&2` in Sideboard (×1, tagged, `[ja]`). */
const twoBolts = (): DeckData =>
  deckOf({
    Main: [{ quantity: 2, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }],
    Sideboard: [
      {
        quantity: 1,
        name: 'Lightning Bolt',
        set: 'm10',
        collectorNumber: '146',
        cardId: 2,
        tags: ['Burn'],
        language: 'ja',
      },
    ],
  })

/** One line of Lightning Bolt: `&1` in Main, ×4. */
const fourBolts = (): DeckData =>
  deckOf({
    Main: [{ quantity: 4, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }],
  })

/** Bolt `&1` (LEA) then an id-less Bolt (M10) in Main, and an id-less Sol Ring. */
const idlessBehindIdBolt = (): DeckData =>
  deckOf({
    Main: [
      { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
      { quantity: 1, name: 'Lightning Bolt', set: 'm10', collectorNumber: '146' },
      { quantity: 1, name: 'Sol Ring' },
    ],
  })

/** A context-menu target for an id-less tile of `cardName`. */
const tile = (cardName: string) => ({ cardName, card: null, cardIds: [], quantity: 1 })

/** Whether an id-less tile of `cardName` reads as a commander. */
const inCommanderSectionOf = (deck: DeckData, cardName: string) =>
  isInCommanderSection(deck, DECK, undefined, cardName, undefined)

/** Each line's `[cardId, quantity]`, section by section. */
const lines = (deck: DeckData): [number | undefined, number][] =>
  deck.sections.flatMap((section) =>
    section.cards.map((c): [number | undefined, number] => [c.cardId, c.quantity]),
  )

describe('deckLineOf', () => {
  test('an id names its line only with its name; no id names the first of the name', () => {
    const deck = twoBolts()
    expect(deckLineOf(deck, 'Lightning Bolt', 2)?.set).toBe('m10')
    expect(deckLineOf(deck, 'Lightning Bolt', 9)).toBeUndefined()
    expect(deckLineOf(deck, 'Sol Ring', 1)).toBeUndefined()
    expect(deckLineOf(deck, 'Lightning Bolt', undefined)).toBeUndefined()
  })

  test('no id names no line, whatever lines the name has', () => {
    const deck = idlessBehindIdBolt()
    expect(deckLineOf(deck, 'Sol Ring', undefined)).toBeUndefined()
    expect(deckLineOf(deck, 'Lightning Bolt', undefined)).toBeUndefined()
  })
})

describe('a tile without an id is not edited', () => {
  // Sol Ring is alone of its name; the id-less Bolt sits beside Bolt `&1`.
  for (const cardName of ['Sol Ring', 'Lightning Bolt']) {
    test(`every gesture on ${cardName} is refused and records nothing`, () => {
      const tx = deckTx(idlessBehindIdBolt())
      const before = tx.state
      expect(incrementDeckCard(tx, cardName, undefined)).toEqual(NO_LINE)
      expect(decrementDeckCard(tx, cardName, undefined)).toEqual(NO_LINE)
      expect(removeDeckLine(tx, cardName, undefined)).toBe(0)
      expect(moveDeckLineToList(tx, cardName, undefined, BINDER, OWN)).toBe(0)
      expect(setDeckCommander(tx, cardName, undefined, true)).toEqual(NO_LINE)
      expect(setDeckCommander(tx, cardName, undefined, false)).toEqual(NO_LINE)
      expect(setDeckLabel(tx, cardName, undefined, ['proxy'])).toEqual(NO_LINE)
      expect(toggleFoil(tx, cardName, undefined)).toEqual(NO_LINE)
      expect(setLanguageOn(tx, [{ cardName, cardId: undefined }], 'ja')).toBe(1)
      setTagsOn(tx, [{ cardName, cardId: undefined }], ['Fire'])
      addTagsTo(tx, [{ cardName, cardId: undefined }], ['Fire'])
      expect(moveCardsToSection(tx, [tile(cardName)], 'Sideboard')).toEqual({
        kind: 'refused',
        error: { kind: 'engine', reason: NO_LINE.reason },
      })
      expect(tx.changes).toEqual([])
      expect(tx.data.sections.flatMap((s) => s.cards)).toEqual(
        before.data.sections.flatMap((s) => s.cards),
      )
      expect(inCommanderSectionOf(tx.data, cardName)).toBe(false)
    })
  }
})

describe('incrementDeckCard', () => {
  test('adds to the line the tile names, not the first of its name', () => {
    const tx = deckTx(twoBolts())
    expect(incrementDeckCard(tx, 'Lightning Bolt', 2).kind).toBe('recorded')
    expect(lines(tx.data)).toEqual([
      [1, 2],
      [2, 2],
    ])
    // The copy carries the line's tags, so it is the opposite of a decrement.
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'add', cardName: 'Lightning Bolt', cardId: 2, tags: ['Burn'] },
    ])
    expectModelInvariants(tx.state, DECK)
  })

  test('a gone id with another line of the card present is refused and changes nothing', () => {
    const tx = deckTx(twoBolts())
    const before = tx.state
    expect(incrementDeckCard(tx, 'Lightning Bolt', 9)).toEqual({
      kind: 'refused',
      reason: 'no-target',
    })
    expect(tx.state).toBe(before)
  })
})

describe('decrementDeckCard', () => {
  test('takes a copy off the line the tile names', () => {
    const tx = deckTx(twoBolts())
    expect(decrementDeckCard(tx, 'Lightning Bolt', 1).kind).toBe('recorded')
    expect(lines(tx.data)).toEqual([
      [1, 1],
      [2, 1],
    ])
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
    ])
    // Not the line's last copy: nothing for the undo entry to restore.
    expect(tx.state.log.undoStack.at(-1)?.removedCardData).toBeUndefined()
  })

  test('the last copy of `&2` goes with its line, kept on the undo entry; `&1` stays', () => {
    const tx = deckTx(twoBolts())
    decrementDeckCard(tx, 'Lightning Bolt', 2)
    expect(lines(tx.data)).toEqual([[1, 2]])
    expect(tx.state.log.undoStack.at(-1)?.removedCardData).toMatchObject({
      cardId: 2,
      set: 'm10',
    })
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 2, tags: ['Burn'] },
    ])
    expectModelInvariants(tx.state, DECK)
  })

  test('a gone id with another line of the card present takes nothing', () => {
    const tx = deckTx(twoBolts())
    expect(decrementDeckCard(tx, 'Lightning Bolt', 9).kind).toBe('refused')
    expect(lines(tx.data)).toEqual([
      [1, 2],
      [2, 1],
    ])
  })

  test('a decrement after an increment on the same line cancels it', () => {
    const tx = deckTx(twoBolts())
    incrementDeckCard(tx, 'Lightning Bolt', 2)
    expect(decrementDeckCard(tx, 'Lightning Bolt', 2).kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
  })
})

describe('removeDeckLine', () => {
  test('removes as many copies of `&1` as it holds now, and only that line', () => {
    const tx = deckTx(twoBolts())
    incrementDeckCard(tx, 'Lightning Bolt', 1)
    expect(removeDeckLine(tx, 'Lightning Bolt', 1)).toBe(3)
    expect(lines(tx.data)).toEqual([[2, 1]])
    // The first removal cancels the add; two removals of the copies on disk stay.
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
    ])
    expectModelInvariants(tx.state, DECK)
  })

  test('a gone id removes nothing', () => {
    const tx = deckTx(twoBolts())
    expect(removeDeckLine(tx, 'Lightning Bolt', 9)).toBe(0)
    expect(tx.changes).toEqual([])
  })

  test('a selection of 2 of a 4× line removes two copies under its id; the line keeps the rest', () => {
    const tx = deckTx(fourBolts())
    expect(removeDeckLine(tx, 'Lightning Bolt', 1, 2)).toBe(2)
    expect(lines(tx.data)).toEqual([[1, 2]])
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
    ])
  })

  test('more copies than the line holds now removes the line', () => {
    const tx = deckTx(fourBolts())
    expect(removeDeckLine(tx, 'Lightning Bolt', 1, 6)).toBe(4)
    expect(lines(tx.data)).toEqual([])
  })

  test('a row that held its whole line, raised since, removes the line as it is now', () => {
    // Ticked at 1 of 1; the line holds 4 when the gesture runs.
    const row = makeSelectedCard({ name: 'Lightning Bolt', cardIds: [1] })
    const tx = deckTx(fourBolts())
    expect(removeDeckLine(tx, 'Lightning Bolt', 1, deckLineCopies(row))).toBe(4)
    expect(lines(tx.data)).toEqual([])
  })
})

describe('moveDeckLineToList', () => {
  test('moves every copy `&2` holds now, under its id, with its printing, language and tags', () => {
    const tx = deckTx(twoBolts())
    incrementDeckCard(tx, 'Lightning Bolt', 2)
    const moved = moveDeckLineToList(tx, 'Lightning Bolt', 2, BINDER, OWN)
    expect(moved).toBe(2)
    expect(lines(tx.data)).toEqual([[1, 2]])
    const move = {
      action: 'move-from',
      cardName: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      language: 'ja',
      tags: ['Burn'],
      cardId: 2,
      to: BINDER,
    }
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'add', cardName: 'Lightning Bolt', cardId: 2, tags: ['Burn'] },
      move,
      move,
    ])
  })

  test('a line whose printing changed after the snapshot moves with its live printing', () => {
    const tx = deckTx(twoBolts())
    tx.setPrinting('Lightning Bolt', { set: 'm11', collectorNumber: '149' }, 1)
    moveDeckLineToList(tx, 'Lightning Bolt', 1, BINDER, OWN)
    expect(tx.changes.at(-1)).toMatchObject({ action: 'move-from', set: 'm11', cardId: 1 })
  })

  test('a name-only `[de]` line takes the pick; a Japanese-only pick lands `ja`', () => {
    const tx = deckTx(
      deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1, language: 'de' }] }),
    )
    moveDeckLineToList(
      tx,
      'Sol Ring',
      1,
      BINDER,
      picked({
        set: 'c21',
        collectorNumber: '263',
        language: 'ja',
      }),
    )
    expect(tx.changes.at(-1)).toMatchObject({ set: 'c21', language: 'ja' })
  })

  test('a name-only `[de]` line with an English pick keeps its language', () => {
    const tx = deckTx(
      deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1, language: 'de' }] }),
    )
    moveDeckLineToList(tx, 'Sol Ring', 1, BINDER, picked({ set: 'c21', collectorNumber: '263' }))
    expect(tx.changes.at(-1)).toMatchObject({ set: 'c21', language: 'de' })
  })

  test('the moved copies carry the deck’s default labels', () => {
    const tx = deckTx(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] }), ['proxy'])
    moveDeckLineToList(tx, 'Sol Ring', 1, BINDER, OWN)
    expect(tx.changes.at(-1)).toMatchObject({ action: 'move-from', labels: ['proxy'] })
  })

  test('a gone id moves nothing', () => {
    const tx = deckTx(twoBolts())
    expect(moveDeckLineToList(tx, 'Lightning Bolt', 9, BINDER, OWN)).toBe(0)
    expect(tx.changes).toEqual([])
  })

  test('a selection of 2 of a 4× line moves two copies under its id; the line keeps the rest', () => {
    const tx = deckTx(fourBolts())
    expect(moveDeckLineToList(tx, 'Lightning Bolt', 1, BINDER, OWN, 2)).toBe(2)
    expect(lines(tx.data)).toEqual([[1, 2]])
    const move = {
      action: 'move-from',
      cardName: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      cardId: 1,
      to: BINDER,
    }
    expect(withoutStamps(tx.changes)).toEqual([move, move])
  })

  test('more copies than the line holds now moves the line', () => {
    const tx = deckTx(fourBolts())
    expect(moveDeckLineToList(tx, 'Lightning Bolt', 1, BINDER, OWN, 6)).toBe(4)
    expect(lines(tx.data)).toEqual([])
  })

  test('a row that held its whole line, raised since, moves the line as it is now', () => {
    const row = makeSelectedCard({ name: 'Lightning Bolt', cardIds: [1] })
    const tx = deckTx(fourBolts())
    expect(moveDeckLineToList(tx, 'Lightning Bolt', 1, BINDER, OWN, deckLineCopies(row))).toBe(4)
    expect(lines(tx.data)).toEqual([])
  })
})

describe('a move decides its printing from the live line', () => {
  const WANTED: ListRef = { type: 'wanted', name: 'Wants' }
  /** Bolt `&1` name-only (a snapshot may still show it pinned) and Bolt `&2` pinned. */
  const deck = (): DeckData =>
    deckOf({
      Main: [
        { quantity: 1, name: 'Lightning Bolt', cardId: 1 },
        { quantity: 1, name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 2 },
      ],
    })
  /** A move of `cardId`'s line to `dest`, decided from the line as the transaction holds it. */
  const decideAndMove = (cardId: number, dest: ListRef) => {
    const prompts = fakePromptHost([PRINTING_PROMPT])
    const tx = deckTx(deck())
    const line = deckLineOf(tx.data, 'Lightning Bolt', cardId)!
    const printing = printingForMove(prompts, 'Lightning Bolt', dest, printingOf(line), [
      makeScryfallCard({ name: 'Lightning Bolt', set: 'LEA', collector_number: '161' }),
    ])
    return { prompts, tx, printing }
  }

  test('a live name-only line sends no printing to a wanted list, whatever the snapshot pinned', async () => {
    const { prompts, tx, printing } = decideAndMove(1, WANTED)
    const decided = await printing

    expect(prompts.calls).toEqual([])
    expect(decided).toEqual(OWN)
    moveDeckLineToList(tx, 'Lightning Bolt', 1, WANTED, decided!)
    const event = tx.changes.at(-1)!
    expect(event).toMatchObject({ action: 'move-from', cardId: 1 })
    expect('set' in event ? event.set : undefined).toBeUndefined()
  })

  test('a live name-only line bound for a collection is asked for a printing', async () => {
    const { prompts, tx, printing } = decideAndMove(1, BINDER)
    expect(prompts.pending(PRINTING_PROMPT)?.cardName).toBe('Lightning Bolt')
    const [choice] = prompts.pending(PRINTING_PROMPT)!.printings
    prompts.pending(PRINTING_PROMPT)!.onSelect(choice!, 'foil')

    moveDeckLineToList(tx, 'Lightning Bolt', 1, BINDER, (await printing)!)
    expect(tx.changes.at(-1)).toMatchObject({ set: 'lea', collectorNumber: '161', finish: 'foil' })
  })

  test('a live pinned line is not asked for one, and sends its own printing', async () => {
    const { prompts, tx, printing } = decideAndMove(2, BINDER)
    const decided = await printing

    expect(prompts.calls).toEqual([])
    moveDeckLineToList(tx, 'Lightning Bolt', 2, BINDER, decided!)
    expect(tx.changes.at(-1)).toMatchObject({ set: 'm10', collectorNumber: '146', cardId: 2 })
  })
})

describe('commander gestures', () => {
  /** Atraxa on three lines: `&1` Commander, `&3` and `&4` Main; `&5` a second Commander line. */
  const commanderDeck = (): DeckData =>
    deckOf({
      Commander: [
        { quantity: 1, name: 'Atraxa', set: 'c16', collectorNumber: '28', cardId: 1 },
        { quantity: 1, name: 'Atraxa', set: 'sld', collectorNumber: '1', cardId: 5 },
      ],
      Main: [
        { quantity: 1, name: 'Atraxa', set: 'cm2', collectorNumber: '10', cardId: 3 },
        { quantity: 1, name: 'Atraxa', set: 'otc', collectorNumber: '2', cardId: 4 },
      ],
    })

  const inCommander = (deck: DeckData, cardName: string, cardId: number | undefined) =>
    isInCommanderSection(deck, DECK, undefined, cardName, cardId)

  test('the tile’s id decides whether it sits in a commander section', () => {
    expect(inCommander(commanderDeck(), 'Atraxa', 1)).toBe(true)
    expect(inCommander(commanderDeck(), 'Atraxa', 3)).toBe(false)
    expect(inCommander(commanderDeck(), 'Atraxa', 9)).toBe(false)
  })

  test('a section is a commander section as the reducer reads its name', () => {
    const deck = deckOf({
      'Command Zone': [{ quantity: 1, name: 'Atraxa', cardId: 1 }],
      'Commander Damage Notes': [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
    })
    expect(inCommander(deck, 'Atraxa', 1)).toBe(true)
    expect(inCommander(deck, 'Sol Ring', 2)).toBe(false)
  })

  test('set-commander on a line in a "Command Zone" section records nothing: it is there', () => {
    const tx = deckTx(deckOf({ 'Command Zone': [{ quantity: 1, name: 'Atraxa', cardId: 1 }] }))
    expect(setDeckCommander(tx, 'Atraxa', 1, true)).toEqual({ kind: 'unchanged' })
    expect(tx.changes).toEqual([])
  })

  test('set-commander on a line in a "Commander Damage Notes" section is recorded and moves it', () => {
    const tx = deckTx(
      deckOf({
        Commander: [{ quantity: 1, name: 'Atraxa', cardId: 1 }],
        'Commander Damage Notes': [{ quantity: 1, name: 'Sol Ring', cardId: 2 }],
      }),
    )
    expect(setDeckCommander(tx, 'Sol Ring', 2, true).kind).toBe('recorded')
    expect(DECK.findSection(tx.data, 'Sol Ring', 2)).toBe('Commander')
    expectModelInvariants(tx.state, DECK)
  })

  test('set-commander from the second of two Main lines names that line', () => {
    const tx = deckTx(commanderDeck())
    setDeckCommander(tx, 'Atraxa', 4, true)
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'set-commander', cardName: 'Atraxa', cardId: 4 },
    ])
  })

  test('unset-commander on the second of two Commander lines names that line', () => {
    const tx = deckTx(commanderDeck())
    setDeckCommander(tx, 'Atraxa', 5, false)
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'unset-commander', cardName: 'Atraxa', cardId: 5 },
    ])
  })

  test('a line already where it is asked to go records nothing', () => {
    const tx = deckTx(commanderDeck())
    expect(setDeckCommander(tx, 'Atraxa', 1, true)).toEqual({ kind: 'unchanged' })
    expect(setDeckCommander(tx, 'Atraxa', 3, false)).toEqual({ kind: 'unchanged' })
    expect(tx.changes).toEqual([])
  })

  test('a tile with no id is refused', () => {
    const tx = deckTx(commanderDeck())
    expect(setDeckCommander(tx, 'Atraxa', undefined, true)).toEqual(NO_LINE)
    expect(tx.changes).toEqual([])
  })

  test('a gone id records nothing', () => {
    const tx = deckTx(commanderDeck())
    expect(setDeckCommander(tx, 'Atraxa', 9, true).kind).toBe('refused')
    expect(tx.changes).toEqual([])
  })
})

describe('setDeckLabel', () => {
  test('the override is the minimal one under the deck’s default, and restoring it cancels', () => {
    const tx = deckTx(deckOf({ Main: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] }), ['proxy'])
    expect(setDeckLabel(tx, 'Sol Ring', 1, []).kind).toBe('recorded')
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'set-label', cardName: 'Sol Ring', labels: ['no-proxy'], cardId: 1 },
    ])
    expect(setDeckLabel(tx, 'Sol Ring', 1, 'default').kind).toBe('cancelled')
    expect(tx.changes).toEqual([])
  })

  test('a gone id records nothing', () => {
    const tx = deckTx(twoBolts())
    expect(setDeckLabel(tx, 'Lightning Bolt', 9, ['proxy']).kind).toBe('refused')
    expect(tx.changes).toEqual([])
  })
})
