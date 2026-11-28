/**
 * Builders for the editor model's unit tests: the list-type ops a host would
 * hand the model, synthetic loads, and readers that make assertions about a
 * state short. Synthetic entries only.
 */

import { expect } from 'bun:test'
import { cardNamesById, deckCardNamesById } from '../../src/card/card-id'
import type { Card } from '../../src/card/card'
import type { MissReason } from '../../src/changes/apply-batch'
import type { ChangeEvent, ChangeInput, ListRef } from '../../src/changes/change-event'
import type { SaveEffect } from '../../src/changes/save-effects'
import type { CardArtRef } from '../../src/list/card-art'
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
  findDeckCardLanguage,
  findDeckCardSection,
  findDeckFinish,
} from '../../src/editor/deck-config'
import {
  createEditorState,
  type EditorModelOps,
  type EditorState,
  type ListLoad,
} from '../../src/editor/editor-model'
import { countsBySection, sectionOfTarget } from '../../src/editor/section-helpers'
import type { DeckData } from '../../src/list/deck'
import type { CollectionCardEntry } from '../../src/list/site-data'

export type FlatData = CollectionCardEntry[]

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
    hasData: (entries) => entries.length > 0,
    findCardId: (entries, cardName) => entries.find((entry) => entry.name === cardName)?.cardId,
    findFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findLanguage: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.language,
    findTags: (entries, cardName, cardId) => findEntryByIdOrName(entries, cardName, cardId)?.tags,
    cardCountsBySection: countsBySection,
    cardSectionOf: sectionOfTarget,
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
    mergeLine: deckMergeLine,
    hasData: () => true,
    findCardId: findDeckCardId,
    findFinish: findDeckFinish,
    findLanguage: findDeckCardLanguage,
    findTags: (deck, cardName, cardId) => findDeckCard(deck, cardName, cardId)?.tags,
    sectionsOf: (deck) => deck.sections.map((section) => section.name),
    cardCountsBySection: deckCountsBySection,
    cardSectionOf: findDeckCardSection,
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

/** Lightning Bolt `&1` (pinned, with a note) and Sol Ring `&2`, in Main. */
export function binderEntries(): FlatData {
  return flatEntries(
    { name: 'Lightning Bolt', ...BOLT_PRINTING, cardId: 1, note: 'mint' },
    { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
  )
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
 * every id a pending `add`/`move-to` carries is used and not free.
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
  const held = [...live, ...pendingIdsIn(state.log.changes)]
  expect(held.filter((id) => !state.pool.usedIds.has(id))).toEqual([])
  expect(held.filter((id) => state.pool.availablePool.includes(id))).toEqual([])
  expect(state.pool.nextSequential).toBeGreaterThan(Math.max(0, ...live))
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
