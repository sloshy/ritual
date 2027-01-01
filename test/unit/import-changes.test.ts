import { describe, it, expect } from 'bun:test'
import {
  createAddChange,
  createAddTagChange,
  createMoveFromChange,
  createMoveToChange,
  createRemoveChange,
  createSetFinishChange,
  createSetLanguageChange,
  createSetNoteChange,
  createSetPrintingChange,
  type ChangeEvent,
  type ListRef,
  type PrintingTuple,
} from '../../src/changes/change-event'
import {
  createRetargetState,
  type Aim,
  importIntoList,
  provisionalIdAllocator,
  refusedToConflicts,
  retargetImportedChanges,
  retargetLines,
  settleRetargetState,
  type RetargetLine,
  type RetargetState,
} from '../../src/editor/import-changes'
import {
  COLLECTION_ID_OPS,
  DECK_ID_OPS,
  WANTED_ID_OPS,
  replayAssigningIds,
  type PinLanding,
} from '../../src/changes/replay-ids'
import { deckRetargetLines } from '../../src/editor/deck-config'
import type { Card } from '../../src/card/card'
import type { CardLabel } from '../../src/card/card-labels'
import type { DeckData } from '../../src/list/deck'
import { serializeCardLine } from '../../src/list/deck-text'
import type { CollectionCardEntry, WantedListCardEntry } from '../../src/list/site-data'

/**
 * A counting allocator. The importers hand the re-target placeholder ids and
 * let the replay number the lines; these tests read only which line each
 * change was aimed at, so plain counting ids keep them legible.
 */
function allocator(start: number): () => number {
  let next = start
  return () => next++
}

/** Lines that pin no printing, in file order: `[&N, card name]` each. */
function linesOf(...lines: [cardId: number, name: string][]): RetargetLine[] {
  return lines.map(([cardId, name]) => ({ cardId, name }))
}

/** The Bolt lines the fallback cases choose between: LEA `&1` and a foil M10 `&2`. */
const LEA_BOLT: RetargetLine = {
  cardId: 1,
  name: 'Lightning Bolt',
  set: 'lea',
  collectorNumber: '161',
}
const M10_FOIL_BOLT: RetargetLine = {
  cardId: 2,
  name: 'Lightning Bolt',
  set: 'm10',
  collectorNumber: '146',
  finish: 'foil',
}

describe('retargetImportedChanges', () => {
  it('remembers what an earlier batch allocated, so a later batch’s edit on that copy resolves', () => {
    // A list's events are applied in several batches when other lists' events
    // interleave in time; the list is loaded fresh each time, so only the
    // carried state knows that exported id 7 became &2.
    const state = createRetargetState()
    const first = retargetImportedChanges({
      changes: [
        {
          id: '1',
          timestamp: 1,
          action: 'move-to',
          cardName: 'Sol Ring',
          cardId: 7,
          from: { type: 'collection', name: 'Binder' },
          set: 'c21',
          collectorNumber: '263',
        },
      ],
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
      state,
    })
    expect(first.retargeted).toMatchObject([{ cardId: 2 }])

    const second = retargetImportedChanges({
      changes: [
        {
          id: '2',
          timestamp: 3,
          action: 'set-finish',
          cardName: 'Sol Ring',
          finish: 'foil',
          cardId: 7,
        },
      ],
      // The freshly loaded list holds two Sol Rings now, so by name the edit
      // could mean either and would be a conflict: the carried state is what
      // says which one.
      lines: linesOf([1, 'Sol Ring'], [2, 'Sol Ring']),
      allocateId: allocator(3),
      state,
    })
    expect(second.conflicts).toHaveLength(0)
    expect(second.retargeted).toMatchObject([{ action: 'set-finish', cardId: 2 }])
  })

  it('copies that shared one exported id (a merged deck line) share the allocated id too', () => {
    const moveTo = (id: string): ChangeEvent => ({
      id,
      timestamp: 1,
      action: 'move-to',
      cardName: 'Sol Ring',
      cardId: 9,
      from: { type: 'collection', name: 'Binder' },
      set: 'c21',
      collectorNumber: '263',
    })
    const { retargeted } = retargetImportedChanges({
      changes: [moveTo('a'), moveTo('b')],
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
    })
    expect(retargeted).toMatchObject([{ cardId: 2 }, { cardId: 2 }])
  })

  it('resolves a follow-up edit that carries no id to the copy a move brought in, before the loaded list', () => {
    // A hand-written file may number neither. The loaded list already holds a
    // same-named line (&1):
    // the copy this import just added must win, or the finish would land on
    // the wrong line.
    const changes: ChangeEvent[] = [
      {
        id: '1',
        timestamp: 1,
        action: 'move-to',
        cardName: 'Sol Ring',
        from: { type: 'collection', name: 'Binder' },
        set: 'c21',
        collectorNumber: '263',
        sourceCardId: 7,
        section: 'Sideboard',
      },
      {
        id: '2',
        timestamp: 2,
        action: 'set-finish',
        cardName: 'Sol Ring',
        finish: 'foil',
      },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
    })
    // The source-line hint and the destination section ride through the re-target untouched.
    expect(retargeted[0]).toMatchObject({
      action: 'move-to',
      sourceCardId: 7,
      section: 'Sideboard',
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted).toMatchObject([{ cardId: 2 }, { action: 'set-finish', cardId: 2 }])
  })

  it('gives add changes fresh IDs and remaps later references to them', () => {
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'add', cardName: 'Sol Ring', cardId: 50 },
      {
        id: '2',
        timestamp: 2,
        action: 'set-finish',
        cardName: 'Sol Ring',
        finish: 'foil',
        cardId: 50,
      },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([1, 'Island'], [2, 'Forest'], [3, 'Swamp']),
      allocateId: allocator(4),
    })
    expect(conflicts).toHaveLength(0)
    // The add got fresh ID 4, and the follow-up set-finish was remapped to it.
    expect(retargeted[0]).toMatchObject({ action: 'add', cardId: 4 })
    expect(retargeted[1]).toMatchObject({ action: 'set-finish', cardId: 4 })
  })

  it('gives a flat list’s move-to a fresh ID even when the exported ID exists here', () => {
    // A `move-to` *creates* an entry in the destination, so its exported id is a
    // source-list id — reusing it would collide with the card that already holds
    // it in this list.
    const changes: ChangeEvent[] = [
      {
        id: '1',
        timestamp: 1,
        action: 'move-to',
        cardName: 'Sol Ring',
        cardId: 7,
        from: { type: 'collection', name: 'Binder' },
      },
      {
        id: '2',
        timestamp: 2,
        action: 'set-note',
        cardName: 'Sol Ring',
        cardId: 7,
        note: 'traded',
      },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([7, 'Sol Ring']),
      allocateId: allocator(20),
      pins: 'in-place',
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ action: 'move-to', cardId: 20 })
    // The later change that named the exported id follows the remap.
    expect(retargeted[1]).toMatchObject({ action: 'set-note', cardId: 20 })
  })

  it('keeps a target ID that still names the same card', () => {
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'remove', cardName: 'Llanowar Elves', cardId: 7 },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      // A same-named line sits earlier, so only the kept id can answer 7.
      lines: linesOf([3, 'Llanowar Elves'], [7, 'Llanowar Elves']),
      allocateId: allocator(10),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ cardId: 7 })
  })

  it('does not trust an exported ID that was recycled onto another card', () => {
    // Llanowar Elves was &7 when the bundle was exported; it has since been
    // removed and &7 reused by Counterspell. The edit must follow the name.
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'remove', cardName: 'Llanowar Elves', cardId: 7 },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([7, 'Counterspell'], [8, 'Llanowar Elves']),
      allocateId: allocator(10),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ cardId: 8 })
  })

  it('reports a conflict when a recycled ID is the only match', () => {
    const changes: ChangeEvent[] = [
      {
        id: '1',
        timestamp: 1,
        action: 'set-note',
        cardName: 'Llanowar Elves',
        cardId: 7,
        note: 'x',
      },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([7, 'Counterspell']),
      allocateId: allocator(10),
    })
    expect(retargeted).toHaveLength(0)
    expect(conflicts).toMatchObject([{ reason: 'target-not-found' }])
  })

  it('falls back to matching by name when the exported ID is gone', () => {
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'remove', cardName: 'Brainstorm', cardId: 88 },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([1, 'Island'], [2, 'Brainstorm']),
      allocateId: allocator(10),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ cardId: 2 })
  })

  it('reports a conflict when neither the ID nor the name resolves', () => {
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'remove', cardName: 'Ghost Card', cardId: 88 },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([1, 'Island'], [2, 'Forest']),
      allocateId: allocator(10),
    })
    expect(retargeted).toHaveLength(0)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]!.change).toMatchObject({ cardName: 'Ghost Card' })
  })

  it('an edit that carries only the name lands on the card’s one line and is a conflict when two lines carry it', () => {
    const change: ChangeEvent = {
      id: 'f',
      timestamp: 1,
      action: 'set-finish',
      cardName: 'Lightning Bolt',
      finish: 'foil',
      cardId: 9,
    }
    const one = retargetImportedChanges({
      changes: [change],
      lines: [{ ...M10_FOIL_BOLT, finish: undefined }],
      allocateId: allocator(10),
    })
    expect(one.conflicts).toEqual([])
    expect(one.retargeted).toMatchObject([{ action: 'set-finish', cardId: 2 }])

    const two = retargetImportedChanges({
      changes: [change],
      lines: [LEA_BOLT, M10_FOIL_BOLT],
      allocateId: allocator(10),
    })
    expect(two.retargeted).toEqual([])
    expect(two.conflicts).toEqual([{ change, reason: 'target-not-found' }])
  })

  it('passes section-structural changes through unchanged', () => {
    const changes: ChangeEvent[] = [
      { id: '1', timestamp: 1, action: 'add-section', section: 'Lands' },
      { id: '2', timestamp: 2, action: 'rename-section', section: 'Lands', newSection: 'Mana' },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: [],
      allocateId: allocator(1),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted).toEqual(changes)
  })
})

describe('retargetImportedChanges — pinning move-to', () => {
  const pinning = (cardId: number, replacesCardId: number): ChangeEvent => ({
    id: 'p',
    timestamp: 1,
    action: 'move-to',
    cardName: 'Lightning Bolt',
    cardId,
    replacesCardId,
    set: 'lea',
    collectorNumber: '161',
    from: { type: 'collection', name: 'Binder' },
  })

  it('resolves the pinned line like an edit and keeps the copy on it when it converts in place', () => {
    const { retargeted, conflicts } = retargetImportedChanges({
      changes: [pinning(4, 4)],
      lines: linesOf([1, 'Lightning Bolt']),
      allocateId: allocator(2),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ cardId: 1, replacesCardId: 1 })
  })

  it('a split copy takes a fresh id while the pinned line resolves by its exported id', () => {
    const { retargeted } = retargetImportedChanges({
      changes: [pinning(9, 4)],
      lines: linesOf([4, 'Lightning Bolt']),
      allocateId: allocator(10),
    })
    expect(retargeted[0]).toMatchObject({ cardId: 10, replacesCardId: 4 })
  })

  it('a split copy whose pinned id was recycled pins the same-named line instead', () => {
    // &4 now holds Island, so converting it would pin another card's line.
    const { retargeted, conflicts } = retargetImportedChanges({
      changes: [pinning(9, 4)],
      lines: linesOf([1, 'Lightning Bolt'], [4, 'Island']),
      allocateId: allocator(5),
    })
    expect(conflicts).toHaveLength(0)
    expect(retargeted[0]).toMatchObject({ cardId: 5, replacesCardId: 1 })
  })

  it('an unresolvable pinned line is a conflict, even when its id was recycled', () => {
    const { retargeted, conflicts } = retargetImportedChanges({
      changes: [pinning(4, 4)],
      lines: linesOf([4, 'Island']),
      allocateId: allocator(2),
    })
    expect(retargeted).toHaveLength(0)
    expect(conflicts).toMatchObject([{ reason: 'target-not-found' }])
  })

  it('a pin whose id is gone takes the card’s one line without a printing, and is a conflict when there are two', () => {
    // The pinned &4 is gone; the LEA Bolt holds a printing already, so the
    // name-only &3 is the one line a pin can fill.
    const one = retargetImportedChanges({
      changes: [pinning(9, 4)],
      lines: [LEA_BOLT, ...linesOf([3, 'Lightning Bolt'])],
      allocateId: allocator(10),
    })
    expect(one.conflicts).toEqual([])
    expect(one.retargeted).toMatchObject([{ cardId: 10, replacesCardId: 3 }])

    const change = pinning(9, 4)
    const two = retargetImportedChanges({
      changes: [change],
      lines: [LEA_BOLT, ...linesOf([3, 'Lightning Bolt'], [5, 'Lightning Bolt'])],
      allocateId: allocator(10),
    })
    expect(two.retargeted).toEqual([])
    expect(two.conflicts).toEqual([{ change, reason: 'target-not-found' }])
  })

  it('a set-categories passes through byte-identically and never gains a cardId', () => {
    const change: ChangeEvent = {
      id: 'c',
      timestamp: 1,
      action: 'set-categories',
      cardName: 'Sol Ring',
      categories: ['Ramp'],
    }
    const { retargeted, conflicts } = retargetImportedChanges({
      changes: [change],
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
    })
    expect(retargeted[0]).toBe(change)
    // `toEqual` ignores undefined-valued keys, so assert the key is truly absent.
    expect(Object.keys(retargeted[0]!)).not.toContain('cardId')
    expect(conflicts).toEqual([])
  })

  it('a set-categories for a name this list does not hold is a no-op, not a conflict', () => {
    const change: ChangeEvent = {
      id: 'c',
      timestamp: 1,
      action: 'set-categories',
      cardName: 'Rhystic Study',
      categories: ['Draw'],
    }
    const { retargeted, conflicts } = retargetImportedChanges({
      changes: [change],
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
    })
    expect(retargeted).toEqual([change])
    expect(conflicts).toEqual([])
  })

  // What this actually guards: the two list-level actions carry no `cardName`
  // and so take the untargeted arm regardless of UNTARGETED_ACTIONS. The set's
  // membership is only observable through the `set-categories` cases above.
  it('the two list-level category actions carry no cardName and pass through unchanged', () => {
    const changes: ChangeEvent[] = [
      {
        id: 'a',
        timestamp: 1,
        action: 'rename-category',
        category: 'Draw',
        newCategory: 'Card Draw',
      },
      { id: 'b', timestamp: 2, action: 'set-category-order', order: ['Ramp', 'Card Draw'] },
    ]
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines: linesOf([1, 'Sol Ring']),
      allocateId: allocator(2),
    })
    expect(retargeted).toEqual(changes)
    expect(conflicts).toEqual([])
  })
})

/** A Bolt line: its `&N` and the printing fields it is stored with. */
const bolt = (cardId: number, printing: PrintingTuple = {}): RetargetLine => ({
  cardId,
  name: 'Lightning Bolt',
  ...printing,
})
const M10 = { set: 'm10', collectorNumber: '146' } as const
const LEA = { set: 'lea', collectorNumber: '161' } as const

/** A Bolt event of `action` recording `printing`, under `cardId` (none when undefined). */
function boltEvent(
  action: 'remove' | 'move-from',
  printing: PrintingTuple,
  cardId?: number,
): ChangeEvent {
  const ids = cardId === undefined ? {} : { cardId }
  return action === 'remove'
    ? { id: 'r', timestamp: 1, action, cardName: 'Lightning Bolt', ...printing, ...ids }
    : {
        id: 'm',
        timestamp: 1,
        action,
        cardName: 'Lightning Bolt',
        to: { type: 'collection', name: 'Binder' },
        ...printing,
        ...ids,
      }
}

/** A collection line of one nonfoil NM English copy of `printing`, numbered `&cardId`. */
function collectionEntry(
  name: string,
  printing: PrintingTuple,
  cardId: number,
): CollectionCardEntry {
  return {
    name,
    ...printing,
    finish: 'nonfoil',
    condition: 'NM',
    language: 'en',
    price: 0,
    fileOrder: 0,
    section: 'Main',
    cardId,
  } as CollectionCardEntry
}

/** Where `change` alone lands over `lines`: the retargeted id, or `'conflict'` (asserting its reason). */
function landing(change: ChangeEvent, lines: readonly RetargetLine[]): number | 'conflict' {
  const { retargeted, conflicts } = retargetImportedChanges({
    changes: [change],
    lines,
    allocateId: allocator(100),
  })
  if (conflicts.length > 0) {
    expect(conflicts).toEqual([{ change, reason: 'target-not-found' }])
    return 'conflict'
  }
  const [only] = retargeted
  return only !== undefined && 'cardId' in only && only.cardId !== undefined ? only.cardId : -1
}

describe('retargetImportedChanges — the line a change can mean', () => {
  const GONE = 9

  describe('only the first line carrying a number is that number’s line', () => {
    it.each([
      ['another card first', [...linesOf([1, 'Opt']), bolt(1, M10)]],
      ['another printing first', [bolt(1, LEA), bolt(1, M10)]],
    ])('a lost-id removal of the second line is a conflict (%s)', (_name, lines) => {
      expect(landing(boltEvent('remove', M10, GONE), lines)).toBe('conflict')
    })

    it('holds through importIntoList, whose builder lists the repeated line', () => {
      const data = [
        collectionEntry('Opt', { set: 'xln', collectorNumber: '65' }, 1),
        collectionEntry('Lightning Bolt', M10, 1),
      ]
      const removal = boltEvent('remove', M10, GONE)
      const result = importIntoList({
        data,
        changes: [removal],
        lines: retargetLines(data),
        ops: COLLECTION_ID_OPS,
      })
      expect(result.applied).toEqual([])
      expect(result.conflicts).toEqual([{ change: removal, reason: 'target-not-found' }])
      expect(result.data.map((e) => e.name)).toEqual(['Opt', 'Lightning Bolt'])
    })
  })

  describe('what the change records about its line', () => {
    const M10_FOIL = { ...M10, finish: 'foil' } as const

    it.each([
      ['remove', GONE],
      ['remove', undefined],
      ['move-from', GONE],
      ['move-from', undefined],
    ] as const)('a %s under id %p goes to the line holding its printing', (action, id) => {
      expect(landing(boltEvent(action, M10_FOIL, id), [bolt(1, LEA), bolt(2, M10_FOIL)])).toBe(2)
      expect(landing(boltEvent(action, M10_FOIL, id), [bolt(1, LEA)])).toBe('conflict')
    })

    it('a move out with a picked printing takes the name-only line', () => {
      expect(landing(boltEvent('move-from', M10_FOIL, GONE), [bolt(3)])).toBe(3)
      expect(landing(boltEvent('move-from', M10_FOIL, GONE), [bolt(1, LEA), bolt(3)])).toBe(3)
    })

    it('a removal that names no printing takes the card’s only line, and is a conflict over two', () => {
      expect(landing(boltEvent('remove', {}, GONE), [bolt(1, LEA)])).toBe(1)
      expect(landing(boltEvent('remove', {}, GONE), [bolt(1, LEA), bolt(2, M10)])).toBe('conflict')
    })

    it('an exact finish wins over a loose fit', () => {
      const lines = [bolt(1, LEA), bolt(2, { ...LEA, finish: 'foil' })]
      expect(landing(boltEvent('remove', { ...LEA, finish: 'foil' }, GONE), lines)).toBe(2)
      expect(landing(boltEvent('remove', LEA, GONE), lines)).toBe(1)
    })

    it('a recorded foil fits a line stored without a finish, under its own id or a gone one', () => {
      // The public collection bake records a foil-only printing's display
      // finish; the line itself carries no `[foil]` token.
      const promo = { set: 'p30a', collectorNumber: '1' } as const
      const removal = (id: number) => boltEvent('remove', { ...promo, finish: 'foil' }, id)
      expect(landing(removal(3), [bolt(3, promo)])).toBe(3)
      expect(landing(removal(GONE), [bolt(3, promo)])).toBe(3)
    })

    it('a foil removal over two nonfoil lines of its printing is a conflict', () => {
      const lines = [bolt(1, M10), bolt(2, M10)]
      expect(landing(boltEvent('remove', M10_FOIL, GONE), lines)).toBe('conflict')
    })

    it('a line stored foil does not fit a removal recording nonfoil', () => {
      expect(landing(boltEvent('remove', M10, GONE), [bolt(2, M10_FOIL)])).toBe('conflict')
    })

    it.each([
      ['an upper-case set code', { set: 'M10', collectorNumber: '146' }, bolt(2, M10)],
      ['an explicit English against a bare line', { ...M10, language: 'en' }, bolt(2, M10)],
      ['a condition', { ...M10, condition: 'LP' }, bolt(2, { ...M10, condition: 'LP' })],
    ] as const)('compares %s as the printing rule does', (_name, recorded, line) => {
      const other = bolt(1, { ...M10, condition: 'MP' })
      expect(landing(boltEvent('remove', recorded, GONE), [other, line])).toBe(2)
    })
  })

  describe('a later change of an exported id’s card follows the line it resolved to', () => {
    const setLanguage: ChangeEvent = {
      id: 'l',
      timestamp: 1,
      action: 'set-language',
      cardName: 'Lightning Bolt',
      language: 'ja',
      cardId: GONE,
    }
    // Recorded after the language change: the line held `ja` by then.
    const removeJa = boltEvent('remove', { ...M10, language: 'ja' }, GONE)

    it('a removal recording the printing the import set lands on that line', () => {
      const { retargeted, conflicts } = retargetImportedChanges({
        changes: [setLanguage, removeJa],
        lines: [bolt(2, M10)],
        allocateId: allocator(100),
      })
      expect(conflicts).toEqual([])
      expect(retargeted).toMatchObject([{ cardId: 2 }, { cardId: 2 }])
    })

    it('a later change says which line an earlier one meant', () => {
      const note: ChangeEvent = {
        id: 'n',
        timestamp: 1,
        action: 'set-note',
        cardName: 'Lightning Bolt',
        note: 'x',
        cardId: GONE,
      }
      const removal = boltEvent('remove', M10, GONE)
      const { retargeted, conflicts } = retargetImportedChanges({
        changes: [note, removal],
        lines: [bolt(1, LEA), bolt(2, M10)],
        allocateId: allocator(100),
      })
      expect(retargeted).toMatchObject([{ cardId: 2 }, { cardId: 2 }])
      expect(conflicts).toEqual([])
    })

    it('holds across batches of one list', () => {
      const state = createRetargetState()
      const run = (change: ChangeEvent, line: RetargetLine) =>
        retargetImportedChanges({
          changes: [change],
          lines: [line],
          allocateId: allocator(100),
          state,
        })
      expect(run(setLanguage, bolt(2, M10)).retargeted).toMatchObject([{ cardId: 2 }])
      // The second batch loads the file as the first left it.
      const second = run(removeJa, bolt(2, { ...M10, language: 'ja' }))
      expect(second).toMatchObject({ conflicts: [], retargeted: [{ cardId: 2 }] })
    })
  })

  describe('an exported id is kept only while its line fits', () => {
    const FOURTH = { set: '4ed', collectorNumber: '208' } as const

    it('a number recycled to another printing of the card falls through to the name', () => {
      const removal = boltEvent('remove', M10, 2)
      expect(landing(removal, [bolt(2, FOURTH), bolt(5, M10)])).toBe(5)
      expect(landing(removal, [bolt(2, FOURTH)])).toBe('conflict')
    })

    it('a copy the import added is taken only when it fits', () => {
      // No exported id: a copy added under one is reached through it alone.
      const add: ChangeEvent = {
        id: 'a',
        timestamp: 1,
        action: 'add',
        cardName: 'Lightning Bolt',
        ...LEA,
      }
      const { retargeted, conflicts } = retargetImportedChanges({
        changes: [add, boltEvent('remove', M10, GONE)],
        lines: [bolt(2, M10)],
        allocateId: allocator(100),
      })
      expect(conflicts).toEqual([])
      expect(retargeted).toMatchObject([
        { action: 'add', cardId: 100 },
        { action: 'remove', cardId: 2 },
      ])
    })

    it('a pin whose line has since been pinned takes the card’s other name-only line, or is a conflict', () => {
      const pin: ChangeEvent = {
        id: 'p',
        timestamp: 1,
        action: 'move-to',
        cardName: 'Lightning Bolt',
        cardId: 9,
        replacesCardId: 4,
        ...LEA,
        from: { type: 'collection', name: 'Binder' },
      }
      const { retargeted } = retargetImportedChanges({
        changes: [pin],
        lines: [bolt(4, M10), bolt(6)],
        allocateId: allocator(100),
      })
      expect(retargeted).toMatchObject([{ cardId: 100, replacesCardId: 6 }])
      expect(landing(pin, [bolt(4, M10)])).toBe('conflict')
    })
  })
})

describe('retargetImportedChanges — what an exported id is remembered as', () => {
  const GONE = 9
  const SOL_RING = { set: 'c21', collectorNumber: '263' } as const
  const BINDER = { type: 'collection', name: 'Binder' } as const

  /** What a {@link landings} call carries over from a caller: the state, the list's pins, the allocator. */
  type LandingOptions = { state?: RetargetState; pins?: PinLanding; allocateId?: () => number }

  /** Where each change lands: its retargeted id, or `'conflict'`. */
  function landings(
    changes: ChangeEvent[],
    lines: readonly RetargetLine[],
    options: LandingOptions = {},
  ): (number | 'conflict')[] {
    const { retargeted, conflicts } = retargetImportedChanges({
      changes,
      lines,
      ...options,
      allocateId: options.allocateId ?? allocator(100),
    })
    const conflicted = new Set(conflicts.map((conflict) => conflict.change))
    let next = 0
    return changes.map((change) => {
      if (conflicted.has(change)) return 'conflict'
      const landed = retargeted[next++]
      return landed !== undefined && 'cardId' in landed && landed.cardId !== undefined
        ? landed.cardId
        : -1
    })
  }

  const note = (cardName: string, cardId: number): ChangeEvent => ({
    id: 'n',
    timestamp: 1,
    action: 'set-note',
    cardName,
    note: 'x',
    cardId,
  })

  describe('a number answers only for the card it was resolved for', () => {
    it('a change of another card under the number is a conflict', () => {
      const removal: ChangeEvent = {
        id: 'r',
        timestamp: 2,
        action: 'remove',
        cardName: 'Shock',
        cardId: 2,
      }
      expect(landings([note('Opt', 2), removal], linesOf([2, 'Shock'], [3, 'Opt']))).toEqual([
        3,
        'conflict',
      ])
    })

    it('a number keeps meaning its line when a copy of the card arrives without one', () => {
      const changes = [note('Lightning Bolt', 2), arrival(LEA), setFinish(2)]
      expect(landings(changes, [bolt(2, M10)])).toEqual([2, 100, 2])
    })
  })

  describe('a later change must fit its remembered line unless the import edited its printing', () => {
    it('a tag goes to the line the later removal’s printing names', () => {
      const tag = createAddTagChange('Lightning Bolt', { tag: 'burn', cardId: 2 })
      const fourth = { set: '4ed', collectorNumber: '208' } as const
      expect(landings([tag, boltEvent('remove', M10, 2)], [bolt(2, fourth), bolt(5, M10)])).toEqual(
        [5, 5],
      )
    })

    it('a note goes to no line of another printing than the later removal records', () => {
      expect(
        landings([note('Lightning Bolt', GONE), boltEvent('remove', M10, GONE)], [bolt(1, LEA)]),
      ).toEqual(['conflict', 'conflict'])
    })

    it('a finish the import set is the line’s printing for a later removal', () => {
      const setFinish: ChangeEvent = {
        id: 'f',
        timestamp: 1,
        action: 'set-finish',
        cardName: 'Lightning Bolt',
        finish: 'foil',
        cardId: GONE,
      }
      expect(
        landings(
          [setFinish, boltEvent('remove', { ...M10, finish: 'foil' }, GONE)],
          [bolt(2, M10)],
        ),
      ).toEqual([2, 2])
    })
  })

  it('a resolution carried into a later batch is dropped when its number names another card there', () => {
    const state = createRetargetState()
    expect(landings([note('Lightning Bolt', GONE)], [bolt(2, M10)], { state })).toEqual([2])
    expect(landings([boltEvent('remove', M10, GONE)], linesOf([2, 'Opt']), { state })).toEqual([
      'conflict',
    ])
  })

  it('a removal on a flat list ends the line, and its number means no other after', () => {
    expect(
      landings(
        [boltEvent('remove', M10, GONE), note('Lightning Bolt', GONE)],
        [bolt(2, M10), bolt(3, LEA)],
        { pins: 'in-place' },
      ),
    ).toEqual([2, 'conflict'])
  })

  describe('a copy added under its own exported id is reached only through that id', () => {
    it('a change under another, stale number does not take it', () => {
      const add: ChangeEvent = {
        id: 'a',
        timestamp: 1,
        action: 'add',
        cardName: 'Sol Ring',
        ...SOL_RING,
        cardId: 50,
      }
      const removal: ChangeEvent = {
        id: 'r',
        timestamp: 2,
        action: 'remove',
        cardName: 'Sol Ring',
        ...SOL_RING,
        cardId: 7,
      }
      expect(landings([add, removal], linesOf([7, 'Opt']))).toEqual([100, 'conflict'])
    })

    it('an arrival whose line was never created leaves its number meaning nothing', () => {
      const state = createRetargetState()
      const addOpt: ChangeEvent = {
        id: 'a',
        timestamp: 2,
        action: 'add',
        cardName: 'Opt',
        cardId: -5,
      }
      const allocateId = provisionalIdAllocator()
      expect(landings([addOpt], linesOf([4, 'Opt']), { state, allocateId })).toEqual([-1])
      settleRetargetState(state, (id) => (id < 0 ? undefined : id))
      expect(landings([note('Opt', -5)], linesOf([4, 'Opt']), { state })).toEqual(['conflict'])
    })

    it('a negative number no arrival carried is a conflict, whatever the card has here', () => {
      expect(landings([note('Opt', -5)], linesOf([4, 'Opt']))).toEqual(['conflict'])
    })
  })

  describe('the tests are walked in order across the arrived copy and the loaded lines', () => {
    it('an exact fit in the list wins over a loose fit on the arrived copy', () => {
      const arrival: ChangeEvent = {
        id: 'm',
        timestamp: 1,
        action: 'move-to',
        cardName: 'Lightning Bolt',
        from: BINDER,
        ...LEA,
      }
      const removal = boltEvent('remove', { ...LEA, finish: 'foil' }, GONE)
      expect(landings([arrival, removal], [bolt(2, { ...LEA, finish: 'foil' })])).toEqual([100, 2])
    })

    it('an exact fit in the list wins over the arrived copy that names no printing', () => {
      const arrival: ChangeEvent = {
        id: 'a',
        timestamp: 1,
        action: 'add',
        cardName: 'Lightning Bolt',
      }
      const moveOut = boltEvent('move-from', M10, GONE)
      expect(landings([arrival, moveOut], [bolt(2, M10)])).toEqual([100, 2])
    })
  })

  const FOURTH = { set: '4ed', collectorNumber: '208' } as const
  const M10_FOIL = { ...M10, finish: 'foil' } as const
  const setFinish = (cardId: number): ChangeEvent => ({
    id: 'f',
    timestamp: 1,
    action: 'set-finish',
    cardName: 'Lightning Bolt',
    finish: 'foil',
    cardId,
  })
  const setLanguage = (cardId: number): ChangeEvent => ({
    id: 'l',
    timestamp: 1,
    action: 'set-language',
    cardName: 'Lightning Bolt',
    language: 'ja',
    cardId,
  })
  /** An arrival of a Bolt with no exported id, holding `printing`. */
  const arrival = (printing: PrintingTuple): ChangeEvent => ({
    id: 'm',
    timestamp: 1,
    action: 'move-to',
    cardName: 'Lightning Bolt',
    from: BINDER,
    ...printing,
  })

  describe('a later change fits the line as loaded or as the import left it', () => {
    it.each([
      ['a finish', setFinish, M10_FOIL],
      ['a language', setLanguage, { ...M10, language: 'ja' }],
    ] as const)(
      '%s and a later removal go to the one line of the printing it records',
      (_name, edit, recorded) => {
        expect(landings([edit(GONE), boltEvent('remove', recorded, GONE)], [bolt(1, LEA)])).toEqual(
          ['conflict', 'conflict'],
        )
        expect(
          landings([edit(2), boltEvent('remove', recorded, 2)], [bolt(2, FOURTH), bolt(5, M10)]),
        ).toEqual([5, 5])
      },
    )

    it('a printing the import set is the line’s printing for a later removal, and no other is', () => {
      const setPrinting: ChangeEvent = {
        id: 'p',
        timestamp: 1,
        action: 'set-printing',
        cardName: 'Lightning Bolt',
        ...M10,
        cardId: GONE,
      }
      expect(landings([setPrinting, boltEvent('remove', M10, GONE)], [bolt(1, LEA)])).toEqual([
        1, 1,
      ])
      expect(
        landings([setPrinting, boltEvent('remove', FOURTH, GONE)], [bolt(1, LEA)], {
          pins: 'in-place',
        }),
      ).toEqual([1, 'conflict'])
    })
  })

  describe('a number whose line is gone never takes a line that is another’s', () => {
    it('two removals of one foil each, over the one left, spare the signed nonfoil copy', () => {
      const foil = { ...LEA, finish: 'foil' } as const
      const changes = [boltEvent('remove', foil, 2), boltEvent('remove', foil, 3)]
      for (const pins of ['in-place', 'append'] as const) {
        expect(landings(changes, [bolt(1, LEA), bolt(3, foil)], { pins })).toEqual(['conflict', 3])
      }
    })

    it('a line one lost number found is not found by another', () => {
      const changes = [boltEvent('remove', M10, 7), boltEvent('remove', M10, 8)]
      expect(landings(changes, [bolt(1, M10)])).toEqual([1, 'conflict'])
    })

    it('a removed proxy never takes the real card', () => {
      const removal = { ...boltEvent('remove', LEA, 2), labels: ['proxy'] } as ChangeEvent
      expect(landings([removal], [bolt(1, LEA)])).toEqual(['conflict'])
      expect(landings([removal], [bolt(1, LEA), { ...bolt(4, LEA), labels: ['proxy'] }])).toEqual([
        4,
      ])
    })
  })

  describe('a line a flat removal ended is no candidate for the rest of the call', () => {
    it('a second removal of the printing takes the line the first left', () => {
      const changes = [boltEvent('remove', M10, 1), boltEvent('remove', M10, GONE)]
      expect(landings(changes, [bolt(1, M10), bolt(2, M10)], { pins: 'in-place' })).toEqual([1, 2])
    })
  })

  describe('carried answers are checked against the batch’s lines', () => {
    it('a copy an earlier batch added is dropped once its id names another card', () => {
      const state = createRetargetState()
      const allocateId = provisionalIdAllocator()
      const unnumbered = { ...note('Lightning Bolt', 0), cardId: undefined } as ChangeEvent
      expect(landings([arrival(LEA)], linesOf([1, 'Opt']), { state, allocateId })).toEqual([-1])
      settleRetargetState(state, (id) => (id === -1 ? 5 : id))
      expect(landings([unnumbered], [...linesOf([5, 'Opt']), bolt(3, M10)], { state })).toEqual([3])
    })

    it('a number of the exported list never means a line the import added under it', () => {
      const state = createRetargetState()
      const allocateId = provisionalIdAllocator()
      expect(landings([arrival(LEA)], [bolt(5, M10)], { state, allocateId })).toEqual([-1])
      // Another list's save took `&5` out, and this list's gave its number to the new copy.
      settleRetargetState(state, (id) => (id === -1 ? 5 : id))
      expect(landings([note('Lightning Bolt', 5)], [bolt(5, LEA)], { state })).toEqual(['conflict'])
    })

    it('a line gone since an earlier batch takes its number with it', () => {
      const state = createRetargetState()
      expect(landings([note('Lightning Bolt', 2)], [bolt(2, M10)], { state })).toEqual([2])
      expect(landings([note('Lightning Bolt', 2)], [bolt(3, M10)], { state })).toEqual(['conflict'])
      expect(landings([note('Lightning Bolt', 2)], [bolt(2, M10)], { state })).toEqual(['conflict'])
    })
    it('a remembered line is read as this batch holds it, not as an earlier batch left it', () => {
      const state = createRetargetState()
      expect(landings([setFinish(GONE)], [bolt(2, M10)], { state })).toEqual([2])
      // The file now holds &2 as another printing of the card.
      expect(landings([boltEvent('remove', M10_FOIL, GONE)], [bolt(2, FOURTH)], { state })).toEqual(
        ['conflict'],
      )
    })
  })
})

describe('retargetLines', () => {
  it('lists each line that carries an id, with its printing', () => {
    const printing = {
      set: 'm10',
      collectorNumber: '146',
      finish: 'foil',
      condition: 'LP',
      language: 'ja',
    } as const
    expect(
      retargetLines([{ name: 'Opt' }, { name: 'Lightning Bolt', cardId: 2, ...printing }]),
    ).toEqual([{ cardId: 2, name: 'Lightning Bolt', ...printing }])
  })
})

describe('settleRetargetState', () => {
  it('renames the lines it knows, and forgets what meant one that is gone', () => {
    const state = createRetargetState()
    const aim = (cardId: number): Aim => ({
      line: { cardId, name: 'Sol Ring' },
      arrived: false,
      edited: { cardId, name: 'Sol Ring', finish: 'foil' },
    })
    state.aims.set(3, aim(-1))
    state.aims.set(4, aim(-2))
    state.aims.set(5, aim(6))
    state.made.add(-1).add(-2)
    state.addedByName.set('Sol Ring', { cardId: -1, name: 'Sol Ring' })
    state.addedByName.set('Opt', { cardId: -2, name: 'Opt' })

    const names = new Map([
      [-1, 2],
      [6, 6],
    ])
    settleRetargetState(state, (id) => names.get(id))

    expect([...state.aims]).toEqual([
      [3, aim(2)],
      [4, 'gone'],
      [5, aim(6)],
    ])
    expect([...state.made]).toEqual([2])
    expect([...state.addedByName]).toEqual([['Sol Ring', { cardId: 2, name: 'Sol Ring' }]])
  })
})

describe('refusedToConflicts', () => {
  it('reports a refusal under the import-side name of its reason', () => {
    const change = createAddChange('Fog', { cardId: 5 })
    expect(
      refusedToConflicts([
        { change, reason: 'no-target' },
        { change, reason: 'needs-printing' },
      ]),
    ).toEqual([
      { change, reason: 'target-not-found' },
      { change, reason: 'needs-printing' },
    ])
  })

  it('leaves out the placeholder ids a refused change still carries', () => {
    const pin: ChangeEvent = {
      id: 'p',
      timestamp: 1,
      action: 'move-to',
      cardName: 'Sol Ring',
      cardId: -2,
      replacesCardId: -1,
      from: { type: 'collection', name: 'Binder' },
    }
    const [conflict] = refusedToConflicts([{ change: pin, reason: 'no-target' }])
    expect(conflict?.change).not.toHaveProperty('cardId')
    expect(conflict?.change).not.toHaveProperty('replacesCardId')
  })
})

describe('importIntoList', () => {
  const wanted = (...names: string[]): WantedListCardEntry[] =>
    names.map((name, index) => ({
      name,
      cardId: index + 1,
      price: 0,
      fileOrder: index,
      section: 'Main',
      state: 'name-only',
    }))

  it('skips a change to a line that is gone, and keeps only what the save takes', () => {
    // Exported when &1 held two copies: the second removal has no line left.
    const data: DeckData = {
      name: 'd',
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
            { quantity: 1, name: 'Lightning Bolt', note: 'signed', cardId: 2 },
            { quantity: 1, name: 'Sol Ring', cardId: 3 },
          ],
        },
      ],
    }
    const bolt = { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 } as const
    const result = importIntoList({
      data,
      changes: [
        { id: 'a', timestamp: 1, action: 'add', cardName: 'Opt', cardId: 9 },
        { id: 'b', timestamp: 2, ...bolt },
        { id: 'c', timestamp: 3, ...bolt },
        { id: 'd', timestamp: 4, action: 'set-note', cardName: 'Sol Ring', cardId: 3, note: 'x' },
        { id: 'e', timestamp: 5, action: 'remove', cardName: 'Opt', cardId: 9 },
        { id: 'f', timestamp: 6, action: 'set-note', cardName: 'Opt', cardId: 9, note: 'x' },
      ],
      lines: deckRetargetLines(data),
      ops: DECK_ID_OPS,
    })
    expect(result.applied.map((change) => change.id)).toEqual(['a', 'b', 'd', 'e'])
    expect(result.conflicts.map(({ change }) => change.id)).toEqual(['c', 'f'])
    expect(result.data.sections[0]?.cards).toMatchObject([
      { name: 'Lightning Bolt', note: 'signed' },
      { name: 'Sol Ring', note: 'x' },
    ])
    const saved = replayAssigningIds(data, result.applied, DECK_ID_OPS, { strictIds: true })
    expect(saved.unmatched).toEqual([])
    expect(saved.data).toEqual(result.data)
  })

  it('follows an exported number given to a second card after the first one left', () => {
    const plain: DeckData = { name: 'd', sections: [{ name: 'Main', cards: [] }] }
    const to = { type: 'collection', name: 'Box' } as const
    const reused: ChangeEvent[] = [
      { id: 'a', timestamp: 1, action: 'add', cardName: 'Opt', cardId: 10 },
      { id: 'b', timestamp: 2, action: 'move-from', cardName: 'Opt', cardId: 10, to },
      // Takes the number the list gave the first card.
      { id: 'c', timestamp: 3, action: 'add', cardName: 'Shock', cardId: 11 },
      { id: 'd', timestamp: 4, action: 'add', cardName: 'Ponder', cardId: 10 },
      { id: 'e', timestamp: 5, action: 'set-note', cardName: 'Ponder', cardId: 10, note: 'x' },
    ]
    const expected = [{ name: 'Shock' }, { name: 'Ponder', note: 'x' }]
    for (const placeholders of [{}, { firstPlaceholder: -1 }]) {
      for (const changes of [reused, reused.filter((change) => change.id !== 'c')]) {
        const intoDeck = importIntoList({
          data: plain,
          changes,
          lines: [],
          ops: DECK_ID_OPS,
          ...placeholders,
        })
        const intoWanted = importIntoList({
          data: wanted(),
          changes,
          lines: [],
          ops: WANTED_ID_OPS,
          ...placeholders,
        })
        expect(intoDeck.conflicts).toEqual([])
        expect(intoWanted.conflicts).toEqual([])
        const landed = expected.slice(-(changes.length - 3))
        expect(intoDeck.data.sections[0]?.cards).toMatchObject(landed)
        expect(intoWanted.data).toMatchObject(landed)
      }
    }
  })

  it('skips an edit of a copy that was itself skipped, rather than edit another by name', () => {
    // &5 held two copies when the file was exported; now it holds one.
    const data: DeckData = {
      name: 'd',
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Opt', set: 'm10', collectorNumber: '3', note: 'mine', cardId: 6 },
            { quantity: 1, name: 'Opt', cardId: 5 },
          ],
        },
      ],
    }
    const pin = {
      action: 'move-to',
      cardName: 'Opt',
      replacesCardId: 5,
      collectorNumber: '1',
      from: { type: 'collection', name: 'Box' },
    } as const
    const result = importIntoList({
      data,
      changes: [
        { id: 'a', timestamp: 1, ...pin, set: 'lea', cardId: 10 },
        { id: 'b', timestamp: 2, ...pin, set: '2ed', cardId: 11 },
        { id: 'c', timestamp: 3, action: 'set-note', cardName: 'Opt', cardId: 11, note: 'x' },
      ],
      lines: deckRetargetLines(data),
      ops: DECK_ID_OPS,
    })
    expect(result.conflicts.map(({ change }) => change.id)).toEqual(['b', 'c'])
    expect(result.data.sections[0]?.cards[0]).toMatchObject({ cardId: 6, note: 'mine' })
  })

  /** `data` and `state` once a save numbered the one new line `cardId`. */
  const savedAs = (
    data: WantedListCardEntry[],
    state: RetargetState,
    cardId: number,
  ): WantedListCardEntry[] => {
    settleRetargetState(state, (id) => (id === -1 ? cardId : id))
    return data.map((entry) => (entry.cardId === -1 ? { ...entry, cardId } : entry))
  }

  it('keeps placeholders on new lines, and lets a later batch find them by what the save called them', () => {
    const data = wanted('Opt', 'Ponder', 'Preordain')
    const state = createRetargetState()
    const first = importIntoList({
      data,
      changes: [
        { id: 'r', timestamp: 1, action: 'remove', cardName: 'Ponder', cardId: 2 },
        { id: 'a', timestamp: 2, action: 'add', cardName: 'Sol Ring', cardId: 15 },
      ],
      lines: retargetLines(data),
      ops: WANTED_ID_OPS,
      state,
    })
    expect(first.conflicts).toEqual([])
    expect(first.applied.map((change) => ('cardId' in change ? change.cardId : undefined))).toEqual(
      [2, -1],
    )

    // The save gave the new line the number the removal freed.
    const saved = savedAs(first.data, state, 2)
    const second = importIntoList({
      data: saved,
      changes: [
        { id: 'n', timestamp: 3, action: 'set-note', cardName: 'Sol Ring', cardId: 15, note: 'x' },
      ],
      lines: retargetLines(saved),
      ops: WANTED_ID_OPS,
      state,
    })
    expect(second.applied).toMatchObject([{ action: 'set-note', cardId: 2 }])
  })

  it('re-targets a pin on a wanted list as the arrival it is there, not as the pinned entry', () => {
    // A wanted list does not convert a pinned entry: the copy is appended. A
    // later edit naming the copy must find the new entry, not the old one.
    const data = wanted('Opt', 'Ponder', 'Preordain')
    const state = createRetargetState()
    const first = importIntoList({
      data,
      changes: [
        {
          id: 'p',
          timestamp: 1,
          action: 'move-to',
          cardName: 'Opt',
          // Exported as an in-place pin of `&1` — which a wanted list never is.
          cardId: 1,
          replacesCardId: 1,
          from: { type: 'collection', name: 'Binder' },
          set: 'm21',
          collectorNumber: '59',
        },
      ],
      lines: retargetLines(data),
      ops: WANTED_ID_OPS,
      state,
    })
    expect(first.conflicts).toEqual([])
    expect(first.applied).toMatchObject([{ action: 'move-to', cardId: -1 }])

    const saved = savedAs(first.data, state, 4)
    const second = importIntoList({
      data: saved,
      changes: [
        { id: 'n', timestamp: 2, action: 'set-note', cardName: 'Opt', cardId: 1, note: 'x' },
      ],
      lines: retargetLines(saved),
      ops: WANTED_ID_OPS,
      state,
    })
    expect(second.applied).toMatchObject([{ action: 'set-note', cardId: 4 }])
  })

  it('a pin on a wanted list leaves nothing a save has to look up', () => {
    const pin = {
      id: 'p',
      timestamp: 2,
      action: 'move-to',
      cardName: 'Opt',
      cardId: -1,
      replacesCardId: -1,
      from: { type: 'collection', name: 'Binder' },
      set: 'm21',
      collectorNumber: '59',
    } as const
    const replacement = { set: 'xln', collectorNumber: '65' } as const
    for (const change of [pin, { ...pin, replacement }]) {
      const data = wanted('Ponder')
      const { applied, conflicts } = importIntoList({
        data,
        changes: [change],
        lines: retargetLines(data),
        ops: WANTED_ID_OPS,
      })
      expect(conflicts).toEqual([])
      const saved = replayAssigningIds(data, applied, WANTED_ID_OPS, {
        strictIds: true,
        isProvisional: (id) => id < 0,
      })
      expect(saved.unmatched).toEqual([])
      expect(saved.changes).toMatchObject([{ action: 'move-to', cardId: 2 }])
      expect(
        saved.changes.flatMap((c) => ('replacesCardId' in c ? [c.replacesCardId] : [])),
      ).toEqual('replacement' in change ? [2] : [])
    }
  })

  it('drops a change the list refuses from what applies and reports it without its placeholder', () => {
    const data = wanted('Opt')
    const result = importIntoList({
      data,
      changes: [
        { id: 'a', timestamp: 1, action: 'add', cardName: 'Sol Ring', cardId: 15 },
        { id: 'c', timestamp: 2, action: 'set-commander', cardName: 'Sol Ring', cardId: 15 },
      ],
      lines: retargetLines(data),
      ops: WANTED_ID_OPS,
    })
    expect(result.applied.map((change) => change.action)).toEqual(['add'])
    expect(result.conflicts).toEqual([
      {
        change: { id: 'c', timestamp: 2, action: 'set-commander', cardName: 'Sol Ring' },
        reason: 'not-applicable',
      },
    ])
  })
})

describe('importIntoList — an arrival under a live line’s id (decks)', () => {
  const LEA = { set: 'lea', collectorNumber: '161' } as const
  const M10 = { set: 'm10', collectorNumber: '146' } as const
  /** A pinned LEA Bolt line under `&9`, three copies. */
  const PINNED_BOLT: Card = { quantity: 3, name: 'Lightning Bolt', ...LEA, cardId: 9 }

  const deckOf = (...cards: Card[]): DeckData => ({
    name: 'Burn',
    sections: [{ name: 'Main', cards }],
  })

  /** A deck line as the deck file writes it, without the list-item dash. */
  const lineText = (card: Card): string => serializeCardLine(card).replace(/^- /, '')

  const importInto = (
    deck: DeckData,
    changes: ChangeEvent[],
    listLabels?: readonly CardLabel[],
  ) => {
    const result = importIntoList({
      data: deck,
      changes,
      lines: deckRetargetLines(deck),
      ops: DECK_ID_OPS,
      listLabels,
    })
    return { ...result, lines: result.data.sections.flatMap((s) => s.cards.map(lineText)) }
  }

  const BINDER: ListRef = { type: 'collection', name: 'Binder' }

  /** What a deck tile's `+` records (`incrementDeckCard`) on a line with no labels or tags. */
  const plus = (cardId: number): ChangeEvent => createAddChange('Lightning Bolt', { cardId })

  it('a `+` on a pinned line joins it, keeping its id', () => {
    const result = importInto(deckOf(PINNED_BOLT), [plus(9)])
    expect(result.lines).toEqual(['4 Lightning Bolt (LEA:161) &9'])
    expect(result.conflicts).toEqual([])
    expect(result.applied).toMatchObject([{ action: 'add', cardId: 9 }])
  })

  it('two `+` and a `−` under the number stay on that line', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      plus(9),
      plus(9),
      createRemoveChange('Lightning Bolt', { cardId: 9 }),
    ])
    expect(result.lines).toEqual(['4 Lightning Bolt (LEA:161) &9'])
    expect(result.conflicts).toEqual([])
  })

  it('a number that names another card here: a new line, as before', () => {
    const result = importInto(deckOf({ quantity: 1, name: 'Opt', cardId: 9 }), [plus(9)])
    expect(result.lines).toEqual(['1 Opt &9', '1 Lightning Bolt &-1'])
  })

  it('no line under the number: a new line under a fresh id', () => {
    const result = importInto(deckOf({ quantity: 2, name: 'Lightning Bolt', ...M10, cardId: 4 }), [
      plus(9),
    ])
    expect(result.lines).toEqual(['2 Lightning Bolt (M10:146) &4', '1 Lightning Bolt &-1'])
  })

  it('an add recording another printing than the line under its number does not join it', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      createAddChange('Lightning Bolt', { cardId: 9, ...M10 }),
    ])
    expect(result.lines).toEqual([
      '3 Lightning Bolt (LEA:161) &9',
      '1 Lightning Bolt (M10:146) &-1',
    ])
  })

  it('an add joins the line its number names, whatever finish, labels and tags either has now', () => {
    const line: Card = { ...PINNED_BOLT, finish: 'foil', labels: ['proxy'], tags: ['Burn'] }
    for (const add of [plus(9), createAddChange('Lightning Bolt', { cardId: 9, ...LEA })]) {
      const result = importInto(deckOf(line), [add])
      expect(result.lines).toEqual([lineText({ ...line, quantity: 4 })])
      expect(result.conflicts).toEqual([])
    }
  })

  it('an add under a number that is another card here joins no line of another finish', () => {
    const result = importInto(
      deckOf(
        { quantity: 1, name: 'Opt', cardId: 9 },
        { ...PINNED_BOLT, finish: 'foil', cardId: 4 },
      ),
      [createAddChange('Lightning Bolt', { cardId: 9, ...LEA })],
    )
    expect(result.lines).toEqual([
      '1 Opt &9',
      '3 Lightning Bolt (LEA:161) [foil] &4',
      '1 Lightning Bolt (LEA:161) &-1',
    ])
  })

  it('a real copy whose line is gone joins no proxy line, and a proxy does', () => {
    const line: Card = { ...PINNED_BOLT, labels: ['proxy'] }
    const real = createAddChange('Lightning Bolt', { cardId: 7, ...LEA })
    expect(importInto(deckOf(line), [real]).lines).toEqual([
      lineText(line),
      '1 Lightning Bolt (LEA:161) &-1',
    ])
    const proxy = createAddChange('Lightning Bolt', { cardId: 7, ...LEA, labels: ['proxy'] })
    expect(importInto(deckOf(line), [proxy]).lines).toEqual([lineText({ ...line, quantity: 4 })])
  })

  it('a copy added between two printing changes stays on its line', () => {
    // The editor keeps the last printing change, after the add made under the first.
    const result = importInto(deckOf({ quantity: 1, name: 'Lightning Bolt', cardId: 9 }), [
      createAddChange('Lightning Bolt', { cardId: 9, ...LEA }),
      createMoveFromChange('Lightning Bolt', { cardId: 9, ...LEA, to: BINDER }),
      createSetPrintingChange('Lightning Bolt', { cardId: 9, ...M10 }),
    ])
    expect(result.lines).toEqual(['1 Lightning Bolt (M10:146) &9'])
    expect(result.conflicts).toEqual([])
  })

  it('a copy that fills a name-only line in part joins the line its number names', () => {
    const result = importInto(
      deckOf(PINNED_BOLT, { quantity: 2, name: 'Lightning Bolt', cardId: 5 }),
      [
        createMoveToChange('Lightning Bolt', {
          cardId: 9,
          replacesCardId: 5,
          ...LEA,
          from: BINDER,
        }),
        createSetFinishChange('Lightning Bolt', { cardId: 9, finish: 'foil' }),
      ],
    )
    expect(result.lines).toEqual(['4 Lightning Bolt (LEA:161) [foil] &9', '1 Lightning Bolt &5'])
    expect(result.conflicts).toEqual([])
  })

  it('a moved copy the file gives no number keeps apart from a line the file edits', () => {
    const moved = createMoveToChange('Lightning Bolt', { ...LEA, from: BINDER })
    expect(importInto(deckOf(PINNED_BOLT), [moved]).lines).toEqual([
      '4 Lightning Bolt (LEA:161) &9',
    ])
    const note = createSetNoteChange('Lightning Bolt', { cardId: 9, note: 'mine' })
    expect(importInto(deckOf(PINNED_BOLT), [moved, note]).lines).toEqual([
      '3 Lightning Bolt (LEA:161) {mine} &9',
      '1 Lightning Bolt (LEA:161) &-1',
    ])
  })

  it('a line a copy merged onto is still the list’s own in a later batch', () => {
    const state = createRetargetState()
    const run = (data: DeckData, changes: ChangeEvent[]) =>
      importIntoList({ data, changes, lines: deckRetargetLines(data), ops: DECK_ID_OPS, state })
    const first = run(deckOf(PINNED_BOLT), [createAddChange('Lightning Bolt', LEA)])
    expect(first.applied).toMatchObject([{ action: 'add', cardId: 9 }])
    const note = createSetNoteChange('Lightning Bolt', { cardId: 9, note: 'x' })
    expect(run(first.data, [note]).conflicts).toEqual([])
  })

  it('a copy the file numbers as a new line keeps its edits to itself beside an identical line', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      createAddChange('Lightning Bolt', { cardId: -4, ...LEA }),
      createSetNoteChange('Lightning Bolt', { cardId: -4, note: 'x' }),
    ])
    expect(result.lines).toEqual([
      '3 Lightning Bolt (LEA:161) &9',
      '1 Lightning Bolt (LEA:161) {x} &-1',
    ])
  })

  it('a re-add of a removed real copy over a proxy line stays a real copy', () => {
    // The exporter's deck held `1 Sol Ring (C21:263) [proxy] &1`: it removed
    // the proxy and added a real copy, a line of its own.
    const result = importInto(
      deckOf({
        quantity: 2,
        name: 'Sol Ring',
        set: 'c21',
        collectorNumber: '263',
        labels: ['proxy'],
        cardId: 1,
      }),
      [
        createRemoveChange('Sol Ring', { cardId: 1, labels: ['proxy'] }),
        createAddChange('Sol Ring', { cardId: -1, set: 'c21', collectorNumber: '263' }),
      ],
    )
    expect(result.lines).toEqual(['1 Sol Ring (C21:263) [proxy] &1', '1 Sol Ring (C21:263) &-1'])
    expect(result.conflicts).toEqual([])
  })

  it('a `move-to` under a live line’s id takes the placeholder path', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      createMoveToChange('Lightning Bolt', { cardId: 9, from: BINDER }),
    ])
    expect(result.lines).toEqual(['3 Lightning Bolt (LEA:161) &9', '1 Lightning Bolt &-1'])
  })

  it('an id this import already gave a new line wins over the join', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      createAddChange('Lightning Bolt', { cardId: 9, ...M10 }),
      plus(9),
    ])
    expect(result.lines).toEqual([
      '3 Lightning Bolt (LEA:161) &9',
      '2 Lightning Bolt (M10:146) &-1',
    ])
  })

  it('a line the import drained is not joined: the `+` is a new copy, as before', () => {
    const result = importInto(
      deckOf({ ...PINNED_BOLT, quantity: 1 }, { quantity: 1, name: 'Opt', cardId: 1 }),
      [createRemoveChange('Lightning Bolt', { cardId: 9 }), plus(9)],
    )
    expect(result.lines).toEqual(['1 Opt &1', '1 Lightning Bolt &-1'])
    expect(result.conflicts).toEqual([])
  })

  it('a line drained before an id-less arrival: the `+` does not hold its number back', () => {
    const result = importInto(
      deckOf({ ...PINNED_BOLT, quantity: 1, cardId: 1 }, { quantity: 1, name: 'Opt', cardId: 2 }),
      [createRemoveChange('Lightning Bolt', { cardId: 1 }), createAddChange('Ponder'), plus(1)],
    )
    expect(result.lines).toEqual(['1 Opt &2', '1 Ponder &-1', '1 Lightning Bolt &-2'])
    expect(result.conflicts).toEqual([])
  })

  describe('a copy added to a line that is gone here is a new line, which the number then means', () => {
    const LEA_BOLT_1: Card = { quantity: 1, name: 'Lightning Bolt', ...LEA, cardId: 1 }
    const movedOut = createMoveFromChange('Lightning Bolt', { cardId: 1, ...LEA, to: BINDER })
    it('a move out recording a picked printing', () => {
      const result = importInto(deckOf(LEA_BOLT_1), [
        movedOut,
        plus(1),
        createMoveFromChange('Lightning Bolt', { cardId: 1, ...M10, to: BINDER }),
      ])
      expect(result.conflicts).toEqual([])
      expect(result.applied.map((change) => change.action)).toEqual([
        'move-from',
        'add',
        'move-from',
      ])
      expect(result.lines).toEqual([])
    })
    it('a pin converting the line in place', () => {
      const result = importInto(deckOf(LEA_BOLT_1), [
        movedOut,
        plus(1),
        createMoveToChange('Lightning Bolt', {
          cardId: 1,
          replacesCardId: 1,
          ...M10,
          from: BINDER,
        }),
      ])
      expect(result.conflicts).toEqual([])
      expect(result.lines).toEqual(['1 Lightning Bolt (M10:146) &-1'])
    })
  })

  it('a line with a copy left after a move out is still joined', () => {
    const result = importInto(deckOf({ ...PINNED_BOLT, quantity: 2 }), [
      createMoveFromChange('Lightning Bolt', { cardId: 9, ...LEA, to: BINDER }),
      plus(9),
    ])
    expect(result.lines).toEqual(['2 Lightning Bolt (LEA:161) &9'])
    expect(result.conflicts).toEqual([])
  })

  it('a join keeps what the import already did to the line', () => {
    const moveOut = (id: string) => ({
      ...createMoveFromChange('Lightning Bolt', { cardId: 9, ...M10, to: BINDER }),
      id,
    })
    const result = importInto(deckOf({ ...PINNED_BOLT, quantity: 2 }), [
      createSetPrintingChange('Lightning Bolt', { cardId: 9, ...M10 }),
      plus(9),
      moveOut('m1'),
      moveOut('m2'),
      moveOut('m3'),
    ])
    expect(result.conflicts).toEqual([])
    expect(result.applied).toHaveLength(5)
    expect(result.lines).toEqual([])
  })

  it('a join keeps a language the import set on the line', () => {
    const result = importInto(deckOf({ ...PINNED_BOLT, quantity: 2 }), [
      createSetLanguageChange('Lightning Bolt', { cardId: 9, language: 'ja' }),
      plus(9),
      createMoveFromChange('Lightning Bolt', { cardId: 9, ...LEA, language: 'ja', to: BINDER }),
    ])
    expect(result.conflicts).toEqual([])
    expect(result.lines).toEqual(['2 Lightning Bolt (LEA:161) [ja] &9'])
  })

  it('a `+` after a removal that found no line is a new copy, never one of another printing', () => {
    const result = importInto(deckOf(PINNED_BOLT), [
      createRemoveChange('Lightning Bolt', { cardId: 9, ...M10 }),
      plus(9),
      createSetNoteChange('Lightning Bolt', { cardId: 9, note: 'x' }),
    ])
    // &9 was an M10 Bolt where the file was made, and none is here.
    expect(result.conflicts.map((conflict) => conflict.change.action)).toEqual(['remove'])
    expect(result.lines).toEqual(['3 Lightning Bolt (LEA:161) &9', '1 Lightning Bolt {x} &-1'])
  })

  it('a `+` follows its number to the line a removal under it found', () => {
    const result = importInto(
      deckOf(PINNED_BOLT, { quantity: 2, name: 'Lightning Bolt', ...M10, cardId: 4 }),
      [
        createRemoveChange('Lightning Bolt', { cardId: 9, ...M10 }),
        plus(9),
        createSetNoteChange('Lightning Bolt', { cardId: 9, note: 'x' }),
      ],
    )
    expect(result.conflicts).toEqual([])
    expect(result.lines).toEqual([
      '3 Lightning Bolt (LEA:161) &9',
      '2 Lightning Bolt (M10:146) {x} &4',
    ])
  })

  it('a joined copy counts on the line: a `+` after a `−` that took the copy it added still joins', () => {
    const result = importInto(deckOf({ ...PINNED_BOLT, quantity: 1 }), [
      plus(9),
      createRemoveChange('Lightning Bolt', { cardId: 9 }),
      plus(9),
    ])
    expect(result.lines).toEqual(['2 Lightning Bolt (LEA:161) &9'])
    expect(result.conflicts).toEqual([])
  })

  it('a line a splitting pin drained is not joined', () => {
    const result = importInto(
      deckOf(
        { quantity: 1, name: 'Lightning Bolt', cardId: 5 },
        { quantity: 1, name: 'Opt', cardId: 1 },
      ),
      [
        createMoveToChange('Lightning Bolt', {
          cardId: 7,
          replacesCardId: 5,
          ...M10,
          from: BINDER,
        }),
        createAddChange('Ponder'),
        plus(5),
      ],
    )
    expect(result.conflicts).toEqual([])
    expect(result.lines).toEqual([
      '1 Lightning Bolt (M10:146) &-1',
      '1 Opt &1',
      '1 Ponder &-2',
      '1 Lightning Bolt &-3',
    ])
  })

  it('a line that arrives without its quantity cannot be judged, so it is not joined', () => {
    const result = retargetImportedChanges({
      changes: [plus(9)],
      lines: [{ ...LEA_BOLT, cardId: 9 }],
      allocateId: allocator(-1),
      joinsLiveLine: true,
    })
    expect(result.retargeted).toMatchObject([{ action: 'add', cardId: -1 }])
  })

  it('a later edit of the card under the number follows the joined line; another card under it is a conflict', () => {
    const result = importInto(deckOf(PINNED_BOLT, { quantity: 1, name: 'Opt', cardId: 2 }), [
      plus(9),
      createSetFinishChange('Lightning Bolt', { cardId: 9, finish: 'foil' }),
      createRemoveChange('Opt', { cardId: 9 }),
    ])
    expect(result.lines).toEqual(['4 Lightning Bolt (LEA:161) [foil] &9', '1 Opt &2'])
    expect(result.conflicts).toMatchObject([{ change: { cardName: 'Opt' } }])
  })

  it('a collection is unchanged: an add under a live entry’s id is a new entry, and the id then names it', () => {
    const entries: CollectionCardEntry[] = [
      {
        name: 'Lightning Bolt',
        ...LEA,
        finish: 'nonfoil',
        condition: 'NM',
        price: 0,
        fileOrder: 0,
        section: 'Main',
        cardId: 9,
      },
    ]
    const result = importIntoList({
      data: entries,
      changes: [
        createAddChange('Lightning Bolt', {
          cardId: 9,
          ...LEA,
          finish: 'nonfoil',
          condition: 'NM',
        }),
        // The exporter's follow-up on the copy it added: the new entry, not `&9`.
        createAddTagChange('Lightning Bolt', { cardId: 9, tag: 'burn' }),
      ],
      lines: retargetLines(entries),
      ops: COLLECTION_ID_OPS,
    })
    expect(result.data.map((entry) => [entry.cardId, entry.tags])).toEqual([
      [9, undefined],
      [-1, ['burn']],
    ])
    expect(result.applied).toMatchObject([
      { action: 'add', cardId: -1 },
      { action: 'add-tag', cardId: -1 },
    ])
  })
})
