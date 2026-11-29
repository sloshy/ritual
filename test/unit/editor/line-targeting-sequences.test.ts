import { describe, expect, test } from 'bun:test'
import type { Card } from '../../../src/card/card'
import type { LabelOverride } from '../../../src/card/card-labels'
import type { CardTag } from '../../../src/card/card-tags'
import type { ChangeEvent } from '../../../src/changes/change-event'
import { collectionPrintingOf } from '../../../src/editor/collection-config'
import { decrementDeckCard } from '../../../src/editor/deck-gestures'
import type { UndoEntry } from '../../../src/editor/change-log'
import { createEditTransaction, type EditTransaction } from '../../../src/editor/edit-transaction'
import {
  addCopies,
  moveCardsToSection,
  setLanguageOn,
  toggleFoil,
} from '../../../src/editor/edit-gestures'
import { setTagsOn } from '../../../src/editor/card-tags-edit'
import { setLabelsForCards } from '../../../src/editor/collection-labels'
import { copyTargets } from '../../../src/editor/flat-list-controller'
import type { EditorModelOps, EditorState } from '../../../src/editor/editor-model'
import { decrementFlatCard, incrementFlatCard } from '../../../src/editor/flat-gestures'
import type { DeckData } from '../../../src/list/deck'
import {
  DECK,
  FLAT,
  deckLoad,
  deckOf,
  expectModelInvariants,
  flatEntries,
  flatLoad,
  stateOf,
  type FlatData,
} from '../../helpers/editor-model'

/**
 * Every short sequence of line gestures over a list holding the same card on
 * two lines, each gesture aimed at every id the run has ever seen (ids whose
 * line is gone included). An edit lands only on the line its id names: a line
 * no gesture aimed at stays as the file has it, and no pending card event
 * names a line the replay does not hold when it applies.
 */

/** The card on two lines; the list's other card is Sol Ring. */
const X = 'Lightning Bolt'

/** One line as a comparable value: its section and its fields, file position left out. */
type LineForm = { section: string; line: Record<string, unknown> }

/** What a list type gives the walk: its ops, its loaded state, and how to read and edit its lines. */
type Universe<TData extends FlatData | DeckData, TCardEntry> = {
  readonly name: string
  readonly ops: EditorModelOps<TData>
  readonly initial: EditorState<TData, TCardEntry>
  /** Every line carrying `cardId`, as comparable values. */
  readonly linesWith: (data: TData, cardId: number) => LineForm[]
  /** The gestures that name no line: run once per step. */
  readonly free: readonly FreeGesture<TData, TCardEntry>[]
  /** The gestures aimed at one id: run once per id the run has seen. */
  readonly aimed: readonly AimedGesture<TData, TCardEntry>[]
  /** The lines without an id, as comparable values: none may ever change. */
  readonly idlessLines?: (data: TData) => LineForm[]
}

type Tx<TData, TCardEntry> = EditTransaction<TData, TCardEntry>

/** A gesture's result: whether the editor took it, and the ids it aimed at or made. */
type Took = { readonly took: boolean; readonly touched: readonly number[] }

type FreeGesture<TData, TCardEntry> = {
  readonly name: string
  readonly run: (tx: Tx<TData, TCardEntry>) => Took
}

type AimedGesture<TData, TCardEntry> = {
  readonly name: string
  /** Whether the gesture edits the line it is aimed at (a `+` copies it and leaves it). */
  readonly editsTarget: boolean
  readonly run: (tx: Tx<TData, TCardEntry>, cardId: number) => boolean
}

/** Whether an outcome is one the editor took. */
const took = (outcome: { kind: string }): boolean =>
  outcome.kind !== 'refused' && outcome.kind !== 'unchanged'

/** The ids every line of `data` carries, through the list type's own reader. */
function lineIds<TData>(ops: EditorModelOps<TData>, data: TData): number[] {
  return [...ops.cardNamesById(data).keys()]
}

/** `entry` without its file position, which is not content. */
function withoutPosition(entry: object): Record<string, unknown> {
  const { fileOrder: _fileOrder, ...rest } = entry as Record<string, unknown>
  return rest
}

/** The aimed gestures every list type has: language, finish, section and a tag. */
function lineEdits<TData, TCardEntry>(
  sections: readonly [string, string],
): AimedGesture<TData, TCardEntry>[] {
  return [
    {
      name: 'set-language',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findLanguage(tx.data, X, id)
        return took(tx.setLanguage(X, current === 'ja' ? 'en' : 'ja', id))
      },
    },
    { name: 'set-finish', editsTarget: true, run: (tx, id) => took(toggleFoil(tx, X, id)) },
    {
      name: 'set-section',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findSection(tx.data, X, id)
        return took(tx.setSection(X, current === sections[0] ? sections[1] : sections[0], id))
      },
    },
    {
      name: 'tag Fire',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findTags(tx.data, X, id)
        const tags: CardTag[] = current?.includes('Fire')
          ? current.filter((tag) => tag !== 'Fire')
          : [...(current ?? []), 'Fire']
        return took(tx.setTags({ cardName: X, cardId: id, tags, currentTags: current }))
      },
    },
  ]
}

type CollectionEntry = FlatData[number]

/** Bolt `&1` (loaded with every field off its default), Bolt `&2` and Sol Ring `&3`. */
function collectionUniverse(): Universe<FlatData, CollectionEntry> {
  const entries = flatEntries(
    {
      name: X,
      set: 'lea',
      collectorNumber: '161',
      finish: 'foil',
      condition: 'LP',
      language: 'de',
      labels: ['trade'],
      tags: ['Burn'],
      section: 'Trade',
      note: 'mint',
      cardId: 1,
    },
    { name: X, set: 'm10', collectorNumber: '146', section: 'Main', cardId: 2 },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263', section: 'Main', cardId: 3 },
  )
  const entryOf = (data: FlatData, cardId: number) =>
    data.find((entry) => entry.cardId === cardId && entry.name === X)
  return {
    name: 'a collection',
    ops: FLAT,
    initial: stateOf<FlatData, CollectionEntry>(flatLoad(entries), FLAT),
    linesWith: (data, cardId) =>
      data
        .filter((entry) => entry.cardId === cardId)
        .map((entry) => ({ section: entry.section, line: withoutPosition(entry) })),
    free: [],
    aimed: [
      {
        // `+` on the copy: a new entry of its printing under a fresh id.
        name: '+',
        editsTarget: false,
        run: (tx, id) => {
          const added = incrementFlatCard(tx, { cardName: X, cardId: id }, collectionPrintingOf)
          return 'copies' in added && added.copies.length > 0
        },
      },
      {
        // `−` on the copy; an id whose entry is gone is aimed at the model directly.
        name: '−',
        editsTarget: true,
        run: (tx, id) =>
          entryOf(tx.data, id) === undefined
            ? took(tx.removeCard(X, { cardId: id }))
            : took(decrementFlatCard(tx, { cardName: X, cardId: id }, collectionPrintingOf)),
      },
      ...lineEdits<FlatData, CollectionEntry>(['Main', 'Trade']),
      {
        name: 'set-label',
        editsTarget: true,
        run: (tx, id) => {
          const current = tx.ops.findLabels(tx.data, X, id)
          const next: LabelOverride = current?.includes('sale') ? ['keep'] : ['sale']
          return took(tx.setLabel(X, next, id))
        },
      },
    ],
  }
}

/** Bolt `&1` (×2, loaded with fields off their defaults) in Main, Bolt `&2` in Sideboard, Sol Ring `&3`. */
function deckUniverse(): Universe<DeckData, Card> {
  const deck = deckOf({
    Main: [
      {
        quantity: 2,
        name: X,
        set: 'lea',
        collectorNumber: '161',
        finish: 'foil',
        condition: 'LP',
        language: 'de',
        labels: ['proxy'],
        tags: ['Burn'],
        note: 'mint',
        cardId: 1,
      },
      { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 },
    ],
    Sideboard: [{ quantity: 1, name: X, set: 'm10', collectorNumber: '146', cardId: 2 }],
  })
  return {
    name: 'a deck',
    ops: DECK,
    initial: stateOf<DeckData, Card>(deckLoad(deck), DECK),
    linesWith: (data, cardId) =>
      data.sections.flatMap((section) =>
        section.cards
          .filter((card) => card.cardId === cardId)
          .map((card) => ({ section: section.name, line: withoutPosition(card) })),
      ),
    free: [
      {
        // A name-only copy: a new line under a fresh id, or onto the name-only line one made.
        name: '+ name-only',
        run: (tx) => {
          const merged = tx.ops.mergeLine?.(tx.data, { action: 'add', cardName: X }, tx.listLabels)
          const added = addCopies(tx, { cardName: X, printing: {}, art: null, copies: 1 })
          const touched = [
            ...(merged?.cardId === undefined ? [] : [merged.cardId]),
            ...added.copies.flatMap((copy) => (copy.cardId === undefined ? [] : [copy.cardId])),
          ]
          return { took: added.copies.length > 0, touched }
        },
      },
    ],
    aimed: [
      {
        // `−` on the line; an id whose line is gone is aimed at the model directly.
        name: '−',
        editsTarget: true,
        run: (tx, id) =>
          DECK.namesWithId(tx.data, id).length === 0
            ? took(tx.removeCard(X, { cardId: id }))
            : took(decrementDeckCard(tx, X, id)),
      },
      ...lineEdits<DeckData, Card>(['Main', 'Sideboard']),
    ],
  }
}

/**
 * A collection with an id-less line beside an id-bearing one of the same card
 * (Bolt `&1` and an id-less Bolt) and an id-less line alone of its name (Sol
 * Ring): the collection's gestures on `&1`, and every editor gesture aimed at
 * each id-less tile, which must change nothing.
 */
function idlessUniverse(): Universe<FlatData, CollectionEntry> {
  const entries = flatEntries(
    { name: X, set: 'lea', collectorNumber: '161', finish: 'foil', cardId: 1 },
    { name: X, set: 'm10', collectorNumber: '146', section: 'Main' },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263', section: 'Main' },
  )
  /** A gesture on an id-less tile: it must leave the state as it was. */
  const atNoId = (
    name: string,
    run: (tx: Tx<FlatData, CollectionEntry>, cardName: string) => void,
  ): FreeGesture<FlatData, CollectionEntry>[] =>
    [X, 'Sol Ring'].map((cardName) => ({
      name: `${name} ${cardName} (no id)`,
      run: (tx) => {
        const before = tx.state
        run(tx, cardName)
        expect(tx.state).toBe(before)
        return { took: false, touched: [] }
      },
    }))
  const tile = (cardName: string) => ({ cardName, card: null, cardIds: [], quantity: 1 })
  const ref = (cardName: string) => ({ cardName, cardId: undefined })
  const base = collectionUniverse()
  return {
    ...base,
    name: 'a collection with id-less lines',
    initial: stateOf<FlatData, CollectionEntry>(flatLoad(entries), FLAT),
    idlessLines: (data) =>
      data
        .filter((entry) => entry.cardId === undefined)
        .map((entry) => ({ section: entry.section, line: withoutPosition(entry) })),
    free: [
      ...atNoId('+', (tx, n) => incrementFlatCard(tx, ref(n), collectionPrintingOf)),
      ...atNoId('−', (tx, n) => decrementFlatCard(tx, ref(n), collectionPrintingOf)),
      ...atNoId('foil', (tx, n) => toggleFoil(tx, n, undefined)),
      ...atNoId('language', (tx, n) => setLanguageOn(tx, copyTargets(tile(n)), 'ja')),
      ...atNoId('tags', (tx, n) => setTagsOn(tx, copyTargets(tile(n)), ['Fire'])),
      ...atNoId('label', (tx, n) =>
        setLabelsForCards(tx, [{ cardName: n, cardIds: [] }], ['sale']),
      ),
      ...atNoId('section', (tx, n) => moveCardsToSection(tx, [tile(n)], 'Main')),
    ],
  }
}

/** One explored state: the editor state, the loaded lines a gesture aimed at, and how it got here. */
type Node<TData, TCardEntry> = {
  readonly state: EditorState<TData, TCardEntry>
  readonly touched: ReadonlySet<number>
  readonly steps: readonly string[]
}

/**
 * Every id the run has seen: the pool draws the smallest free id or the next
 * sequential one, so every id below `nextSequential` has named a line or been
 * drawn for one.
 */
function seenIds(state: EditorState<unknown, unknown>): number[] {
  return Array.from({ length: state.pool.nextSequential - 1 }, (_, index) => index + 1)
}

/** An event's content without its random id and timestamp, computed once per event (events are never written). */
const contentKeys = new WeakMap<object, string>()

function contentKey(value: object, strip: (value: object) => unknown): string {
  let key = contentKeys.get(value)
  if (key === undefined) {
    key = JSON.stringify(strip(value))
    contentKeys.set(value, key)
  }
  return key
}

const eventContent = (event: object): unknown => {
  const { id: _id, timestamp: _timestamp, ...rest } = event as ChangeEvent
  return rest
}

const entryContent = (entry: object): unknown => {
  const { addedChange, cancelledChange, cancelledBefore: _before, ...rest } = entry as UndoEntry
  return [
    addedChange === null ? null : contentKey(addedChange, eventContent),
    cancelledChange === null ? null : contentKey(cancelledChange, eventContent),
    rest,
  ]
}

/**
 * A key for everything a state's future depends on: the data, the pending
 * list, the undo stack and the pool, with each event's id read as its order of
 * first appearance (ids and timestamps are random), plus the loaded lines the
 * run has aimed at. Two nodes with one key have the same futures.
 */
function keyOf<TData, TCardEntry>(node: Node<TData, TCardEntry>): string {
  const numbers = new Map<string, number>()
  const number = (id: string | undefined): number | null => {
    if (id === undefined) return null
    let n = numbers.get(id)
    if (n === undefined) {
      n = numbers.size
      numbers.set(id, n)
    }
    return n
  }
  const { state } = node
  const changes = state.log.changes.map(
    (change) => `${number(change.id)}:${contentKey(change, eventContent)}`,
  )
  const undo = state.log.undoStack.map(
    (entry) =>
      `${number(entry.addedChange?.id)}/${number(entry.cancelledChange?.id)}/${number(entry.cancelledBefore)}:${contentKey(entry, entryContent)}`,
  )
  const used = [...state.pool.usedIds].sort((a, b) => a - b)
  const touched = [...node.touched].sort((a, b) => a - b)
  return [
    JSON.stringify(state.data),
    changes.join('|'),
    undo.join('|'),
    `${used}/${state.pool.availablePool}/${state.pool.nextSequential}`,
    `${touched}`,
  ].join('#')
}

/**
 * The checks after every step: the model's invariants (the data is the replay
 * of the pending list), every line no gesture aimed at as loaded, and every
 * pending card event that carries an id (other than an `add` or `move-to`,
 * which land theirs) finding a line under it where the replay applies it.
 */
function check<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  node: Node<TData, TCardEntry>,
): void {
  const { ops, initial } = universe
  const { state } = node
  expectModelInvariants(state, ops)
  if (universe.idlessLines !== undefined) {
    const now = universe.idlessLines(state.data)
    const loaded = universe.idlessLines(initial.data)
    if (JSON.stringify(now) !== JSON.stringify(loaded)) expect(now).toEqual(loaded)
  }
  for (const id of lineIds(ops, initial.data)) {
    if (node.touched.has(id)) continue
    const now = universe.linesWith(state.data, id)
    const loaded = universe.linesWith(initial.data, id)
    if (JSON.stringify(now) !== JSON.stringify(loaded)) expect(now).toEqual(loaded)
  }
  let data = state.baseline
  for (const change of state.log.changes) {
    if (namesALine(change)) {
      const cardId = change.cardId
      if (cardId !== undefined && !ops.cardNamesById(data).has(cardId)) {
        expect({ pending: change, lines: lineIds(ops, data) }).toEqual({
          pending: change,
          lines: expect.arrayContaining([cardId]),
        })
      }
    }
    data = ops.applyChange(data, change, { listLabels: state.listLabels })
  }
}

/** A card event other than one that lands its id: what the rule binds to its line. */
function namesALine(
  change: ChangeEvent,
): change is ChangeEvent & { cardName: string; cardId?: number } {
  return (
    'cardName' in change &&
    'cardId' in change &&
    change.action !== 'add' &&
    change.action !== 'move-to'
  )
}

/** A failing sequence and what failed. */
type Failure = { steps: readonly string[]; error: unknown }

/** What a walk found: how many distinct states it checked, and every failure. */
type Walk = { states: number; failures: Failure[] }

/**
 * Walk every sequence of at most `maxLength` gestures, breadth first, so the
 * first failures are the shortest. A gesture the editor refuses ends that
 * sequence (the state is unchanged); a state reached twice (same key) is
 * explored once, from the shortest sequence that reached it.
 */
function walk<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number,
): Walk {
  const { ops } = universe
  const loaded = new Set(lineIds(ops, universe.initial.data))
  const first: Node<TData, TCardEntry> = { state: universe.initial, touched: new Set(), steps: [] }
  const visited = new Set([keyOf(first)])
  const failures: Failure[] = []
  let frontier = [first]
  let states = 1
  for (let depth = 0; depth < maxLength && failures.length === 0; depth++) {
    const next: Node<TData, TCardEntry>[] = []
    for (const node of frontier) {
      const tryGesture = (label: string, run: (tx: Tx<TData, TCardEntry>) => Took): void => {
        const steps = [...node.steps, label]
        try {
          const tx = createEditTransaction(node.state, ops)
          const result = run(tx)
          if (!result.took || tx.state === node.state) return
          const touched = new Set(node.touched)
          for (const id of result.touched) if (loaded.has(id)) touched.add(id)
          const reached: Node<TData, TCardEntry> = { state: tx.state, touched, steps }
          const key = keyOf(reached)
          if (visited.has(key)) return
          visited.add(key)
          check(universe, reached)
          states++
          next.push(reached)
        } catch (error) {
          failures.push({ steps, error })
        }
      }
      tryGesture('undo', (tx) => ({ took: tx.undo().kind === 'undone', touched: [] }))
      for (const gesture of universe.free) tryGesture(gesture.name, gesture.run)
      for (const id of seenIds(node.state)) {
        for (const gesture of universe.aimed) {
          tryGesture(`${gesture.name} &${id}`, (tx) => ({
            took: gesture.run(tx, id),
            touched: gesture.editsTarget ? [id] : [],
          }))
        }
      }
    }
    frontier = next
  }
  return { states, failures }
}

/** The longest gesture sequence enumerated. */
const MAX_LENGTH = 5

/** The id-less universe's walk is a short one: its own gestures never make a state. */
const IDLESS_LENGTH = 4

/** The collection's walk visits some 870,000 states at this length: well past the default timeout. */
const WALK_TIMEOUT_MS = 120_000

/** Walk `universe` and fail with the first (shortest) failing sequence. */
function expectEveryLineTargeted<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number = MAX_LENGTH,
): void {
  const { states, failures } = walk(universe, maxLength)
  const [shortest] = failures
  if (shortest !== undefined) {
    throw new Error(
      `${failures.length} failing sequences; the first: [${shortest.steps.join(' → ')}]: ${String(shortest.error)}`,
    )
  }
  expect(states).toBeGreaterThan(1)
}

describe('an edit lands only on the line its id names', () => {
  test(
    `a collection: every sequence of up to ${MAX_LENGTH} gestures`,
    () => {
      expectEveryLineTargeted(collectionUniverse())
    },
    WALK_TIMEOUT_MS,
  )
  test(
    `a deck: every sequence of up to ${MAX_LENGTH} gestures`,
    () => {
      expectEveryLineTargeted(deckUniverse())
    },
    WALK_TIMEOUT_MS,
  )
  test(`a collection with id-less lines: no gesture at a tile without an id changes a line, over ${IDLESS_LENGTH} steps`, () => {
    expectEveryLineTargeted(idlessUniverse(), IDLESS_LENGTH)
  })
})
