import { describe, expect, test } from 'bun:test'
import {
  NO_ART_FLUSH,
  NO_STAGED_ART,
  applyArtActions,
  artDisplay,
  artStateFromLoad,
  artWritten,
  renumberStagedArt,
  recordFlushedArt,
  resetStagedArt,
  settleArtAfterSave,
  stageArt,
  stagedArtForLines,
  stagedArtOf,
  stagedArtOnLines,
  unattemptedArt,
  type EditorArtState,
  type FlushedArtLine,
} from '../../../src/editor/editor-art'
import { artUndoActions, type PendingArt } from '../../../src/editor/pending-art'
import type { CardArtRef } from '../../../src/list/card-art'
import { BOLT_ART, RING } from '../../helpers/editor-model'

/**
 * The art half of the editor model: what is staged against which `&N`, what
 * an add's art edits replaced (so undo can put it back), and what a save and
 * its art writes leave behind. Where each write lands is `pending-art.ts`'s
 * decision and is pinned in `pending-art.test.ts`.
 */

const BOLT = BOLT_ART

/** An art state with `saved` on disk for the given ids and `staged` over it. */
function artOf(
  saved: [number, CardArtRef][],
  staged: [number, CardArtRef | null][] = [],
): EditorArtState {
  return { saved: new Map(saved), staged: new Map(staged) }
}

describe('artStateFromLoad', () => {
  test('takes the sidecar as saved, and stages nothing', () => {
    const art = artStateFromLoad({ '3': RING })

    expect(artDisplay(art).get(3)).toEqual(RING)
    expect(art.staged.size).toBe(0)
  })
})

describe('stageArt', () => {
  test('stages a reference over the saved art', () => {
    const art = stageArt(artOf([[3, RING]]), 3, BOLT)
    expect(stagedArtOf(art, 3)).toEqual(BOLT)
    expect(artDisplay(art).get(3)).toEqual(BOLT)
  })

  test('a clear with nothing to clear is not staged, and returns the art itself', () => {
    const art = artOf([[3, RING]])
    expect(stageArt(art, 7, null)).toBe(art)
  })

  test('a clear with nothing to clear drops what was staged for the id', () => {
    const art = stageArt(artOf([], [[7, BOLT]]), 7, null)
    expect(stagedArtOf(art, 7)).toBeUndefined()
  })

  test('a clear over saved art is staged, and hides it', () => {
    const art = stageArt(artOf([[3, RING]]), 3, null)
    expect(stagedArtOf(art, 3)).toBeNull()
    expect(artDisplay(art).has(3)).toBe(false)
  })
})

describe('resetStagedArt', () => {
  test('reveals the saved art again, and returns the art itself when nothing was staged', () => {
    const art = artOf([[3, RING]], [[3, BOLT]])
    expect(artDisplay(resetStagedArt(art, 3)).get(3)).toEqual(RING)
    expect(resetStagedArt(art, 9)).toBe(art)
  })
})

describe('artWritten', () => {
  test('adopts what the sidecar now holds and drops anything staged for the id', () => {
    const art = artWritten(artOf([[3, RING]], [[3, BOLT]]), 3, BOLT)

    expect(art.saved.get(3)).toEqual(BOLT)
    expect(stagedArtOf(art, 3)).toBeUndefined()
  })

  test('a written clear removes the saved art', () => {
    expect(artWritten(artOf([[3, RING]]), 3, null).saved.has(3)).toBe(false)
  })
})

describe('recordFlushedArt', () => {
  const OTHER: CardArtRef = { url: 'https://example.test/other.png' }
  const boltWrite = { cardId: 2, cardName: 'Lightning Bolt', art: BOLT } as const
  /** Each id's line in the load, as `useEditor` classifies it; any other id has none. */
  const linesOf =
    (lines: [number, FlushedArtLine][]) =>
    (cardId: number): FlushedArtLine =>
      new Map(lines).get(cardId) ?? { kind: 'none' }
  const fileBolt = linesOf([[2, { kind: 'file', cardName: 'Lightning Bolt' }]])

  test('a write on the file’s line of its card is saved art, and shows', () => {
    const art = recordFlushedArt(artOf([], []), [boltWrite], fileBolt)

    expect(art.saved.get(2)).toEqual(BOLT)
    expect(stagedArtOf(art, 2)).toBeUndefined()
    expect(artDisplay(art).get(2)).toEqual(BOLT)
  })

  test('art staged since under that id is newer intent: it stays staged, and shows', () => {
    const art = recordFlushedArt(artOf([], [[2, OTHER]]), [boltWrite], fileBolt)

    expect(art.saved.get(2)).toEqual(BOLT)
    expect(stagedArtOf(art, 2)).toEqual(OTHER)
    expect(artDisplay(art).get(2)).toEqual(OTHER)
  })

  test('a written clear removes the saved art of the file’s line', () => {
    const art = recordFlushedArt(
      artOf([[2, RING]]),
      [{ cardId: 2, cardName: 'Lightning Bolt', art: null }],
      fileBolt,
    )

    expect(art.saved.has(2)).toBe(false)
    expect(artDisplay(art).has(2)).toBe(false)
  })

  test('a line this session made under the id gets a staged clear, so it does not wear that art', () => {
    const art = recordFlushedArt(artOf([], []), [boltWrite], linesOf([[2, { kind: 'session' }]]))

    expect(stagedArtOf(art, 2)).toBeNull()
    expect(artDisplay(art).has(2)).toBe(false)
  })

  test('a line this session made under the id keeps the art staged for it', () => {
    const before = artOf([], [[2, OTHER]])
    const art = recordFlushedArt(before, [boltWrite], linesOf([[2, { kind: 'session' }]]))

    expect(art).toBe(before)
  })

  test('a write whose id names another card on the file’s line, or no line, is left for the next load', () => {
    const before = artOf([], [])
    const counterspell = linesOf([[2, { kind: 'file', cardName: 'Counterspell' }]])

    expect(recordFlushedArt(before, [boltWrite], counterspell)).toBe(before)
    expect(recordFlushedArt(before, [boltWrite], linesOf([]))).toBe(before)
  })

  test('records each write of one flush on its own, leaving art staged under another id alone', () => {
    const art = recordFlushedArt(
      artOf([], [[1, OTHER]]),
      [boltWrite, { cardId: 3, cardName: 'Lightning Bolt', art: RING }],
      linesOf([
        [1, { kind: 'file', cardName: 'Sol Ring' }],
        [2, { kind: 'file', cardName: 'Lightning Bolt' }],
        [3, { kind: 'file', cardName: 'Counterspell' }],
      ]),
    )

    expect(art.saved.get(2)).toEqual(BOLT)
    expect(art.saved.has(3)).toBe(false)
    expect(stagedArtOf(art, 1)).toEqual(OTHER)
  })
})

describe('applyArtActions', () => {
  test('makes the edits and records each touched id before and after, once per id', () => {
    const { art, restores } = applyArtActions(
      artOf(
        [[3, RING]],
        [
          [2, RING],
          [3, null],
        ],
      ),
      [
        { kind: 'reset', cardId: 7 },
        { kind: 'set', cardId: 2, art: BOLT },
        { kind: 'set', cardId: 3, art: BOLT },
      ],
    )

    expect(restores).toEqual([
      { cardId: 7, before: undefined, after: undefined },
      { cardId: 2, before: RING, after: BOLT },
      { cardId: 3, before: null, after: BOLT },
    ])
    expect([...art.staged]).toEqual([
      [2, BOLT],
      [3, BOLT],
    ])
  })

  test('an undo restores exactly what the action changed, end to end', () => {
    const start = artOf([], [[5, RING]])
    const { art, restores } = applyArtActions(start, [{ kind: 'set', cardId: 5, art: BOLT }])
    const undone = applyArtActions(
      art,
      artUndoActions(restores, (cardId) => stagedArtOf(art, cardId)),
    ).art

    expect([...undone.staged]).toEqual([[5, RING]])
  })
})

describe('renumberStagedArt', () => {
  test('moves a staged entry to what its line is called now, and leaves the rest', () => {
    const art = artOf(
      [],
      [
        [-1, RING],
        [4, BOLT],
      ],
    )
    expect([...renumberStagedArt(art, new Map([[-1, 7]])).staged].sort()).toEqual([
      [4, BOLT],
      [7, RING],
    ])
    expect(renumberStagedArt(art, new Map([[-9, 7]]))).toBe(art)
  })

  test('of two entries meeting on one line, the line that stayed keeps its own', () => {
    const art = artOf(
      [],
      [
        [-1, RING],
        [4, BOLT],
      ],
    )
    expect([...renumberStagedArt(art, new Map([[-1, 4]])).staged]).toEqual([[4, BOLT]])
  })
})

describe('unattemptedArt', () => {
  test('leaves out a write already attempted under the same staged id with the same reference', () => {
    const attempted: PendingArt[] = [{ cardId: 8, stagedId: 7, art: RING }]
    const planned: PendingArt[] = [
      // The same staging, aimed again (even at another id): attempted.
      { cardId: 9, stagedId: 7, art: RING },
      // Another reference staged under that id since: not attempted.
      { cardId: 8, stagedId: 7, art: BOLT },
      // An equal reference that is another object: not attempted.
      { cardId: 8, stagedId: 7, art: { ...RING } },
      // The same reference staged under another id: not attempted.
      { cardId: 4, stagedId: 4, art: RING },
      // A clear staged under another id: not attempted.
      { cardId: 3, stagedId: 3, art: null },
    ]

    expect(unattemptedArt(planned, attempted)).toEqual(planned.slice(1))
    expect(unattemptedArt(planned, [])).toEqual(planned)
    expect(unattemptedArt([], attempted)).toEqual([])
  })

  test('a staged clear is attempted once', () => {
    const clear: PendingArt = { cardId: 3, stagedId: 3, art: null }
    expect(unattemptedArt([{ ...clear }], [clear])).toEqual([])
  })
})

describe('settleArtAfterSave', () => {
  const NONE: ReadonlySet<number> = new Set()
  /** A write to `cardId` of art staged under the placeholder `-cardId`. */
  const write = (cardId: number, art: CardArtRef | null): PendingArt => ({
    cardId,
    stagedId: -cardId,
    art,
  })

  test('retires the entries the flush wrote and adopts what landed', () => {
    const flushed = write(7, RING)
    const settled = settleArtAfterSave(artOf([], [[-7, RING]]), NONE, {
      writes: [flushed],
      landed: [flushed],
    })

    expect(settled.staged.size).toBe(0)
    expect(settled.saved.get(7)).toEqual(RING)
  })

  test('keeps an id re-staged while the write was in flight, and the entries it never wrote', () => {
    const flushed = write(7, RING)
    // The art dialog re-staged -7 while its write was out; -9 waits for the next save.
    const art = artOf(
      [],
      [
        [-7, BOLT],
        [-9, RING],
      ],
    )
    const settled = settleArtAfterSave(art, NONE, { writes: [flushed], landed: [flushed] })

    expect([...settled.staged]).toEqual([
      [-7, BOLT],
      [-9, RING],
    ])
  })

  test('a failed write is retired but not adopted into the saved art', () => {
    const art = artOf(
      [],
      [
        [-7, RING],
        [-8, BOLT],
      ],
    )
    const landed = write(7, RING)
    const settled = settleArtAfterSave(art, NONE, {
      writes: [landed, write(8, BOLT)],
      landed: [landed],
    })

    expect(settled.saved.get(7)).toEqual(RING)
    expect(settled.saved.has(8)).toBe(false)
    expect(settled.staged.size).toBe(0)
  })

  test('the art of a line the save took out goes, even when a new line got its number', () => {
    const art = artOf(
      [
        [3, RING],
        [4, BOLT],
      ],
      [[-9, BOLT]],
    )
    const settled = settleArtAfterSave(art, new Set([4]), NO_ART_FLUSH)
    expect([...settled.saved]).toEqual([[4, BOLT]])
    expect([...settled.staged]).toEqual([[-9, BOLT]])

    const onIt = settleArtAfterSave(artOf([[3, RING]], [[-3, BOLT]]), NONE, {
      writes: [write(3, BOLT)],
      landed: [write(3, BOLT)],
    })
    expect([...onIt.saved]).toEqual([[3, BOLT]])
  })
})

describe('staged art follows its line', () => {
  const names = (entries: [number, string][]): ReadonlyMap<number, string> => new Map(entries)

  test('stagedArtOnLines drops the art of ids no line holds and records what each held', () => {
    const art = artOf(
      [],
      [
        [2, RING],
        [9, BOLT],
      ],
    )
    const { art: next, restores } = stagedArtOnLines(art, names([[2, 'Sol Ring']]))

    expect([...next.staged]).toEqual([[2, RING]])
    expect(restores).toEqual([{ cardId: 9, before: BOLT, after: undefined }])
  })

  test('stagedArtOnLines returns the art itself when every staged id is live', () => {
    const art = artOf([], [[2, RING]])
    expect(stagedArtOnLines(art, names([[2, 'Sol Ring']])).art).toBe(art)
  })

  test('stagedArtForLines keeps an entry only on a line that still names the same card', () => {
    const art = artOf(
      [],
      [
        [2, RING],
        [3, BOLT],
        [4, BOLT],
      ],
    )
    const before = names([
      [2, 'Sol Ring'],
      [3, 'Brainstorm'],
      [4, 'Ponder'],
    ])
    const after = names([
      [2, 'Sol Ring'],
      [3, 'Forest'],
    ])

    expect([...stagedArtForLines(art, before, after, before).staged]).toEqual([[2, RING]])
  })
})

describe('no-op identity', () => {
  test('a fresh load stages nothing, through the one empty table', () => {
    expect(artStateFromLoad(undefined).staged).toBe(NO_STAGED_ART)
  })

  test('artWritten returns the art itself when the sidecar already holds that and nothing is staged', () => {
    const art = artOf([[3, RING]])
    expect(artWritten(art, 3, RING)).toBe(art)
    expect(artWritten(art, 7, null)).toBe(art)
  })

  test('settleArtAfterSave returns the art itself when every line stays and nothing was flushed', () => {
    const art = artOf([[3, RING]], [[3, BOLT]])
    expect(settleArtAfterSave(art, new Set([3]), NO_ART_FLUSH)).toBe(art)
  })
})
