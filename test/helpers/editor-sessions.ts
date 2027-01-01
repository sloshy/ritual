/**
 * Random editing sessions over the editor model, each with several saves, landed on
 * the save route's own steps (`replayAssigningIds` and the deck combine) with the
 * custom art sidecar kept beside the file. What the short exhaustive walks of
 * `line-targeting-walk.ts` leave out: custom art, copies moved in, edits made while
 * a save is out, and what one save leaves for the next.
 */

import { expect } from 'bun:test'
import type { Card } from '../../src/card/card'
import type { CardTag } from '../../src/card/card-tags'
import { isPlaceholderId } from '../../src/changes/change-event-decode'
import type { ChangeEvent } from '../../src/changes/change-event'
import {
  combineIdenticalDeckLines,
  deckCombineRenumbers,
  lineCombines,
} from '../../src/changes/deck-combine'
import type { LandingArt, WornArt } from '../../src/changes/deck-changes'
import { DECK_ID_OPS, replayAssigningIds } from '../../src/changes/replay-ids'
import { addCopies, toggleFoil } from '../../src/editor/edit-gestures'
import { artOnLine, type ArtFlush } from '../../src/editor/editor-art'
import { createEditTransaction, type EditTransaction } from '../../src/editor/edit-transaction'
import type { EditorState } from '../../src/editor/editor-model'
import { decrementDeckCard, incrementDeckCard } from '../../src/editor/deck-gestures'
import {
  beginSave,
  planSaveArtFlush,
  settleSave,
  type LandedSave,
  type SaveTicket,
} from '../../src/editor/editor-save'
import {
  bundleFromChangeGroups,
  listChangesFromBundle,
  parseChangeBundle,
  serializeChangeBundle,
} from '../../src/changes/change-bundle'
import { applySwapOps } from '../../src/editor/swap-apply'
import { DECK_SWAP_OP_DEPS } from '../../src/editor/swap-targets'
import type { SwapMove } from '../../src/editor/swap-printings'
import { deckRetargetLines } from '../../src/editor/deck-config'
import { importIntoList } from '../../src/editor/import-changes'
import type { CardArtRef } from '../../src/list/card-art'
import type { DeckData } from '../../src/list/deck'
import { BINDER, DECK, deckLoad, deckOf, expectModelInvariants, stateOf } from './editor-model'

const X = 'Lightning Bolt'
const LEA = { set: 'lea', collectorNumber: '161' } as const
const M10 = { set: 'm10', collectorNumber: '146' } as const
const ART: readonly CardArtRef[] = [{ file: 'a.png' }, { file: 'b.png' }]

type Tx = EditTransaction<DeckData, Card>
type State = EditorState<DeckData, Card>

/** The deck file and its custom art, as the server holds them. */
type Disk = { deck: DeckData; art: ReadonlyMap<number, CardArtRef> }

/** A small deterministic generator, so a failure names the seed that made it. */
function generator(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (state * 48271) % 2147483647
    return state % below
  }
}

const cardsOf = (deck: DeckData): Card[] => deck.sections.flatMap((section) => section.cards)

/** The art of a copy moved in, by its line in the other list. */
const sourceArt = (sourceCardId: number | undefined): CardArtRef | undefined =>
  sourceCardId === undefined ? undefined : ART[sourceCardId % 3]

/**
 * The art the sidecar holds after `changes`, as applied: a line keeps its own, an
 * emptied one loses it, and a line a moved copy starts wears what the copy brought.
 */
function artAfter(disk: Disk, changes: readonly ChangeEvent[]): Map<number, CardArtRef> {
  const art = new Map(disk.art)
  const copies = new Map(cardsOf(disk.deck).map((card) => [card.cardId, card.quantity]))
  for (const change of changes) {
    if (!('cardId' in change) || change.cardId === undefined) continue
    const held = copies.get(change.cardId) ?? 0
    if (change.action === 'remove' || change.action === 'move-from') {
      copies.set(change.cardId, held - 1)
      if (held <= 1) art.delete(change.cardId)
    } else if (change.action === 'add' || change.action === 'move-to') {
      copies.set(change.cardId, held + 1)
      const brought = change.action === 'move-to' ? sourceArt(change.sourceCardId) : undefined
      if (held === 0 && brought !== undefined) art.set(change.cardId, brought)
    }
  }
  return art
}

/** Save `ticket` over `disk` as the route does. Throws when the route would refuse it. */
function saveOn(
  disk: Disk,
  ticket: SaveTicket<DeckData>,
  pendingArt: readonly number[],
): { disk: Disk; answer: LandedSave } {
  const art: LandingArt = {
    onLine: (cardId) => disk.art.get(cardId),
    onArrival: (change) =>
      change.action === 'move-to' ? sourceArt(change.sourceCardId) : undefined,
  }
  const replayed = replayAssigningIds(disk.deck, ticket.sent, DECK_ID_OPS, {
    strictIds: true,
    pendingArt,
    art,
  })
  if (replayed.unmatched.length > 0) {
    throw new Error(`the save is refused: ${JSON.stringify(replayed.unmatched)}`)
  }
  expect(replayed.changes.filter((c) => 'cardId' in c && (c.cardId ?? 1) < 0)).toEqual([])
  const filed = artAfter(disk, replayed.changes)
  const worn = new Map<number, WornArt>(filed)
  for (const id of pendingArt) {
    const cardId = isPlaceholderId(id) ? replayed.assigned.get(id) : id
    if (cardId !== undefined) worn.set(cardId, 'unknown')
  }
  const { deck, combines } = combineIdenticalDeckLines(replayed.data, {
    listLabels: undefined,
    art: worn,
  })
  const folds = deckCombineRenumbers(combines)
  for (const foldedId of folds.keys()) filed.delete(foldedId)
  const assignedIds = [...replayed.assigned].map(([placeholder, cardId]) => ({
    placeholder,
    cardId: folds.get(cardId) ?? cardId,
  }))
  return {
    disk: { deck, art: filed },
    answer: {
      kind: 'saved',
      contentHash: 'hash',
      assignedIds,
      linesCombined: lineCombines(combines),
      copiesApart: replayed.apart,
      prunedCategories: [],
    },
  }
}

/** Every copy of `deck` with its section, without its id. */
function copiesIn(deck: DeckData): string[] {
  return deck.sections
    .flatMap((section) =>
      section.cards.flatMap(({ quantity, cardId: _cardId, ...card }) => {
        const fields = Object.entries(card)
          .filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length))
          // A bare line is nonfoil: the two are one card.
          .filter(([field, value]) => field !== 'finish' || value !== 'nonfoil')
          .sort(([a], [b]) => (a < b ? -1 : 1))
        return Array.from({ length: quantity }, () => JSON.stringify([section.name, fields]))
      }),
    )
    .sort()
}

const linesIn = (deck: DeckData): (number | string | undefined)[][] =>
  deck.sections.flatMap((section) =>
    section.cards.map((card) => [section.name, card.cardId, card.quantity, card.set, card.note]),
  )

/** Press + or − on `line`, which changes its count by one and nothing else. */
function stepped(tx: Tx, line: Card, by: 1 | -1): void {
  const quantities = (deck: DeckData) =>
    new Map(cardsOf(deck).map((card) => [card.cardId, { ...card, quantity: card.quantity }]))
  const expected = quantities(tx.data)
  const quantity = line.quantity + by
  if (quantity === 0) expected.delete(line.cardId)
  else expected.set(line.cardId, { ...line, quantity })
  const run = by === 1 ? incrementDeckCard : decrementDeckCard
  expect(run(tx, line.name, line.cardId).kind).not.toBe('refused')
  expect(quantities(tx.data)).toEqual(expected)
}

/** One random gesture on a line of `tx`, or one that adds a card. */
function gesture(tx: Tx, disk: { current: Disk }, next: (below: number) => number): void {
  const lines = cardsOf(tx.data)
  const line = lines[next(Math.max(1, lines.length))]
  const printing = [LEA, M10, {}][next(3)]!
  const roll = next(14)
  if (roll <= 2 || line === undefined || line.cardId === undefined) {
    const art = next(4) === 0 ? ART[next(2)]! : null
    addCopies(tx, { cardName: X, printing, art, copies: 1 + next(2) })
    return
  }
  const { name, cardId } = line
  switch (roll) {
    case 3:
      // A copy moved in, whose art this editor does not know: a line of its own.
      tx.addChange({
        action: 'move-to',
        cardName: X,
        ...LEA,
        from: BINDER,
        sourceCardId: 1 + next(6),
        section: 'Main',
        cardId: tx.allocateId(),
      })
      return
    case 12: {
      // A swap bringing a copy of the line's own printing, which joins a standing line.
      if (line.set === undefined || line.collectorNumber === undefined) return
      const sourceCardId = 1 + next(6)
      const swap: SwapMove = {
        direction: 'in',
        cardName: name,
        set: line.set,
        collectorNumber: line.collectorNumber,
        ...(line.finish === undefined ? {} : { finish: line.finish }),
        from: { ...BINDER, slug: 'binder' },
        to: { type: 'deck', name: 'Test Deck', slug: 'd' },
        count: 1,
        card: null,
        section: 'Main',
        sourceCardIds: [sourceCardId],
        payloads: [
          {
            tags: line.tags,
            note: line.note,
            ...(sourceArt(sourceCardId) === undefined ? {} : { wearsArt: true }),
          },
        ],
      }
      expect(applySwapOps(tx, [swap], DECK_SWAP_OP_DEPS)).toBe(true)
      return
    }
    case 4:
      stepped(tx, line, 1)
      return
    case 5:
    case 6:
      stepped(tx, line, -1)
      return
    case 7:
      tx.moveCardToList(name, BINDER, { cardId })
      return
    case 8: {
      const tags: CardTag[] = line.tags?.length ? [] : ['Burn']
      tx.setTags({ cardName: name, cardId, tags, currentTags: line.tags })
      return
    }
    case 9:
      if (line.set !== undefined) toggleFoil(tx, name, cardId)
      return
    case 11: {
      // A printing no line had before: one given back is an edit that leaves no trace.
      const collectorNumber = String(1000 + next(1_000_000))
      tx.setPrinting(name, { set: '2xm', collectorNumber }, cardId)
      return
    }
    case 10: {
      // The art dialog: written at once on a line of the file, staged on a new one.
      const ref = ART[next(2)]!
      // Known limit: a plain copy that already joined the line is parted from it by
      // the save, and an edit made after this misses that copy.
      if (tx.changes.some((c) => c.action === 'move-to' && c.cardId === cardId && cardId > 0))
        return
      if (isPlaceholderId(cardId)) tx.stageArt(cardId, ref)
      else if (cardsOf(disk.current.deck).some((card) => card.cardId === cardId)) {
        disk.current = { ...disk.current, art: new Map(disk.current.art).set(cardId, ref) }
        tx.artWritten(cardId, ref)
      }
      return
    }
    default:
      tx.undo()
  }
}

/**
 * Whether the session's edits, exported and imported onto the same file, give the
 * copies on screen, every change applied and the save taking what the import kept.
 */
function expectImportsAsShown(state: State, disk: Disk, sent: readonly ChangeEvent[]): void {
  // A file orders its moves among the other changes by time, which these gestures,
  // all made within a millisecond, cannot tell.
  const timed = sent.map((change, index) => ({ ...change, timestamp: index }))
  const text = serializeChangeBundle(
    bundleFromChangeGroups([{ kind: 'deck', slug: 'd', name: 'd', changes: timed }], 'now'),
  )
  const bundle = parseChangeBundle(text)
  if (!bundle.ok) throw new Error(`the export does not parse: ${bundle.problem.code}`)
  const changes = listChangesFromBundle(bundle.value, { kind: 'deck', slug: 'd', name: 'd' }) ?? []
  const imported = importIntoList({
    data: disk.deck,
    changes,
    lines: deckRetargetLines(disk.deck),
    ops: DECK_ID_OPS,
  })
  expect(imported.conflicts).toEqual([])
  expect(copiesIn(imported.data)).toEqual(copiesIn(state.data))
  const tx = createEditTransaction(
    stateOf<DeckData, Card>(deckLoad(disk.deck, { customArt: Object.fromEntries(disk.art) })),
    DECK,
  )
  expect(tx.importChanges(changes)).toMatchObject({ kind: 'imported', conflicts: [] })
  expect(copiesIn(tx.data)).toEqual(copiesIn(state.data))
  const saved = replayAssigningIds(disk.deck, imported.applied, DECK_ID_OPS, {
    strictIds: true,
  })
  expect(saved.unmatched).toEqual([])
  expect(copiesIn(saved.data)).toEqual(copiesIn(state.data))
}

/** What a run of sessions reached, so a test can tell it covered what it is for. */
export type SessionCounts = {
  saves: number
  followed: number
  combined: number
  inFlightEdits: number
}

/**
 * Run one session of `saves` saves from `seed`. After every save the file holds
 * exactly the copies that were on screen when it was begun; when the editor follows
 * the save, its baseline is the file, id for id, with the file's art.
 */
function runSession(seed: number, saves: number, counts: SessionCounts): void {
  const next = generator(seed)
  const deck = deckOf({
    Main: [
      { quantity: 2, name: X, ...LEA, cardId: 1 },
      { quantity: 1, name: X, ...M10, note: 'signed', cardId: 2 },
      { quantity: 1, name: X, cardId: 3 },
    ],
    Sideboard: [{ quantity: 1, name: X, ...LEA, cardId: 4 }],
  })
  const disk = { current: { deck, art: new Map() } as Disk }
  const load = (): State =>
    stateOf<DeckData, Card>(
      deckLoad(disk.current.deck, { customArt: Object.fromEntries(disk.current.art) }),
    )
  let state = load()
  const edit = (times: number): void => {
    for (let i = 0; i < times; i++) {
      const tx = createEditTransaction(state, DECK)
      gesture(tx, disk, next)
      state = tx.state
      expectModelInvariants(state, DECK)
    }
  }
  for (let save = 0; save < saves; save++) {
    edit(1 + next(6))
    const onScreen = copiesIn(state.data)
    const begun = beginSave(state, DECK)
    state = begun.state
    if (begun.outcome.kind !== 'ready') {
      // Art left staged here would show on screen and never be written.
      // (The art the file already files there is no loss.)
      for (const [cardId, art] of state.art.staged) {
        expect({ cardId, art }).toEqual({ cardId, art: disk.current.art.get(cardId)! })
      }
      continue
    }
    const { ticket } = begun.outcome
    expect(ticket.refused).toEqual([])
    expectImportsAsShown(state, disk.current, ticket.sent)
    const landed = saveOn(disk.current, ticket, [...state.art.staged.keys()])
    disk.current = landed.disk
    expect(copiesIn(disk.current.deck)).toEqual(onScreen)

    const inFlight = next(3)
    counts.inFlightEdits += inFlight
    for (let i = 0; i < inFlight; i++) {
      const tx = createEditTransaction(state, DECK)
      // The dialog writes to the sidecar the save already reached: not modelled here.
      const line = cardsOf(tx.data)[next(Math.max(1, cardsOf(tx.data).length))]
      if (line?.cardId === undefined)
        addCopies(tx, { cardName: X, printing: M10, art: null, copies: 1 })
      else stepped(tx, line, next(2) === 0 ? 1 : -1)
      state = tx.state
      expectModelInvariants(state, DECK)
    }

    const writes = planSaveArtFlush(state, DECK, ticket, landed.answer)
    const art = new Map(disk.current.art)
    for (const write of writes) {
      expect(cardsOf(disk.current.deck).map((card) => card.cardId)).toContain(write.cardId)
      if (write.art === null) art.delete(write.cardId)
      else art.set(write.cardId, write.art)
    }
    disk.current = { ...disk.current, art }
    const shown = copiesIn(state.data)
    const flush: ArtFlush = { writes, landed: writes }
    const settled = settleSave(state, DECK, ticket, landed.answer, flush)
    state = settled.state
    expectModelInvariants(state, DECK)
    expect(copiesIn(state.data)).toEqual(shown)
    counts.saves++
    if (landed.answer.linesCombined.length > 0) counts.combined++
    if (state.reloadOwed || (settled.outcome.kind === 'saved' && settled.outcome.needsReload)) {
      // The re-read the editor owes, taken with nothing pending.
      state = load()
      continue
    }
    counts.followed++
    expect(linesIn(state.baseline)).toEqual(linesIn(disk.current.deck))
    const broughtArt = new Set(
      ticket.sent.flatMap((c) =>
        c.action === 'move-to' ? [state.settledIds.get(c.cardId ?? 0)] : [],
      ),
    )
    for (const { cardId } of cardsOf(state.baseline)) {
      // The art a moved copy brought shows from the next load on.
      if (cardId === undefined || broughtArt.has(cardId)) {
        state = load()
        break
      }
      if (state.art.staged.has(cardId)) continue
      expect({ cardId, art: artOnLine(state.art, cardId) }).toEqual({
        cardId,
        art: disk.current.art.get(cardId),
      })
    }
  }
}

/** Run a session of `saves` saves from each of `seeds` seeds, `first` on, and fail naming the first that breaks. */
export function expectSessionsSound(seeds: number, saves: number, first = 1): SessionCounts {
  const counts: SessionCounts = { saves: 0, followed: 0, combined: 0, inFlightEdits: 0 }
  for (let seed = first; seed < first + seeds; seed++) {
    try {
      runSession(seed, saves, counts)
    } catch (error) {
      throw new Error(`the session from seed ${seed} fails: ${String(error)}`, { cause: error })
    }
  }
  return counts
}

/**
 * From each of `seeds` seeds: save a new card, import random changes naming the
 * deck's lines (one wears art the editor knows, and the copies moved in may wear
 * some it does not), press + on a line, and save. What the editor takes, the save
 * takes, and the editor ends on the file or asks to read it again.
 */
export function expectImportsSavable(seeds: number, first = 1): number {
  let saves = 0
  for (let seed = first; seed < first + seeds; seed++) {
    const next = generator(seed)
    const card = (cardId: number): Card => ({
      quantity: 1 + next(2),
      name: X,
      ...[LEA, M10][next(2)]!,
      ...(next(3) === 0 ? { note: 'signed' } : {}),
      cardId,
    })
    const deck = deckOf({ Main: [card(1), card(2)], Sideboard: [card(3)] })
    let disk: Disk = { deck, art: new Map([[1 + next(3), ART[next(2)]!]]) }
    let state = stateOf<DeckData, Card>(
      deckLoad(disk.deck, { customArt: Object.fromEntries(disk.art) }),
    )
    const save = (): void => {
      const begun = beginSave(state, DECK)
      state = begun.state
      if (begun.outcome.kind !== 'ready') return
      const { ticket } = begun.outcome
      const landed = saveOn(disk, ticket, [])
      disk = landed.disk
      const settled = settleSave(state, DECK, ticket, landed.answer, { writes: [], landed: [] })
      state = settled.state
      expectModelInvariants(state, DECK)
      saves++
      if (state.reloadOwed || (settled.outcome.kind === 'saved' && settled.outcome.needsReload)) {
        state = stateOf(deckLoad(disk.deck, { customArt: Object.fromEntries(disk.art) }))
      }
      expect(linesIn(state.baseline)).toEqual(linesIn(disk.deck))
    }
    try {
      const adding = createEditTransaction(state, DECK)
      addCopies(adding, { cardName: X, printing: {}, art: null, copies: 1 })
      state = adding.state
      save()

      const changes = Array.from({ length: 1 + next(7) }, (_, index): ChangeEvent => {
        const cardId = [1, 2, 3, 4, -1, -2][next(6)]!
        const base = { id: `i${index}`, timestamp: index, cardName: X, cardId }
        const roll = next(6)
        if (roll <= 2) {
          const printing = [LEA, M10][next(2)]!
          const sourceCardId = 1 + next(6)
          return { ...base, action: 'move-to', ...printing, from: BINDER, sourceCardId }
        }
        if (roll === 3) return { ...base, action: 'set-note', note: `n${index}` }
        return { ...base, action: 'remove' }
      })
      const importing = createEditTransaction(state, DECK)
      importing.importChanges(changes)
      state = importing.state
      const lines = cardsOf(importing.data)
      const line = lines[next(Math.max(1, lines.length))]
      if (line !== undefined) stepped(importing, line, 1)
      state = importing.state
      expectModelInvariants(state, DECK)
      save()
    } catch (error) {
      throw new Error(`the import from seed ${seed} fails: ${String(error)}`, { cause: error })
    }
  }
  return saves
}
