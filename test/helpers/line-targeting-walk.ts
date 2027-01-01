import { NO_LANDING_ART } from '../../src/changes/deck-changes'
import { expect } from 'bun:test'
import type { Card } from '../../src/card/card'
import type { CardLabel, LabelOverride } from '../../src/card/card-labels'
import type { CardTag } from '../../src/card/card-tags'
import type { ChangeEvent } from '../../src/changes/change-event'
import { isPlaceholderId } from '../../src/changes/change-event-decode'
import {
  combineIdenticalDeckLines,
  deckCombineRenumbers,
  lineCombines,
} from '../../src/changes/deck-combine'
import {
  COLLECTION_ID_OPS,
  DECK_ID_OPS,
  replayAssigningIds,
  type IdReplayOps,
} from '../../src/changes/replay-ids'
import { collectionPrintingOf } from '../../src/editor/collection-config'
import { decrementDeckCard } from '../../src/editor/deck-gestures'
import { landsALine, undoEntryKey, type UndoEntry } from '../../src/editor/change-log'
import { createEditTransaction, type EditTransaction } from '../../src/editor/edit-transaction'
import {
  addCopies,
  moveCardsToSection,
  setLanguageOn,
  toggleFoil,
} from '../../src/editor/edit-gestures'
import { setTagsOn } from '../../src/editor/card-tags-edit'
import { setLabelsForCards } from '../../src/editor/collection-labels'
import { copyTargets } from '../../src/editor/flat-list-controller'
import {
  idlessLineCount,
  resumeSession,
  type EditorModelOps,
  type EditorState,
  type RememberedSession,
} from '../../src/editor/editor-model'
import { NO_ART_FLUSH } from '../../src/editor/editor-art'
import {
  beginSave,
  savedLinesOf,
  settleSave,
  type SavedLinesAnswer,
  type SaveResult,
  type SaveTicket,
} from '../../src/editor/editor-save'
import { decrementFlatCard, incrementFlatCard } from '../../src/editor/flat-gestures'
import type { CollectionEntrySource } from '../../src/changes/collection-changes'
import type { DeckData } from '../../src/list/deck'
import {
  DECK,
  FLAT,
  deckLoad,
  deckOf,
  expectArtFollowsLines,
  expectDataIsReplay,
  expectModelInvariants,
  flatEntries,
  flatLoad,
  lineIdsIn,
  stateOf,
  type FlatData,
} from './editor-model'

/**
 * Every short sequence of line gestures over a list holding the same card on
 * two lines, each gesture aimed at every id the run has ever seen (ids whose
 * line is gone included). An edit lands only on the line its id names: a line
 * no gesture aimed at stays as the file has it, and no pending card event
 * names a line the replay does not hold when it applies.
 *
 * The same universes drive two more walks: undo across a save
 * ({@link expectUndoAcrossSaves}), and every pending list the walk reaches
 * resumed over the list it was recorded against and over that list changed
 * ({@link expectResumeSafe}).
 */

/** The card on two lines; the list's other card is Sol Ring. */
const X = 'Lightning Bolt'

/** One line as a comparable value: its section and its fields (name and `&N` included), file position left out. */
type LineForm = { section: string; line: Record<string, unknown> }

/** A list the file may have become, in place of the one a session was recorded against. */
type ChangedList<TData> = {
  readonly name: string
  readonly data: TData
  /** The list's default labels, when they are not the loaded list's. */
  readonly labels?: readonly CardLabel[]
}

/** What a resume walk resumes over, beside the loaded list. */
type ResumeLists<TData> = {
  /** The loaded list's lines in another order: the same lines. */
  readonly reordered: TData
  /** Lists that are not the same lines. */
  readonly changed: readonly ChangedList<TData>[]
}

/** What a list type gives the walks: its ops, its loaded state, and how to load, read and edit its lines. */
type Universe<TData extends FlatData | DeckData, TCardEntry> = {
  readonly name: string
  readonly ops: EditorModelOps<TData>
  readonly initial: EditorState<TData, TCardEntry>
  /** A fresh load of `data`, under `labels` as the list's default labels (none by default). */
  readonly load: (data: TData, labels?: readonly CardLabel[]) => EditorState<TData, TCardEntry>
  /** Every line of `data`, as comparable values, in file order. */
  readonly lines: (data: TData) => LineForm[]
  /** The gestures that name no line: run once per step. */
  readonly free: readonly FreeGesture<TData, TCardEntry>[]
  /** The gestures aimed at one id: run once per id the run has seen. */
  readonly aimed: readonly AimedGesture<TData, TCardEntry>[]
  /** Whether the lines without an id must never change (no gesture may reach them). */
  readonly keepsIdlessLines?: boolean
  /** The lists a resume walk resumes over; absent for a universe no resume walk takes. */
  readonly resume?: ResumeLists<TData>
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

/** A collection's lines as comparable values. */
function flatLines(data: FlatData): LineForm[] {
  return data.map((entry) => ({ section: entry.section, line: withoutPosition(entry) }))
}

/** A deck's lines as comparable values. */
function deckLines(data: DeckData): LineForm[] {
  return data.sections.flatMap((section) =>
    section.cards.map((card) => ({ section: section.name, line: withoutPosition(card) })),
  )
}

/** One copy of a card as {@link expectGained} compares it: its fields, without its id or position. */
function copyKey(copy: object): string {
  const fields = Object.entries(copy)
    .filter(([field, value]) => value !== undefined && field !== 'cardId' && field !== 'fileOrder')
    .filter(([, value]) => !Array.isArray(value) || value.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify(fields)
}

/** Every copy a deck holds, each with the section it is in. */
function deckCopies(deck: DeckData): object[] {
  return deck.sections.flatMap((section) =>
    section.cards.flatMap(({ quantity, ...card }) =>
      Array.from({ length: quantity }, () => ({ ...card, in: section.name })),
    ),
  )
}

/** An add leaves every copy there was and exactly one more, the one asked for. */
function expectGained(before: readonly object[], after: readonly object[], copy: object): void {
  const wanted = [...before, copy].map(copyKey).sort()
  const held = after.map(copyKey).sort()
  if (JSON.stringify(held) !== JSON.stringify(wanted)) {
    expect({ what: 'an add gains its copy', held }).toEqual({
      what: 'an add gains its copy',
      held: wanted,
    })
  }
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
        const current = tx.ops.findLanguage(tx.data, X, tx.currentId(id))
        return took(tx.setLanguage(X, current === 'ja' ? 'en' : 'ja', id))
      },
    },
    { name: 'set-finish', editsTarget: true, run: (tx, id) => took(toggleFoil(tx, X, id)) },
    {
      name: 'set-section',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findSection(tx.data, X, tx.currentId(id))
        return took(tx.setSection(X, current === sections[0] ? sections[1] : sections[0], id))
      },
    },
    {
      name: 'tag Fire',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findTags(tx.data, X, tx.currentId(id))
        const tags: CardTag[] = current?.includes('Fire')
          ? current.filter((tag) => tag !== 'Fire')
          : [...(current ?? []), 'Fire']
        return took(tx.setTags({ cardName: X, cardId: id, tags, currentTags: current }))
      },
    },
  ]
}

type CollectionEntry = FlatData[number]

/** Opt, a card no universe holds, under `cardId`. */
const optUnder = (cardId: number) =>
  ({ name: 'Opt', set: 'xln', collectorNumber: '65', cardId }) as const

/** The collection universe's gestures: `+`, `−`, the line edits and a label, all aimed at an id. */
function collectionGestures(): AimedGesture<FlatData, CollectionEntry>[] {
  const entryOf = (data: FlatData, cardId: number) =>
    data.find((entry) => entry.cardId === cardId && entry.name === X)
  return [
    {
      // `+` on the copy: a new entry of its printing under a fresh id.
      name: '+',
      editsTarget: false,
      run: (tx, id) => {
        const before = tx.data
        const source = entryOf(before, tx.currentId(id) ?? id)
        const added = incrementFlatCard(tx, { cardName: X, cardId: id }, collectionPrintingOf)
        const ran = 'copies' in added && added.copies.length > 0
        // An entry an add brings back keeps its own note and section.
        if (ran && source !== undefined) {
          const plain = (data: FlatData) =>
            data.map(({ note: _note, section: _section, ...entry }) => entry)
          const { note: _note, section: _section, ...copy } = source
          expectGained(plain(before), plain(tx.data), copy)
        }
        return ran
      },
    },
    {
      // `−` on the copy; an id whose entry is gone is aimed at the model directly.
      name: '−',
      editsTarget: true,
      run: (tx, id) =>
        entryOf(tx.data, tx.currentId(id)) === undefined
          ? took(tx.removeCard(X, { cardId: id }))
          : took(decrementFlatCard(tx, { cardName: X, cardId: id }, collectionPrintingOf)),
    },
    ...lineEdits<FlatData, CollectionEntry>(['Main', 'Trade']),
    {
      name: 'set-label',
      editsTarget: true,
      run: (tx, id) => {
        const current = tx.ops.findLabels(tx.data, X, tx.currentId(id))
        const next: LabelOverride = current?.includes('sale') ? ['keep'] : ['sale']
        return took(tx.setLabel(X, next, id))
      },
    },
  ]
}

/** A collection universe over `entries`, with the collection's gestures. */
function collectionOver(name: string, entries: FlatData): Universe<FlatData, CollectionEntry> {
  const load = (data: FlatData, labels?: readonly CardLabel[]) =>
    stateOf<FlatData, CollectionEntry>(flatLoad(data, { labels }))
  return {
    name,
    ops: FLAT,
    initial: load(entries),
    load,
    lines: flatLines,
    free: [],
    aimed: collectionGestures(),
  }
}

/** Bolt `&1` (loaded with every field off its default), Bolt `&2` and Sol Ring `&3`. */
export function collectionUniverse(): Universe<FlatData, CollectionEntry> {
  const bolt: CollectionEntrySource = {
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
  }
  const secondBolt = { name: X, set: 'm10', collectorNumber: '146', section: 'Main', cardId: 2 }
  const sol = { name: 'Sol Ring', set: 'c21', collectorNumber: '263', section: 'Main', cardId: 3 }
  const opt = (cardId: number) => ({ ...optUnder(cardId), section: 'Main' })
  return {
    ...collectionOver('a collection', flatEntries(bolt, secondBolt, sol)),
    resume: {
      reordered: flatEntries(sol, bolt, secondBolt),
      changed: [
        {
          name: 'two cards swapped numbers',
          data: flatEntries(bolt, { ...secondBolt, cardId: 3 }, { ...sol, cardId: 2 }),
        },
        { name: 'another card under &3', data: flatEntries(bolt, secondBolt, opt(3)) },
        { name: 'another card under &2', data: flatEntries(bolt, opt(2), sol) },
        { name: 'another card under &1', data: flatEntries(opt(1), secondBolt, sol) },
        { name: 'a new line under &4', data: flatEntries(bolt, secondBolt, sol, opt(4)) },
        { name: 'a line gone', data: flatEntries(bolt, sol) },
        {
          name: 'a second line of another card under &3',
          data: flatEntries(bolt, secondBolt, sol, opt(3)),
        },
        {
          name: 'the same lines under another default label',
          data: flatEntries(bolt, secondBolt, sol),
          labels: ['sale'],
        },
      ],
    },
  }
}

/** The deck universe's gestures: a name-only copy, `−` and the line edits. */
function deckGestures(): Pick<Universe<DeckData, Card>, 'free' | 'aimed'> {
  return {
    free: [
      {
        // A name-only copy: a new line under a fresh id, or onto the name-only line one made.
        name: '+ name-only',
        run: (tx) => {
          const merged = tx.ops.mergeLine?.(
            tx.data,
            { action: 'add', cardName: X },
            { listLabels: tx.listLabels, art: NO_LANDING_ART },
          )
          const before = tx.data
          const added = addCopies(tx, { cardName: X, printing: {}, art: null, copies: 1 })
          const section = merged === null ? 'Main' : tx.ops.findSection(before, X, merged?.cardId)
          expectGained(deckCopies(before), deckCopies(tx.data), { name: X, in: section })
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
          DECK.namesWithId(tx.data, tx.currentId(id)).length === 0
            ? took(tx.removeCard(X, { cardId: id }))
            : took(decrementDeckCard(tx, X, id)),
      },
      ...lineEdits<DeckData, Card>(['Main', 'Sideboard']),
    ],
  }
}

/** A deck universe over `deck`, with the deck's gestures. */
function deckOver(name: string, deck: DeckData): Universe<DeckData, Card> {
  const load = (data: DeckData, labels?: readonly CardLabel[]) =>
    stateOf<DeckData, Card>(deckLoad(data, { labels }))
  return { name, ops: DECK, initial: load(deck), load, lines: deckLines, ...deckGestures() }
}

/** Bolt `&1` (×2, loaded with fields off their defaults) in Main, Bolt `&2` in Sideboard, Sol Ring `&3`. */
export function deckUniverse(): Universe<DeckData, Card> {
  const bolt: Card = {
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
  }
  const sol: Card = { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 }
  const sideBolt: Card = { quantity: 1, name: X, set: 'm10', collectorNumber: '146', cardId: 2 }
  const opt = (cardId: number): Card => ({ quantity: 1, ...optUnder(cardId) })
  const of = (main: Card[], side: Card[]) => deckOf({ Main: main, Sideboard: side })
  return {
    ...deckOver('a deck', of([bolt, sol], [sideBolt])),
    resume: {
      reordered: deckOf({ Sideboard: [sideBolt], Main: [sol, bolt] }),
      changed: [
        {
          name: 'two cards swapped numbers',
          data: of([bolt, { ...sol, cardId: 2 }], [{ ...sideBolt, cardId: 3 }]),
        },
        { name: 'another card under &3', data: of([bolt, opt(3)], [sideBolt]) },
        { name: 'another card under &2', data: of([bolt, sol], [opt(2)]) },
        { name: 'another card under &1', data: of([opt(1), sol], [sideBolt]) },
        { name: 'a new line under &4', data: of([bolt, sol, opt(4)], [sideBolt]) },
        { name: 'a line gone', data: of([bolt, sol], []) },
        { name: 'a quantity changed', data: of([{ ...bolt, quantity: 3 }, sol], [sideBolt]) },
        { name: 'a line moved to another section', data: of([bolt], [sideBolt, sol]) },
        {
          name: 'a second line of another card under &3',
          data: of([bolt, sol], [sideBolt, opt(3)]),
        },
        {
          name: 'the same lines under another default label',
          data: of([bolt, sol], [sideBolt]),
          labels: ['proxy'],
        },
      ],
    },
  }
}

/**
 * A collection with an id-less line beside an id-bearing one of the same card
 * (Bolt `&1` and an id-less Bolt) and an id-less line alone of its name (Sol
 * Ring): the collection's gestures on `&1`, and every editor gesture aimed at
 * each id-less tile, which must change nothing.
 */
export function idlessUniverse(): Universe<FlatData, CollectionEntry> {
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
  return {
    ...collectionOver('a collection with id-less lines', entries),
    keepsIdlessLines: true,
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

/** Bolt `&1` and Sol Ring without an id: a save numbers Sol Ring with a number an in-flight add may hold. */
export function boltAndIdlessRingUniverse(): Universe<FlatData, CollectionEntry> {
  return collectionOver(
    'a collection holding Bolt &1 and an id-less Sol Ring',
    flatEntries(
      { name: X, set: 'lea', collectorNumber: '161', section: 'Main', cardId: 1 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', section: 'Main' },
    ),
  )
}

/** A deck holding Bolt `&1` and an id-less Opt: a save numbers Opt with a number an in-flight add may hold. */
export function idlessDeckUniverse(): Universe<DeckData, Card> {
  return deckOver(
    'a deck holding Bolt &1 and an id-less Opt',
    deckOf({
      Main: [
        { quantity: 1, name: X, set: 'lea', collectorNumber: '161', cardId: 1 },
        { quantity: 1, name: 'Opt', set: 'xln', collectorNumber: '65' },
      ],
    }),
  )
}

/** One explored state: the editor state, the loaded lines a gesture aimed at, and how it got here. */
type Node<TData, TCardEntry> = {
  readonly state: EditorState<TData, TCardEntry>
  readonly touched: ReadonlySet<number>
  readonly steps: readonly string[]
}

/**
 * Every id the run has seen: the loaded lines', and every placeholder drawn for a
 * line since. A placeholder stays in use after a save has given its line an `&N`,
 * as a menu opened before the save would use it.
 */
function seenIds<TData>(
  ops: EditorModelOps<TData>,
  initial: EditorState<TData, unknown>,
  state: EditorState<unknown, unknown>,
): number[] {
  const drawn = Array.from({ length: -1 - state.nextPlaceholder }, (_, index) => -1 - index)
  return [...new Set([...lineIds(ops, initial.data), ...drawn, ...state.settledIds.values()])]
}

/** A gesture as a walk runs it: its label, and what it did. */
type LabelledGesture<TData, TCardEntry> = {
  readonly label: string
  readonly run: (tx: Tx<TData, TCardEntry>) => Took
}

/**
 * The universe's gestures from `state`, `undo` aside (each walk runs that
 * itself): the free ones, then every aimed one at every id the run has seen.
 */
function gesturesOf<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  state: EditorState<TData, TCardEntry>,
): LabelledGesture<TData, TCardEntry>[] {
  return [
    ...universe.free.map((gesture) => ({ label: gesture.name, run: gesture.run })),
    ...seenIds(universe.ops, universe.initial, state).flatMap((id) =>
      universe.aimed.map((gesture) => ({
        label: `${gesture.name} &${id}`,
        run: (tx: Tx<TData, TCardEntry>): Took => ({
          took: gesture.run(tx, id),
          touched: gesture.editsTarget ? [id] : [],
        }),
      })),
    ),
  ]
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
 * list, the undo stack and the placeholders drawn, with each event's id read as its order of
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
  const touched = [...node.touched].sort((a, b) => a - b)
  return [
    JSON.stringify(state.data),
    changes.join('|'),
    undo.join('|'),
    `${state.nextPlaceholder}/${[...state.settledIds]}`,
    `${touched}`,
  ].join('#')
}

/** `a` and `b` hold the same lines (as JSON); a mismatch fails through `expect`. */
function expectSameForms(a: readonly LineForm[], b: readonly LineForm[]): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) expect(a).toEqual(b)
}

/**
 * The checks after every step: the model's invariants (the data is the replay
 * of the pending list), every line no gesture aimed at as loaded, and every
 * pending card event that carries an id (other than an `add` or `move-to`,
 * which land theirs) finding lines of its own card under it where the replay
 * applies it ({@link expectEventsOnTheirCard}).
 */
function check<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  node: Node<TData, TCardEntry>,
): void {
  const { ops, initial } = universe
  const { state } = node
  expectModelInvariants(state, ops)
  const lines = universe.lines(state.data)
  const loaded = universe.lines(initial.data)
  if (universe.keepsIdlessLines === true) {
    const idless = (forms: LineForm[]) => forms.filter((form) => form.line.cardId === undefined)
    expectSameForms(idless(lines), idless(loaded))
  }
  for (const id of lineIds(ops, initial.data)) {
    if (node.touched.has(id)) continue
    const carrying = (forms: LineForm[]) => forms.filter((form) => form.line.cardId === id)
    expectSameForms(carrying(lines), carrying(loaded))
  }
  expectEventsOnTheirCard(state, ops)
}

/**
 * Every pending card event that carries an id (other than an `add` or
 * `move-to`, which land theirs) finds, where the replay applies it, lines
 * under that id, all of them its own card's.
 */
function expectEventsOnTheirCard<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  let data = state.baseline
  for (const change of state.log.changes) {
    if (namesALine(change) && change.cardId !== undefined) {
      const names = ops.namesWithId(data, change.cardId)
      if (names.length === 0 || names.some((name) => name !== change.cardName)) {
        expect({ pending: change, names }).toEqual({ pending: change, names: [change.cardName] })
      }
    }
    data = ops.applyChange(data, change, { listLabels: state.listLabels })
  }
}

/** A card event other than one that lands its id: what the rule binds to its line. */
function namesALine(
  change: ChangeEvent,
): change is ChangeEvent & { cardName: string; cardId?: number } {
  return 'cardName' in change && 'cardId' in change && !landsALine(change)
}

/** A failing sequence and what failed. */
type Failure = { steps: readonly string[]; error: unknown }

/** What a walk found: how many distinct states it checked, and every failure. */
type Walk = { states: number; failures: Failure[] }

/**
 * Walk every sequence of at most `maxLength` gestures, breadth first, so the
 * first failures are the shortest, and `visit` every state reached (it throws
 * to fail). A gesture the editor refuses ends that sequence (the state is
 * unchanged); a state reached twice (same key) is explored once, from the
 * shortest sequence that reached it.
 */
function walk<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number,
  visit: (node: Node<TData, TCardEntry>) => void,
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
      const tryGesture = (gesture: LabelledGesture<TData, TCardEntry>): void => {
        const steps = [...node.steps, gesture.label]
        try {
          const tx = createEditTransaction(node.state, ops)
          const result = gesture.run(tx)
          if (!result.took || tx.state === node.state) return
          const touched = new Set(node.touched)
          for (const id of result.touched) if (loaded.has(id)) touched.add(id)
          const reached: Node<TData, TCardEntry> = { state: tx.state, touched, steps }
          const key = keyOf(reached)
          if (visited.has(key)) return
          visited.add(key)
          visit(reached)
          states++
          next.push(reached)
        } catch (error) {
          failures.push({ steps, error })
        }
      }
      tryGesture({
        label: 'undo',
        run: (tx) => ({ took: tx.undo().kind === 'undone', touched: [] }),
      })
      for (const gesture of gesturesOf(universe, node.state)) tryGesture(gesture)
    }
    frontier = next
  }
  return { states, failures }
}

/** The id-less universe's walk is a short one: its own gestures never make a state. */
export const IDLESS_LENGTH = 4

/**
 * A collection's walk of five gestures visits some 870,000 states: well past
 * the default timeout. It takes about fifteen seconds on a developer machine
 * and has taken a CI runner 88, beside the rest of the suite, so the limit
 * leaves room for a slower one.
 */
export const WALK_TIMEOUT_MS = 300_000

/** Walk `universe` and fail with the first (shortest) failing sequence. */
export function expectEveryLineTargeted<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number,
): void {
  const { states, failures } = walk(universe, maxLength, (node) => check(universe, node))
  throwShortest(failures, 'sequences')
  expect(states).toBeGreaterThan(1)
}

/** Fail with the shortest of `failures`, when there is one. */
function throwShortest(failures: readonly Failure[], what: string): void {
  const [shortest] = failures.toSorted((a, b) => a.steps.length - b.steps.length)
  if (shortest !== undefined) {
    throw new Error(
      `${failures.length} failing ${what}; the first: [${shortest.steps.join(' → ')}]: ${String(shortest.error)}`,
    )
  }
}

/**
 * Each line of `forms` as a string (its fields in name order, an unset one
 * left out), counted: `withIds` false leaves every `&N` out.
 */
function lineCounts(forms: readonly LineForm[], withIds: boolean): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { section, line } of forms) {
    const fields = Object.entries(line)
      .filter(([field, value]) => value !== undefined && (withIds || field !== 'cardId'))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const key = JSON.stringify([section, fields])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** `a` and `b` hold the same lines, counted; a mismatch fails through `expect`, naming `what`. */
function expectSameCounts(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
  what: string,
): void {
  const sorted = (counts: ReadonlyMap<string, number>) =>
    [...counts].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
  if (JSON.stringify(sorted(a)) !== JSON.stringify(sorted(b))) {
    expect({ what, lines: sorted(a) }).toEqual({ what, lines: sorted(b) })
  }
}

// ---------------------------------------------------------------------------
// Undo across a save

/** A saved file as the save route writes it, and its answer. */
type ServerLanding<TData> = {
  readonly file: TData
  readonly answer: SavedLinesAnswer
}

/** `data` with every line that has no `&N` given the smallest free one, in file order. */
function numberedFile<TData extends FlatData | DeckData>(
  ops: EditorModelOps<TData>,
  data: TData,
): TData {
  const used = new Set(lineIds(ops, data))
  const fresh = (): number => {
    let cardId = 1
    while (used.has(cardId)) cardId++
    used.add(cardId)
    return cardId
  }
  const numbered = <L extends { cardId?: number }>(line: L): L =>
    line.cardId === undefined ? { ...line, cardId: fresh() } : line
  if (Array.isArray(data)) return data.map(numbered) as TData
  return {
    ...data,
    sections: data.sections.map((section) => ({ ...section, cards: section.cards.map(numbered) })),
  }
}

/**
 * Land `ticket` over `baseline` with the save route's own steps: the file's lines
 * numbered, the sent changes replayed with the placeholders resolved
 * (`replayAssigningIds`), and a deck's identical lines combined. Throws when the
 * route would refuse the save.
 */
export function landOnServer<TData extends FlatData | DeckData>(
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  baseline: TData,
  listLabels: readonly CardLabel[] | undefined,
): ServerLanding<TData> {
  const idOps = (ops.listType === 'deck' ? DECK_ID_OPS : COLLECTION_ID_OPS) as IdReplayOps<unknown>
  const replayed = replayAssigningIds<unknown>(numberedFile(ops, baseline), ticket.sent, idOps, {
    listLabels,
    isProvisional: isPlaceholderId,
    strictIds: true,
  })
  if (replayed.unmatched.length > 0) {
    throw new Error(`the save route refuses the save: ${JSON.stringify(replayed.unmatched)}`)
  }
  const assigned = [...replayed.assigned]
  if (Array.isArray(replayed.data)) {
    return {
      file: replayed.data as TData,
      answer: {
        assignedIds: assigned.map(([placeholder, cardId]) => ({ placeholder, cardId })),
        linesCombined: [],
        hasUnnamedLine: false,
      },
    }
  }
  const { deck, combines } = combineIdenticalDeckLines(replayed.data as DeckData, {
    listLabels,
    art: undefined,
  })
  const folds = deckCombineRenumbers(combines)
  return {
    file: deck as TData,
    answer: {
      assignedIds: assigned.map(([placeholder, cardId]) => ({
        placeholder,
        cardId: folds.get(cardId) ?? cardId,
      })),
      linesCombined: lineCombines(combines),
      hasUnnamedLine: false,
    },
  }
}

/** Where a run's one save is: not begun, out (its ticket), landed or failed. */
type SavePhase<TData> =
  | { readonly kind: 'before' }
  | {
      readonly kind: 'out'
      readonly ticket: SaveTicket<TData>
      /** The baseline the save was begun on: the file the save overwrites. */
      readonly baseline: TData
    }
  | {
      readonly kind: 'landed'
      /** The lines an unwind ends on: the saved file, or the settle's lines when it cleared the stack. */
      readonly unwindsTo: TData
      /** Whether the stack was kept, so undoing everything leaves nothing pending. */
      readonly keptStack: boolean
    }
  | { readonly kind: 'failed' }

/** A run's state, and the lines each gesture started from, keyed by the last undo entry it pushed. */
type UndoRun<TData, TCardEntry> = {
  readonly state: EditorState<TData, TCardEntry>
  readonly startedFrom: ReadonlyMap<string, TData>
}

/** A run after one step, and where its save is then. */
type UndoStep<TData, TCardEntry> = {
  readonly run: UndoRun<TData, TCardEntry>
  readonly phase: SavePhase<TData>
}

/** What an undo walk counted: the runs, and how often each kind of settle was reached. */
type UndoWalkCounts = {
  /** Runs checked to their end. */
  runs: number
  /** Landed saves that kept at least one undo entry. */
  keptEntries: number
  /** Landed saves the editor could not follow in full (the undo stack cleared). */
  movedIds: number
  /** Landed saves that combined lines. */
  combined: number
  /** Landed saves that gave a new line its `&N`. */
  assigned: number
  /** Failed saves. */
  failed: number
}

/** What every step of an undo walk reads and counts. */
type UndoWalk<TData extends FlatData | DeckData, TCardEntry> = {
  readonly universe: Universe<TData, TCardEntry>
  readonly maxLength: number
  readonly failures: Failure[]
  readonly counts: UndoWalkCounts
}

/** How many failing runs an undo walk collects before it stops exploring. */
const MAX_FAILURES = 100

/** `actual` holds the lines `expected` holds; a mismatch fails through `expect`, naming `what`. */
function expectSameLines<TData>(
  ops: EditorModelOps<TData>,
  actual: TData,
  expected: TData,
  what: string,
): void {
  if (!ops.sameLines(actual, expected)) {
    expect({ what, lines: actual }).toEqual({ what, lines: expected })
  }
}

/**
 * Undo once, checking the model's invariants and, for the last entry a
 * gesture pushed, that the lines are the ones the gesture started from. Null
 * when undo takes nothing back.
 */
function undoChecked<TData extends FlatData | DeckData, TCardEntry>(
  ops: EditorModelOps<TData>,
  run: UndoRun<TData, TCardEntry>,
): UndoRun<TData, TCardEntry> | null {
  const tx = createEditTransaction(run.state, ops)
  const outcome = tx.undo()
  if (outcome.kind !== 'undone') return null
  expectModelInvariants(tx.state, ops)
  const start = run.startedFrom.get(undoEntryKey(outcome.entry))
  if (start !== undefined) {
    expectSameLines(ops, tx.state.data, start, 'an undo returns the lines its gesture started from')
  }
  return { ...run, state: tx.state }
}

/**
 * Undo until nothing is left, checking every step, and end on `endsOn` with
 * nothing but category events pending (`allUndone`), or on `endsOn`'s lines
 * alone.
 */
function unwind<TData extends FlatData | DeckData, TCardEntry>(
  ops: EditorModelOps<TData>,
  run: UndoRun<TData, TCardEntry>,
  endsOn: TData,
  allUndone: boolean,
): void {
  let current = run
  for (let next = undoChecked(ops, current); next !== null; next = undoChecked(ops, current)) {
    current = next
  }
  const { state } = current
  expectSameLines(ops, state.data, endsOn, 'nothing left to undo')
  if (!allUndone) return
  const pending = state.log.changes.filter((change) => change.action !== 'set-categories')
  if (pending.length > 0) expect(pending).toEqual([])
}

/** `data` with every line `ids` renames under its new id. */
function renamed<TData extends FlatData | DeckData>(
  ops: EditorModelOps<TData>,
  data: TData,
  ids: ReadonlyMap<number, number>,
): TData {
  let next = data
  for (const [cardId, name] of ops.cardNamesById(data)) {
    const to = ids.get(cardId)
    if (to !== undefined) next = ops.renumberLine(next, cardId, to, name)
  }
  return next
}

/**
 * Land the save that is out on the real save route's steps ({@link landOnServer}).
 * The settle's baseline must be the file the route wrote, line for line and id for
 * id (ids aside when the loaded list held a line without one, which only a re-read
 * shows). When the save combined nothing and refused nothing, the lines on screen
 * stay as they were, every new line under its `&N`. A save the editor cannot
 * follow in full (it combined lines, or numbered a line held without an id) leaves
 * an empty undo stack and raises `renumberings`; any other keeps exactly the
 * entries pushed since it began, in order (by key).
 */
function landSave<TData extends FlatData | DeckData, TCardEntry>(
  walk: UndoWalk<TData, TCardEntry>,
  run: UndoRun<TData, TCardEntry>,
  ticket: SaveTicket<TData>,
  baseline: TData,
): UndoStep<TData, TCardEntry> {
  const { ops, lines } = walk.universe
  const { file, answer } = landOnServer(ops, ticket, baseline, run.state.listLabels)
  const numbersIdless = idlessLineCount(ops, ticket.replayed) > 0
  const unfollowed = numbersIdless || answer.linesCombined.length > 0
  const result: SaveResult = {
    kind: 'saved',
    contentHash: 'hash-1',
    ...answer,
    prunedCategories: [],
  }
  const settled = settleSave(run.state, ops, ticket, result, NO_ART_FLUSH)
  expectModelInvariants(settled.state, ops)
  expectSameCounts(
    lineCounts(lines(settled.state.baseline), !numbersIdless),
    lineCounts(lines(file), !numbersIdless),
    'the baseline is the saved file',
  )
  const rose = settled.state.renumberings > run.state.renumberings
  if (rose !== unfollowed) {
    throw new Error(
      `the save ${unfollowed ? 'cannot' : 'can'} be followed in full, but the settle's renumberings ${rose ? 'rose' : 'did not rise'}`,
    )
  }
  const { ids } = savedLinesOf(ops, ticket.replayed, answer)
  if (ticket.refused.length === 0) {
    if (settled.outcome.kind !== 'saved' || settled.outcome.refused.length > 0) {
      expect(settled.outcome).toMatchObject({ kind: 'saved', refused: [] })
    }
    if (answer.linesCombined.length === 0) {
      expectSameCounts(
        lineCounts(lines(settled.state.data), true),
        lineCounts(lines(renamed(ops, run.state.data, ids)), true),
        'a landed save leaves the lines',
      )
    }
  }
  if (answer.linesCombined.length > 0) walk.counts.combined++
  if (answer.assignedIds.length > 0) walk.counts.assigned++
  const kept = settled.state.log.undoStack.map(undoEntryKey)
  if (unfollowed) {
    if (kept.length > 0) expect(kept).toEqual([])
    walk.counts.movedIds++
    const phase: SavePhase<TData> = {
      kind: 'landed',
      unwindsTo: settled.state.data,
      keptStack: false,
    }
    return { run: { state: settled.state, startedFrom: new Map() }, phase }
  }
  const pushed = run.state.log.undoStack
    .map(undoEntryKey)
    .filter((key) => !ticket.undoAtBegin.has(key))
  if (ticket.refused.length === 0 && JSON.stringify(kept) !== JSON.stringify(pushed)) {
    expect(kept).toEqual(pushed)
  }
  if (kept.length > 0) walk.counts.keptEntries++
  const phase: SavePhase<TData> = {
    kind: 'landed',
    unwindsTo: settled.state.baseline,
    keptStack: true,
  }
  const startedFrom = new Map(
    [...run.startedFrom].map(([key, data]) => [key, renamed(ops, data, ids)]),
  )
  return { run: { state: settled.state, startedFrom }, phase }
}

/** Fail the save that is out: the lines and the undo stack are left as they were. */
function failSave<TData extends FlatData | DeckData, TCardEntry>(
  walk: UndoWalk<TData, TCardEntry>,
  run: UndoRun<TData, TCardEntry>,
  ticket: SaveTicket<TData>,
): UndoStep<TData, TCardEntry> {
  const { ops } = walk.universe
  const failed = settleSave(run.state, ops, ticket, { kind: 'failed' }, NO_ART_FLUSH)
  expectModelInvariants(failed.state, ops)
  if (ticket.refused.length === 0) {
    expectSameLines(ops, failed.state.data, run.state.data, 'a failed save leaves the lines')
    const stack = failed.state.log.undoStack
    if (stack !== run.state.log.undoStack) expect(stack).toBe(run.state.log.undoStack)
  }
  walk.counts.failed++
  return { run: { ...run, state: failed.state }, phase: { kind: 'failed' } }
}

/**
 * Run `gesture` on the run's state, checking the model's invariants; the last
 * undo entry it pushed starts from the lines before it. Null when the editor
 * did not take it.
 */
function gestureStep<TData extends FlatData | DeckData, TCardEntry>(
  ops: EditorModelOps<TData>,
  run: UndoRun<TData, TCardEntry>,
  gesture: LabelledGesture<TData, TCardEntry>,
): UndoRun<TData, TCardEntry> | null {
  const tx = createEditTransaction(run.state, ops)
  if (!gesture.run(tx).took || tx.state === run.state) return null
  expectModelInvariants(tx.state, ops)
  const last = tx.state.log.undoStack.at(-1)
  if (last === undefined || last === run.state.log.undoStack.at(-1)) {
    return { ...run, state: tx.state }
  }
  const startedFrom = new Map(run.startedFrom)
  startedFrom.set(undoEntryKey(last), run.state.data)
  return { state: tx.state, startedFrom }
}

/**
 * Explore every run from this point, depth first, sharing prefixes: at most
 * `maxLength` gestures (`undo` and the universe's), with one save begun at
 * any point and landed or failed at any later point. A settled run is unwound
 * and counted. Returns the number of runs; failing runs are collected in
 * `walk.failures`.
 */
function exploreUndo<TData extends FlatData | DeckData, TCardEntry>(
  walk: UndoWalk<TData, TCardEntry>,
  run: UndoRun<TData, TCardEntry>,
  phase: SavePhase<TData>,
  steps: readonly string[],
  gestures: number,
): number {
  const { universe, failures } = walk
  const { ops } = universe
  let runs = 0
  const attempt = (
    label: string,
    isGesture: boolean,
    next: () => UndoStep<TData, TCardEntry> | null,
  ): void => {
    if (failures.length >= MAX_FAILURES) return
    const path = [...steps, label]
    let reached: UndoStep<TData, TCardEntry> | null
    try {
      reached = next()
    } catch (error) {
      failures.push({ steps: path, error })
      return
    }
    if (reached === null) return
    runs += exploreUndo(walk, reached.run, reached.phase, path, gestures + (isGesture ? 1 : 0))
  }
  if (phase.kind === 'landed' || phase.kind === 'failed') {
    try {
      // A failed save leaves the loaded list as the baseline: undoing
      // everything ends on it with nothing pending. A landed save that kept
      // its stack ends on the saved file with nothing pending; one that moved
      // an id cleared the stack, so undoing ends on the lines it settled on.
      if (phase.kind === 'failed') unwind(ops, run, universe.initial.data, true)
      else unwind(ops, run, phase.unwindsTo, phase.keptStack)
      runs++
    } catch (error) {
      failures.push({ steps: [...steps, 'unwind'], error })
    }
  } else if (phase.kind === 'before') {
    attempt('save:begin', false, () => {
      const begun = beginSave(run.state, ops)
      if (begun.outcome.kind !== 'ready') return null
      return {
        run: { ...run, state: begun.state },
        phase: { kind: 'out', ticket: begun.outcome.ticket, baseline: run.state.baseline },
      }
    })
  } else {
    attempt('save:land', false, () => landSave(walk, run, phase.ticket, phase.baseline))
    attempt('save:fail', false, () => failSave(walk, run, phase.ticket))
  }
  if (gestures === walk.maxLength) return runs
  attempt('undo', true, () => {
    const next = undoChecked(ops, run)
    return next === null ? null : { run: next, phase }
  })
  for (const gesture of gesturesOf(universe, run.state)) {
    attempt(gesture.label, true, () => {
      const next = gestureStep(ops, run, gesture)
      return next === null ? null : { run: next, phase }
    })
  }
  return runs
}

/**
 * Every sequence of at most `maxLength` gestures (`undo` and the universe's
 * own) with one save, begun at any point and landed or failed at any later
 * point, against the save route's own steps ({@link landOnServer}).
 *
 * Checked after every step: the model's invariants, and that undoing a
 * gesture's last entry returns the lines it started from. A failed save
 * leaves the lines and the stack as they were, and undoing everything ends on
 * the loaded list with nothing pending. A landed save refuses nothing the
 * begin did not, and {@link landSave} says what it leaves. One the editor could
 * follow keeps exactly the entries pushed since it began, and undoing everything
 * ends on the saved file with nothing pending. Any other leaves an empty stack:
 * what was pending when it landed stays pending, and only what is undone after it
 * is checked, against the lines it settled on.
 *
 * The universes stage no custom art, so every art restore an entry carries
 * here is a no-op (the one each add of a new line files) and "kept equals
 * pushed when no id moved" is the whole check. A landing that clears the
 * stack because an entry carries a restore that changes something is pinned
 * by the unit cases in `editor-save.test.ts`.
 *
 * Fails with the shortest failing run; returns the counts.
 */
export function expectUndoAcrossSaves<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number,
): UndoWalkCounts {
  const counts: UndoWalkCounts = {
    runs: 0,
    keptEntries: 0,
    movedIds: 0,
    combined: 0,
    assigned: 0,
    failed: 0,
  }
  const walk: UndoWalk<TData, TCardEntry> = {
    universe,
    maxLength,
    failures: [],
    counts,
  }
  const start: UndoRun<TData, TCardEntry> = { state: universe.initial, startedFrom: new Map() }
  counts.runs = exploreUndo(walk, start, { kind: 'before' }, [], 0)
  throwShortest(walk.failures, 'runs')
  return counts
}

// ---------------------------------------------------------------------------
// A remembered session resumed over a list that changed

/** The card names the card events of `changes` carry. */
function namedCards(changes: readonly ChangeEvent[]): ReadonlySet<string> {
  return new Set(changes.flatMap((change) => ('cardName' in change ? [change.cardName] : [])))
}

/** What a resume walk counted. */
type ResumeWalkCounts = { resumes: number; verbatim: number; reAimed: number }

/** Every `&N` that more than one line of `data` carries. */
function duplicatedIds(data: FlatData | DeckData): number[] {
  const ids = lineIdsIn(data)
  return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))]
}

/**
 * The model's invariants after a resume over a list that may hold a number
 * twice: in full when it holds none; otherwise the data is the replay, staged
 * art follows its line, and no number is held twice that the list did not.
 */
function expectResumedInvariants<TData extends FlatData | DeckData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
  allowed: readonly number[],
): void {
  if (allowed.length === 0) {
    expectModelInvariants(state, ops)
    return
  }
  expectDataIsReplay(state, ops)
  expectArtFollowsLines(state, ops)
  const extra = duplicatedIds(state.data).filter((id) => !allowed.includes(id))
  if (extra.length > 0) expect(extra).toEqual([])
}

/**
 * For every state the line-targeting walk reaches in `maxLength` gestures,
 * its pending list remembered with the loaded list as its baseline, and
 * resumed:
 *
 * - over the loaded list, and over the same lines in another order: verbatim,
 *   showing the lines the state showed;
 * - over the loaded list with no baseline remembered: re-aimed, showing the
 *   same lines when no event lands a line;
 * - over each changed list (the same lines under another default label
 *   among them): re-aimed; the lines of every card the session never names
 *   are exactly the list's (counted, so a line gained fails as a line lost
 *   does), and every pending card event finds its own card's lines. A list
 *   holding a number twice is also resumed with itself as the remembered
 *   baseline: re-aimed all the same.
 *
 * It does not check that a named card's other lines are untouched: a re-aim
 * sends an edit whose number no longer names its card to the first line of
 * that name, a known limit of the import it shares. Fails with the shortest
 * failing sequence; returns the counts.
 */
export function expectResumeSafe<TData extends FlatData | DeckData, TCardEntry>(
  universe: Universe<TData, TCardEntry>,
  maxLength: number,
): ResumeWalkCounts {
  const { ops, resume } = universe
  if (resume === undefined) throw new Error(`${universe.name} has no lists to resume over`)
  const loaded = universe.initial.baseline
  const counts: ResumeWalkCounts = { resumes: 0, verbatim: 0, reAimed: 0 }
  const resumed = (
    fresh: EditorState<TData, TCardEntry>,
    remembered: RememberedSession<TData>,
    how: string,
  ) => {
    const step = resumeSession(fresh, ops, remembered)
    counts.resumes++
    if (step.outcome.kind !== 'resumed' || step.outcome.how !== how) {
      expect(step.outcome).toMatchObject({ kind: 'resumed', how })
    }
    if (how === 'verbatim') counts.verbatim++
    else counts.reAimed++
    return step.state
  }
  const visit = (node: Node<TData, TCardEntry>): void => {
    const remembered: RememberedSession<TData> = {
      changes: node.state.log.changes,
      baseline: loaded,
      listLabels: universe.initial.listLabels,
    }
    for (const data of [loaded, resume.reordered]) {
      const state = resumed(universe.load(data), remembered, 'verbatim')
      expectModelInvariants(state, ops)
      expectSameLines(ops, state.data, node.state.data, 'resumed over the same lines')
    }
    const blind = resumed(universe.load(loaded), { ...remembered, baseline: null }, 're-aimed')
    expectModelInvariants(blind, ops)
    if (!remembered.changes.some(landsALine)) {
      expectSameLines(ops, blind.data, node.state.data, 'resumed without a baseline')
    }
    const named = namedCards(remembered.changes)
    const bystanders = (data: TData) =>
      lineCounts(
        universe.lines(data).filter((form) => !named.has(String(form.line.name))),
        true,
      )
    for (const list of resume.changed) {
      try {
        const fresh = universe.load(list.data, list.labels)
        const state = resumed(fresh, remembered, 're-aimed')
        const duplicated = duplicatedIds(list.data)
        expectResumedInvariants(state, ops, duplicated)
        expectSameCounts(bystanders(state.data), bystanders(list.data), 'bystander lines')
        expectEventsOnTheirCard(state, ops)
        if (duplicated.length > 0) {
          // A number held twice re-aims even over the list it was recorded against.
          const over = { ...remembered, baseline: list.data, listLabels: fresh.listLabels }
          expectResumedInvariants(resumed(fresh, over, 're-aimed'), ops, duplicated)
        }
      } catch (error) {
        throw new Error(`resumed over “${list.name}”: ${String(error)}`, { cause: error })
      }
    }
  }
  const { failures } = walk(universe, maxLength, visit)
  throwShortest(failures, 'sequences')
  return counts
}
