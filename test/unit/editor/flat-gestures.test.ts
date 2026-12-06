import { describe, expect, test } from 'bun:test'
import { collectionPrintingOf } from '../../../src/editor/collection-config'
import { createEditTransaction } from '../../../src/editor/edit-transaction'
import { artDisplay } from '../../../src/editor/editor-art'
import {
  addCopyOfEach,
  decrementFlatCard,
  firstHeldId,
  flatEntryOf,
  incrementFlatCard,
  moveFlatCopiesToList,
  removeAllOf,
  removeCopyOfEach,
  steppedCopyId,
} from '../../../src/editor/flat-gestures'
import type { CardArtRecord } from '../../../src/list/card-art'
import { addTagsTo, setTagsOn } from '../../../src/editor/card-tags-edit'
import { moveCardsToSection, setLanguageOn, toggleFoil } from '../../../src/editor/edit-gestures'
import { setLabelsForCards } from '../../../src/editor/collection-labels'
import { copyTargets } from '../../../src/editor/flat-list-controller'
import { NO_LINE } from '../../../src/editor/editor-model'
import type { CardLabel } from '../../../src/card/card-labels'
import type { MovePrinting } from '../../../src/list-view/printing-prompt'
import type { ListRef } from '../../../src/changes/change-event'
import {
  BINDER,
  FLAT,
  RING,
  expectDataIsReplay,
  expectModelInvariants,
  flatEntries,
  flatLoad,
  stateOf,
  wantedLoad,
  withoutStamps,
  WANTED,
  type FlatData,
  type WantedData,
} from '../../helpers/editor-model'

/** The flat gestures: each entry is read from the transaction by its `&N`. */

/** A move that takes each entry's own printing. */
const OWN: MovePrinting = { kind: 'own' }

const binderTx = (
  entries: FlatData,
  extra: { customArt?: CardArtRecord; labels?: readonly CardLabel[] } = {},
) =>
  createEditTransaction(stateOf<FlatData, FlatData[number]>(flatLoad(entries, extra), FLAT), FLAT)

/** Two copies of Lightning Bolt (`&1` LEA, `&2` M10 foil, tagged, `[proxy]`) and Sol Ring `&3`. */
const twoBolts = (): FlatData =>
  flatEntries(
    { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
    {
      name: 'Lightning Bolt',
      set: 'm10',
      collectorNumber: '146',
      finish: 'foil',
      cardId: 2,
      tags: ['Burn'],
      labels: ['proxy'],
    },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 },
  )

const bolt = (cardId: number | undefined) => ({ cardName: 'Lightning Bolt', cardId })

/** Bolt `&1` (LEA), then an id-less Bolt (M10) and an id-less Sol Ring. */
const idlessBehindIdBolt = (): FlatData =>
  flatEntries(
    { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
    { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146' },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263' },
  )

describe('flatEntryOf', () => {
  test('an id names its entry only while it is a copy of the card', () => {
    const entries = twoBolts()
    expect(flatEntryOf(entries, bolt(2))?.set).toBe('m10')
    expect(flatEntryOf(entries, bolt(3))).toBeUndefined()
    expect(flatEntryOf(entries, bolt(9))).toBeUndefined()
  })

  test('without an id, no entry, whatever entries the name has', () => {
    const entries = idlessBehindIdBolt()
    expect(flatEntryOf(entries, bolt(undefined))).toBeUndefined()
    expect(flatEntryOf(entries, { cardName: 'Sol Ring', cardId: undefined })).toBeUndefined()
  })
})

describe('a tile without an id is not edited', () => {
  // Sol Ring is alone of its name; the id-less Bolt sits beside Bolt `&1`.
  for (const cardName of ['Sol Ring', 'Lightning Bolt']) {
    test(`every gesture on ${cardName} is refused and records nothing`, () => {
      const tx = binderTx(idlessBehindIdBolt())
      const before = tx.state
      const ref = { cardName, cardId: undefined }
      const target = { cardName, card: null, cardIds: [], quantity: 1 }
      expect(incrementFlatCard(tx, ref, collectionPrintingOf)).toEqual(NO_LINE)
      expect(decrementFlatCard(tx, ref, collectionPrintingOf)).toEqual(NO_LINE)
      expect(toggleFoil(tx, cardName, undefined)).toEqual(NO_LINE)
      expect(setLanguageOn(tx, copyTargets(target), 'ja')).toBe(0)
      setTagsOn(tx, copyTargets(target), ['Fire'])
      addTagsTo(tx, copyTargets(target), ['Fire'])
      setLabelsForCards(tx, [{ cardName, cardIds: [] }], ['sale'])
      addCopyOfEach(tx, [{ name: cardName, cardIds: [] }], collectionPrintingOf)
      removeCopyOfEach(tx, [{ name: cardName, cardIds: [] }], collectionPrintingOf)
      removeAllOf(tx, [{ name: cardName, cardIds: [] }], collectionPrintingOf)
      expect(moveFlatCopiesToList(tx, cardName, [], BINDER, OWN)).toBe(0)
      expect(moveCardsToSection(tx, [target], 'Trades')).toEqual({
        kind: 'refused',
        error: { kind: 'engine', reason: NO_LINE.reason },
      })
      expect(tx.state).toBe(before)
    })
  }
})

describe('steppedCopyId', () => {
  test('a grouped tile whose representative has no id steps its first copy that has one', () => {
    const entries = flatEntries(
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263' },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', finish: 'foil', cardId: 4 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 7 },
    )
    expect(steppedCopyId(entries, entries[0]!)).toBe(7)
    expect(steppedCopyId(entries, entries[1]!)).toBe(4)
  })

  test('a tile none of whose copies has an id steps none', () => {
    const entries = flatEntries(
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263' },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', tags: ['Ramp'], cardId: 4 },
    )
    expect(steppedCopyId(entries, entries[0]!)).toBeUndefined()
  })
})

describe('incrementFlatCard', () => {
  test('adds a copy of the entry the id names: its printing, override and tags, under a new id', () => {
    const tx = binderTx(twoBolts())
    expect(incrementFlatCard(tx, bolt(2), collectionPrintingOf)).toEqual({
      copies: [{ kind: 'recorded', cardId: 4 }],
    })
    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'add',
        cardName: 'Lightning Bolt',
        set: 'm10',
        collectorNumber: '146',
        finish: 'foil',
        condition: 'NM',
        cardId: 4,
        labels: ['proxy'],
        tags: ['Burn'],
      },
    ])
    expect(tx.data.at(-1)).toMatchObject({ cardId: 4, set: 'm10', tags: ['Burn'] })
    expectModelInvariants(tx.state, FLAT)
  })

  test('a copy on a recycled id shows none of the removed card’s saved art', () => {
    const tx = binderTx(twoBolts(), { customArt: { '3': RING } })
    decrementFlatCard(tx, { cardName: 'Sol Ring', cardId: 3 }, collectionPrintingOf)
    // The freed `&3` is the smallest id the pool has: the new copy draws it.
    expect(incrementFlatCard(tx, bolt(1), collectionPrintingOf)).toEqual({
      copies: [{ kind: 'recorded', cardId: 3 }],
    })
    expect(artDisplay(tx.state.art).get(3)).toBeUndefined()
    expectModelInvariants(tx.state, FLAT)
  })

  test('a copy of an entry with its own art carries none', () => {
    const tx = binderTx(twoBolts(), { customArt: { '2': RING } })
    incrementFlatCard(tx, bolt(2), collectionPrintingOf)
    expect(artDisplay(tx.state.art).get(2)).toEqual(RING)
    expect(artDisplay(tx.state.art).get(4)).toBeUndefined()
  })

  test('an id whose entry is gone is refused and changes nothing', () => {
    const tx = binderTx(twoBolts())
    const before = tx.state
    expect(incrementFlatCard(tx, bolt(3), collectionPrintingOf)).toEqual(NO_LINE)
    expect(tx.state).toBe(before)
  })
})

describe('decrementFlatCard', () => {
  test('removes the entry the id names, not the first of its name', () => {
    const tx = binderTx(twoBolts())
    expect(decrementFlatCard(tx, bolt(2), collectionPrintingOf).kind).toBe('recorded')
    expect(tx.data.map((e) => e.cardId)).toEqual([1, 3])
    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'remove',
        cardName: 'Lightning Bolt',
        set: 'm10',
        collectorNumber: '146',
        finish: 'foil',
        condition: 'NM',
        cardId: 2,
        labels: ['proxy'],
        tags: ['Burn'],
      },
    ])
    expect(tx.state.log.undoStack.at(-1)?.removedCardData).toMatchObject({ cardId: 2 })
    expectModelInvariants(tx.state, FLAT)
  })

  test('an increment of another copy is not the removal undone: both stay pending', () => {
    const tx = binderTx(twoBolts())
    decrementFlatCard(tx, bolt(2), collectionPrintingOf)
    incrementFlatCard(tx, bolt(1), collectionPrintingOf)
    expect(tx.changes.map((change) => change.action)).toEqual(['remove', 'add'])
  })

  test('an id that names another card now is refused', () => {
    const tx = binderTx(twoBolts())
    expect(decrementFlatCard(tx, bolt(3), collectionPrintingOf).kind).toBe('refused')
    expect(tx.changes).toEqual([])
  })
})

describe('bulk bodies', () => {
  const tiles = [
    { name: 'Lightning Bolt', cardIds: [9, 2] },
    { name: 'Sol Ring', cardIds: [3] },
  ]

  test('firstHeldId skips a copy the list no longer holds', () => {
    expect(firstHeldId(twoBolts(), tiles[0]!)).toBe(2)
  })

  test('addCopyOfEach adds one copy per tile, of its first held copy', () => {
    const tx = binderTx(twoBolts())
    addCopyOfEach(tx, tiles, collectionPrintingOf)
    expect(tx.changes.map((c) => ('cardName' in c ? [c.action, c.cardName] : null))).toEqual([
      ['add', 'Lightning Bolt'],
      ['add', 'Sol Ring'],
    ])
    expect(tx.data.filter((e) => e.set === 'm10')).toHaveLength(2)
  })

  test('removeCopyOfEach removes one held copy per tile', () => {
    const tx = binderTx(twoBolts())
    removeCopyOfEach(tx, tiles, collectionPrintingOf)
    expect(tx.data.map((e) => e.cardId)).toEqual([1])
  })

  test('removeAllOf removes every copy still held, reading each step’s result', () => {
    const tx = binderTx(twoBolts())
    // `&2` twice: its second removal finds no line. `&9` names nothing.
    const removed = removeAllOf(
      tx,
      [
        { name: 'Lightning Bolt', cardIds: [1, 2, 2] },
        { name: 'Sol Ring', cardIds: [9] },
      ],
      collectionPrintingOf,
    )
    expect(removed).toEqual([2, 0])
    expect(tx.data.map((e) => e.cardId)).toEqual([3])
    expect(tx.changes).toHaveLength(2)
  })
})

describe('moveFlatCopiesToList', () => {
  test('moves each id’s entry with its own printing, tags and labels; a gone or other card’s id is skipped', () => {
    const tx = binderTx(twoBolts())
    const moved = moveFlatCopiesToList(tx, 'Lightning Bolt', [2, 3, 9, 1], BINDER, OWN)
    expect(moved).toBe(2)
    expect(tx.data.map((e) => e.cardId)).toEqual([3])
    expect(withoutStamps(tx.changes)).toEqual([
      {
        action: 'move-from',
        cardName: 'Lightning Bolt',
        set: 'm10',
        collectorNumber: '146',
        finish: 'foil',
        condition: 'NM',
        // The entry holds `en` resolved; the move records it as written: none.
        language: undefined,
        tags: ['Burn'],
        labels: ['proxy'],
        cardId: 2,
        to: BINDER,
      },
      {
        action: 'move-from',
        cardName: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        finish: 'nonfoil',
        condition: 'NM',
        language: undefined,
        cardId: 1,
        to: BINDER,
      },
    ])
    expectModelInvariants(tx.state, FLAT)
  })

  test('a copy whose printing changed after the snapshot moves with its live printing', () => {
    const tx = binderTx(twoBolts())
    tx.setPrinting('Lightning Bolt', { set: 'm11', collectorNumber: '149' }, 1)
    moveFlatCopiesToList(tx, 'Lightning Bolt', [1], BINDER, OWN)
    expect(tx.changes.at(-1)).toMatchObject({ action: 'move-from', set: 'm11', cardId: 1 })
  })

  test('a copy carries the list’s default labels', () => {
    const tx = binderTx(twoBolts(), { labels: ['trade'] })
    moveFlatCopiesToList(tx, 'Sol Ring', [3], BINDER, OWN)
    expect(tx.changes.at(-1)).toMatchObject({ action: 'move-from', labels: ['trade'] })
  })

  describe('a tile whose copies do not all pin a printing', () => {
    const WANTS: ListRef = { type: 'wanted', name: 'Wants' }
    /** Sol Ring `&1` pinned (C21) and `&2` name-only, one tile, in a wanted list. */
    const mixedTx = () =>
      createEditTransaction(
        stateOf<WantedData, WantedData[number]>(
          wantedLoad([
            { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
            { name: 'Sol Ring', cardId: 2 },
          ]),
          WANTED,
        ),
        WANTED,
      )
    const sent = (tx: ReturnType<typeof mixedTx>) =>
      tx.changes.map((c) => ['cardId' in c ? c.cardId : undefined, 'set' in c ? c.set : undefined])

    test('a pick goes only to the copy without a printing; the pinned copy sends its own', () => {
      const tx = mixedTx()
      const picked: MovePrinting = { kind: 'picked', tuple: { set: 'cmr', collectorNumber: '472' } }
      expect(moveFlatCopiesToList(tx, 'Sol Ring', [1, 2], BINDER, picked)).toBe(2)
      expect(sent(tx)).toEqual([
        [1, 'c21'],
        [2, 'cmr'],
      ])
    })

    test('with no pick, a collection takes only the pinned copy: the other is not sent without a printing', () => {
      const tx = mixedTx()
      expect(moveFlatCopiesToList(tx, 'Sol Ring', [1, 2], BINDER, OWN)).toBe(1)
      expect(sent(tx)).toEqual([[1, 'c21']])
      expect(tx.data.map((e) => e.cardId)).toEqual([2])
    })

    test('with no pick, a destination that needs no printing takes both as they are', () => {
      const tx = mixedTx()
      expect(moveFlatCopiesToList(tx, 'Sol Ring', [1, 2], WANTS, OWN)).toBe(2)
      expect(sent(tx)).toEqual([
        [1, 'c21'],
        [2, undefined],
      ])
    })
  })

  test('a name-only wanted entry takes the pick, with its own condition and language', () => {
    const tx = createEditTransaction(
      stateOf<WantedData, WantedData[number]>(
        wantedLoad([{ name: 'Sol Ring', language: 'de', cardId: 1 }]),
        WANTED,
      ),
      WANTED,
    )
    const moved = moveFlatCopiesToList(tx, 'Sol Ring', [1], BINDER, {
      kind: 'picked',
      tuple: { set: 'c21', collectorNumber: '263', finish: 'foil', condition: 'LP' },
    })

    expect(moved).toBe(1)
    expect(tx.changes.at(-1)).toMatchObject({
      action: 'move-from',
      set: 'c21',
      collectorNumber: '263',
      finish: 'foil',
      language: 'de',
      cardId: 1,
    })
    // A wanted entry has no condition: the pick's does not ride along.
    expect(tx.changes.at(-1)).not.toHaveProperty('condition', 'LP')
    expectDataIsReplay(tx.state, WANTED)
  })
})
