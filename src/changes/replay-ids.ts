import type { ChangeEvent, ChangeInput } from './change-event'
import { isPlaceholderId } from './change-event-decode'
import type { ListType } from '../list/list-type'
import {
  allocateId,
  collectDeckCardIds,
  collectExistingIds,
  createIdPool,
  type CardIdPool,
  type EntryWithCardId,
} from '../card/card-id'
import type { ApplyBatchResult, ApplyChange, BatchApplyOptions } from './apply-batch'
import {
  applyChangeToDeck,
  arrivesOnOwnCard,
  findDeckAddMergeLine,
  NO_LANDING_ART,
  type DeckLandingOptions,
  type LandingArt,
  type MoveToInput,
  type WornArt,
} from './deck-changes'
import { applyChangeToCollection } from './collection-changes'
import { applyChangeToWantedList } from './wanted-changes'
import type { DeckData } from '../list/deck'
import type { CollectionCardEntry, WantedListCardEntry } from '../list/site-data'

/** The two actions that can start a line: an `add`, and a copy arriving by `move-to`. */
export type LineCreatingChange = Extract<ChangeInput, { action: 'add' | 'move-to' }>

/**
 * How a list type's reducer lands a pinning `move-to` (`replacesCardId`):
 * - `split` (decks): in place when `cardId === replacesCardId` (the line keeps
 *   its `&N`); otherwise one copy comes off the pinned line and lands as an
 *   arrival — on the line `cardId` names, or with no id on the line the merge
 *   rule folds it onto. A split that would start a line must carry the id for it: the
 *   deck reducer refuses an id-less one.
 * - `in-place` (collections): the pinned entry takes the printing and keeps
 *   its `&N`, whatever `cardId` the event carries.
 * - `append` (wanted lists): the pin is not read; the copy lands like any
 *   arrival.
 */
export type PinLanding = 'split' | 'in-place' | 'append'

/** What {@link replayAssigningIds} needs to know about one list type. */
export type IdReplayOps<TData> = {
  apply: ApplyChange<TData, ChangeEvent>
  /** Every `&N` the list carries as it stands. */
  cardIds: (data: TData) => number[]
  /**
   * The line an `add` / `move-to` folds onto under the reducer's own merge rule,
   * or `null` when it starts a line of its own. Omitted for a list that never
   * merges (a flat list holds one entry per copy).
   */
  mergeLine?: (
    data: TData,
    change: LineCreatingChange,
    options: DeckLandingOptions,
  ) => EntryWithCardId | null
  /**
   * Whether an arriving copy may land on the live line its `cardId` names: a
   * deck refuses one whose line holds a different card (another note, label or
   * printing), and the replay gives that copy a line of its own. Omitted where
   * no copy lands on a live line.
   */
  arrivesOnOwnCard?: (data: TData, change: MoveToInput, options: DeckLandingOptions) => boolean
  /** Whether the line `cardId` names is of the card `cardName`. Omitted with {@link arrivesOnOwnCard}. */
  holdsCard?: (data: TData, cardId: number, cardName: string) => boolean
  /**
   * Whether an `add` / `move-to` whose `cardId` names a line the list holds
   * lands on that line (a deck: the copy joins it). A flat list holds an entry
   * per copy, so there no arrival may name a line.
   */
  targetsLiveLine: boolean
  pins: PinLanding
}

/** The part of {@link IdReplayOps} that follows from the list type alone. */
export type IdLanding = Pick<IdReplayOps<unknown>, 'targetsLiveLine' | 'pins'>

/** How each list type's reducer lands a copy — one table, so no caller restates it. */
export const ID_LANDING: Readonly<Record<ListType, IdLanding>> = {
  deck: { targetsLiveLine: true, pins: 'split' },
  collection: { targetsLiveLine: false, pins: 'in-place' },
  wanted: { targetsLiveLine: false, pins: 'append' },
}

/** A deck's {@link IdReplayOps.mergeLine}: the reducer's own merge probe. */
export const deckMergeLine: NonNullable<IdReplayOps<DeckData>['mergeLine']> = (
  deck,
  change,
  options,
) => findDeckAddMergeLine(deck, change, options)?.card ?? null

/** The id rules of a deck: copies fold onto lines, and a pin may split one. */
export const DECK_ID_OPS: IdReplayOps<DeckData> = {
  // The deck reducer requires the `listLabels` key (present, possibly undefined)
  // so no caller can forget the default; the batch hands it over.
  apply: (deck, change, options) =>
    applyChangeToDeck(deck, change, {
      ...options,
      listLabels: options?.listLabels,
    }),
  cardIds: collectDeckCardIds,
  mergeLine: deckMergeLine,
  arrivesOnOwnCard,
  holdsCard: (deck, cardId, cardName) =>
    deck.sections.some((section) =>
      section.cards.some((card) => card.cardId === cardId && card.name === cardName),
    ),
  ...ID_LANDING.deck,
}

/** The id rules of a flat list: one entry per copy, every arrival its own line. */
export function flatIdOps<TEntry extends EntryWithCardId>(
  type: Exclude<ListType, 'deck'>,
  apply: ApplyChange<TEntry[], ChangeEvent>,
): IdReplayOps<TEntry[]> {
  return { apply, cardIds: collectExistingIds, ...ID_LANDING[type] }
}

export const COLLECTION_ID_OPS: IdReplayOps<CollectionCardEntry[]> = flatIdOps(
  'collection',
  applyChangeToCollection,
)

export const WANTED_ID_OPS: IdReplayOps<WantedListCardEntry[]> = flatIdOps(
  'wanted',
  applyChangeToWantedList,
)

/** What {@link replayAssigningIds} takes beyond the batch. */
export type IdReplayOptions<TData> = BatchApplyOptions<TData, ChangeEvent> & {
  /**
   * Whether the first copy under a placeholder starts a line even beside an
   * identical one. Every placeholder does under {@link strictIds}; without this,
   * none does.
   */
  startsLine?: (placeholder: number) => boolean
  /**
   * Hold every change to the ids a client may use, as the save route does: a
   * placeholder used before its line is made is a miss, and so is an arrival
   * naming an `&N` it may not (`not-its-line`), where an import
   * starts a line for it.
   *
   * A copy arriving under a fresh placeholder starts a line even beside an
   * identical one (a deck save combines the two at the end), so what the batch goes
   * on to change is that copy alone. A second one on a flat list, whose copies never
   * share a line, is a miss.
   */
  strictIds?: boolean
  /**
   * Leave a line this batch starts under its placeholder instead of drawing an id
   * for it. A copy that merges onto a line still takes that line's id.
   */
  keepPlaceholders?: boolean
  /**
   * Under {@link keepPlaceholders}: where the placeholders the replay draws itself
   * count down from, so none is one the caller has used before.
   */
  firstPlaceholder?: number
  /**
   * The lines (by `&N`) and arriving copies (by placeholder) whose custom art is
   * still to be written, so unknown here: nothing merges onto or out of them by
   * rule. A copy that names such a line joins it unless the two wear different
   * art already.
   */
  pendingArt?: readonly number[]
  /** Which lines and arriving copies wear custom art (a deck's merge rule); none when omitted. */
  art?: LandingArt
}

/** The replay's result: the list, the misses, and the batch as it was applied (ids stamped). */
export type IdReplayResult<TData> = ApplyBatchResult<TData, ChangeEvent> & {
  changes: ChangeEvent[]
  /** Each placeholder → the id its line got. */
  resolved: ReadonlyMap<number, number | undefined>
  /** {@link resolved} for the lines the replayed list still holds: what a client re-aims by. */
  assigned: ReadonlyMap<number, number>
  /** The copies given a line of their own, not being the card the line they named holds. */
  apart: readonly CopyApart[]
}

/** A moved copy a save put on a line of its own (`cardId`) in place of the one it named. */
export type CopyApart = { readonly named: number; readonly cardId: number }

/** A line a copy got of its own: its id, and which of the lines that had that id it is. */
type PartedLine = { id: number; start: number }

/** The ids live on the list right now, and the pool the next new line draws from. */
type IdState = { live: Set<number>; pool: CardIdPool }

/**
 * Whether `change` lands a copy as a line of its own or onto one by the merge
 * rule, under the list's {@link PinLanding}. A pin that converts its line in
 * place lands on a line the list already has, so it is given no id.
 */
export function createsLine(change: ChangeEvent, pins: PinLanding): boolean {
  if (change.action === 'add') return true
  if (change.action !== 'move-to') return false
  if (change.replacesCardId === undefined || pins === 'append') return true
  if (pins === 'in-place') return false
  return change.cardId !== change.replacesCardId
}

/** Whether `change` is a deck pin splitting a copy off its line (see {@link PinLanding}). */
const isSplitPin = (change: ChangeEvent): boolean =>
  change.action === 'move-to' &&
  change.replacesCardId !== undefined &&
  change.cardId !== change.replacesCardId

/** The line of another list a moved copy left, as a key, when the change names it. */
function sourceLineOf({ from, sourceCardId }: MoveToInput): string | undefined {
  return sourceCardId === undefined
    ? undefined
    : JSON.stringify([from.type, from.name, sourceCardId])
}

/** Whether `change` may take a line off the list: every other change but an arrival leaves the ids alone. */
const takesACopy = (change: ChangeEvent): boolean =>
  change.action === 'remove' || change.action === 'move-from' || change.action === 'move-to'

/** `change` with `cardId` set to `cardId`, or without one when it is `undefined`. */
function stampCardId<T extends ChangeEvent>(change: T, cardId: number | undefined): T {
  if (cardId !== undefined) return { ...change, cardId }
  if (!('cardId' in change)) return change
  const { cardId: _dropped, ...rest } = change
  return rest as T
}

/**
 * Replay `changes` over `data` in order, giving every line a change creates the
 * `&N` the list's id rule says it gets **at that point in the batch** — and
 * writing it onto the event, so the changelog records exactly what the reducer
 * applied.
 *
 * The rule (AGENTS.md "Card IDs"): a line that leaves the list releases its id,
 * and a new line takes the smallest free one. The pool is the list's own ids as
 * they stand just before each change, so a removal earlier in the batch — a
 * `remove`, a `move-from`, the last copy of a deck line, a split pin that took
 * a line's last copy — has already released its id when a later `add` asks.
 *
 * A placeholder stands for "the line this batch creates": the first change
 * creating a line under one is given a real id (or keeps it, under
 * {@link IdReplayOptions.keepPlaceholders}), and every later change naming the
 * placeholder is re-aimed at that line. An edit or a removal naming an id no line
 * carries is a miss, where the reducers would take the first line of the card's
 * name, another copy of it.
 *
 * For each `add` / `move-to` that starts or joins a line ({@link createsLine}):
 * - an id naming a line the list holds is kept where the reducer lands the copy
 *   on that line ({@link IdReplayOps.targetsLiveLine});
 * - any other `&N` is a miss under {@link IdReplayOptions.strictIds}: only the
 *   replay gives a line its number. The exception is a deck's moved copy that
 *   differs from the line of its card it names ({@link IdReplayOps.arrivesOnOwnCard});
 *   it is placed like an id-less one;
 * - otherwise (no id, or a placeholder, which under
 *   {@link IdReplayOptions.strictIds}, or when {@link IdReplayOptions.startsLine}
 *   says so, always starts a line) a copy the merge rule folds onto an existing
 *   line takes that line's id and draws nothing, and any other draws the
 *   smallest free id.
 *
 * A collection pin converts its entry in place, so its event is given the
 * pinned entry's id. Misses are collected exactly as
 * `applyChangesCollectingMisses` does.
 */
export function replayAssigningIds<TData>(
  data: TData,
  changes: readonly ChangeEvent[],
  ops: IdReplayOps<TData>,
  options: IdReplayOptions<TData> = {},
): IdReplayResult<TData> {
  const strict = options.strictIds === true
  const keeps = options.keepPlaceholders === true
  // A line this batch started wears what its copy brought, not what the sidecar
  // still files under a number an earlier line gave up.
  const worn = new Map<number, WornArt>()
  const art = options.art ?? NO_LANDING_ART
  const pendingArt = new Set(options.pendingArt)
  // Whether a line this batch started is one of {@link IdReplayOptions.pendingArt}.
  const awaitsArt = new Map<number, boolean>()
  /** What a line wears until pending art is written. */
  const wornNow = (id: number): WornArt => (worn.has(id) ? worn.get(id) : art.onLine(id))
  /**
   * What an arriving copy naming its line is judged by: the art both have now.
   * Pending art does not part them, but a copy never loses its own to the join.
   */
  const joining: DeckLandingOptions = {
    listLabels: options.listLabels,
    art: { onLine: wornNow, onArrival: art.onArrival },
  }
  /** Per line a moved copy started: the source line it left ({@link sourceLineOf}). */
  const startedFrom = new Map<number, string>()
  /**
   * Whether an arrival may join the line its `cardId` names. Copies of one source
   * line wear the same art, even when its sidecar cannot be read to say which.
   */
  const joinsNamedLine = (data: TData, change: MoveToInput): boolean => {
    const source = sourceLineOf(change)
    const sameSource =
      source !== undefined &&
      change.cardId !== undefined &&
      startedFrom.get(change.cardId) === source
    return (
      ops.arrivesOnOwnCard?.(
        data,
        change,
        sameSource ? { ...joining, art: NO_LANDING_ART } : joining,
      ) ?? true
    )
  }
  const landing: DeckLandingOptions = {
    listLabels: options.listLabels,
    art: {
      onLine: (id) => ((awaitsArt.get(id) ?? pendingArt.has(id)) ? 'unknown' : wornNow(id)),
      onArrival: (change) =>
        change.cardId !== undefined && pendingArt.has(change.cardId)
          ? 'unknown'
          : art.onArrival(change),
    },
  }

  /** Placeholder → the id its line got (`undefined`: a merge onto an id-less line). */
  const resolved = new Map<number, number | undefined>()
  // An `&N` can outlive its line: freed, then given to another. Counting the
  // lines each number has started tells whether a placeholder's is still there.
  const starts = new Map<number, number>()
  const startsOf = (id: number): number => starts.get(id) ?? 0
  const resolvedAt = new Map<number, number>()
  /** The live line `placeholder` names, among the list's own `ids`. */
  const lineOf = (placeholder: number, ids: () => Iterable<number>): number | undefined => {
    const id = resolved.get(placeholder)
    if (id === undefined || startsOf(id) !== resolvedAt.get(placeholder)) return undefined
    for (const held of ids()) if (held === id) return id
    return undefined
  }
  const resolve = (placeholder: number, id: number | undefined): void => {
    resolved.set(placeholder, id)
    if (id !== undefined) resolvedAt.set(placeholder, startsOf(id))
  }

  let current = data
  // The list's live ids and the pool, kept in step across changes that only
  // add a line or join one, and re-read from the list after anything else.
  let state: IdState | null = null

  const newState = (): IdState => {
    const ids = new Set(ops.cardIds(current))
    return { live: ids, pool: createIdPool([...ids]) }
  }

  let lowest: number | undefined
  /** Under `keepPlaceholders`: one no change and no line uses, for a copy that cannot keep its own. */
  const ownPlaceholder = (): number => {
    if (lowest === undefined) {
      lowest = Math.min(0, (options.firstPlaceholder ?? -1) + 1)
      for (const id of ops.cardIds(data)) lowest = Math.min(lowest, id)
      for (const change of changes) {
        if ('cardId' in change) lowest = Math.min(lowest, change.cardId ?? 0)
      }
    }
    return --lowest
  }

  const unmatched: IdReplayResult<TData>['unmatched'] = []
  const applied: ChangeEvent[] = []

  /** The ids the list's lines carry now, read once until a change may have moved them. */
  const liveIds = (): ReadonlySet<number> => {
    state ??= newState()
    return state.live
  }

  /**
   * Whether `change`, sent as `sent`, edits or takes from a line that is not there:
   * its id names none, or its placeholder's line left (its number may be another's).
   */
  const aimsAtGoneLine = (sent: ChangeEvent, change: ChangeEvent): boolean => {
    if (change.action === 'add' || change.action === 'move-to') return false
    const placeholder = 'cardId' in sent ? sent.cardId : undefined
    if (placeholder !== undefined && isPlaceholderId(placeholder)) {
      // Joined onto a line without an id: only its name says which.
      if (resolved.has(placeholder) && resolved.get(placeholder) === undefined) return false
      return lineOf(placeholder, liveIds) === undefined
    }
    if (!('cardId' in change) || change.cardId === undefined) return false
    // A number the client sent is a line of the file, not one this batch gave it to.
    return (
      !liveIds().has(change.cardId) ||
      (strict && startsOf(change.cardId) > 0 && !isPartedLine(change.cardId))
    )
  }

  /**
   * The line a copy got of its own, by the number it named, whose line it did not
   * match. That number goes on meaning its first line while that is there, and this
   * one after: to the client the two were one line.
   */
  const parted = new Map<number, PartedLine>()
  const apart: CopyApart[] = []
  const partedLine = (named: number): number | undefined => {
    const line = parted.get(named)
    return line !== undefined && startsOf(line.id) === line.start && liveIds().has(line.id)
      ? line.id
      : undefined
  }
  const isPartedLine = (id: number): boolean =>
    parted.values().some((line) => line.id === id && line.start === startsOf(id))
  /** Whether the line a change calls `named` has left the list, its number perhaps another's by now. */
  const hasLeft = (named: number): boolean =>
    isPlaceholderId(named)
      ? resolved.get(named) !== undefined && lineOf(named, liveIds) === undefined
      : !liveIds().has(named) || startsOf(named) > 0
  /** The number of the line `named` means now: its own, or the one parted from it. */
  const meansNow = (named: number): number =>
    parted.has(named) && hasLeft(named) ? (partedLine(named) ?? named) : named
  /** `change` naming its lines as they are called now ({@link meansNow}). */
  const aimedNow = (change: ChangeEvent): ChangeEvent => {
    let aimed = change
    if (aimed.action === 'move-to' && aimed.replacesCardId !== undefined) {
      const now = meansNow(aimed.replacesCardId)
      if (now !== aimed.replacesCardId) aimed = { ...aimed, replacesCardId: now }
    }
    if ('cardId' in aimed && aimed.cardId !== undefined) {
      const now = meansNow(aimed.cardId)
      if (now !== aimed.cardId) aimed = stampCardId(aimed, now)
    }
    return aimed
  }

  /** Under `strictIds`: whether `change` names a line that is not there to answer, or two. */
  const namesNoLine = (change: ChangeEvent): boolean => {
    const isLive = (id: number): boolean => lineOf(id, () => ops.cardIds(current)) !== undefined
    // An `append` list pins no entry, and never reads the field.
    if (
      change.action === 'move-to' &&
      change.replacesCardId !== undefined &&
      ops.pins !== 'append'
    ) {
      if (isPlaceholderId(change.replacesCardId) && !isLive(change.replacesCardId)) return true
    }
    if (!('cardId' in change) || change.cardId === undefined) return false
    if (!isPlaceholderId(change.cardId)) return false
    if (change.action !== 'add' && change.action !== 'move-to') {
      return !isLive(change.cardId)
    }
    if (!resolved.has(change.cardId)) return false
    const line = lineOf(change.cardId, () => ops.cardIds(current))
    if (line === undefined) return false
    if (!createsLine(change, ops.pins)) {
      // Converts the pinned line in place, so that is the one line it can name.
      const pinned = change.action === 'move-to' ? change.replacesCardId : undefined
      return pinned !== line && pinned !== change.cardId
    }
    // A deck's second copy joins the line, or starts one when it is another card.
    return !ops.targetsLiveLine
  }

  /** The placeholders {@link freePlaceholder} has freed. */
  const freed = new Set<number>()

  /** An arrival under a placeholder whose line is gone: the placeholder is free to name another. */
  const freePlaceholder = (change: ChangeEvent): void => {
    if (change.action !== 'add' && change.action !== 'move-to') return
    if (change.cardId === undefined || resolved.get(change.cardId) === undefined) return
    if (lineOf(change.cardId, liveIds) !== undefined) return
    resolved.delete(change.cardId)
    freed.add(change.cardId)
  }

  /**
   * Under `strictIds`: whether `change`, which joins no line, names an `&N` all the
   * same. A moved copy may name a line of its own card that it does not match: a
   * client cannot know what art both wear, nor what another client made of the line
   * since. It gets a line of its own.
   */
  const namesAnotherLine = (change: LineCreatingChange, live: ReadonlySet<number>): boolean => {
    if (change.cardId === undefined || isPlaceholderId(change.cardId)) return false
    if (!ops.targetsLiveLine || !live.has(change.cardId) || change.action !== 'move-to') return true
    return ops.holdsCard?.(current, change.cardId, change.cardName) !== true
  }

  for (const sent of changes) {
    const original = aimedNow(sent)
    freePlaceholder(original)
    if (strict && namesNoLine(original)) {
      unmatched.push({ change: original, reason: 'no-target' })
      applied.push(original)
      continue
    }
    let change = original
    // Re-aim references to a placeholder this batch already resolved.
    if (
      change.action === 'move-to' &&
      change.replacesCardId !== undefined &&
      isPlaceholderId(change.replacesCardId)
    ) {
      const pinned = resolved.get(change.replacesCardId)
      if (pinned !== undefined) change = { ...change, replacesCardId: pinned }
    }
    const placeholder =
      'cardId' in change && change.cardId !== undefined && isPlaceholderId(change.cardId)
        ? change.cardId
        : undefined
    const sentId = 'cardId' in change ? change.cardId : undefined
    if (placeholder !== undefined && resolved.has(placeholder)) {
      change = stampCardId(change, resolved.get(placeholder))
    }

    /** The id this change adds to the live set, when that is all it does to the ids. */
    let landed: number | undefined
    let idsSettled = false
    /** Whether this change is the one that resolved its placeholder. */
    let resolvedHere = false
    if ((change.action === 'add' || change.action === 'move-to') && createsLine(change, ops.pins)) {
      state ??= newState()
      const { live, pool } = state
      const id = change.cardId
      const joins =
        id !== undefined &&
        live.has(id) &&
        ops.targetsLiveLine &&
        (change.action === 'add' || joinsNamedLine(current, change))
      const beside = joins || sentId === undefined ? undefined : partedLine(sentId)
      if (joins) {
        // Names a line the list holds: the reducer lands the copy on it.
        idsSettled = true
      } else if (
        beside !== undefined &&
        change.action === 'move-to' &&
        joinsNamedLine(current, { ...change, cardId: beside })
      ) {
        // Another copy like the one parted from the line it names.
        change = stampCardId(change, beside)
        idsSettled = true
      } else if (strict && placeholder === undefined && namesAnotherLine(change, live)) {
        unmatched.push({ change, reason: 'not-its-line' })
        applied.push(change)
        continue
      } else {
        // A copy parted from the line it names starts one too: merged onto a third, it
        // would be where its client does not look. The save combines what is identical.
        const startsOwnLine =
          sentId !== undefined &&
          (strict || (placeholder !== undefined && options.startsLine?.(placeholder) === true))
        const merge = startsOwnLine ? null : ops.mergeLine?.(current, change, landing)
        let cardId: number | undefined
        if (merge) {
          cardId = merge.cardId
          idsSettled = true
        } else if (id === undefined && ops.pins === 'split' && isSplitPin(change)) {
          // A client's id-less split that would start a line: left as sent,
          // for the reducer to refuse (an id is what the line would need).
          cardId = undefined
        } else if (keeps) {
          // A second line gets a number of its own: the batch may go out as
          // several saves, each of which answers a placeholder with one `&N`.
          const draws =
            placeholder === undefined || resolved.has(placeholder) || freed.has(placeholder)
          cardId = draws ? ownPlaceholder() : placeholder
          landed = cardId
        } else {
          cardId = allocateId(pool)
          landed = cardId
        }
        if (landed !== undefined) {
          starts.set(landed, startsOf(landed) + 1)
          worn.set(landed, art.onArrival(change))
          const source = change.action === 'move-to' ? sourceLineOf(change) : undefined
          if (source === undefined) startedFrom.delete(landed)
          else startedFrom.set(landed, source)
          awaitsArt.set(landed, sentId !== undefined && pendingArt.has(sentId))
          // A placeholder the replay drew names its line like any other.
          if (isPlaceholderId(landed) && landed !== placeholder) resolve(landed, landed)
        }
        if (placeholder !== undefined && !resolved.has(placeholder)) {
          resolve(placeholder, cardId)
          resolvedHere = true
        } else if (sentId !== undefined && landed !== undefined) {
          parted.set(sentId, { id: landed, start: startsOf(landed) })
          apart.push({ named: sentId, cardId: landed })
        }
        change = stampCardId(change, cardId)
      }
    } else if (
      ops.pins === 'in-place' &&
      change.action === 'move-to' &&
      change.replacesCardId !== undefined &&
      (keeps || !isPlaceholderId(change.replacesCardId))
    ) {
      // The pinned entry keeps its `&N`: that is the line this event names.
      if (
        strict &&
        placeholder === undefined &&
        change.cardId !== undefined &&
        change.cardId !== change.replacesCardId
      ) {
        unmatched.push({ change, reason: 'not-its-line' })
        applied.push(change)
        continue
      }
      if (placeholder !== undefined && !resolved.has(placeholder)) {
        resolve(placeholder, change.replacesCardId)
        resolvedHere = true
      }
      change = stampCardId(change, change.replacesCardId)
    } else if (placeholder !== undefined && !resolved.has(placeholder)) {
      // A reference to a line this batch never created: no id to aim at, so
      // the reducer falls back to the card's name.
      change = stampCardId(change, undefined)
    }

    if (ops.pins === 'append' && change.action === 'move-to') {
      // Kept for the `replacement` it comes with, and naming the one line it can.
      if (change.replacesCardId !== undefined && isPlaceholderId(change.replacesCardId)) {
        change = { ...change, replacesCardId: change.cardId }
      }
    }

    if (aimsAtGoneLine(original, change)) {
      unmatched.push({ change, reason: 'no-target' })
      applied.push(change)
      continue
    }

    options.before?.(current, change)
    let missed = false
    const target = change
    current = ops.apply(current, change, {
      ...landing,
      onMiss: (reason) => {
        missed = true
        unmatched.push({ change: target, reason })
      },
    })
    applied.push(change)
    // A change that missed landed nowhere, so the placeholder it resolved
    // names nothing: later references fall back to the card's name.
    if (missed && resolvedHere && placeholder !== undefined) resolved.delete(placeholder)
    // A pin may take a line's last copy (a split leaves it at zero), so it is
    // never "only an addition" to the ids.
    const pins = change.action === 'move-to' && change.replacesCardId !== undefined
    if (missed || pins) state = null
    else if (landed !== undefined) state?.live.add(landed)
    else if (!idsSettled && takesACopy(change)) state = null
  }
  const finalIds = new Set(ops.cardIds(current))
  const assigned = new Map<number, number>()
  for (const placeholder of resolved.keys()) {
    const id = lineOf(placeholder, () => finalIds)
    if (id !== undefined) assigned.set(placeholder, id)
  }
  return { data: current, unmatched, changes: applied, resolved, assigned, apart }
}

/**
 * `change` with every line it names (its `cardId`, and a `move-to`'s
 * `replacesCardId`) under what `remap` calls that line now. The change itself
 * when it names none of them.
 */
export function renumberedChange(
  change: ChangeEvent,
  remap: ReadonlyMap<number, number>,
): ChangeEvent {
  let next = change
  if ('cardId' in next && next.cardId !== undefined) {
    const to = remap.get(next.cardId)
    if (to !== undefined) next = { ...next, cardId: to }
  }
  if (next.action === 'move-to' && next.replacesCardId !== undefined) {
    const to = remap.get(next.replacesCardId)
    if (to !== undefined) next = { ...next, replacesCardId: to }
  }
  return next
}
