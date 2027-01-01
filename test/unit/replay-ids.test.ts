import type { LandingArt } from '../../src/changes/deck-changes'
import { describe, expect, test } from 'bun:test'
import type { ChangeEvent, ChangeInput } from '../../src/changes/change-event'
import type { DeckData } from '../../src/list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../../src/list/site-data'
import { collectDeckCardIds, collectExistingIds } from '../../src/card/card-id'
import {
  COLLECTION_ID_OPS,
  DECK_ID_OPS,
  WANTED_ID_OPS,
  replayAssigningIds,
  type IdReplayOps,
  type IdReplayResult,
} from '../../src/changes/replay-ids'
import { parseDeckText } from '../../src/importers/text-file'

let seq = 0
function event(change: ChangeInput): ChangeEvent {
  seq += 1
  return { id: `c${seq}`, timestamp: seq, ...change }
}

type AddFields = Partial<Extract<ChangeInput, { action: 'add' }>>

const add = (cardName: string, extra: AddFields = {}): ChangeEvent =>
  event({ ...extra, action: 'add', cardName })

const remove = (cardName: string, cardId: number): ChangeEvent =>
  event({ action: 'remove', cardName, cardId })

const FROM_BINDER = { type: 'collection', name: 'Binder' } as const

/** A copy of Lightning Bolt (LEA:161) arriving to pin a line, as the swap wizard sends it. */
const pin = (cardName: string, ids: { cardId?: number; replacesCardId: number }): ChangeEvent =>
  event({
    action: 'move-to',
    cardName,
    from: FROM_BINDER,
    set: 'lea',
    collectorNumber: '161',
    finish: 'nonfoil',
    ...ids,
  })

type ArriveFields = Omit<Partial<Extract<ChangeInput, { action: 'move-to' }>>, 'replacesCardId'>

/** A copy of Opt arriving from the binder. */
const arrive = (extra: ArriveFields = {}): ChangeEvent =>
  event({ action: 'move-to', cardName: 'Opt', from: FROM_BINDER, ...extra })

/** The `&N` each replayed change carries. */
const idsOf = (changes: readonly ChangeEvent[]): (number | undefined)[] =>
  changes.map((change) => ('cardId' in change ? change.cardId : undefined))

const wanted = (...ids: number[]): WantedListCardEntry[] =>
  ids.map((cardId, fileOrder) => ({
    name: `Card ${cardId}`,
    cardId,
    price: 0,
    fileOrder,
    section: 'Main',
    state: 'name-only',
  }))

const deck = (body: string): DeckData => parseDeckText(`# Test\n\n## Main\n${body}`, 'Test').deck

const deckIds = (data: DeckData): number[] => collectDeckCardIds(data).toSorted((a, b) => a - b)

describe('replayAssigningIds', () => {
  test('an add after a removal in the same batch takes the id the removal released', () => {
    const result = replayAssigningIds(
      wanted(1, 2, 3),
      [remove('Card 2', 2), add('Sol Ring')],
      WANTED_ID_OPS,
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([2, 2])
    expect(result.data.find((entry) => entry.name === 'Sol Ring')?.cardId).toBe(2)
  })

  test('several id-less adds take the free ids in ascending order', () => {
    const result = replayAssigningIds(
      wanted(1, 3),
      [add('Opt'), add('Ponder'), add('Brainstorm')],
      WANTED_ID_OPS,
    )
    expect(idsOf(result.changes)).toEqual([2, 4, 5])
  })

  test('a move-to without an id lands on the smallest free id', () => {
    const arrival = event({ action: 'move-to', cardName: 'Sol Ring', from: FROM_BINDER })
    const result = replayAssigningIds(wanted(1, 2), [remove('Card 1', 1), arrival], WANTED_ID_OPS)
    expect(idsOf(result.changes)).toEqual([1, 1])
  })

  test('on a deck, a client id naming a live line is kept and draws nothing', () => {
    // A printing the name-only line does not match, so the merge probe would
    // not fold it: only the id lands it on `&3` (the reducer's id-first rule).
    const result = replayAssigningIds(
      deck('1 Opt &3\n'),
      [
        add('Opt', { cardId: 3, set: 'm21', collectorNumber: '59', section: 'Main' }),
        add('Ponder', { section: 'Main' }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([3, 1])
    expect(deckIds(result.data)).toEqual([1, 3])
    expect(result.data.sections[0]?.cards.find((card) => card.cardId === 3)?.quantity).toBe(2)
  })

  describe('a move-to naming a live deck line', () => {
    const land = (over: ArriveFields, art?: LandingArt): IdReplayResult<DeckData> =>
      replayAssigningIds(deck('1 Opt &3\n'), [arrive({ cardId: 3, ...over })], DECK_ID_OPS, {
        listLabels: [],
        art,
      })

    test('joins it when it brings the same card', () => {
      expect(idsOf(land({}).changes)).toEqual([3])
    })

    test.each<[string, ArriveFields]>([
      ['another note', { note: 'signed' }],
      ['another label', { labels: ['proxy'] }],
      ['another printing', { set: 'dom', collectorNumber: '60' }],
    ])('takes a line of its own when it brings %s', (_, over) => {
      const result = land(over)
      expect(result.unmatched).toEqual([])
      expect(idsOf(result.changes)).toEqual([1])
      expect(deckIds(result.data)).toEqual([1, 3])
    })

    test('takes a line of its own when it wears other art', () => {
      const art: LandingArt = { onLine: () => undefined, onArrival: () => ({ file: 'opt.png' }) }
      expect(idsOf(land({}, art).changes)).toEqual([1])
    })
  })

  test('art follows the lines a batch makes: a plain copy does not join one started by a worn copy', () => {
    const from = (sourceCardId: number): ChangeEvent => arrive({ sourceCardId })
    const result = replayAssigningIds(deck(''), [from(1), from(2), from(1)], DECK_ID_OPS, {
      listLabels: [],
      art: {
        onLine: () => undefined,
        onArrival: (change) =>
          change.action === 'move-to' && change.sourceCardId === 1
            ? { file: 'opt.png' }
            : undefined,
      },
    })
    expect(idsOf(result.changes)).toEqual([1, 2, 1])
  })

  test('a deck copy that merges onto a line takes its id and draws none', () => {
    const result = replayAssigningIds(
      deck('1 Lightning Bolt &1\n2 Counterspell &2\n1 Opt &3\n'),
      [
        remove('Counterspell', 2),
        remove('Counterspell', 2),
        // Folds onto the Opt line: no new line, so no id drawn.
        add('Opt', { section: 'Main' }),
        add('Ponder', { section: 'Main' }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([2, 2, 3, 2])
    expect(deckIds(result.data)).toEqual([1, 2, 3])
  })

  test('a copy merging onto a deck line with no id is stamped with none', () => {
    const base = deck('1 Opt\n')
    expect(collectDeckCardIds(base)).toEqual([])
    const result = replayAssigningIds(
      base,
      [add('Opt', { cardId: -1, section: 'Main' })],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(idsOf(result.changes)).toEqual([undefined])
    expect(result.resolved.has(-1)).toBe(true)
    expect(result.resolved.get(-1)).toBeUndefined()
  })

  test('a deck decrement releases its id only when the last copy goes', () => {
    const result = replayAssigningIds(
      deck('2 Sol Ring &1\n1 Opt &2\n'),
      [
        remove('Sol Ring', 1),
        add('Ponder', { section: 'Main' }),
        remove('Sol Ring', 1),
        add('Brainstorm', { section: 'Main' }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([1, 3, 1, 1])
    expect(deckIds(result.data)).toEqual([1, 2, 3])
  })

  test('a placeholder id is resolved, and later changes naming it follow', () => {
    const result = replayAssigningIds(
      wanted(1, 2),
      [
        remove('Card 1', 1),
        add('Sol Ring', { cardId: -1 }),
        event({ action: 'set-note', cardName: 'Sol Ring', cardId: -1, note: 'mine' }),
      ],
      WANTED_ID_OPS,
      {},
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([1, 1, 1])
    expect(result.resolved.get(-1)).toBe(1)
    expect(result.data.find((entry) => entry.name === 'Sol Ring')?.note).toBe('mine')
  })

  test('a change naming a placeholder before its line exists is a miss, and reaches no line of the name', () => {
    const result = replayAssigningIds(
      wanted(1),
      [
        event({ action: 'set-note', cardName: 'Card 1', cardId: -1, note: 'early' }),
        add('Sol Ring', { cardId: -1 }),
      ],
      WANTED_ID_OPS,
      {},
    )
    expect(result.unmatched).toMatchObject([
      { change: { action: 'set-note' }, reason: 'no-target' },
    ])
    expect(result.data[0]?.note).toBeUndefined()
    expect(idsOf(result.changes.slice(1))).toEqual([2])
  })

  test('a line-creating change that misses resolves nothing, and its id is not spent', () => {
    // The split pin names a line the deck does not hold, so it lands nowhere.
    const result = replayAssigningIds(
      deck('1 Opt &1\n'),
      [
        pin('Lightning Bolt', { cardId: -1, replacesCardId: 99 }),
        event({ action: 'set-note', cardName: 'Opt', cardId: -1, note: 'x' }),
        add('Ponder', { section: 'Main' }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched.map((item) => item.change.action)).toEqual(['move-to', 'set-note'])
    expect(result.resolved.has(-1)).toBe(false)
    expect(result.changes[1]).not.toHaveProperty('cardId')
    expect(idsOf(result.changes.slice(2))).toEqual([2])
  })

  test('a pin whose replacesCardId is a placeholder is re-aimed at the line the batch created', () => {
    const result = replayAssigningIds(
      deck('1 Opt &1\n'),
      [
        add('Lightning Bolt', { cardId: -1, section: 'Main' }),
        pin('Lightning Bolt', { cardId: -1, replacesCardId: -1 }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(result.changes[1]).toMatchObject({ cardId: 2, replacesCardId: 2 })
    expect(deckIds(result.data)).toEqual([1, 2])
  })

  test('an id-less deck split pin is left id-less, and the reducer refuses it', () => {
    const result = replayAssigningIds(
      deck('2 Lightning Bolt &1\n'),
      [pin('Lightning Bolt', { replacesCardId: 1 })],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.changes[0]).not.toHaveProperty('cardId')
    expect(result.unmatched).toHaveLength(1)
  })

  test('a split pin that takes a line’s last copy frees its id for a later add', () => {
    const result = replayAssigningIds(
      deck('1 Lightning Bolt &1\n1 Opt &2\n'),
      [
        pin('Lightning Bolt', { cardId: -1, replacesCardId: 1 }),
        add('Ponder', { section: 'Main' }),
      ],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([3, 1])
    expect(deckIds(result.data)).toEqual([1, 2, 3])
  })

  test('a collection pin converts its entry in place and is logged with that entry’s id', () => {
    const entry: CollectionCardEntry = {
      name: 'Lightning Bolt',
      set: '',
      collectorNumber: '',
      finish: 'nonfoil',
      condition: 'NM',
      price: 0,
      fileOrder: 0,
      section: 'Main',
      cardId: 1,
    }
    const result = replayAssigningIds(
      [entry],
      [pin('Lightning Bolt', { cardId: 7, replacesCardId: 1 }), add('Opt')],
      COLLECTION_ID_OPS,
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([1, 2])
    expect(result.data[0]).toMatchObject({ cardId: 1, set: 'lea', collectorNumber: '161' })
  })

  test('a move-from earlier in the batch releases its line’s id', () => {
    const departure = event({
      action: 'move-from',
      cardName: 'Card 1',
      cardId: 1,
      to: { type: 'collection', name: 'Binder' },
    })
    const result = replayAssigningIds(wanted(1, 2), [departure, add('Sol Ring')], WANTED_ID_OPS)
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([1, 1])
  })

  test('a wanted list lands a pin as an arrival, on a free id', () => {
    const result = replayAssigningIds(
      wanted(1, 2),
      [pin('Card 1', { replacesCardId: 1 })],
      WANTED_ID_OPS,
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([3])
    expect(collectExistingIds(result.data)).toEqual([1, 2, 3])
  })

  test('the list’s default labels reach the merge probe', () => {
    // A plain copy's effective labels are the deck default: with `proxy` as the
    // default it folds onto the `[proxy]` line; with none it starts its own.
    const base = (): DeckData => deck('1 Opt [proxy] &1\n')
    const proxied = replayAssigningIds(base(), [add('Opt', { section: 'Main' })], DECK_ID_OPS, {
      listLabels: ['proxy'],
    })
    expect(idsOf(proxied.changes)).toEqual([1])
    const plain = replayAssigningIds(base(), [add('Opt', { section: 'Main' })], DECK_ID_OPS, {
      listLabels: [],
    })
    expect(idsOf(plain.changes)).toEqual([2])
  })

  test('a plain add that misses gives its drawn id back', () => {
    // No reducer refuses a plain add today; this one stands in for any miss.
    const refusing: IdReplayOps<WantedListCardEntry[]> = {
      ...WANTED_ID_OPS,
      apply: (data, change, options) => {
        if ('cardName' in change && change.cardName === 'Refused') {
          options?.onMiss?.('not-applicable')
          return data
        }
        return WANTED_ID_OPS.apply(data, change, options)
      },
    }
    const result = replayAssigningIds(wanted(1), [add('Refused'), add('Opt')], refusing)
    expect(result.unmatched).toHaveLength(1)
    expect(idsOf(result.changes)).toEqual([2, 2])
  })

  test('a split pin merging onto a line with no id lands there, id-less', () => {
    const base = deck('2 Lightning Bolt &1\n1 Lightning Bolt (LEA:161)\n')
    const result = replayAssigningIds(
      base,
      [pin('Lightning Bolt', { cardId: -1, replacesCardId: 1 })],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(result.changes[0]).not.toHaveProperty('cardId')
    const printed = result.data.sections[0]?.cards.find((card) => card.set === 'lea')
    expect(printed?.quantity).toBe(2)
  })

  test('a missed in-place collection pin forgets the placeholder it resolved', () => {
    const result = replayAssigningIds(
      [],
      [
        pin('Lightning Bolt', { cardId: -1, replacesCardId: 9 }),
        event({ action: 'set-note', cardName: 'Lightning Bolt', cardId: -1, note: 'x' }),
      ],
      COLLECTION_ID_OPS,
      {},
    )
    expect(result.resolved.has(-1)).toBe(false)
    expect(result.changes[1]).not.toHaveProperty('cardId')
  })

  test('a client’s id-less split pin that merges is stamped with the line’s id', () => {
    const result = replayAssigningIds(
      deck('2 Lightning Bolt &1\n1 Lightning Bolt (LEA:161) &2\n'),
      [pin('Lightning Bolt', { replacesCardId: 1 })],
      DECK_ID_OPS,
      { listLabels: [] },
    )
    expect(result.unmatched).toEqual([])
    expect(idsOf(result.changes)).toEqual([2])
    expect(result.data.sections[0]?.cards.map((card) => [card.cardId, card.quantity])).toEqual([
      [1, 1],
      [2, 2],
    ])
  })
})

test('kept placeholders stay on the lines a batch starts, and its later changes find them', () => {
  const result = replayAssigningIds(
    deck('1 Opt &4\n'),
    [
      // Folds onto the line there is, and takes its id.
      add('Opt', { cardId: -1 }),
      add('Ponder', { cardId: -2, section: 'Main' }),
      add('Ponder', { cardId: -2, section: 'Main' }),
      event({ action: 'set-note', cardName: 'Ponder', cardId: -2, note: 'mine' }),
    ],
    DECK_ID_OPS,
    { listLabels: [], keepPlaceholders: true },
  )
  expect(result.unmatched).toEqual([])
  expect(idsOf(result.changes)).toEqual([4, -2, -2, -2])
  expect(result.data.sections[0]?.cards).toMatchObject([
    { name: 'Opt', quantity: 2, cardId: 4 },
    { name: 'Ponder', quantity: 2, cardId: -2, note: 'mine' },
  ])
})

test('a kept placeholder whose line left is not given to a second line', () => {
  const result = replayAssigningIds(
    deck(''),
    [
      add('Opt', { cardId: -1, section: 'Main' }),
      remove('Opt', -1),
      add('Opt', { cardId: -1, section: 'Main' }),
      event({ action: 'set-note', cardName: 'Opt', cardId: -1, note: 'second' }),
    ],
    DECK_ID_OPS,
    { listLabels: [], keepPlaceholders: true },
  )
  expect(result.unmatched).toEqual([])
  expect(idsOf(result.changes)).toEqual([-1, -1, -2, -2])
  expect(result.data.sections[0]?.cards).toMatchObject([{ cardId: -2, note: 'second' }])
})

test('a collection pin on a kept placeholder converts that line', () => {
  const result = replayAssigningIds(
    [] as CollectionCardEntry[],
    [
      add('Opt', { cardId: -1, set: 'xln', collectorNumber: '65' }),
      pin('Opt', { cardId: -2, replacesCardId: -1 }),
    ],
    COLLECTION_ID_OPS,
    { keepPlaceholders: true },
  )
  expect(result.unmatched).toEqual([])
  expect(result.data).toMatchObject([{ cardId: -1, set: 'lea', collectorNumber: '161' }])
})

describe('an arrival under strictIds may not choose its number', () => {
  const strict = { strictIds: true, listLabels: [] } as const
  const misses = (result: IdReplayResult<unknown>): string[] =>
    result.unmatched.map(({ reason }) => reason)

  test.each<[string, string, ChangeEvent]>([
    ['an add no line answers to', '', add('Opt', { cardId: 7 })],
    ['an add naming another card’s line', '1 Ponder &7\n', add('Opt', { cardId: 7 })],
    ['a moved copy no line answers to', '', arrive({ cardId: 7 })],
    ['a moved copy naming another card’s line', '1 Ponder &7\n', arrive({ cardId: 7 })],
    [
      'a split naming another card’s line',
      '2 Lightning Bolt &1\n1 Opt &7\n',
      pin('Lightning Bolt', { cardId: 7, replacesCardId: 1 }),
    ],
  ])('deck: %s is refused and changes nothing', (_, body, change) => {
    const result = replayAssigningIds(deck(body), [change], DECK_ID_OPS, strict)
    expect(misses(result)).toEqual(['not-its-line'])
    expect(result.data).toEqual(deck(body))
  })

  test('deck: a moved copy that differs from the line of its card starts a line', () => {
    const change = arrive({ cardId: 3, note: 'signed' })
    const result = replayAssigningIds(deck('1 Opt &3\n'), [change], DECK_ID_OPS, strict)
    expect(result.unmatched).toEqual([])
    expect(deckIds(result.data)).toEqual([1, 3])
  })

  test('deck: a moved copy of the line’s own card that wears other art starts a line', () => {
    const art: LandingArt = { onLine: () => undefined, onArrival: () => ({ file: 'opt.png' }) }
    const options = { ...strict, art }
    const change = arrive({ cardId: 3 })
    const result = replayAssigningIds(deck('1 Opt &3\n'), [change], DECK_ID_OPS, options)
    expect(result.unmatched).toEqual([])
    expect(deckIds(result.data)).toEqual([1, 3])
  })

  test.each<[string, number]>([
    ['a free number', 9],
    ['the number of a line', 1],
  ])('flat lists: an arrival naming %s is refused', (_, cardId) => {
    const batch = [add('Opt', { cardId }), arrive({ cardId })]
    const onWanted = replayAssigningIds(wanted(1), batch, WANTED_ID_OPS, strict)
    expect(misses(onWanted)).toEqual(['not-its-line', 'not-its-line'])
    expect(onWanted.data).toEqual(wanted(1))
    const onCollection = replayAssigningIds([], batch, COLLECTION_ID_OPS, strict)
    expect(misses(onCollection)).toEqual(['not-its-line', 'not-its-line'])
  })

  test('a collection pin may name only the entry it converts', () => {
    const batch = (cardId?: number): ChangeEvent[] => [
      add('Opt', { cardId: -1, set: 'xln', collectorNumber: '65' }),
      pin('Opt', { cardId, replacesCardId: 1 }),
    ]
    const replay = (cardId?: number): IdReplayResult<CollectionCardEntry[]> =>
      replayAssigningIds([], batch(cardId), COLLECTION_ID_OPS, strict)
    expect(misses(replay(1))).toEqual([])
    expect(misses(replay())).toEqual([])
    expect(misses(replay(2))).toEqual(['not-its-line'])
  })
})

describe('strict placeholders', () => {
  const strict = { strictIds: true } as const
  const note = (cardName: string, cardId: number, text = 'x'): ChangeEvent =>
    event({ action: 'set-note', cardName, cardId, note: text })
  const misses = (result: IdReplayResult<unknown>): string[] =>
    result.unmatched.map(({ change }) => change.action)

  test('a reference before its line exists is a miss, never the card of that name', () => {
    const result = replayAssigningIds(
      wanted(1),
      [note('Card 1', -1), add('Card 1', { cardId: -1 })],
      WANTED_ID_OPS,
      strict,
    )
    expect(misses(result)).toEqual(['set-note'])
    expect(result.data[0]?.note).toBeUndefined()
  })

  test('a reference after its line left is a miss, even when a new line took the number', () => {
    const result = replayAssigningIds(
      wanted(1),
      [
        add('Opt', { cardId: -1 }),
        event({ action: 'remove', cardName: 'Opt', cardId: -1 }),
        add('Opt', { cardId: -2 }),
        note('Opt', -1),
      ],
      WANTED_ID_OPS,
      strict,
    )
    expect(misses(result)).toEqual(['set-note'])
    expect([...result.assigned]).toEqual([[-2, 2]])
    expect(result.data.find((entry) => entry.cardId === 2)?.note).toBeUndefined()
  })

  test('a placeholder whose line left can start another', () => {
    const result = replayAssigningIds(
      deck('1 Ponder &1\n'),
      [
        add('Opt', { cardId: -1 }),
        event({ action: 'remove', cardName: 'Opt', cardId: -1 }),
        add('Island', { cardId: -2 }),
        add('Opt', { cardId: -1 }),
      ],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect(misses(result)).toEqual([])
    expect([...result.assigned].toSorted()).toEqual([
      [-1, 3],
      [-2, 2],
    ])
  })

  test('a second copy under one placeholder joins a deck line and is a miss on a flat list', () => {
    const batch = [add('Opt', { cardId: -1 }), add('Opt', { cardId: -1 })]
    const onDeck = replayAssigningIds(deck(''), batch, DECK_ID_OPS, { listLabels: [], ...strict })
    expect(misses(onDeck)).toEqual([])
    expect(onDeck.data.sections[0]?.cards).toMatchObject([{ name: 'Opt', quantity: 2, cardId: 1 }])
    expect(misses(replayAssigningIds(wanted(), batch, WANTED_ID_OPS, strict))).toEqual(['add'])
  })

  test('an edit or a removal naming an &N no line carries is a miss, never another copy of the card', () => {
    const list = deck('1 Opt {signed} &1\n1 Opt (XLN:65) &6\n')
    const gone = [
      event({ action: 'remove', cardName: 'Opt', cardId: 6 }),
      event({ action: 'remove', cardName: 'Opt', cardId: 6 }),
      event({ action: 'set-finish', cardName: 'Opt', cardId: 6, finish: 'foil' }),
      event({ action: 'move-from', cardName: 'Opt', cardId: 9, to: FROM_BINDER }),
    ]
    const held = replayAssigningIds(list, gone, DECK_ID_OPS, { listLabels: [], ...strict })
    expect(misses(held)).toEqual(['remove', 'set-finish', 'move-from'])
    expect(held.data.sections[0]?.cards).toMatchObject([{ cardId: 1, quantity: 1 }])
    // A removal that leaves copies keeps its line there for the next change.
    const two = replayAssigningIds(
      deck('2 Opt &1\n'),
      [
        event({ action: 'remove', cardName: 'Opt', cardId: 1 }),
        event({ action: 'remove', cardName: 'Opt', cardId: 1 }),
      ],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect(misses(two)).toEqual([])
  })

  test('a pin naming a placeholder with no line is a miss', () => {
    const result = replayAssigningIds(
      deck('1 Opt &1\n'),
      [pin('Opt', { cardId: -2, replacesCardId: -1 })],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect(misses(result)).toEqual(['move-to'])
  })

  test('a copy under a placeholder starts its own line, so an edit never reaches an identical one', () => {
    const result = replayAssigningIds(
      deck('1 Opt &4\n'),
      [add('Opt', { cardId: -1 }), note('Opt', -1)],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect([...result.assigned]).toEqual([[-1, 1]])
    expect(result.data.sections[0]?.cards).toMatchObject([
      { cardId: 4, quantity: 1, note: undefined },
      { cardId: 1, quantity: 1, note: 'x' },
    ])
  })

  describe('a collection pin converts its own line', () => {
    const entry = (name: string, cardId: number): CollectionCardEntry => ({
      name,
      cardId,
      set: 'lea',
      collectorNumber: '1',
      finish: 'nonfoil',
      condition: 'NM',
      language: 'en',
      price: 0,
      fileOrder: cardId,
      section: 'Main',
    })
    const bolt = (cardId: number): ChangeEvent =>
      add('Bolt', { cardId, set: 'lea', collectorNumber: '161' })
    const replay = (changes: readonly ChangeEvent[]): IdReplayResult<CollectionCardEntry[]> =>
      replayAssigningIds([entry('Opt', 1)], changes, COLLECTION_ID_OPS, strict)

    test('so a placeholder naming another line is a miss', () => {
      const result = replay([bolt(-1), pin('Opt', { cardId: -1, replacesCardId: 1 })])
      expect(misses(result)).toEqual(['move-to'])
    })

    test('and a free placeholder, or one whose line left, names it', () => {
      const result = replay([
        bolt(-1),
        event({ action: 'remove', cardName: 'Bolt', cardId: -1 }),
        pin('Opt', { cardId: -1, replacesCardId: 1 }),
        note('Opt', -1, 'pinned'),
      ])
      expect(misses(result)).toEqual([])
      expect([...result.assigned]).toEqual([[-1, 1]])
      expect(result.data).toMatchObject([{ cardId: 1, collectorNumber: '161', note: 'pinned' }])
    })
  })

  test('a moved copy that is another card than its placeholder’s deck line gets a line of its own', () => {
    const result = replayAssigningIds(
      deck(''),
      [add('Opt', { cardId: -1 }), arrive({ cardId: -1, note: 'signed' })],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect(misses(result)).toEqual([])
    expect(result.data.sections[0]?.cards).toMatchObject([
      { cardId: 1, quantity: 1 },
      { cardId: 2, quantity: 1, note: 'signed' },
    ])
    expect(result.assigned).toEqual(new Map([[-1, 1]]))
  })

  test.each([
    ['an &N', 3, '1 Opt &3\n', []],
    ['a placeholder', -1, '', [add('Opt', { cardId: -1 })]],
  ] as const)(
    'a copy kept apart from the line %s names is meant by it once that line is gone',
    (_, named, body, before) => {
      const signed = arrive({ cardId: named, note: 'signed' })
      const first = replayAssigningIds(
        deck(body),
        [...before, signed, note('Opt', named, 'x')],
        DECK_ID_OPS,
        { listLabels: [], ...strict },
      )
      expect(first.unmatched).toEqual([])
      expect(first.data.sections[0]?.cards.map((card) => card.note)).toEqual(['x', 'signed'])
      expect(first.apart).toHaveLength(1)

      const after = replayAssigningIds(
        deck(body),
        [...before, signed, signed, remove('Opt', named), note('Opt', named, 'x'), signed],
        DECK_ID_OPS,
        { listLabels: [], ...strict },
      )
      expect(after.unmatched).toEqual([])
      // The last copy no longer matches the line, whose note has changed.
      expect(after.data.sections[0]?.cards).toMatchObject([
        { quantity: 2, note: 'x' },
        { quantity: 1, note: 'signed' },
      ])
    },
  )

  test('a copy kept apart never merges onto a third line, which its client would not look at', () => {
    const result = replayAssigningIds(
      deck('1 Opt &1\n1 Opt {signed} &2\n'),
      [arrive({ cardId: 1, note: 'signed' })],
      DECK_ID_OPS,
      { listLabels: [], ...strict },
    )
    expect(result.data.sections[0]?.cards.map((card) => [card.cardId, card.quantity])).toEqual([
      [1, 1],
      [2, 1],
      [3, 1],
    ])
    expect(result.apart).toEqual([{ named: 1, cardId: 3 }])
  })

  test('an edit naming a line the batch removed does not reach the card that took its number', () => {
    const result = replayAssigningIds(
      wanted(1),
      [remove('Card 1', 1), add('Opt', { cardId: -1 }), note('Opt', 1)],
      WANTED_ID_OPS,
      strict,
    )
    expect(misses(result)).toEqual(['set-note'])
    expect(result.data[0]?.note).toBeUndefined()
  })

  test('a copy refused by its placeholder’s line gets a placeholder of its own when they are kept', () => {
    const result = replayAssigningIds(
      deck(''),
      [add('Opt', { cardId: -1 }), arrive({ cardId: -1, note: 'signed' })],
      DECK_ID_OPS,
      { listLabels: [], ...strict, keepPlaceholders: true },
    )
    expect(result.data.sections[0]?.cards.map((card) => [card.cardId, card.note])).toEqual([
      [-1, undefined],
      [-2, 'signed'],
    ])
  })

  test('copies of one source line share a placeholder’s line though its art cannot be read', () => {
    const art: LandingArt = { onLine: () => undefined, onArrival: () => 'unknown' }
    const land = (sources: readonly number[]): IdReplayResult<DeckData> =>
      replayAssigningIds(
        deck(''),
        sources.map((sourceCardId) => arrive({ cardId: -1, sourceCardId })),
        DECK_ID_OPS,
        { listLabels: [], ...strict, art },
      )
    expect(misses(land([4, 4]))).toEqual([])
    expect(land([4, 4]).data.sections[0]?.cards).toMatchObject([{ cardId: 1, quantity: 2 }])
    // Another line's copy may wear other art: a line of its own, not a refused save.
    expect(misses(land([4, 5]))).toEqual([])
    expect(land([4, 5]).data.sections[0]?.cards).toMatchObject([
      { cardId: 1, quantity: 1 },
      { cardId: 2, quantity: 1 },
    ])
  })

  describe('art still to be written', () => {
    const lines = (changes: readonly ChangeEvent[], pendingArt: number[]): number[][] =>
      replayAssigningIds(deck('1 Opt &1\n'), changes, DECK_ID_OPS, {
        listLabels: [],
        ...strict,
        pendingArt,
      }).data.sections[0]!.cards.map((card) => [card.cardId!, card.quantity])

    test('a new copy about to wear art does not join an identical plain line', () => {
      expect(lines([add('Opt', { cardId: -1 })], [-1])).toEqual([
        [1, 1],
        [2, 1],
      ])
    })

    test('a plain copy does not join a line about to wear art, in the file or new', () => {
      expect(lines([add('Opt')], [1])).toEqual([
        [1, 1],
        [2, 1],
      ])
      const both = [add('Opt', { cardId: -1 }), add('Opt')]
      expect(lines(both, [1, -1])).toEqual([
        [1, 1],
        [2, 1],
        [3, 1],
      ])
    })

    test('a moved copy wearing art of its own keeps it on a line of its own', () => {
      const result = replayAssigningIds(deck('1 Opt &1\n'), [arrive({ cardId: 1 })], DECK_ID_OPS, {
        listLabels: [],
        ...strict,
        pendingArt: [1],
        art: { onLine: () => undefined, onArrival: () => ({ file: 'x.png' }) },
      })
      expect(idsOf(result.changes)).toEqual([2])
    })

    test('a copy naming such a line joins it', () => {
      expect(lines([arrive({ cardId: 1 })], [1])).toEqual([[1, 2]])
      expect(lines([add('Opt', { cardId: -1 }), arrive({ cardId: -1 })], [-1])).toEqual([
        [1, 1],
        [2, 2],
      ])
    })
  })

  test('random batches of valid edits keep every placeholder on its own line', () => {
    // A small deterministic generator, so a failure names the seed that made it.
    for (let seed = 1; seed <= 300; seed++) {
      let state = seed
      const next = (n: number): number => {
        state = (state * 48271) % 2147483647
        return state % n
      }
      const live = [1, 2, 3]
      const expected = new Map(live.map((id): [number, string] => [id, `Card ${id}`]))
      const batch: ChangeEvent[] = []
      let placeholder = 0
      for (let step = 0; step < 25; step++) {
        const id = live[next(Math.max(1, live.length))]
        const roll = next(3)
        if (roll === 0 || id === undefined) {
          placeholder -= 1
          live.push(placeholder)
          // Every new line shares one name, so a fall back to the name would show.
          expected.set(placeholder, 'Opt')
          batch.push(add('Opt', { cardId: placeholder }))
        } else if (roll === 1) {
          live.splice(live.indexOf(id), 1)
          batch.push(remove(expected.get(id)!, id))
        } else {
          batch.push(note(expected.get(id)!, id, `note for ${id}`))
        }
      }
      const result = replayAssigningIds(wanted(1, 2, 3), batch, WANTED_ID_OPS, strict)
      expect({ seed, unmatched: result.unmatched }).toEqual({ seed, unmatched: [] })
      const ids = collectExistingIds(result.data)
      expect(new Set(ids).size).toBe(live.length)
      expect(idsOf(result.changes).every((id) => id !== undefined && id > 0)).toBe(true)
      expect([...result.assigned.keys()].toSorted()).toEqual(live.filter((id) => id < 0).toSorted())
      for (const id of live) {
        const entry = result.data.find((e) => e.cardId === (result.assigned.get(id) ?? id))
        expect(entry?.name).toBe(expected.get(id))
        if (entry?.note !== undefined) expect(entry.note).toBe(`note for ${id}`)
      }
    }
  })
})
