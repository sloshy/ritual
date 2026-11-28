/**
 * Builders for the editor model's unit tests: the list-type ops a host would
 * hand the model, synthetic loads, and readers that make assertions about a
 * state short. Synthetic entries only.
 */

import { expect } from 'bun:test'
import { cardNamesById, deckCardNamesById, type NamedEntryWithCardId } from '../../src/card/card-id'
import type { Finish } from '../../src/card/finish-condition'
import { createEditTransaction, type EditTransaction } from '../../src/editor/edit-transaction'
import { beginSave, type SaveResult, type SaveTicket } from '../../src/editor/editor-save'
import type { Card } from '../../src/card/card'
import { applyChangesCollectingMisses, type MissReason } from '../../src/changes/apply-batch'
import type {
  ChangeEvent,
  ChangeInput,
  ConsolidateResult,
  ListRef,
  PrintingTuple,
} from '../../src/changes/change-event'
import type { SaveEffect } from '../../src/changes/save-effects'
import type { CardArtRef } from '../../src/list/card-art'
import {
  applyCategoryChangesToRecord,
  pruneCardCategories,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../../src/list/card-categories-record'
import { foldCategoryCardName } from '../../src/card/card-categories'
import {
  applyChangeToCollection,
  toCollectionCardEntries,
} from '../../src/changes/collection-changes'
import type { CollectionEntrySource } from '../../src/changes/collection-changes'
import { applyChangeToDeck } from '../../src/changes/deck-changes'
import { findEntryByIdOrName } from '../../src/changes/entry-targeting'
import { deckMergeLine } from '../../src/changes/replay-ids'
import {
  deckCountsBySection,
  findDeckCard,
  findDeckCardId,
  findDeckCardLabels,
  findDeckCardLanguage,
  findDeckCardSection,
  findDeckFinish,
} from '../../src/editor/deck-config'
import {
  createEditorState,
  recordLatest,
  type AddCardOptions,
  type EditorModelOps,
  type EventOutcome,
  type LatestOutcome,
  type LatestWinsAction,
  type Step,
  type EditorState,
  type ListLoad,
} from '../../src/editor/editor-model'
import { countsBySection } from '../../src/editor/section-helpers'
import { sameDeckLines, sameFlatLines } from '../../src/editor/same-lines'
import type { DeckData } from '../../src/list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../../src/list/site-data'
import { applyChangeToWantedList } from '../../src/changes/wanted-changes'
import { toWantedCardEntries, type ParsedWantedEntry } from '../../src/list/wanted-entries'
import type { CardContextInfo } from '../../src/list-view/card-context'

export type FlatData = CollectionCardEntry[]

/** The printing fields of a line, as a set-printing compares them. */
function printingOf(line: PrintingTuple | undefined): PrintingTuple | undefined {
  if (line === undefined) return undefined
  const { set, collectorNumber, finish, condition, language } = line
  return { set, collectorNumber, finish, condition, language }
}

/** The context-menu target the hosts' section lookups take, for one line. */
function lineTarget(cardName: string, cardId: number | undefined): CardContextInfo {
  return { cardName, card: null, cardIds: cardId === undefined ? [] : [cardId], quantity: 1 }
}

/**
 * `lines` with the last one carrying `from` and naming `cardName` carrying
 * `to`; `lines` itself when none does.
 */
function renumberLast<L extends NamedEntryWithCardId>(
  lines: L[],
  from: number,
  to: number,
  cardName: string,
): L[] {
  const index = lines.findLastIndex((line) => line.cardId === from && line.name === cardName)
  const line = lines[index]
  return line === undefined ? lines : lines.with(index, { ...line, cardId: to })
}

/** The card name of every line of `lines` carrying `cardId`, in order. */
function namesOn(lines: readonly NamedEntryWithCardId[], cardId: number): string[] {
  return lines.filter((line) => line.cardId === cardId).map((line) => line.name)
}

/** A collection's ops, as the flat-list controller builds them (`per-entry`, never merges). */
export function flatOps(
  overrides: Partial<EditorModelOps<FlatData>> = {},
): EditorModelOps<FlatData> {
  return {
    listType: 'collection',
    copyModel: 'per-entry',
    applyChange: applyChangeToCollection,
    cardNamesById,
    cardNames: (entries) => entries.map((entry) => entry.name),
    namesWithId: namesOn,
    sameLines: sameFlatLines,
    findCardId: (entries, cardName) => entries.find((entry) => entry.name === cardName)?.cardId,
    findFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findLanguage: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.language,
    findPrinting: (entries, cardName, cardId) =>
      printingOf(findEntryByIdOrName(entries, cardName, cardId)),
    findSection: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.section,
    findLabels: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.labels,
    findTags: (entries, cardName, cardId) => findEntryByIdOrName(entries, cardName, cardId)?.tags,
    cardCountsBySection: countsBySection,
    renumberLine: renumberLast,
    ...overrides,
  }
}

/** A deck's ops, as the deck controller builds them (`quantity`, merges by the reducer's probe). */
export function deckOps(): EditorModelOps<DeckData> {
  return {
    listType: 'deck',
    copyModel: 'quantity',
    applyChange: (deck, change, options) =>
      applyChangeToDeck(deck, change, { ...options, listLabels: options?.listLabels }),
    cardNamesById: deckCardNamesById,
    cardNames: (deck) => deck.sections.flatMap((section) => section.cards.map((c) => c.name)),
    namesWithId: (deck, cardId) =>
      namesOn(
        deck.sections.flatMap((section) => section.cards),
        cardId,
      ),
    sameLines: sameDeckLines,
    mergeLine: deckMergeLine,
    findCardId: findDeckCardId,
    findFinish: findDeckFinish,
    findLanguage: findDeckCardLanguage,
    findPrinting: (deck, cardName, cardId) => printingOf(findDeckCard(deck, cardName, cardId)),
    findSection: (deck, cardName, cardId) =>
      findDeckCardSection(deck, lineTarget(cardName, cardId)),
    findLabels: findDeckCardLabels,
    findTags: (deck, cardName, cardId) => findDeckCard(deck, cardName, cardId)?.tags,
    sectionsOf: (deck) => deck.sections.map((section) => section.name),
    cardCountsBySection: deckCountsBySection,
    renumberLine: (deck, from, to, cardName) => {
      const sectionIndex = deck.sections.findLastIndex((section) =>
        section.cards.some((card) => card.cardId === from && card.name === cardName),
      )
      const section = deck.sections[sectionIndex]
      if (section === undefined) return deck
      return {
        ...deck,
        sections: deck.sections.with(sectionIndex, {
          ...section,
          cards: renumberLast(section.cards, from, to, cardName),
        }),
      }
    },
  }
}

/** Collection entries in file order, through the mapping the save route uses. */
export function flatEntries(...sources: CollectionEntrySource[]): FlatData {
  return toCollectionCardEntries(sources)
}

/** A deck with one section per key, in key order. */
export function deckOf(sections: Record<string, Card[]>): DeckData {
  return {
    name: 'Test Deck',
    sections: Object.entries(sections).map(([name, cards]) => ({ name, cards })),
  }
}

/**
 * `value` frozen all the way down (Maps and Sets included, as objects): a model
 * operation that writes into anything it was given throws.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      deepFreeze(key)
      deepFreeze(entry)
    }
  } else if (value instanceof Set) {
    for (const entry of value) deepFreeze(entry)
  } else {
    for (const entry of Object.values(value)) deepFreeze(entry)
  }
  return value
}

/** The rest of a load beside its data. */
type LoadExtra<TData> = Partial<Omit<ListLoad<TData>, 'data'>>

function loadOf<TData>(
  data: TData,
  sectionOrder: readonly string[],
  extra: LoadExtra<TData>,
): ListLoad<TData> {
  return deepFreeze({
    slug: 'test-list',
    data,
    contentHash: 'hash-0',
    sectionOrder,
    categories: null,
    categoryWarnings: [],
    labels: undefined,
    customArt: undefined,
    ...extra,
  })
}

/** A collection's load, frozen; its section order is its entries' sections in file order. */
export function flatLoad(entries: FlatData, extra: LoadExtra<FlatData> = {}): ListLoad<FlatData> {
  return loadOf(entries, [...new Set(entries.map((entry) => entry.section))], extra)
}

/** A deck's load, frozen: a deck derives its section order from its data. */
export function deckLoad(deck: DeckData, extra: LoadExtra<DeckData> = {}): ListLoad<DeckData> {
  return loadOf(deck, [], extra)
}

/** A fresh state for `load`, frozen all the way down. */
export function stateOf<TData, TCardEntry = unknown>(
  load: ListLoad<TData>,
  ops: EditorModelOps<TData>,
): EditorState<TData, TCardEntry> {
  return deepFreeze(createEditorState<TData, TCardEntry>(load, ops))
}

export const FLAT = flatOps()
export const DECK = deckOps()

export type WantedData = WantedListCardEntry[]

/** A wanted list's ops, as the flat-list controller builds them (`per-entry`, never merges). */
export function wantedOps(): EditorModelOps<WantedData> {
  return {
    listType: 'wanted',
    copyModel: 'per-entry',
    applyChange: applyChangeToWantedList,
    cardNamesById,
    cardNames: (entries) => entries.map((entry) => entry.name),
    namesWithId: namesOn,
    sameLines: sameFlatLines,
    findCardId: (entries, cardName) => entries.find((entry) => entry.name === cardName)?.cardId,
    findFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findLanguage: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.language,
    findPrinting: (entries, cardName, cardId) =>
      printingOf(findEntryByIdOrName(entries, cardName, cardId)),
    findSection: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.section,
    findLabels: () => undefined,
    findTags: (entries, cardName, cardId) => findEntryByIdOrName(entries, cardName, cardId)?.tags,
    cardCountsBySection: countsBySection,
    renumberLine: renumberLast,
  }
}

export const WANTED = wantedOps()

/** A wanted list's load, frozen, through the mapping the save route uses. */
export function wantedLoad(entries: ParsedWantedEntry[]): ListLoad<WantedData> {
  const data = toWantedCardEntries(entries)
  return loadOf(data, [...new Set(data.map((entry) => entry.section))], {})
}

export const RING: CardArtRef = { file: 'proxies/sol-ring.png' }
export const BOLT_ART: CardArtRef = { url: 'https://example.test/bolt.png' }

/** The printing the binder's Bolt line holds, as its removal or re-add records it. */
export const BOLT_PRINTING = {
  set: 'lea',
  collectorNumber: '161',
  finish: 'nonfoil',
  condition: 'NM',
} as const

/** Another list cards move to and from. */
export const BINDER: ListRef = { type: 'collection', name: 'Binder' }

/** An add of a card the binder does not hold, under `&3`. */
export const BRAINSTORM = {
  action: 'add',
  cardName: 'Brainstorm',
  set: 'ice',
  collectorNumber: '61',
  cardId: 3,
} as const satisfies ChangeInput

/** The printing the binder's Sol Ring line holds. */
export const SOL_PRINTING = { set: 'c21', collectorNumber: '263' } as const satisfies PrintingTuple

/** Add Brainstorm `&3` (ICE:61) through `tx`, with `extra` options. */
export function addBrainstorm<TCardEntry>(
  tx: EditTransaction<FlatData, TCardEntry>,
  extra: AddCardOptions = {},
): EventOutcome {
  return tx.addCard('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 3, ...extra })
}

/** Two id-less Lightning Bolt lines of one printing, the first `firstFinish`, the second nonfoil. */
function idlessBolts(firstFinish: Finish): FlatData {
  return flatEntries(
    { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', finish: firstFinish },
    { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' },
  )
}

/** Two id-less Lightning Bolt lines of one printing, foil and nonfoil: different lines. */
export function idlessFoilAndPlainBolts(): FlatData {
  return idlessBolts('foil')
}

/** Two identical id-less Lightning Bolt lines: interchangeable. */
export function idlessBoltTwins(): FlatData {
  return idlessBolts('nonfoil')
}

/** Lightning Bolt `&1` (pinned, with a note) and Sol Ring `&2`, in Main. */
export function binderEntries(): FlatData {
  return flatEntries(
    { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1, note: 'mint' },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
  )
}

/** A transaction over a fresh state of `entries`, with `categories` as the sidecar holds them. */
export function flatTx(
  entries: FlatData,
  categories: CardCategoriesJson | null = null,
): EditTransaction<FlatData, FlatData[number]> {
  return createEditTransaction(
    stateOf<FlatData, FlatData[number]>(flatLoad(entries, { categories }), FLAT),
    FLAT,
  )
}

/** The binder (Bolt `&1`, Sol Ring `&2`) with Sol Ring in Ramp and Burn, Lightning Bolt in Burn. */
export function categorizedBinderTx(): EditTransaction<FlatData, FlatData[number]> {
  return flatTx(binderEntries(), {
    order: ['Ramp', 'Burn'],
    cards: { 'Sol Ring': ['Ramp', 'Burn'], 'Lightning Bolt': ['Burn'] },
  })
}

/** Add `cardName` in `printing` under a fresh id, asserting it is recorded (no removal it cancels). */
export function addInAnotherPrinting<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  cardName: string,
  printing: AddCardOptions,
): void {
  expect(tx.addCard(cardName, { ...printing, cardId: tx.allocateId() }).kind).toBe('recorded')
}

/** A fresh state over {@link binderEntries}. */
export function binderState(
  ops: EditorModelOps<FlatData> = FLAT,
): EditorState<FlatData, FlatData[number]> {
  return stateOf(flatLoad(binderEntries()), ops)
}

/** A save effect; only the fields the model reads are meaningful. */
export function saveEffect(
  action: SaveEffect['action'],
  cardId: number,
  extra: Partial<SaveEffect> = {},
): SaveEffect {
  return { action, cardId, name: 'Card', quantity: 1, ...extra }
}

/** How many of an action a {@link refusingOps} reducer refuses. */
export type RefusingOptions = { times?: number }

/**
 * A collection's ops whose reducer refuses `action` with `reason` — the first
 * `times` times (every time by default) — and applies everything else. No
 * shipped reducer refuses an add or a later tag; this reaches the model's rules
 * for those.
 */
export function refusingOps(
  action: ChangeEvent['action'],
  reason: MissReason,
  options: RefusingOptions = {},
): EditorModelOps<FlatData> {
  let left = options.times ?? Number.POSITIVE_INFINITY
  return flatOps({
    applyChange: (entries, change, applyOptions) => {
      if (change.action === action && left > 0) {
        left--
        applyOptions?.onMiss?.(reason)
        return entries
      }
      return applyChangeToCollection(entries, change, applyOptions)
    },
  })
}

/** Events without their non-deterministic stamps, for `toEqual`. */
export function withoutStamps(changes: readonly ChangeEvent[]): Record<string, unknown>[] {
  return changes.map(({ id: _id, timestamp: _timestamp, ...rest }) => rest)
}

/** The ids the state's pool holds as used, ascending. */
export function poolIds(state: EditorState<unknown, unknown>): number[] {
  return [...state.pool.usedIds].sort((a, b) => a - b)
}

/** Every `&N` on a line of `data`, in file order, repeats included. */
export function lineIdsIn(data: FlatData | DeckData): number[] {
  const lines: { cardId?: number }[] = Array.isArray(data)
    ? data
    : data.sections.flatMap((section) => section.cards)
  return lines.flatMap((line) => (line.cardId === undefined ? [] : [line.cardId]))
}

/** The ids the pending `add`/`move-to` events carry. */
function pendingIdsIn(changes: readonly ChangeEvent[]): number[] {
  return changes.flatMap((change) =>
    (change.action === 'add' || change.action === 'move-to') && change.cardId !== undefined
      ? [change.cardId]
      : [],
  )
}

/**
 * The pool invariants. I1: no `&N` is on two lines, every line's id is used,
 * none is in the free list, and the next sequential id is above them all. I2:
 * every id a pending `add`/`move-to` carries or the save that is out sends is
 * used and not free.
 */
export function expectPoolCoversLines<TData extends FlatData | DeckData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  const live = lineIdsIn(state.data)
  expect(live.filter((id, index) => live.indexOf(id) !== index)).toEqual([])
  expect([...ops.cardNamesById(state.data).keys()].sort((a, b) => a - b)).toEqual(
    [...live].sort((a, b) => a - b),
  )
  const held = [...live, ...pendingIdsIn(state.log.changes), ...state.inFlightIds]
  expect(held.filter((id) => !state.pool.usedIds.has(id))).toEqual([])
  expect(held.filter((id) => state.pool.availablePool.includes(id))).toEqual([])
  expect(state.pool.nextSequential).toBeGreaterThan(Math.max(0, ...live))
}

/**
 * `recordLatest` for a test that holds only a consolidation: the edit's
 * action, card and id are read off the event the consolidation would add or
 * take out of the pending list.
 */
export function recordLatestEdit<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
  consolidate: (changes: readonly ChangeEvent[]) => ConsolidateResult,
): Step<TData, TCardEntry, LatestOutcome> {
  const probe = consolidate(state.log.changes)
  const event = probe.addedChange ?? probe.cancelledChange
  const action = event?.action
  const latest: LatestWinsAction =
    action === 'set-finish' ||
    action === 'set-language' ||
    action === 'set-printing' ||
    action === 'set-section' ||
    action === 'set-label' ||
    action === 'set-categories'
      ? action
      : 'set-finish'
  return recordLatest(state, ops, {
    action: latest,
    cardName: event !== null && 'cardName' in event ? event.cardName : '',
    cardId: event !== null && 'cardId' in event ? event.cardId : undefined,
    consolidate: (changes) => consolidate(changes),
  })
}

/** The data the state's pending list replays to over its baseline. */
export function replayOf<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): TData {
  return applyChangesCollectingMisses(state.baseline, state.log.changes, ops.applyChange, {
    listLabels: state.listLabels,
  }).data
}

/** The data is the replay of the pending list over the baseline. */
export function expectDataIsReplay<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  expect(state.data).toEqual(replayOf(state, ops))
}

/** I3: every staged-art id is on a live line. */
export function expectArtFollowsLines<TData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  const live = ops.cardNamesById(state.data)
  expect([...state.art.staged.keys()].filter((id) => !live.has(id))).toEqual([])
}

/** The card each event names (`null` for a section or category event, or no event), in order. */
export function changeCardNames(changes: readonly (ChangeEvent | null)[]): (string | null)[] {
  return changes.map((change) => (change !== null && 'cardName' in change ? change.cardName : null))
}

/** The model's invariants: the data is the replay of the log, the pool covers the lines (I1, I2), staged art follows its line (I3). */
export function expectModelInvariants<TData extends FlatData | DeckData>(
  state: EditorState<TData, unknown>,
  ops: EditorModelOps<TData>,
): void {
  expectDataIsReplay(state, ops)
  expectPoolCoversLines(state, ops)
  expectArtFollowsLines(state, ops)
}

/** A begun save: the state marked saving, and its ticket. */
export type Begun<TData, TCardEntry> = {
  state: EditorState<TData, TCardEntry>
  ticket: SaveTicket<TData>
}

/**
 * Begin, asserting there is something to post and that the state comes back
 * unchanged apart from `saving` (data, log, pool and art by identity).
 */
export function begin<TData, TCardEntry>(
  state: EditorState<TData, TCardEntry>,
  ops: EditorModelOps<TData>,
): Begun<TData, TCardEntry> {
  const begun = beginSave(state, ops)
  if (begun.outcome.kind !== 'ready') throw new Error('expected a save to post')
  expect(begun.state.saving).toBe(true)
  expect(begun.state.data).toBe(state.data)
  expect(begun.state.log).toBe(state.log)
  expect(begun.state.pool).toBe(state.pool)
  expect(begun.state.art).toBe(state.art)
  return { state: begun.state, ticket: begun.outcome.ticket }
}

/** A landed save's answer: hash `hash-1`, `effects`, nothing pruned unless `extra` says so. */
export function saved(effects: SaveEffect[] = [], extra: Partial<SaveResult> = {}): SaveResult {
  return { kind: 'saved', contentHash: 'hash-1', effects, prunedCategories: [], ...extra }
}

/** What the simulated server holds after a landed save, and the answer it gives. */
export type ServerLanding = { disk: CardCategoriesRecord; result: SaveResult }

/**
 * The categories half of the real save, simulated: the sent category events
 * applied to `disk`, then every name with no line in the saved file
 * (`ticket.replayed`) pruned, with the two functions the save route uses. The
 * answer reports what the prune dropped, then `otherListsPruned`: the names
 * the other lists a cross-list move rewrote pruned, which the real response
 * merges into the same field.
 */
export function serverLanding<TData>(
  disk: CardCategoriesRecord,
  ops: EditorModelOps<TData>,
  ticket: SaveTicket<TData>,
  effects: SaveEffect[] = [],
  otherListsPruned: readonly string[] = [],
): ServerLanding {
  const onLines = new Set(ops.cardNames(ticket.replayed).map(foldCategoryCardName))
  const pruned = pruneCardCategories(applyCategoryChangesToRecord(disk, ticket.sent), onLines)
  return {
    disk: pruned.categories,
    result: saved(effects, { prunedCategories: [...pruned.pruned, ...otherListsPruned] }),
  }
}
