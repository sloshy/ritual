import { describe, expect, test } from 'bun:test'
import type { CardArtRef } from '../../src/list/card-art'
import type { CardArtRefs } from '../../src/editor/card-art-view'
import {
  addCardArtPlan,
  type AddedCopyOutcome,
  applyArtWrites,
  artDisplayRefs,
  artUndoActions,
  type StagedArt,
  resolvePendingArt,
} from '../../src/editor/pending-art'

/**
 * The staged-art bookkeeping an editor does around a save: which write lands on
 * which `&N`, what an undo takes back, and what the list holds afterwards.
 *
 * These are the whole of the mechanism's decision-making — the editor model
 * (`editor-art.ts`) only keeps the tables — so the cases that matter live here
 * rather than behind a browser.
 */

const RING: CardArtRef = { file: 'proxies/sol-ring.png' }
const BOLT: CardArtRef = { url: 'https://example.com/bolt.jpg' }

describe('resolvePendingArt', () => {
  const pending = new Map<number, CardArtRef | null>([
    [-1, RING],
    [2, BOLT],
  ])

  test('aims each staged write at the id the save gave its line', () => {
    expect(resolvePendingArt(pending, new Map([[-1, 9]]), new Set([2, 9]))).toEqual([
      { cardId: 2, stagedId: 2, art: BOLT },
      { cardId: 9, stagedId: -1, art: RING },
    ])
  })

  test('leaves out a line the saved file does not hold: one still unsaved, or one that is gone', () => {
    expect(resolvePendingArt(pending, new Map(), new Set([2]))).toEqual([
      { cardId: 2, stagedId: 2, art: BOLT },
    ])
    expect(resolvePendingArt(pending, new Map([[-1, 9]]), new Set([9]))).toEqual([
      { cardId: 9, stagedId: -1, art: RING },
    ])
  })

  test('carries a staged clear through as a write', () => {
    expect(resolvePendingArt(new Map([[7, null]]), new Map(), new Set([7]))).toEqual([
      { cardId: 7, stagedId: 7, art: null },
    ])
  })
})

describe('artDisplayRefs', () => {
  test('lays the staged edits over what the list holds', () => {
    const baseline: CardArtRefs = new Map<number, CardArtRef>([
      [1, RING],
      [2, BOLT],
    ])
    const pending = new Map<number, CardArtRef | null>([
      [2, null],
      [3, RING],
    ])
    expect([...artDisplayRefs(baseline, pending)]).toEqual([
      [1, RING],
      [3, RING],
    ])
  })

  test('returns the baseline itself when nothing is staged', () => {
    const baseline: CardArtRefs = new Map([[1, RING]])
    expect(artDisplayRefs(baseline, new Map())).toBe(baseline)
  })
})

describe('applyArtWrites', () => {
  test('lays only the writes that landed over the list’s art', () => {
    const baseline: CardArtRefs = new Map<number, CardArtRef>([
      [1, RING],
      [2, BOLT],
    ])
    const after = applyArtWrites(baseline, [
      { cardId: 2, stagedId: 2, art: null },
      { cardId: 3, stagedId: 7, art: RING },
    ])
    expect([...after]).toEqual([
      [1, RING],
      [3, RING],
    ])
  })

  test('returns the list’s art itself when nothing landed', () => {
    // Every art write of a save failing must not invalidate the editors' memos.
    const baseline: CardArtRefs = new Map([[1, RING]])
    expect(applyArtWrites(baseline, [])).toBe(baseline)
  })
})

describe('addCardArtPlan', () => {
  const recorded = (cardId: number | undefined): AddedCopyOutcome => ({ kind: 'recorded', cardId })
  const cancelled = (cardId: number, survivorId: number | undefined): AddedCopyOutcome => ({
    kind: 'cancelled',
    cardId,
    survivorId,
  })

  test('a new line stages whatever the add carried, art or a clear', () => {
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: RING,
        copies: [recorded(4)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'set', cardId: 4, art: RING }]])
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: null,
        copies: [recorded(4)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'set', cardId: 4, art: null }]])
  })

  test('copies sharing one new line stage it once, under the first copy', () => {
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: RING,
        copies: [recorded(4), recorded(4)],
        copyModel: 'quantity',
      }),
    ).toEqual([[{ kind: 'set', cardId: 4, art: RING }], []])
  })

  test('per-entry copies each stage their own line', () => {
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: RING,
        copies: [recorded(4), recorded(5)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'set', cardId: 4, art: RING }], [{ kind: 'set', cardId: 5, art: RING }]])
  })

  test('copies joining an existing line only speak up when art was named', () => {
    const mergeTarget = { cardId: 5 }
    expect(
      addCardArtPlan({ mergeTarget, art: RING, copies: [recorded(5)], copyModel: 'quantity' }),
    ).toEqual([[{ kind: 'set', cardId: 5, art: RING }]])
    // Adding a copy without art must never clear what the target line wears.
    expect(
      addCardArtPlan({ mergeTarget, art: null, copies: [recorded(5)], copyModel: 'quantity' }),
    ).toEqual([[]])
  })

  test('a merging copy that cancels a pending decrement leaves the line’s art alone', () => {
    const mergeTarget = { cardId: 5 }
    expect(
      addCardArtPlan({ mergeTarget, art: null, copies: [cancelled(5, 5)], copyModel: 'quantity' }),
    ).toEqual([[]])
    expect(
      addCardArtPlan({ mergeTarget, art: BOLT, copies: [cancelled(5, 5)], copyModel: 'quantity' }),
    ).toEqual([[{ kind: 'set', cardId: 5, art: BOLT }]])
  })

  test('a merge onto a line with no id stages nothing', () => {
    expect(
      addCardArtPlan({
        mergeTarget: { cardId: undefined },
        art: RING,
        copies: [recorded(undefined)],
        copyModel: 'quantity',
      }),
    ).toEqual([[]])
  })

  test('a plain re-add that cancels a removal takes its staging back', () => {
    // The session now touches nothing, so the surviving line is left exactly as
    // the file has it — art included, and the carried id gives up its staging.
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: null,
        copies: [cancelled(5, 5)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'reset', cardId: 5 }]])
  })

  test('copies after one that restored its line join that line, never clearing its art', () => {
    // Deck `&5 ×1`, removed, then Add Card ×2 of the same printing: the first
    // copy cancels the removal (the line is back), the second merges onto it —
    // and must not stage a clear that would delete the line's art on save.
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: null,
        copies: [cancelled(5, 5), recorded(5)],
        copyModel: 'quantity',
      }),
    ).toEqual([[{ kind: 'reset', cardId: 5 }], []])
  })

  test('per-entry copies after one that restored its line stage their own lines', () => {
    // Collection `&5`, removed, then Add Card ×2 of the same printing: the first
    // copy cancels the removal, the second is a new entry `&6` of its own.
    const copies = [cancelled(5, 5), recorded(6)]
    expect(
      addCardArtPlan({ mergeTarget: null, art: RING, copies, copyModel: 'per-entry' }),
    ).toEqual([[{ kind: 'set', cardId: 5, art: RING }], [{ kind: 'set', cardId: 6, art: RING }]])
    // With no art, the new entry still gets the clear a recycled id needs.
    expect(
      addCardArtPlan({ mergeTarget: null, art: null, copies, copyModel: 'per-entry' }),
    ).toEqual([[{ kind: 'reset', cardId: 5 }], [{ kind: 'set', cardId: 6, art: null }]])
  })

  test('a re-add carrying art puts it on the line that survived', () => {
    // Owner rule: art returns after a removal either through undo or through a
    // re-add that names art. The pool hands the re-add the number the removal
    // released — which is why the two cancel — so one staging is all it takes,
    // and a reset would undo the write beside it.
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: BOLT,
        copies: [cancelled(2, 2)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'set', cardId: 2, art: BOLT }]])
  })

  test('a cancellation naming a different line retires the carried id first', () => {
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: BOLT,
        copies: [cancelled(7, 2)],
        copyModel: 'per-entry',
      }),
    ).toEqual([
      [
        { kind: 'reset', cardId: 7 },
        { kind: 'set', cardId: 2, art: BOLT },
      ],
    ])
  })

  test('art is refused, not misfiled, when the cancelled removal names no line', () => {
    // A removal with no `&N` still cancels an add that has one, and then there
    // is no line to aim at: staging against the carried id would write to a
    // number no saved line holds, which the save's liveness filter drops without
    // a word. Taking the staging back keeps the sidecar honest instead.
    expect(
      addCardArtPlan({
        mergeTarget: null,
        art: RING,
        copies: [cancelled(7, undefined)],
        copyModel: 'per-entry',
      }),
    ).toEqual([[{ kind: 'reset', cardId: 7 }]])
  })
})

/** A staged-art reader over `table`. */
function stagedIn(table: [number, CardArtRef | null][]): (cardId: number) => StagedArt {
  const staged = new Map(table)
  return (cardId) => (staged.has(cardId) ? (staged.get(cardId) ?? null) : undefined)
}

describe('artUndoActions', () => {
  test('puts each id back to what it held, resetting one that held nothing', () => {
    const staged = stagedIn([
      [2, BOLT],
      [5, RING],
    ])
    const restores = [
      { cardId: 2, before: RING, after: BOLT },
      { cardId: 5, before: undefined, after: RING },
    ]
    expect(artUndoActions(restores, staged)).toEqual([
      { kind: 'set', cardId: 2, art: RING },
      { kind: 'reset', cardId: 5 },
    ])
  })

  test('leaves alone an id changed since the action (the art dialog’s later edit stands)', () => {
    const DIALOG: CardArtRef = { url: 'https://example.test/dialog.png' }
    expect(
      artUndoActions([{ cardId: 5, before: undefined, after: RING }], stagedIn([[5, DIALOG]])),
    ).toEqual([])
  })
})
