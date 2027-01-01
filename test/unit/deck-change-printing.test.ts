import { describe, expect, test } from 'bun:test'
import { applyDeckChangePrinting } from '../../src/editor/deck-config'
import { createEditTransaction } from '../../src/editor/edit-transaction'
import type { DeckData } from '../../src/list/deck'
import { DECK, deckLoad, stateOf, withoutStamps } from '../helpers/editor-model'
import { makeContextInfo } from '../test-utils'

/** Three proxy Sol Rings tagged Ramp, in the Sideboard, under `&1`. */
function proxyDeck(): DeckData {
  return {
    name: 'Proxies',
    sections: [
      {
        name: 'Sideboard',
        cards: [
          {
            quantity: 3,
            name: 'Sol Ring',
            set: 'c21',
            collectorNumber: '263',
            labels: ['proxy'],
            tags: ['Ramp'],
            cardId: 1,
          },
        ],
      },
    ],
  }
}

/** The tile of the deck's Sol Ring line. */
const SOL_RING_TILE = makeContextInfo({
  cardName: 'Sol Ring',
  cardIds: [1],
  quantity: 3,
  set: 'c21',
  collectorNumber: '263',
})

describe('applyDeckChangePrinting', () => {
  /**
   * A partial "change printing" on a deck line splits copies off into a fresh
   * line. Those copies are the same cards in a new printing, so they keep the
   * line's label override and tags — in the recorded events and in the data.
   */
  test('a partial split keeps the line’s override, tags and section', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    applyDeckChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 1,
      options: { set: 'lea', collectorNumber: '270' },
    })

    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'remove', cardName: 'Sol Ring', cardId: 1, labels: ['proxy'], tags: ['Ramp'] },
      {
        action: 'add',
        cardName: 'Sol Ring',
        set: 'lea',
        collectorNumber: '270',
        labels: ['proxy'],
        tags: ['Ramp'],
        section: 'Sideboard',
        cardId: -1,
      },
    ])
    // Both lines stay in the Sideboard the split came from.
    expect(tx.data.sections.map((s) => s.name)).toEqual(['Sideboard'])
    expect(
      tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set, c.labels, c.tags]),
    ).toEqual([
      [1, 2, 'c21', ['proxy'], ['Ramp']],
      [-1, 1, 'lea', ['proxy'], ['Ramp']],
    ])
  })

  test('changing every copy retargets the line in place with one set-printing', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    applyDeckChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 3,
      options: { set: 'lea', collectorNumber: '270' },
    })

    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'set-printing',
        cardName: 'Sol Ring',
        set: 'lea',
        collectorNumber: '270',
        cardId: 1,
      },
    ])
    // The line keeps its override and tags: only the printing moved.
    expect(
      tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set, c.labels, c.tags]),
    ).toEqual([[1, 3, 'lea', ['proxy'], ['Ramp']]])
  })

  test('a split of 2 of 3 copies carries the pick’s finish and language, set code lowercase', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    applyDeckChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 2,
      options: { set: 'LEA', collectorNumber: '270', finish: 'foil', language: 'ja' },
    })

    const added = {
      action: 'add',
      cardName: 'Sol Ring',
      set: 'lea',
      collectorNumber: '270',
      finish: 'foil',
      language: 'ja',
      labels: ['proxy'],
      tags: ['Ramp'],
      section: 'Sideboard',
      cardId: -1,
    }
    const removed = {
      action: 'remove',
      cardName: 'Sol Ring',
      cardId: 1,
      labels: ['proxy'],
      tags: ['Ramp'],
    }
    expect(withoutStamps(tx.changes)).toEqual([removed, removed, added, added])
    expect(
      tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set, c.finish, c.language]),
    ).toEqual([
      [1, 1, 'c21', undefined, undefined],
      [-1, 2, 'lea', 'foil', 'ja'],
    ])
  })

  test('a split to no specific printing takes the copies off and adds them name-only', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    expect(applyDeckChangePrinting(tx, { target: SOL_RING_TILE, count: 2, options: {} })).toBe(true)
    expect(tx.changes.map((c) => c.action)).toEqual(['remove', 'remove', 'add', 'add'])
    expect(tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set])).toEqual([
      [1, 1, 'c21'],
      [-1, 2, undefined],
    ])
  })

  test('the printing the tile already has changes nothing', () => {
    const state = stateOf<DeckData>(deckLoad(proxyDeck()))
    const tx = createEditTransaction(state, DECK)
    applyDeckChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 1,
      options: { set: 'c21', collectorNumber: '263' },
    })
    expect(tx.state).toBe(state)
  })

  test('a count below the line’s quantity splits, whatever the target says the tile holds', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    // Two of the line's three copies selected: the target says 2, confirmed at 2.
    const landed = applyDeckChangePrinting(tx, {
      target: { ...SOL_RING_TILE, quantity: 2 },
      count: 2,
      options: { set: 'lea', collectorNumber: '270' },
    })

    expect(landed).toBe(true)
    expect(tx.changes.map((c) => c.action)).toEqual(['remove', 'remove', 'add', 'add'])
    expect(tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set])).toEqual([
      [1, 1, 'c21'],
      [-1, 2, 'lea'],
    ])
  })

  test('a line that lost copies is changed whole when the count asks for what is left', () => {
    const tx = createEditTransaction(stateOf<DeckData>(deckLoad(proxyDeck())), DECK)
    expect(tx.removeCard('Sol Ring', { cardId: 1, labels: ['proxy'], tags: ['Ramp'] }).kind).toBe(
      'recorded',
    )
    // The tile still says three; two are left, and two are asked for.
    const landed = applyDeckChangePrinting(tx, {
      target: SOL_RING_TILE,
      count: 2,
      options: { set: 'lea', collectorNumber: '270' },
    })

    expect(landed).toBe(true)
    expect(tx.changes.map((c) => c.action)).toEqual(['remove', 'set-printing'])
    expect(tx.data.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.set])).toEqual([
      [1, 2, 'lea'],
    ])
  })

  // Pins the return contract: it passed before the line was read from the transaction.
  test('a line that is gone is refused', () => {
    const state = stateOf<DeckData>(deckLoad(proxyDeck()))
    const tx = createEditTransaction(state, DECK)
    const landed = applyDeckChangePrinting(tx, {
      target: { ...SOL_RING_TILE, cardIds: [9] },
      count: 1,
      options: { set: 'lea', collectorNumber: '270' },
    })

    expect(landed).toBe(false)
    expect(tx.state).toBe(state)
  })
})
