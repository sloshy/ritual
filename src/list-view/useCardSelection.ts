import {
  createContext,
  createProjection,
  createSignal,
  onSettled,
  useContext,
  type Accessor,
} from 'solid-js'
import { sameItems } from '../ui/equals'
import type { Finish, Condition } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLabel } from '../card/card-labels'
import {
  movedCopyFromLine,
  type MovedCopyFields,
  type MovedCopySource,
} from '../changes/change-event'
import type { CardTag } from '../card/card-tags'
import { isPricelessCard } from './priceless'
import type { CardLanguage } from '../card/card-language'
import type { ListType } from '../list/list-type'
import type { UnnumberedLines } from '../list/numbered-lines'
import type { NamedListRef } from './combined-list'
import { getCardPriceForFinish, type PriceCurrency } from '../pricing/price-currency'

/**
 * What a move out of the selection takes with each copy of a tile: the
 * {@link MovedCopyFields} payload per source line, keyed by the line's `&N`
 * (a grouped collection tile spans several lines, each with its own note and
 * labels), plus the payload of a copy whose line has no `&N` yet. Built only
 * by {@link selectionMoveCarry}, so every tile builder states it the same way;
 * read only through {@link moveCarryFor}.
 */
export type SelectedMoveCarry = {
  byCardId: ReadonlyMap<number, MovedCopyFields>
  /** The tile's first line's payload: for a copy with no `&N`, or one not in {@link byCardId}. */
  fallback: MovedCopyFields
}

/** One source line as {@link selectionMoveCarry} reads it: its `&N` and its own payload. */
export type SelectionCarryLine = MovedCopySource & { cardId?: number }

/**
 * The {@link SelectedMoveCarry} for a tile's source lines, each line's labels
 * folded to its **carried** labels — its own override applied to the list's
 * default `listLabels`, as that list states them (`carriedLabels`) — which is
 * what a move carries (the destination keeps them as its type and default
 * allow). Wanted lines carry no labels, so they pass none.
 */
export function selectionMoveCarry(
  lines: readonly SelectionCarryLine[],
  listLabels?: readonly CardLabel[],
): SelectedMoveCarry {
  const payloadOf = (line: SelectionCarryLine): MovedCopyFields =>
    movedCopyFromLine(line, listLabels)
  const byCardId = new Map<number, MovedCopyFields>()
  for (const line of lines) {
    if (line.cardId !== undefined && !byCardId.has(line.cardId)) {
      byCardId.set(line.cardId, payloadOf(line))
    }
  }
  const first = lines[0]
  return { byCardId, fallback: first === undefined ? {} : payloadOf(first) }
}

/** The payload a move of `card`'s copy on line `cardId` carries. */
export function moveCarryFor(card: SelectedCard, cardId: number | undefined): MovedCopyFields {
  const { byCardId, fallback } = card.moveCarry
  return (cardId === undefined ? undefined : byCardId.get(cardId)) ?? fallback
}

/**
 * A single card chosen via the list-page multi-select. Carries everything the
 * selection actions need: text/CSV serialization (name, printing, finish,
 * condition, quantity) and trade insertion (scryfall card, source identity,
 * card IDs, max quantity, and — for name-only entries — the printings to prompt
 * from). Set codes are stored lowercase, like everywhere internally; the export
 * formatters uppercase them.
 */
export interface SelectedCard {
  /**
   * Globally-unique key: its list identity and its first line's key
   * ({@link lineSelectKey}) — see {@link useCardSelection}.
   */
  key: string
  name: string
  /** Lowercase set code, when the tile resolves to a specific printing. */
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The source line's language token, when present. Absent means `en`. */
  language?: CardLanguage
  /**
   * The tile's effective labels (collection and deck tiles; wanted lists carry
   * none). Read by the trade keep-guard and by the selection's own valuation,
   * where a `proxy` copy counts as worth nothing.
   */
  labels?: CardLabel[]
  /**
   * What a move out of the selection carries from each source line — tags,
   * carried labels, note (see {@link SelectedMoveCarry}). Kept apart from the
   * tile's display fields: a deck tile shows no note, and its trade row must
   * not grow one.
   */
  moveCarry: SelectedMoveCarry
  /** The tile's `#tag` tokens, for display and the trade row; a move reads {@link moveCarry}. */
  tags?: CardTag[]
  /**
   * The tile's baked custom art, when it has any. Carried for the valuation and
   * the sell quote, both of which refuse a copy that is not its printing.
   */
  customArt?: string
  /**
   * Whether the tile's entry has custom art at all. The valuation and the quote
   * read this rather than the URL beside it: a reference whose file the build
   * could not deploy shows the real printing and is still worth nothing.
   */
  hasCustomArt?: boolean
  /** The tile's note, for display and the trade row (unset on deck tiles); a move reads {@link moveCarry}. */
  note?: string
  /** Copies currently selected from this tile (1..groupSize). Removing copies lowers it. */
  quantity: number
  /** Total copies the tile represents (deck quantity, grouped-duplicate count, or 1). */
  groupSize: number
  price?: number
  scryfallCard: ScryfallCard | null
  /** Front-image URL for the hover preview (resolved with the source list's image setting). */
  image?: string
  /** Whether the card art is sideways (rotated preview), e.g. battles / some tokens. */
  sideways?: boolean
  /** Printings to choose from when adding a name-only card to a trade. */
  printings?: ScryfallCard[]
  sourceName: string
  /** Slug of the source list, used to target cross-list edits (remove) unambiguously. */
  sourceSlug?: string
  /**
   * Which of {@link cardIds} the list's file did not hold when the tile was ticked,
   * and the version of the file they belong to (admin pages only).
   */
  unnumbered?: UnnumberedLines
  sourceKind: SelectionSourceKind
  /** Trade cap for this tile (mirrors the single-card "Add to Trade" maxQty). */
  maxQty: number
  /**
   * The `&N` of each line behind the tile: a deck line's one id; for a flat
   * tile, the `&N` of each copy the row holds (a copy let go in the dialog
   * leaves it).
   */
  cardIds: number[]
}

/**
 * The kind of list a selected card came from. An alias, not a restatement: a new
 * list type would otherwise be selectable everywhere except here.
 */
export type SelectionSourceKind = ListType

/** Identifies the list a selection belongs to. */
export interface SelectionListId {
  kind: SelectionSourceKind
  name: string
}

/**
 * The list a page's selection belongs to, as the page holds it: its kind and an
 * accessor for its current name.
 */
export type SelectionListSource = {
  kind: SelectionSourceKind
  name: Accessor<string>
}

/**
 * What a tile stands for in the selection: its own key, its card, and the `&N`
 * of each line behind it (one for a deck line or an ungrouped entry, several
 * for a duplicate group, none for a line that has no id yet).
 */
export type SelectionTile = {
  readonly key: string
  readonly name: string
  readonly cardIds: readonly number[]
}

/** A list line as {@link lineSelectKey} reads it: its card and its `&N`, when it has one. */
export type SelectableLine = { readonly name: string; readonly cardId?: number }

/** A tile's selection state: no copies, some copies (a quantity group), or all copies. */
export type SelectionState = 'none' | 'partial' | 'all'

/** The state of a tile that has copies selected. */
export type HeldSelectionState = Exclude<SelectionState, 'none'>

export interface CardSelectionControl {
  /** Reactive list of currently selected cards (one entry per tile), in selection order. */
  selected: Accessor<SelectedCard[]>
  /** Total selected copies (sums each tile's quantity), so a 4× group counts as 4. */
  count: Accessor<number>
  /**
   * Retail value of the selection in the given currency, quantity-weighted.
   * Re-derived from each tile's resolved card rather than read back from the
   * `price` captured at selection time, so switching currency re-prices the
   * selection instead of showing the currency it was made in.
   */
  value: (currency: PriceCurrency) => number
  /** A tile's state, from the lines it stands for. */
  state: (tile: SelectionTile) => SelectionState
  /** Tri-state group toggle: select every copy, or clear the group if already fully selected. */
  toggle: (card: SelectedCard) => void
  /** Remove a single copy from a tile's group (removing the tile when its last copy goes). */
  removeOne: (card: SelectedCard) => void
  clear: () => void
}

/** A run of selected cards sharing one source list, for the "by source" grouping. */
export interface SelectionSourceGroup {
  kind: SelectionSourceKind
  name: string
  /** Slug of the source list (from the cards), when known — used to target cross-list edits. */
  slug?: string
  cards: SelectedCard[]
}

/** Group selected cards by their source list, preserving first-seen source order. */
export function groupSelectionsBySource(cards: readonly SelectedCard[]): SelectionSourceGroup[] {
  const groups: SelectionSourceGroup[] = []
  const index = new Map<string, SelectionSourceGroup>()
  for (const card of cards) {
    const key = `${card.sourceKind} ${card.sourceName}`
    let group = index.get(key)
    if (!group) {
      group = { kind: card.sourceKind, name: card.sourceName, slug: card.sourceSlug, cards: [] }
      index.set(key, group)
      groups.push(group)
    }
    group.cards.push(card)
  }
  return groups
}

// ----- Pure transforms -----
//
// Selections are app-wide so they survive navigation between lists. Each card's
// `key` is namespaced by its list identity ({@link selectionKey}), so the same
// line key on two different lists never collides. A row is one ticked tile; what
// it holds is lines ({@link tileLines}), and a tile reads the state of its lines,
// so a duplicate group and its copies' tiles are one selection.

/** The global key of a tile: its list identity and its per-list key. */
export function selectionKey(list: SelectionListId, localKey: string): string {
  return `${list.kind}\0${list.name}\0${localKey}`
}

/** The key of the line carrying `cardId` within its list. */
const idLineKey = (name: string, cardId: number): string => `&${cardId}:${name}`

/**
 * A line's key within its list: its `&N` with its card name, which an edit
 * elsewhere in the list leaves alone (the name is part of it because a freed
 * `&N` goes to the next card added). A line with no id has only its
 * `position` to go by; no edit can address such a line.
 */
export function lineSelectKey(line: SelectableLine, position: number): string {
  return line.cardId === undefined ? `#${position}` : idLineKey(line.name, line.cardId)
}

/** `localKey` on the list that `key` belongs to (`key` itself may be global or local). */
const siblingKey = (key: string, localKey: string): string =>
  key.slice(0, key.lastIndexOf('\0') + 1) + localKey

/**
 * The keys of the lines a tile (or a selected row) stands for, in the key
 * space of its own `key`: the line of each `&N` it names, and its own key when
 * that is not one of them (a tile whose first line has no id).
 */
export function tileLines(tile: SelectionTile): readonly string[] {
  const lines = tile.cardIds.map((cardId) => siblingKey(tile.key, idLineKey(tile.name, cardId)))
  return lines.includes(tile.key) ? lines : [tile.key, ...lines]
}

/** How a tile reads, from the state of each line it stands for. */
export function tileSelectionState(lines: readonly SelectionState[]): SelectionState {
  if (lines.length === 0 || lines.every((state) => state === 'none')) return 'none'
  return lines.every((state) => state === 'all') ? 'all' : 'partial'
}

/**
 * `cards` without the given lines (global keys): a row all of whose lines go
 * is dropped, and a row that keeps some (a duplicate group) shrinks to them,
 * taking its first remaining line's key when its own went.
 */
export function withoutLines(
  cards: readonly SelectedCard[],
  lines: ReadonlySet<string>,
): SelectedCard[] {
  const next: SelectedCard[] = []
  for (const card of cards) {
    const held = tileLines(card)
    const kept = held.filter((line) => !lines.has(line))
    if (kept.length === held.length) {
      next.push(card)
      continue
    }
    const first = kept[0]
    if (first === undefined) continue
    const gone = held.length - kept.length
    next.push({
      ...card,
      key: lines.has(card.key) ? first : card.key,
      cardIds: card.cardIds.filter(
        (cardId) => !lines.has(siblingKey(card.key, idLineKey(card.name, cardId))),
      ),
      quantity: Math.max(1, card.quantity - gone),
      groupSize: Math.max(1, card.groupSize - gone),
    })
  }
  return next
}

/**
 * `cards` without the given lines of `list` (each its card and its `&N`):
 * {@link withoutLines} over their global keys.
 */
export function withoutListLines(
  cards: readonly SelectedCard[],
  list: SelectionListId,
  lines: readonly Required<SelectableLine>[],
): SelectedCard[] {
  return withoutLines(
    cards,
    new Set(lines.map((line) => selectionKey(list, lineSelectKey(line, 0)))),
  )
}

/**
 * `cards` with the lines of `list` that `ids` renames under their new `&N`: what a
 * save gave the lines added this session. Everything else is the same object.
 */
export function withRenamedLines(
  cards: readonly SelectedCard[],
  list: SelectionListId,
  ids: ReadonlyMap<number, number>,
): SelectedCard[] {
  return cards.map((card) => {
    if (!onList(card, list) || !card.cardIds.some((cardId) => ids.has(cardId))) return card
    const now = (cardId: number): number => ids.get(cardId) ?? cardId
    const keyed = card.cardIds.find(
      (cardId) => siblingKey(card.key, idLineKey(card.name, cardId)) === card.key,
    )
    return {
      ...card,
      key: keyed === undefined ? card.key : siblingKey(card.key, idLineKey(card.name, now(keyed))),
      cardIds: card.cardIds.map(now),
      moveCarry: {
        ...card.moveCarry,
        byCardId: new Map([...card.moveCarry.byCardId].map(([id, copy]) => [now(id), copy])),
      },
    }
  })
}

/**
 * Tri-state toggle of a tile. `card.key` is the global key, `card.cardIds` the
 * lines behind the tile and `card.groupSize` its copies: when every line is
 * already held in full they are all let go, otherwise the tile is selected in
 * full. Either way no other row keeps one of the tile's lines, so a copy is
 * never held twice. A row refilled keeps its place.
 */
export function toggledSelection(
  cards: readonly SelectedCard[],
  card: SelectedCard,
): SelectedCard[] {
  const lines = tileLines(card)
  const held = selectionStates(cards)
  const full = lines.every((line) => held.get(line) === 'all')
  const mine = new Set(lines)
  if (full) return withoutLines(cards, mine)
  const filled: SelectedCard = { ...card, quantity: card.groupSize }
  const at = cards.findIndex((c) => c.key === card.key)
  if (at === -1) return [...withoutLines(cards, mine), filled]
  // The old row goes through the same strip: a line it holds that the tile no
  // longer stands for stays selected.
  return [...withoutLines(cards.slice(0, at), mine), filled, ...withoutLines(cards.slice(at), mine)]
}

/** The cards outside `drop` (matched by global key), whatever list they came from. */
export function withoutCards(
  cards: readonly SelectedCard[],
  drop: readonly SelectedCard[],
): SelectedCard[] {
  const keys = new Set(drop.map((c) => c.key))
  return cards.filter((c) => !keys.has(c.key))
}

/**
 * Each held line's state by global key; a line no row holds is `none`. Only a
 * line that holds several copies can be held in part: a deck line is
 * `partial` while its row holds fewer copies than the line has, and so is a
 * flat group with no ids (its row has only its own key to stand for its
 * copies). A flat line with an id is one copy, so a row holds each line it
 * names whole, however many copies the group around it had.
 */
export function selectionStates(cards: readonly SelectedCard[]): Map<string, HeldSelectionState> {
  const states = new Map<string, HeldSelectionState>()
  for (const card of cards) {
    const lines = tileLines(card)
    const oneCopyLine = card.sourceKind !== 'deck' && card.cardIds.length > 0
    const state =
      lines.length === 1 && !oneCopyLine && card.quantity < card.groupSize ? 'partial' : 'all'
    for (const line of lines) states.set(line, state)
  }
  return states
}

/**
 * One selected copy fewer of a tile, dropping the tile when its last copy goes.
 * A flat row holds one line per copy, so the copy let go takes its `&N` with
 * it (the last one): the row's `cardIds` are always the copies it still holds.
 * A deck row is one line, whose `&N` stays.
 */
export function withoutOneCopy(cards: readonly SelectedCard[], globalKey: string): SelectedCard[] {
  const existing = cards.find((c) => c.key === globalKey)
  if (!existing) return [...cards]
  if (existing.quantity <= 1) return cards.filter((c) => c.key !== globalKey)
  const quantity = existing.quantity - 1
  const cardIds =
    existing.sourceKind === 'deck' ? existing.cardIds : existing.cardIds.slice(0, quantity)
  return cards.map((c) => (c.key === globalKey ? { ...c, quantity, cardIds } : c))
}

/**
 * How many copies of its deck line an editor's bulk action takes for `card`:
 * a row that held every copy of its line when it was ticked takes the whole
 * line as it is when the gesture runs (a copy added since goes too); a partial
 * row takes the copies it holds. Off the editor there is no live line, so those
 * paths take the row's `quantity`, the copies it held when it was ticked.
 */
export function deckLineCopies(card: Pick<SelectedCard, 'quantity' | 'groupSize'>): number {
  return card.quantity >= card.groupSize ? Number.POSITIVE_INFINITY : card.quantity
}

/** Total selected copies (sums each tile's quantity), so a 4× group counts as 4. */
export function selectedCopies(cards: readonly SelectedCard[]): number {
  return cards.reduce((sum, c) => sum + c.quantity, 0)
}

/**
 * A selected tile's per-copy price in the given currency. Prefers the tile's
 * resolved card so a currency switch re-prices the selection; falls back to the
 * price captured at selection time for tiles whose card never resolved.
 *
 * A proxy — and a copy wearing custom art — prices at nothing in every currency,
 * the same rule the bake, the price report and the pages apply, so re-deriving
 * from the Scryfall card is skipped outright: it is the printing's price, and
 * this copy is not that printing.
 */
const unitPrice = (card: SelectedCard, currency: PriceCurrency): number => {
  if (isPricelessCard(card)) return 0
  return card.scryfallCard
    ? getCardPriceForFinish(card.scryfallCard, card.finish ?? 'nonfoil', currency)
    : (card.price ?? 0)
}

/** Quantity-weighted value of `cards` in the given currency. */
export function selectionValue(cards: readonly SelectedCard[], currency: PriceCurrency): number {
  return cards.reduce((sum, c) => sum + unitPrice(c, currency) * c.quantity, 0)
}

/** Whether `card` was selected on `list`. */
export function onList(card: SelectedCard, list: SelectionListId): boolean {
  return card.sourceKind === list.kind && card.sourceName === list.name
}

// ----- The store -----

/**
 * Which cards the "Selected Cards" dialog lists: the selection on the list page
 * in view, or the whole cross-list selection. The entry point picks the initial
 * scope (the page toolbar's menu opens on `current`, the navbar's on `all`); the
 * dialog's toggle switches between them.
 */
export type SelectionViewScope = 'current' | 'all'

/**
 * The app's card selection: every selected card across every list, the
 * "Selected Cards" dialog's open scope, the selection of the list page in view,
 * and touch selection mode. Created once per app, in its providers component.
 */
export type SelectionStore = {
  /** Every selected card across every list, in selection order. */
  all: Accessor<SelectedCard[]>
  /**
   * A tile's state from the lines it stands for (global keys, {@link tileLines}).
   * A tile subscribes to one store key per line, so only the tiles one of
   * whose lines changed state re-run.
   */
  stateOf: (lines: readonly string[]) => SelectionState
  toggle: (card: SelectedCard) => void
  removeOne: (globalKey: string) => void
  /**
   * Drop the given cards (by global key): after a bulk action consumed them,
   * anything outside that snapshot stays selected.
   */
  deselect: (cards: readonly SelectedCard[]) => void
  /**
   * Let go of the given lines of `list` (each its card and its `&N`), lines
   * an edit took out of the list: a row all of whose lines go is dropped,
   * and one that keeps some shrinks to them.
   */
  dropLines: (list: SelectionListId, lines: readonly Required<SelectableLine>[]) => void
  /** Follow lines of `list` to the ids a save gave them ({@link withRenamedLines}). */
  renameLines: (list: SelectionListId, ids: ReadonlyMap<number, number>) => void
  clearWhere: (drop: (card: SelectedCard) => boolean) => void
  clearAll: () => void
  /** The "Selected Cards" dialog: its scope while open, else null. */
  view: Accessor<SelectionViewScope | null>
  openView: (scope: SelectionViewScope) => void
  closeView: () => void
  /** The selection of the list page in view, published by the page. */
  page: Accessor<CardSelectionControl | null>
  /**
   * Publish `control` as the page selection while the caller is mounted. Call
   * during setup. `control` must not read this store's {@link page}: a
   * registration that depends on itself never settles.
   */
  registerPage: (control: CardSelectionControl) => void
  /**
   * Touch selection mode: a plain tap on a selectable card toggles its selection
   * instead of opening it, the touch replacement for desktop's Ctrl/Cmd-click.
   * Toggled from the toolbar's "Select" button (coarse pointers) and kept across
   * navigation, like the selection itself.
   */
  touchMode: Accessor<boolean>
  toggleTouchMode: () => void
}

export function createSelectionStore(): SelectionStore {
  const [selected, setSelected] = createSignal<SelectedCard[]>([])
  const [view, setView] = createSignal<SelectionViewScope | null>(null)
  const [page, setPage] = createSignal<CardSelectionControl | null>(null)
  const [touchMode, setTouchMode] = createSignal(false)

  // Keyed by each held line's global key, so a toggle writes only the lines
  // whose state changed and only the tiles reading them re-run.
  const states = createProjection<Record<string, HeldSelectionState>>((draft) => {
    const next = selectionStates(selected())
    for (const key of Object.keys(draft)) if (!next.has(key)) delete draft[key]
    for (const [key, state] of next) if (draft[key] !== state) draft[key] = state
  }, {})

  // Every change goes through here. An update that changed nothing keeps the
  // previous array, so nobody is notified. An emptied selection closes the
  // dialog in the same write, judged from the setter's return value: a read
  // would still answer the selection from before the write.
  const write = (update: (prev: SelectedCard[]) => SelectedCard[]): void => {
    const next = setSelected((prev) => {
      const updated = update(prev)
      return sameItems(prev, updated) ? prev : updated
    })
    if (next.length === 0) setView(null)
  }

  return {
    all: selected,
    stateOf: (lines) => tileSelectionState(lines.map((line) => states[line] ?? 'none')),
    toggle: (card) => write((prev) => toggledSelection(prev, card)),
    removeOne: (globalKey) => write((prev) => withoutOneCopy(prev, globalKey)),
    deselect: (cards) => write((prev) => withoutCards(prev, cards)),
    dropLines: (list, lines) => write((prev) => withoutListLines(prev, list, lines)),
    renameLines: (list, ids) => write((prev) => withRenamedLines(prev, list, ids)),
    clearWhere: (drop) => write((prev) => prev.filter((c) => !drop(c))),
    clearAll: () => write(() => []),
    view,
    openView: (scope) => setView(scope),
    closeView: () => setView(null),
    page,
    registerPage: (control) => {
      onSettled(() => {
        setPage(() => control)
        return () => setPage((prev) => (prev === control ? null : prev))
      })
    },
    touchMode,
    toggleTouchMode: () => setTouchMode((on) => !on),
  }
}

export const CardSelectionContext = createContext<SelectionStore>()

/**
 * Multi-select state scoped to one list, backed by the app's selection store.
 * Selection persists across grouping, sorting, view-mode changes, *and*
 * navigation to other lists. A tile's key is its line's key within the list
 * ({@link lineSelectKey}); this hook namespaces it by the list identity before
 * touching the store.
 *
 * The list's name is read on every call, so the selection key follows the
 * list's current name: after a rename the page selects under the new name, and
 * cards selected under the old one keep their old key.
 */
export function useCardSelection(list: SelectionListSource): CardSelectionControl {
  const store = useContext(CardSelectionContext)
  const id = (): SelectionListId => ({ kind: list.kind, name: list.name() })
  const mine = (): SelectedCard[] => {
    const current = id()
    return store.all().filter((c) => onList(c, current))
  }
  return {
    selected: mine,
    count: () => selectedCopies(mine()),
    value: (currency) => selectionValue(mine(), currency),
    state: (tile) => store.stateOf(tileLines({ ...tile, key: selectionKey(id(), tile.key) })),
    toggle: (card) => store.toggle({ ...card, key: selectionKey(id(), card.key) }),
    removeOne: (card) => store.removeOne(selectionKey(id(), card.key)),
    clear: () => {
      const current = id()
      store.clearWhere((c) => onList(c, current))
    },
  }
}

/**
 * A {@link CardSelectionControl} scoped to a set of lists — backs the combined
 * multi-list view's toolbar selection menu. `selected`/`count`/`clear` are limited
 * to cards whose source list is in `lists`, but `toggle`/`state`/`removeOne` take
 * an already-global key, since the combined view builds tiles with global keys
 * directly (matching each source list's own key namespace).
 */
export function useCombinedSelection(lists: Accessor<SelectionListId[]>): CardSelectionControl {
  const store = useContext(CardSelectionContext)
  const inScope = (c: SelectedCard): boolean => lists().some((l) => onList(c, l))
  const scoped = (): SelectedCard[] => store.all().filter(inScope)
  return {
    selected: scoped,
    count: () => selectedCopies(scoped()),
    value: (currency) => selectionValue(scoped(), currency),
    state: (tile) => store.stateOf(tileLines(tile)),
    toggle: (card) => store.toggle(card),
    removeOne: (card) => store.removeOne(card.key),
    clear: () => store.clearWhere(inScope),
  }
}

/**
 * A {@link CardSelectionControl} spanning every list — backs the cross-list navbar
 * button. Unlike the per-list hook, its `toggle`/`state`/`removeOne` take the card's
 * already-global key (the store only ever holds globally-keyed cards), so this is
 * meant to act on cards read back out of the store, not freshly-built tiles.
 */
export function useAllSelections(): CardSelectionControl {
  const store = useContext(CardSelectionContext)
  return {
    selected: store.all,
    count: () => selectedCopies(store.all()),
    value: (currency) => selectionValue(store.all(), currency),
    state: (tile) => store.stateOf(tileLines(tile)),
    toggle: (card) => store.toggle(card),
    removeOne: (card) => store.removeOne(card.key),
    clear: store.clearAll,
  }
}

/**
 * A confirmed cross-list removal, snapshotted when the dialog opens: the exact
 * cards it will remove and the copy count its title names. Holding only the
 * count would let the two disagree, since the dialog does not block the tab.
 */
export type RemoveAllTarget = {
  cards: SelectedCard[]
  count: number
}

/** Snapshot `cards` for a removal confirmation, or null when there is nothing to remove. */
export function snapshotRemoval(cards: SelectedCard[]): RemoveAllTarget | null {
  const count = selectedCopies(cards)
  return count > 0 ? { cards, count } : null
}

/**
 * The destructive cross-list actions the selection menu and the "Selected
 * Cards" dialog offer while a list is editable. Each handler receives the cards
 * it acts on — snapshotted by the caller, since the dialog may be scoped to one
 * list — and owns confirmation and deselecting them.
 */
export type SelectionBulkActions = {
  removeAll: (cards: SelectedCard[]) => void
  moveAll: (dest: NamedListRef, cards: SelectedCard[]) => void
  /** Destination lists for "Move all to list" (slug-bearing, so senders can address by slug). */
  moveTargets: () => NamedListRef[]
  /** True while a bulk request is out; "Remove all" and "Move all" are disabled meanwhile. */
  busy?: Accessor<boolean>
}

/** Whether `actions` has a bulk request out: "Remove all" and "Move all" are disabled meanwhile. */
export function bulkBusy(actions: SelectionBulkActions): boolean {
  return actions.busy?.() ?? false
}
