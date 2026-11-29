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
  /** Globally-unique key (list identity + per-tile id) — see {@link useCardSelection}. */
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
  sourceKind: SelectionSourceKind
  /** Trade cap for this tile (mirrors the single-card "Add to Trade" maxQty). */
  maxQty: number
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
  state: (localKey: string) => SelectionState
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
// per-tile id on two different lists never collides.

/** The global key of a tile: its list identity and its per-list key. */
export function selectionKey(list: SelectionListId, localKey: string): string {
  return `${list.kind}\0${list.name}\0${localKey}`
}

/**
 * Tri-state group toggle. `card.key` is the global key and `card.groupSize` the
 * tile's total copies: if the group is already fully selected it is cleared,
 * otherwise every copy is selected (filling a partial group up to full).
 */
export function toggledSelection(
  cards: readonly SelectedCard[],
  card: SelectedCard,
): SelectedCard[] {
  const existing = cards.find((c) => c.key === card.key)
  if (existing && existing.quantity >= existing.groupSize) {
    return cards.filter((c) => c.key !== card.key)
  }
  const full: SelectedCard = { ...card, quantity: card.groupSize }
  if (existing) return cards.map((c) => (c.key === card.key ? full : c))
  return [...cards, full]
}

/** The cards outside `drop` (matched by global key), whatever list they came from. */
export function withoutCards(
  cards: readonly SelectedCard[],
  drop: readonly SelectedCard[],
): SelectedCard[] {
  const keys = new Set(drop.map((c) => c.key))
  return cards.filter((c) => !keys.has(c.key))
}

/** Each selected tile's state by global key; a tile not in `cards` is `none`. */
export function selectionStates(cards: readonly SelectedCard[]): Map<string, HeldSelectionState> {
  const states = new Map<string, HeldSelectionState>()
  for (const card of cards) {
    states.set(card.key, card.quantity >= card.groupSize ? 'all' : 'partial')
  }
  return states
}

/** One selected copy fewer of a tile, dropping the tile when its last copy goes. */
export function withoutOneCopy(cards: readonly SelectedCard[], globalKey: string): SelectedCard[] {
  const existing = cards.find((c) => c.key === globalKey)
  if (!existing) return [...cards]
  if (existing.quantity <= 1) return cards.filter((c) => c.key !== globalKey)
  return cards.map((c) => (c.key === globalKey ? { ...c, quantity: c.quantity - 1 } : c))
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
  /** A tile's state by global key. Only the tiles whose state changed re-run. */
  stateOf: (globalKey: string) => SelectionState
  toggle: (card: SelectedCard) => void
  removeOne: (globalKey: string) => void
  /**
   * Drop the given cards (by global key): after a bulk action consumed them,
   * anything outside that snapshot stays selected.
   */
  deselect: (cards: readonly SelectedCard[]) => void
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

  // Keyed by global key, so a toggle writes only the keys whose state changed
  // and only those tiles re-run.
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
    stateOf: (globalKey) => states[globalKey] ?? 'none',
    toggle: (card) => write((prev) => toggledSelection(prev, card)),
    removeOne: (globalKey) => write((prev) => withoutOneCopy(prev, globalKey)),
    deselect: (cards) => write((prev) => withoutCards(prev, cards)),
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
 * navigation to other lists. `localKey` is unique within the list; this hook
 * namespaces it by the list identity before touching the store.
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
    state: (localKey) => store.stateOf(selectionKey(id(), localKey)),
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
    state: (key) => store.stateOf(key),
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
    state: (key) => store.stateOf(key),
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
