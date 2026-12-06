import {
  listIdentityKey,
  entryListKey,
  type ListIdentityKey,
  type ListInfo,
  type ListEntryOrigin,
} from '../../list/list-identity'
import type { ListType } from '../../list/list-type'
import type { Finish, Condition } from '../../card/finish-condition'
import type { DeckData } from '../../list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import type { ChangeInput } from '../../changes/change-event'
import { isSamePrinting } from '../../changes/change-event'
import { applyChangeToDeck } from '../../changes/deck-changes'
import { applyChangeToCollection } from '../../changes/collection-changes'
import { applyChangeToWantedList } from '../../changes/wanted-changes'
import type { MovePhysicalCard } from '../../card/card-index-types'
import type { MoveCommitItem } from '../api/move'
import type { CardIndexResponse } from '../api/card-index'
import { printingOf } from '../../list-view/printing-of'

/** Identity of the card a pending move acts on (its printing at the source). */
export type MoveCard = {
  name: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  note?: string
  cardId?: number
}

/**
 * The printing a move sends: the copy's own line tokens unless one was resolved.
 * Picked from the commit item, so a destination field the route gains is
 * considered where the item is built.
 */
export type MoveDestPrinting = Pick<
  MoveCommitItem,
  'set' | 'collectorNumber' | 'finish' | 'condition'
>

/**
 * One queued move. `from` is always the card's on-disk list; `to` is its current
 * destination (updated in place when a card is re-moved, mirroring the CLI's
 * chained-move collapse). `cardKey` is the opaque physical key the server issued.
 */
export type PendingMove = {
  id: string
  cardKey: string
  from: ListInfo
  to: ListInfo
  source: MoveCard
  dest: MoveDestPrinting
  /** How many copies the copy's line held when the move was queued (a deck line's quantity; 1 for a flat entry). */
  lineCopies: number
}

/**
 * The line a physical copy belongs to: its list and its `&N`, or its name for
 * a line without one (so every id-less line of one name in a list is one line
 * here). The two forms never meet: the id form carries its `&`.
 */
export function moveLineKey(
  card: Pick<MovePhysicalCard, 'listType' | 'listSlug' | 'cardId' | 'name'>,
): string {
  const line = card.cardId === undefined ? card.name : `&${card.cardId}`
  return `${card.listType}:${card.listSlug}:${line}`
}

/**
 * The keys more than one copy carries: id-less lines of one name in one list,
 * which the server keys alike and so cannot tell apart.
 */
export function ambiguousKeys(cards: readonly MovePhysicalCard[]): ReadonlySet<string> {
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const card of cards) {
    if (seen.has(card.key)) shared.add(card.key)
    else seen.add(card.key)
  }
  return shared
}

/**
 * A card index as the queue and the tiles are checked against it. Built once
 * per index answer.
 */
export type IndexCopies = {
  /** Every copy the index holds, in its order. */
  readonly cards: readonly MovePhysicalCard[]
  readonly byKey: ReadonlyMap<string, MovePhysicalCard>
  /** Copies per {@link moveLineKey}. */
  readonly copiesPerLine: ReadonlyMap<string, number>
  /**
   * The lines ({@link moveLineKey}) holding a key another copy also carries.
   * None of their copies can be addressed, even one whose own key is carried
   * once: its position names a copy of a line the server cannot tell apart.
   */
  readonly ambiguousLines: ReadonlySet<string>
  readonly lists: ReadonlySet<ListIdentityKey>
}

export function indexCopies(index: Pick<CardIndexResponse, 'lists' | 'cards'>): IndexCopies {
  const byKey = new Map<string, MovePhysicalCard>()
  const copiesPerLine = new Map<string, number>()
  for (const card of index.cards) {
    byKey.set(card.key, card)
    const line = moveLineKey(card)
    copiesPerLine.set(line, (copiesPerLine.get(line) ?? 0) + 1)
  }
  const shared = ambiguousKeys(index.cards)
  const ambiguousLines = new Set(
    index.cards.filter((card) => shared.has(card.key)).map((card) => moveLineKey(card)),
  )
  return {
    cards: index.cards,
    byKey,
    copiesPerLine,
    ambiguousLines,
    lists: new Set(index.lists.map(listIdentityKey)),
  }
}

/** Whether `card`'s line holds a key the server cannot tell apart. */
function isAmbiguous(card: MovePhysicalCard, copies: IndexCopies): boolean {
  return copies.ambiguousLines.has(moveLineKey(card))
}

/**
 * Whether `move` still names the copy it was queued for: the index holds its
 * key, on a line with no shared key, under the same name and printing; the
 * copy's line holds at least as many copies as when the move was queued (a
 * line that lost copies may have had this one moved already, and its
 * positions name other copies); and the destination list still exists.
 */
export function isBacked(move: PendingMove, copies: IndexCopies): boolean {
  const card = copies.byKey.get(move.cardKey)
  if (card === undefined || isAmbiguous(card, copies)) return false
  if (card.name !== move.source.name) return false
  if (!isSamePrinting(printingOf(card), printingOf(move.source))) return false
  if ((copies.copiesPerLine.get(moveLineKey(card)) ?? 0) < move.lineCopies) return false
  return copies.lists.has(listIdentityKey(move.to))
}

/** The moves `copies` still backs, in order; `pending` itself when all are. */
export function backedMoves<T extends readonly PendingMove[]>(
  pending: T,
  copies: IndexCopies,
): T | PendingMove[] {
  const backed = pending.filter((move) => isBacked(move, copies))
  return backed.length === pending.length ? pending : backed
}

/** The remove change a pending move contributes to its source list's overlay. */
export function removeChangeFor(move: PendingMove): ChangeInput {
  return {
    action: 'remove',
    cardName: move.source.name,
    set: move.source.set,
    collectorNumber: move.source.collectorNumber,
    finish: move.source.finish,
    condition: move.source.condition,
    cardId: move.source.cardId,
  }
}

/**
 * The add change a pending move contributes to its destination list's overlay.
 * No `cardId` is carried: IDs are per-list, so reusing the source ID could collide
 * with a destination entry. The destination allocates its own ID on commit.
 */
export function addChangeFor(move: PendingMove): ChangeInput {
  return {
    action: 'add',
    cardName: move.source.name,
    set: move.dest.set,
    collectorNumber: move.dest.collectorNumber,
    finish: move.dest.finish,
    condition: move.dest.condition,
  }
}

/** Pending moves leaving a given list (its overlay removes them). */
export function movesFrom(pending: PendingMove[], id: ListIdentityKey): PendingMove[] {
  return pending.filter((m) => listIdentityKey(m.from) === id)
}

/** Pending moves arriving at a given list (its overlay adds them). */
export function movesTo(pending: PendingMove[], id: ListIdentityKey): PendingMove[] {
  return pending.filter((m) => listIdentityKey(m.to) === id)
}

/**
 * Apply a list's pending moves onto freshly-loaded data: first the removes for
 * cards leaving the list, then the adds for cards arriving. Generic over the list
 * shape and its `applyChange` function so deck/collection/wanted share one pass.
 */
function applyOverlay<T>(
  base: T,
  pending: PendingMove[],
  id: ListIdentityKey,
  applyChange: (data: T, change: ChangeInput) => T,
): T {
  let data = base
  for (const m of movesFrom(pending, id)) data = applyChange(data, removeChangeFor(m))
  for (const m of movesTo(pending, id)) data = applyChange(data, addChangeFor(m))
  return data
}

export function overlayDeck(base: DeckData, pending: PendingMove[], id: ListIdentityKey): DeckData {
  // A display-only preview of pending moves whose adds carry no labels; the
  // loaded deck's default is not kept here, so the preview merges as if the
  // deck had none. The real landing happens in the save, against the file.
  return applyOverlay(base, pending, id, (deck, change) =>
    applyChangeToDeck(deck, change, { listLabels: undefined }),
  )
}

export function overlayCollection(
  base: CollectionCardEntry[],
  pending: PendingMove[],
  id: ListIdentityKey,
): CollectionCardEntry[] {
  return applyOverlay(base, pending, id, applyChangeToCollection)
}

export function overlayWanted(
  base: WantedListCardEntry[],
  pending: PendingMove[],
  id: ListIdentityKey,
): WantedListCardEntry[] {
  return applyOverlay(base, pending, id, applyChangeToWantedList)
}

/** The fields used to identify the tile a context action was opened for. */
export type TileTarget = {
  cardName: string
  cardIds: number[]
  /** How many copies the tile shows. */
  quantity: number
  /** Drawn with the queue applied (a list view), or from the files alone (a search row). */
  queued: boolean
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
}

/** The copies a tile stands for, by where they are. */
export type TileCopies = {
  /** Copies on disk in the tile's list that one of its ids names, not queued. */
  readonly named: readonly MovePhysicalCard[]
  /** Queued moves landing in the tile's list that the tile shows. */
  readonly chain: readonly PendingMove[]
  /** Copies on disk in the tile's list with no id, of the tile's printing, not queued, on a line with no shared key. */
  readonly unnumbered: readonly MovePhysicalCard[]
  /** Id-less copies of the tile's printing left out because their line holds a shared key. */
  readonly ambiguous: number
}

export type TileCopiesParams = {
  readonly pending: readonly PendingMove[]
  /** The card index the tile is resolved against. */
  readonly copies: IndexCopies
  readonly sourceList: ListInfo
  readonly target: TileTarget
}

/**
 * The copies a tile stands for. Its ids name its own copies; the copies it
 * shows beyond those are queued moves landing in its list (when it was drawn
 * with the queue applied), then id-less copies of its printing. A numbered copy
 * is never taken for a tile that does not name it.
 */
export function tileCopies(params: TileCopiesParams): TileCopies {
  const { pending, copies, sourceList, target } = params
  const sourceId = listIdentityKey(sourceList)
  const queuedKeys = new Set(pending.map((m) => m.cardKey))
  const inList = copies.cards.filter(
    (c) => entryListKey(c) === sourceId && c.name === target.cardName && !queuedKeys.has(c.key),
  )
  const named = inList.filter((c) => c.cardId !== undefined && target.cardIds.includes(c.cardId))
  const surplus = Math.max(0, target.quantity - named.length)
  const chain = target.queued
    ? pending
        .filter((m) => listIdentityKey(m.to) === sourceId && pendingMatchesTile(m, target))
        .slice(0, surplus)
    : []
  const idless = inList.filter((c) => c.cardId === undefined && isSamePrinting(c, target))
  const unnumbered = idless
    .filter((c) => !isAmbiguous(c, copies))
    .slice(0, Math.max(0, surplus - chain.length))
  const ambiguous = idless.filter((c) => isAmbiguous(c, copies)).length
  return { named, chain, unnumbered, ambiguous }
}

/** What a tile offers to move, and why it may offer nothing. */
export type TileAvailability = { readonly available: number; readonly ambiguous: number }

/**
 * Whether a pending move's currently-landed card matches the tile the user acted
 * on. Moved-in cards render with the move's destination printing and carry no
 * stable id, so they are matched by name + destination printing.
 */
export function pendingMatchesTile(move: PendingMove, tile: TileTarget): boolean {
  return move.source.name === tile.cardName && isSamePrinting(move.dest, tile)
}

/** Inputs to {@link reconcilePendingMoves}. */
export type ReconcileMoveParams = {
  pending: PendingMove[]
  /** The card index (it resolves a tile to its source copies, and counts their lines). */
  copies: IndexCopies
  /** The list the moved tile currently lives in (the viewed list, or a search row's list). */
  sourceList: ListInfo
  target: TileTarget
  /** How many copies to move (1..available). */
  count: number
  dest: ListInfo
  /**
   * A resolved destination printing (e.g. one chosen for a collection). It
   * replaces what every affected move sends; without it a fresh move sends its
   * copy's own printing and a retargeted move keeps the one it was queued with.
   */
  override?: MoveDestPrinting
  /** Generates a unique id for a newly-queued move. */
  newId: () => string
}

/**
 * Produce the next pending-move list for a requested move. Pure so the queue/
 * retarget/cancel logic can be unit-tested without the reactive hook.
 *
 * Already-queued copies that currently land in `sourceList` are reconciled first:
 * - moving one back to its original list **cancels** the queued move (net no-op), and
 * - moving one onward **retargets** it, collapsing a chain `A → B → C` into `A → C`.
 *
 * Remaining count is then satisfied by queueing fresh moves for not-yet-touched
 * physical copies. A move to the card's own list, or for a tile that stands for
 * no movable copy, is a no-op (returns `pending`).
 *
 * The tile only finds the copies ({@link tileCopies}); it is
 * never what a move sends. Without an `override`, a fresh move's `dest` is the
 * copy's own printing from the card index (its line's tokens, absent ones
 * absent), and a retargeted move keeps its `dest`, so a preview's resolved
 * defaults never reach the server. With an `override`, both take it.
 */
export function reconcilePendingMoves(params: ReconcileMoveParams): PendingMove[] {
  const { pending, copies, sourceList, target, count, dest, override, newId } = params
  const sourceId = listIdentityKey(sourceList)
  const destId = listIdentityKey(dest)
  if (destId === sourceId) return pending

  const { named, chain, unnumbered } = tileCopies({ pending, copies, sourceList, target })
  if (chain.length === 0 && named.length === 0 && unnumbered.length === 0) return pending

  let remaining = Math.max(1, count)
  const next = [...pending]

  // Reconcile already-queued copies first (cancel when returning to origin, else retarget).
  for (const m of chain) {
    if (remaining <= 0) break
    const idx = next.findIndex((p) => p.id === m.id)
    if (idx === -1) continue
    if (destId === listIdentityKey(m.from)) {
      next.splice(idx, 1)
    } else {
      next[idx] = { ...m, to: dest, dest: override ?? m.dest }
    }
    remaining--
  }

  // Then queue fresh moves for not-yet-touched physical copies.
  for (const card of [...named, ...unnumbered]) {
    if (remaining <= 0) break
    next.push({
      id: newId(),
      cardKey: card.key,
      from: sourceList,
      to: dest,
      source: {
        name: card.name,
        set: card.set,
        collectorNumber: card.collectorNumber,
        finish: card.finish,
        condition: card.condition,
        note: card.note,
        cardId: card.cardId,
      },
      dest: override ?? {
        set: card.set,
        collectorNumber: card.collectorNumber,
        finish: card.finish,
        condition: card.condition,
      },
      lineCopies: copies.copiesPerLine.get(moveLineKey(card)) ?? 1,
    })
    remaining--
  }

  return next
}

/** A group of identical physical cards within one list — one row/tile in the search view. */
export type CardGroup = ListEntryOrigin & {
  name: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  note?: string
  /** Physical keys of every copy in this group, in load order. */
  keys: string[]
  /** Distinct card IDs the group represents (used to target the exact copies on move). */
  cardIds: number[]
}

function groupKey(card: MovePhysicalCard): string {
  return [
    card.listType,
    card.listSlug,
    card.name,
    card.set ?? '',
    card.collectorNumber ?? '',
    card.finish ?? 'nonfoil',
    card.condition ?? '',
    card.note ?? '',
  ].join('|')
}

/**
 * Collapse identical physical cards (same list, name, printing, finish, condition,
 * note) into groups so a 3-of renders as one row of quantity 3 rather than three rows.
 */
export function groupCards(cards: MovePhysicalCard[]): CardGroup[] {
  const groups = new Map<string, CardGroup>()
  for (const card of cards) {
    const key = groupKey(card)
    const existing = groups.get(key)
    if (existing) {
      existing.keys.push(card.key)
      if (card.cardId !== undefined && !existing.cardIds.includes(card.cardId)) {
        existing.cardIds.push(card.cardId)
      }
    } else {
      groups.set(key, {
        listType: card.listType,
        listSlug: card.listSlug,
        name: card.name,
        set: card.set,
        collectorNumber: card.collectorNumber,
        finish: card.finish,
        condition: card.condition,
        note: card.note,
        keys: [card.key],
        cardIds: card.cardId !== undefined ? [card.cardId] : [],
      })
    }
  }
  return Array.from(groups.values())
}

/** Whether a card requires a specific printing to live in the given destination type. */
export function needsPrintingFor(destType: ListType, dest: MoveDestPrinting): boolean {
  return destType === 'collection' && (!dest.set || !dest.collectorNumber)
}
