import { describe, expect, test } from 'bun:test'
import { createEditTransaction, type EditTransaction } from '../../../src/editor/edit-transaction'
import { removeCategory, renameCategory } from '../../../src/editor/edit-gestures'
import { isDirty, liveCategoriesOf, type EditorState } from '../../../src/editor/editor-model'
import { beginSave, settleSave, type SaveTicket } from '../../../src/editor/editor-save'
import { NO_ART_FLUSH } from '../../../src/editor/editor-art'
import { foldCategoryCardName } from '../../../src/card/card-categories'
import {
  cardCategoriesOf,
  type CardCategoriesRecord,
} from '../../../src/list/card-categories-record'
import {
  BOLT_PRINTING,
  FLAT,
  binderEntries,
  expectModelInvariants,
  flatTx,
  serverLanding,
  type FlatData,
} from '../../helpers/editor-model'
import { WALK_TIMEOUT_MS } from '../../helpers/line-targeting-walk'

/**
 * Every short sequence of category and line gestures on one card, with a save
 * begun and settled at every pair of positions, against a simulated server
 * that applies what is sent and prunes what the saved file no longer holds —
 * the two record functions the save route uses. What the user sees on a card
 * with a line is what a save writes, and a settle never changes it.
 */

type FlatState = EditorState<FlatData, FlatData[number]>
type FlatTx = EditTransaction<FlatData, FlatData[number]>

/** The card the gestures edit; the list's other card is Sol Ring. */
const X = 'Lightning Bolt'

/** One gesture: the next state, or null when the editor refuses it here (the run is skipped). */
type Gesture = { readonly name: string; readonly run: (state: FlatState) => FlatState | null }

/** Run `edit` on a transaction over `state`; null when it says the editor refused. */
function step(state: FlatState, edit: (tx: FlatTx) => boolean): FlatState | null {
  const tx = createEditTransaction(state, FLAT)
  return edit(tx) ? tx.state : null
}

const GESTURES: readonly Gesture[] = [
  {
    name: 'set X [Burn]',
    run: (s) => step(s, (tx) => tx.setCategories(X, ['Burn']).kind !== 'refused'),
  },
  { name: 'set X []', run: (s) => step(s, (tx) => tx.setCategories(X, []).kind !== 'refused') },
  {
    name: 'rename Burn→Fire',
    run: (s) => step(s, (tx) => renameCategory(tx, 'Burn', 'Fire').kind === 'done'),
  },
  {
    name: 'removeCategory Burn',
    run: (s) => step(s, (tx) => removeCategory(tx, 'Burn').kind === 'done'),
  },
  {
    name: 'remove X',
    run: (s) =>
      step(s, (tx) => {
        const line = tx.data.find((entry) => entry.name === X)
        if (line === undefined) return false
        const { set, collectorNumber, finish, condition, cardId } = line
        return (
          tx.removeCard(
            X,
            { set, collectorNumber, finish, condition, cardId },
            { removedCardData: line },
          ).kind !== 'refused'
        )
      }),
  },
  {
    name: 're-add X same printing',
    run: (s) =>
      step(
        s,
        (tx) => tx.addCard(X, { ...BOLT_PRINTING, cardId: tx.allocateId() }).kind !== 'refused',
      ),
  },
  {
    name: 're-add X other printing',
    run: (s) =>
      step(
        s,
        (tx) =>
          tx.addCard(X, { set: 'm11', collectorNumber: '146', cardId: tx.allocateId() }).kind !==
          'refused',
      ),
  },
]

/** A record's card entries, keyed by folded name, as comparable data. */
function entriesOf(record: CardCategoriesRecord): [string, readonly string[]][] {
  return [...record.cards.entries()]
    .map(([key, entry]): [string, readonly string[]] => [key, entry.categories])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** The categories the list shows for every card with a line. */
function shownOnLines(state: FlatState): [string, readonly string[]][] {
  const live = liveCategoriesOf(state, FLAT)
  const names = [...new Set(FLAT.cardNames(state.data).map(foldCategoryCardName))].sort()
  return names.map((name) => [name, cardCategoriesOf(live, name) ?? []])
}

/**
 * `actual` equals `expected` as data; a mismatch fails through `expect`, so
 * the report shows the difference. Cheaper than an `expect` per check across
 * the tens of thousands of runs.
 */
function expectSame(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) expect(actual).toEqual(expected)
}

/** A save in flight: its ticket. */
type InFlight = { ticket: SaveTicket<FlatData> }

/** The model and the simulated server, side by side. */
type World = { state: FlatState; disk: CardCategoriesRecord }

function settle(world: World, flight: InFlight, landed: boolean): World {
  const shown = shownOnLines(world.state)
  if (!landed) {
    const failed = settleSave(world.state, FLAT, flight.ticket, { kind: 'failed' }, NO_ART_FLUSH)
    expectModelInvariants(failed.state, FLAT)
    expectSame(shownOnLines(failed.state), shown)
    return { state: failed.state, disk: world.disk }
  }
  const landing = serverLanding(world.disk, FLAT, flight.ticket)
  const settled = settleSave(world.state, FLAT, flight.ticket, landing.result, NO_ART_FLUSH)
  expectModelInvariants(settled.state, FLAT)
  expectSame(shownOnLines(settled.state), shown)
  expectSame(entriesOf(settled.state.baselineCategories), entriesOf(landing.disk))
  return { state: settled.state, disk: landing.disk }
}

/** Begin a save; null when there is nothing to post. Checks what is sent. */
function beginIn(world: World): { world: World; flight: InFlight | null } {
  const begun = beginSave(world.state, FLAT)
  expectModelInvariants(begun.state, FLAT)
  if (begun.outcome.kind !== 'ready')
    return { world: { ...world, state: begun.state }, flight: null }
  const { ticket } = begun.outcome
  const onLines = new Set(FLAT.cardNames(ticket.replayed).map(foldCategoryCardName))
  const stray = ticket.sent.filter(
    (change) =>
      change.action === 'set-categories' && !onLines.has(foldCategoryCardName(change.cardName)),
  )
  expectSame(stray, [])
  return { world: { ...world, state: begun.state }, flight: { ticket } }
}

/** A fresh list: Bolt (`X`, in Burn on disk) and Sol Ring. */
function freshWorld(): World {
  const state = flatTx(binderEntries(), { order: ['Burn'], cards: { [X]: ['Burn'] } }).state
  return { state, disk: state.baselineCategories }
}

/** Where the one save of a run is: not begun yet, out, or settled (or had nothing to post). */
type SavePhase = { kind: 'before' } | { kind: 'out'; flight: InFlight } | { kind: 'settled' }

/** A failing run: its steps (gestures and save events, in order) and what failed. */
type Failure = { steps: readonly string[]; error: unknown }

/** One more save, landed: then nothing is pending and what showed is what was written. */
function finish(world: World): void {
  const last = beginIn(world)
  const ended = last.flight === null ? last.world : settle(last.world, last.flight, true)
  expectSame(isDirty(ended.state, FLAT), false)
  expectSame(entriesOf(liveCategoriesOf(ended.state, FLAT)), entriesOf(ended.disk))
}

/**
 * Walk every run from this point, sharing prefixes: each run is a sequence of
 * at most `maxLength` gestures with one save begun before some step `i` and
 * settled (landed, or failed) before some step `j >= i`, the end counting as a
 * step. A begin with nothing to post settles nothing. Returns the number of
 * runs; failing runs are collected, not thrown, so the shortest can be shown.
 */
function explore(
  world: World,
  phase: SavePhase,
  steps: readonly string[],
  gestures: number,
  maxLength: number,
  failures: Failure[],
): number {
  const attempt = (label: string, next: () => [World, SavePhase] | null): number => {
    const path = [...steps, label]
    let advanced: [World, SavePhase] | null
    try {
      advanced = next()
    } catch (error) {
      failures.push({ steps: path, error })
      return 0
    }
    if (advanced === null) return 0
    const [nextWorld, nextPhase] = advanced
    const isGesture = !label.startsWith('save:')
    return explore(nextWorld, nextPhase, path, gestures + (isGesture ? 1 : 0), maxLength, failures)
  }
  let runs = 0
  if (phase.kind === 'settled') {
    try {
      finish(world)
      runs++
    } catch (error) {
      failures.push({ steps: [...steps, 'end'], error })
    }
  } else if (phase.kind === 'before') {
    runs += attempt('save:begin', () => {
      const begun = beginIn(world)
      return [
        begun.world,
        begun.flight === null ? { kind: 'settled' } : { kind: 'out', flight: begun.flight },
      ]
    })
  } else {
    for (const landed of [true, false]) {
      runs += attempt(landed ? 'save:land' : 'save:fail', () => [
        settle(world, phase.flight, landed),
        { kind: 'settled' },
      ])
    }
  }
  if (gestures === maxLength) return runs
  for (const gesture of GESTURES) {
    runs += attempt(gesture.name, () => {
      const next = gesture.run(world.state)
      if (next === null) return null
      expectModelInvariants(next, FLAT)
      return [{ ...world, state: next }, phase]
    })
  }
  return runs
}

/** The longest gesture sequence enumerated: every one up to it, with every save position. */
const MAX_LENGTH = 4

describe('a settle never changes what an on-screen card holds, and a save writes what it showed', () => {
  // An exhaustive walk: about a second here, over eight on a CI runner with the
  // rest of the unit suite beside it, so it carries the walks' own timeout.
  test(
    `every sequence of up to ${MAX_LENGTH} gestures, with a save begun and settled anywhere`,
    () => {
      const failures: Failure[] = []
      const runs = explore(freshWorld(), { kind: 'before' }, [], 0, MAX_LENGTH, failures)
      const [shortest] = failures.toSorted((a, b) => a.steps.length - b.steps.length)
      if (shortest !== undefined) {
        throw new Error(
          `${failures.length} failing runs; the shortest: [${shortest.steps.join(' → ')}]: ${String(shortest.error)}`,
        )
      }
      expect(runs).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
})
