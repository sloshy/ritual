import { describe, expect, test } from 'bun:test'
import type { Card } from '../../src/card/card'
import type { CardArtMap } from '../../src/list/card-art'
import type { CardLabel } from '../../src/card/card-labels'
import type { DeckData } from '../../src/list/deck'
import { applyChangeToDeck } from '../../src/changes/deck-changes'
import {
  combineIdenticalDeckLines,
  deckCombineEvents,
  deckCombineRenumbers,
} from '../../src/changes/deck-combine'

const C19 = { set: 'c19', collectorNumber: '221' }
const LTC = { set: 'ltc', collectorNumber: '284', finish: 'foil' as const }

function deckOf(main: Card[], sideboard: Card[] = []): DeckData {
  return {
    name: 'Test',
    sections: [
      { name: 'Main', cards: main },
      ...(sideboard.length > 0 ? [{ name: 'Sideboard', cards: sideboard }] : []),
    ],
  }
}

/** Each line as `[id, quantity]`, per section — the shape a combine changes. */
function shape(deck: DeckData): [number | undefined, number][][] {
  return deck.sections.map((s) => s.cards.map((c) => [c.cardId, c.quantity]))
}

const combine = (deck: DeckData, art?: CardArtMap, listLabels?: CardLabel[]) =>
  combineIdenticalDeckLines(deck, { listLabels, art })

describe('combineIdenticalDeckLines', () => {
  test('folds identical lines into the first, summing quantities', () => {
    const deck = deckOf([
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
      { quantity: 1, name: 'Lightning Bolt', cardId: 2 },
      { quantity: 2, name: 'Sol Ring', ...LTC, cardId: 3 },
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 4 },
    ])
    const { deck: combined, combines } = combine(deck)
    expect(shape(combined)).toEqual([
      [
        [1, 4],
        [2, 1],
      ],
    ])
    expect(combines.map((c) => [c.foldedId, c.survivorId])).toEqual([
      [3, 1],
      [4, 1],
    ])
    expect(deckCombineRenumbers(combines)).toEqual(
      new Map([
        [3, 1],
        [4, 1],
      ]),
    )
    // The input is never mutated: the survivor's quantity is summed on a copy.
    expect(shape(deck)).toEqual([
      [
        [1, 1],
        [2, 1],
        [3, 2],
        [4, 1],
      ],
    ])
  })

  test('returns the deck itself when nothing combines', () => {
    const deck = deckOf([
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
      { quantity: 1, name: 'Sol Ring', ...C19, cardId: 2 },
      { quantity: 1, name: 'Sol Ring', ...LTC, labels: ['proxy'], cardId: 3 },
      { quantity: 1, name: 'Sol Ring', ...LTC, tags: ['ramp'], cardId: 4 },
      { quantity: 1, name: 'Sol Ring', ...LTC, finish: 'nonfoil', cardId: 5 },
      { quantity: 1, name: 'Sol Ring', ...LTC, condition: 'LP', cardId: 6 },
    ])
    const result = combine(deck)
    expect(result.combines).toEqual([])
    expect(result.deck).toBe(deck)
  })

  test('combines only within a section', () => {
    const deck = deckOf(
      [{ quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 }],
      [{ quantity: 1, name: 'Sol Ring', ...LTC, cardId: 2 }],
    )
    expect(combine(deck).combines).toEqual([])
  })

  test('a note only the later line carries moves to the survivor', () => {
    const input = deckOf([
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
      { quantity: 1, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 2 },
    ])
    const moved = combine(input)
    expect(moved.deck.sections[0]!.cards).toMatchObject([
      { cardId: 1, quantity: 2, note: 'signed' },
    ])
    expect(moved.combines[0]!.movedNote).toBe('signed')
    expect(input.sections[0]!.cards[0]!.note).toBeUndefined()
  })

  test('lines whose notes differ stay apart', () => {
    const kept = combine(
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 2 },
        { quantity: 1, name: 'Sol Ring', ...LTC, note: 'altered', cardId: 3 },
      ]),
    )
    expect(shape(kept.deck)).toEqual([
      [
        [1, 2],
        [3, 1],
      ],
    ])
    expect(kept.combines[0]!.movedNote).toBeUndefined()
  })

  test('differing art keeps lines apart; art only one line carries does not', () => {
    const art: CardArtMap = new Map([
      [2, { url: 'https://example.com/a.png' }],
      [3, { url: 'https://example.com/b.png' }],
    ])
    const { deck: combined, combines } = combine(
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 2 },
        // Judged against the art &1 took over from &2, so it stays apart.
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 3 },
      ]),
      art,
    )
    expect(shape(combined)).toEqual([
      [
        [1, 2],
        [3, 1],
      ],
    ])
    expect(deckCombineRenumbers(combines)).toEqual(new Map([[2, 1]]))
  })

  test('art the survivor alone carries, or both carry alike, does not keep lines apart', () => {
    const ref = { url: 'https://example.com/a.png' }
    const { deck: combined, combines } = combine(
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 2 },
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 3 },
      ]),
      new Map([
        [1, ref],
        [3, { ...ref }],
      ]),
    )
    expect(shape(combined)).toEqual([[[1, 3]]])
    expect(combines).toHaveLength(2)
  })

  test("lines are compared by effective labels against the deck's default", () => {
    // In a proxy-default deck, a redundant `[proxy]` is the same labels as none.
    const deck = deckOf([
      { quantity: 1, name: 'Sol Ring', ...LTC, labels: ['proxy'], cardId: 1 },
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 2 },
    ])
    expect(shape(combine(deck, undefined, ['proxy']).deck)).toEqual([[[1, 2]]])
    expect(combine(deck).combines).toEqual([])
  })

  test('lines without an id are left alone', () => {
    const deck = deckOf([
      { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
      { quantity: 1, name: 'Sol Ring', ...LTC },
    ])
    expect(combine(deck).combines).toEqual([])
  })
})

describe('deckCombineEvents', () => {
  test('replaying the events over the original deck gives the combined deck', () => {
    const deck = deckOf(
      [{ quantity: 1, name: 'Lightning Bolt', cardId: 5 }],
      [
        { quantity: 1, name: 'Sol Ring', ...LTC, tags: ['ramp'], cardId: 1 },
        { quantity: 2, name: 'Sol Ring', ...LTC, tags: ['ramp'], note: 'signed', cardId: 2 },
      ],
    )
    const { deck: combined, combines } = combine(deck)
    const events = deckCombineEvents(combines)
    expect(events.map((e) => [e.action, 'cardId' in e ? e.cardId : undefined])).toEqual([
      ['remove', 2],
      ['remove', 2],
      ['add', 1],
      ['add', 1],
      ['set-note', 1],
    ])
    expect(events[2]).toMatchObject({ board: 'Sideboard', section: 'Sideboard', tags: ['ramp'] })

    const replayed = events.reduce(
      (d, event) => applyChangeToDeck(d, event, { listLabels: undefined }),
      deck,
    )
    expect(replayed).toEqual(combined)
  })
})
