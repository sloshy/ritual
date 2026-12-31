import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import * as path from 'node:path'
import {
  createSessionArtChanges,
  currentSessionArt,
  noteArtArrival,
  noteArtLineRemoved,
  noteArtLineRestored,
  noteArtRenumbered,
  noteArtRepack,
  noteArtSet,
  pendingSessionArt,
  type SessionArtChanges,
} from '../../src/commands/session/art'
import { reconcileCardArtMap, type CardArtRef } from '../../src/list/card-art'
import { createWorkspace, removeWorkspace } from '../helpers/workspace'
import { scratchListPath } from '../test-utils'

const proxy: CardArtRef = { file: 'proxies/sol-ring.jpg' }
const alter: CardArtRef = { file: 'alters/island.webp' }
const remote: CardArtRef = { url: 'https://example.com/bolt.png' }

/** A session's pending art, as plain data; `cleared` is there only when an id is in it. */
type PendingArtView = { removed: number[]; cleared?: number[]; added: [number, CardArtRef][] }

/** The reconcile input a save would apply, as plain data. */
function pending(art: SessionArtChanges): PendingArtView {
  const input = pendingSessionArt(art)
  const cleared = [...(input.cleared ?? [])].sort((a, b) => a - b)
  return {
    removed: [...(input.removed ?? [])].sort((a, b) => a - b),
    ...(cleared.length > 0 ? { cleared } : {}),
    added: [...(input.added ?? [])].sort((a, b) => a[0] - b[0]),
  }
}

/** The art a save would leave on file, given what the sidecar held before. */
function onFile(art: SessionArtChanges, before: [number, CardArtRef][]): [number, CardArtRef][] {
  return [...reconcileCardArtMap(new Map(before), pendingSessionArt(art)).art]
}

describe('session art — staging an edit', () => {
  test('a set files the reference, a clear drops it without reporting the line gone', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 12, null)
    expect(pending(art)).toEqual({ removed: [], cleared: [12], added: [[5, proxy]] })
    expect(onFile(art, [[12, alter]])).toEqual([[5, proxy]])
  })

  test('the newest set for a card wins', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 5, alter)
    expect(pending(art)).toEqual({ removed: [], added: [[5, alter]] })
  })

  test('an edit outranks the art a moved card arrived with', () => {
    const art = createSessionArtChanges()
    noteArtArrival(art, 5, proxy)
    noteArtSet(art, 5, remote)
    expect(pending(art)).toEqual({ removed: [], added: [[5, remote]] })
  })

  test('an arrival outranks an edit staged for the id the moved card took over', () => {
    // The id belonged to a different card, so the edit filed under it is not
    // about the card that has it now.
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtLineRemoved(art, 5)
    noteArtArrival(art, 5, remote)
    expect(pending(art)).toEqual({ removed: [5], added: [[5, remote]] })
  })
})

describe('session art — edits meeting a removal', () => {
  test('removing the line wins over art set on it earlier', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtLineRemoved(art, 5)
    expect(pending(art)).toEqual({ removed: [5], added: [] })
  })

  test('undoing that removal brings the staged art back with the line', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    const departed = noteArtLineRemoved(art, 5)
    noteArtLineRestored(art, 5, departed)
    expect(pending(art)).toEqual({ removed: [], added: [[5, proxy]] })
  })

  test('undoing the removal of a card that arrived with art brings that art back', () => {
    const art = createSessionArtChanges()
    noteArtArrival(art, 5, remote)
    noteArtLineRestored(art, 5, noteArtLineRemoved(art, 5))
    expect(pending(art)).toEqual({ removed: [], added: [[5, remote]] })
  })

  test('a line that takes the freed id does not wear the departed line’s staged art', async () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtLineRemoved(art, 5)
    expect(await currentSessionArt(scratchListPath('session-art.md'), art, 5)).toEqual({
      ok: true,
      ref: null,
    })
  })

  test('a newer line keeps its art, and the restored line its own, when the id is given back', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    const departed = noteArtLineRemoved(art, 5)
    noteArtArrival(art, 5, remote)
    noteArtRenumbered(art, 5, 6)
    noteArtLineRestored(art, 5, departed)
    expect(pending(art)).toEqual({
      removed: [],
      added: [
        [5, proxy],
        [6, remote],
      ],
    })
  })

  test('art cleared on the newer line does not clear the restored line’s art on file', () => {
    // Set Custom Art on the newer line, then undone: a clear stays staged.
    const art = createSessionArtChanges()
    const departed = noteArtLineRemoved(art, 5)
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 5, null)
    noteArtRenumbered(art, 5, 6)
    noteArtLineRestored(art, 5, departed)
    expect(pending(art)).toEqual({ removed: [], cleared: [6], added: [] })
  })

  test('art set on a new line that took a freed id survives that removal', () => {
    const art = createSessionArtChanges()
    noteArtLineRemoved(art, 5)
    noteArtSet(art, 5, proxy)
    // The removal stands beside it: whatever else the file held under `&5` was
    // the departed card's.
    expect(pending(art)).toEqual({ removed: [5], added: [[5, proxy]] })
    expect(onFile(art, [[5, alter]])).toEqual([[5, proxy]])
  })
})

describe('session art — a discard re-packing ids', () => {
  test('the discarded line loses its staged art and survivors follow the re-pack', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 6, alter)
    noteArtRepack(art, new Map([[6, 5]]), 5)
    expect(pending(art)).toEqual({ removed: [], added: [[5, alter]] })
  })

  test('a discard with no re-pack only drops the discarded line', () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 6, alter)
    noteArtRepack(art, new Map(), 6)
    expect(pending(art)).toEqual({ removed: [], added: [[5, proxy]] })
  })

  test('art a moved-in card arrived with follows the re-pack too', () => {
    // The `added` channel is re-packed exactly like `edited`: a cross-list
    // move's arrival is a session add, and discarding an earlier one renumbers
    // it down like any other line.
    const art = createSessionArtChanges()
    noteArtArrival(art, 5, proxy)
    noteArtArrival(art, 6, alter)
    noteArtRepack(art, new Map([[6, 5]]), 5)
    expect(pending(art)).toEqual({ removed: [], added: [[5, alter]] })
  })

  test('discarding an arrival drops the art it brought', () => {
    const art = createSessionArtChanges()
    noteArtArrival(art, 5, proxy)
    noteArtRepack(art, new Map(), 5)
    expect(pending(art)).toEqual({ removed: [], added: [] })
  })
})

describe('session art — a discard on an id an earlier removal freed', () => {
  test('discarding the add that took the id leaves the removal standing', () => {
    // `&5`'s card left and the next card added took the number. Discarding that
    // add leaves `&5` free, so the departed card's art must still go, rather than
    // wait under a free number for the next card to inherit.
    const art = createSessionArtChanges()
    noteArtLineRemoved(art, 5)
    noteArtSet(art, 5, proxy)
    noteArtRepack(art, new Map(), 5)
    expect(pending(art)).toEqual({ removed: [5], added: [] })
  })

  test('discarding an arrival that took the id leaves it standing too', () => {
    const art = createSessionArtChanges()
    noteArtLineRemoved(art, 5)
    noteArtArrival(art, 5, remote)
    noteArtRepack(art, new Map(), 5)
    expect(pending(art)).toEqual({ removed: [5], added: [] })
  })

  test('a re-pack moves only the new lines’ art', () => {
    const art = createSessionArtChanges()
    noteArtLineRemoved(art, 5)
    noteArtLineRemoved(art, 7)
    noteArtSet(art, 5, proxy)
    noteArtSet(art, 7, alter)
    noteArtRepack(art, new Map([[7, 5]]), 5)
    expect(pending(art)).toEqual({ removed: [5, 7], added: [[5, alter]] })
  })

  test('an undone removal is not brought back by a later discard', () => {
    const art = createSessionArtChanges()
    const departed = noteArtLineRemoved(art, 5)
    noteArtSet(art, 5, proxy)
    noteArtLineRestored(art, 5, departed)
    noteArtRepack(art, new Map(), 5)
    expect(pending(art)).toEqual({ removed: [], added: [] })
  })
})

describe('session art — what a card wears now', () => {
  // A real (empty) temp directory rather than a made-up absolute path: the
  // baseline read falls through to `<file>.art.json`, and a unit test must not
  // depend on what happens to sit at `/lists` on the machine running it.
  let dir: string
  let file: string

  beforeAll(async () => {
    dir = await createWorkspace({ dirs: [], config: false })
    file = path.join(dir, 'never-read.md')
  })

  afterAll(async () => {
    await removeWorkspace(dir)
  })

  test('a staged set, clear, arrival, and removal all answer without the sidecar', async () => {
    const art = createSessionArtChanges()
    noteArtSet(art, 1, proxy)
    noteArtSet(art, 2, null)
    noteArtArrival(art, 3, remote)
    noteArtLineRemoved(art, 4)
    expect(await currentSessionArt(file, art, 1)).toEqual({ ok: true, ref: proxy })
    expect(await currentSessionArt(file, art, 2)).toEqual({ ok: true, ref: null })
    expect(await currentSessionArt(file, art, 3)).toEqual({ ok: true, ref: remote })
    expect(await currentSessionArt(file, art, 4)).toEqual({ ok: true, ref: null })
    // Nothing pending for this id, but the baseline read is what would go to
    // disk — an absent sidecar simply reads as no art.
    expect(await currentSessionArt(file, art, 9)).toEqual({ ok: true, ref: null })
  })

  test('the sidecar already on disk answers for an untouched card', async () => {
    const art = createSessionArtChanges()
    art.baseline = new Map([[7, proxy]])
    expect(await currentSessionArt(file, art, 7)).toEqual({ ok: true, ref: proxy })
    expect(await currentSessionArt(file, art, 8)).toEqual({ ok: true, ref: null })
  })
})
