/**
 * The setup half of the shared list-page frame: everything the deck, collection
 * and wanted-list pages do between building their cards and rendering a tile.
 * The chrome it feeds is `ListPageShell`.
 *
 * Reactivity contract: every config field that is read repeatedly is an
 * accessor, and every accessor is read where the original page read it. The
 * URL's list-view state is read once from the view's address, before the
 * toolbar and filters are created, and seeds them as written: what the page
 * cannot apply now is ignored where the state is read.
 *
 * One ordering constraint on callers: the memos behind `cards`, `filterSource`,
 * `valued` and `quotable` must be declared *above* the `useListPage` call. `createMemo`
 * evaluates eagerly, and the sell summary this hook builds reads through them
 * immediately — a memo declared after the call is in its temporal dead zone.
 */
import type { CardCategory } from '../card/card-categories'
import {
  createMemo,
  createSignal,
  onSettled,
  useContext,
  type Accessor,
  type Setter,
} from 'solid-js'
import { buyerName, cartWarningRef, type BuylistQuoteRequest } from '../buylist'
import type { CardLabelSelection } from '../card/card-labels'
import {
  CARD_SIZE_WIDTHS,
  availableGroupBy,
  availableSortLayers,
  groupAndSortCards,
  isSellGroupBy,
  offeredGroupByOptions,
  offeredSortBys,
  replaceSellSortLayers,
  sameSortLayers,
  isEstimatedPrice,
  groupTotalPrice,
  sortByOptions,
  type CardData,
  type CardGroup,
  type GroupBy,
  type SelectOption,
  type SortBy,
  type SortByMessageKey,
} from '../list-view/card-sorting'
import { listTypeEstimatesPrices } from '../pricing/price-summary'
import type { CombinedListRef, NamedListRef } from '../list-view/combined-list'
import { usePricing } from '../list-view/pricing'
import { sameFields, sameItems } from '../ui/equals'
import { tagSuggestions } from '../editor/card-tags-edit'
import {
  buildSelectionEditActions,
  type BulkEditBundle,
  type SelectionEditActions,
} from '../list-view/selection-edit-actions'
import {
  CardSelectionContext,
  type CardSelectionControl,
  type SelectionListSource,
} from '../list-view/useCardSelection'
import type { BakedBuylist } from '../list/site-data'
import type { PriceCurrency } from '../pricing/price-currency'
import { useT } from '../ui/i18n'
import { useTooltip, type UseTooltipResult } from '../ui/useTooltip'
import { useCardNavScroll } from './card-nav'
import { ViewAddressContext } from './routing'
import {
  collectArtTags,
  collectCardTypes,
  collectCardCategories,
  collectOracleTags,
  collectSetCodes,
  filterCards,
  isTagFilterActive,
  untaggedAddedCardNames,
} from './card-filters'
import type { ExtraExportFormat } from './ExportMenu'
import type { GroupByOption } from './list-page-options'
import { shareListsExcluding, useShareFilterContext, type ShareListsForPage } from './list-shares'
import { usePublicPriceControls } from './PriceControls'
import {
  sellableFromCardData,
  selectionToCartCsv,
  type SellableCard,
  type SellValueSummary,
} from './sell-value'
import { useCardFilters, type CardFiltersControl } from './useCardFilters'
import { listViewOverridesOf, type ListViewDefaults, type ListViewState } from './list-view-url'
import { LinkedViewContext, useListViewUrlSync } from './useListViewUrlSync'
import { useReadCardMenu, type UseReadCardMenuResult } from './useReadCardMenu'
import { createSellSummary, useSellMode, type UseSellModeResult } from './useSellMode'
import { useToolbarState, type UseToolbarStateResult } from './useToolbarState'
import type { PriceRefresh } from './usePriceRefresh'

/** Two grouping options with the same value and label key. */
const sameGroupByOption = sameFields<GroupByOption>({ value: Object.is, label: Object.is })

/**
 * The one list a page shows: its type, its current name and its slug. The page
 * builds it once and hands it to both its selection and {@link useListPage}.
 */
export type ListPageList = SelectionListSource & {
  /** The page's slug, when it has one. Reactive: the page is mounted per list; a rename reaches it here. */
  slug: Accessor<string | undefined>
}

/**
 * The vocabulary this page's toolbar offers. `sortBys` is read on each run of
 * the offered sorts (which follow sell mode and pricing), so it must follow
 * from the page's *kind*, not from data arriving later. `groupByOptionsFor` is
 * a function, called while the page is built and again whenever sell mode
 * changes, which lets the flat pages close over a reactive `hasSections()`.
 */
export type ListPageOptions<G extends GroupBy> = {
  /** The group-by choices, given whether sell mode is on. */
  groupByOptionsFor: (sellMode: boolean) => readonly GroupByOption<G>[]
  /** The sort fields this page offers, in order, before sell mode's are folded in. */
  sortBys: readonly SortBy[]
  /** Relabels a sort field in this page's context (the combined view's `file-order`). */
  sortByOverrides?: Partial<Record<SortBy, SortByMessageKey>>
  /**
   * The label chips the filter row offers, and the `labels=` values a link may
   * name. An accessor: the combined view's chips follow its list *set*, which
   * changes without a remount, and a label it does not offer is ignored where
   * the filters are read.
   */
  availableLabels: Accessor<readonly CardLabelSelection[]>
  /**
   * The page's default group and sort for this mount: what the toolbar starts
   * from when the link names none, what a grouping or sort the page cannot
   * apply falls back to, and what stays out of the link. An accessor over a
   * value that does not change while the page is mounted (a constant, or a
   * memo latched on the data the page opened with).
   */
  defaults: Accessor<ListViewDefaults<G>>
  /** The page has extras sections and the Hide Extras toggle (decks). */
  showHideExtras?: boolean
}

/**
 * Cards counting toward the page's money figures that are not in
 * {@link ListPageConfig.filterSource} — a deck's commander (pinned; the filters
 * never touch the deck's identity) and its sideboard (filtered, rendered apart).
 */
export type ListPageValuedCards<C extends CardData> = {
  /** Cards the filters never touch. */
  pinned?: Accessor<C[]>
  /** Cards filtered like the main view, exposed back as `filteredAlso`. */
  alsoFiltered?: Accessor<C[]>
}

export type ListPageConfig<G extends GroupBy, C extends CardData> = {
  /** The selection the page's tiles toggle. The page creates it. */
  selection: CardSelectionControl
  /**
   * The one list this page shows; absent on a multi-list surface, which has no
   * slug for the share filters or card-nav to key on.
   */
  list?: ListPageList
  options: ListPageOptions<G>
  /**
   * The page's whole card list. A thunk, never a pre-computed array: sell mode
   * takes it deferred, and it is re-read after an in-session price update.
   */
  cards: Accessor<C[]>
  /** What the filters and the grouping narrow; defaults to {@link cards}. */
  filterSource?: Accessor<C[]>
  /** Cards outside `filterSource` that still count toward the page's totals. */
  valued?: ListPageValuedCards<C>
  /**
   * Whether a card makes a total it is in an estimate; defaults to
   * {@link isEstimatedPrice}, and to never on a list type that does not
   * estimate (`listTypeEstimatesPrices`). The combined view scopes it per card.
   */
  isEstimatedPrice?: (card: C) => boolean
  /** Section names in display order, for section grouping. */
  sectionOrder: Accessor<string[]>
  /**
   * The list's category vocabulary, in its sidecar order — the heading order for
   * the two category groupings and the filter row's option order. Empty (or
   * absent) on a page with none; the combined view passes nothing.
   */
  categoryOrder?: Accessor<readonly CardCategory[]>
  /** The on-settled seed of the session card cache from this page's baked data. */
  seed?: () => void
  currency: Accessor<PriceCurrency>
  /** The build's price date (ISO), anchoring the price-staleness notice; the combined view has none. */
  pricesDate?: Accessor<string | undefined>
  /** Whether the site was built with sell mode on. */
  enableSellMode: Accessor<boolean>
  /** Quotes baked into the list's data, when it has any. Read only to explain a page without buylist prices. */
  bakedBuylist: Accessor<BakedBuylist | undefined>
  /**
   * The printings the page shows, for a deployment that quotes on demand:
   * from the list's lines and the cards they resolve to, before any price.
   * Declared above this hook's call, like the card memos.
   */
  quotable: Accessor<readonly BuylistQuoteRequest[]>
  /** Every list on the site, for the share filters; the page drops itself. */
  shareLists: Accessor<readonly NamedListRef[] | undefined>
  /** Names added in this session, for the tag-filter warning. */
  addedCardNames?: Accessor<string[] | undefined>
  /** The open editor's bulk-edit bundle, when the page is in edit mode. */
  bulkEdit?: Accessor<BulkEditBundle | undefined>
}

/**
 * The toolbar reads and writes `ListPageShell` wires up, with the page's
 * group-by union erased so the shell needs no type parameter. The plain state
 * passes through from {@link useToolbarState}; the derived parts are added here.
 */
export type ListPageToolbarView = Pick<
  UseToolbarStateResult<string>,
  | 'viewMode'
  | 'setViewMode'
  | 'cardSize'
  | 'setCardSize'
  | 'groupBy'
  | 'sortLayers'
  | 'setSortLayers'
  | 'reverseGroups'
  | 'setReverseGroups'
  | 'priceGroupStrategy'
  | 'setPriceGroupStrategy'
> & {
  /** Narrower than the toolbar's own setter: the shell only ever names a value. */
  setGroupBy: (value: string) => void
  /** The dropdown's options with their labels rendered in the active locale. */
  groupByOptions: Accessor<SelectOption[]>
  sortByOptions: Accessor<SelectOption<SortBy>[]>
  /** Lowercase set codes present in the list, for the set filter autocomplete. */
  setCodeOptions: Accessor<string[]>
  cardTypeOptions: Accessor<string[]>
  oracleTagOptions: Accessor<string[]>
  artTagOptions: Accessor<string[]>
  /** The category names present on this page, in the list's vocabulary order. */
  categoryOptions: Accessor<string[]>
  /** The owner's card tags present on this page, distinct and display-collated. */
  tagOptions: Accessor<string[]>
  availableLabels: Accessor<readonly CardLabelSelection[]>
  /** The share filters' other lists — never this page's own. */
  shareLists: Accessor<readonly NamedListRef[]>
  /** `--card-width` for the card-sections grid. */
  cardWidth: Accessor<number>
  /**
   * The page has extras sections and offers the Hide Extras toggle (decks).
   * Fixed for the page's life.
   */
  showHideExtras: boolean
}

/**
 * The card-type-independent state `ListPageShell` renders. Split out of
 * {@link ListPageState} so the shell needs no type parameters — a generic Solid
 * component buys nothing here and costs a render-callback contract.
 */
export type ListPageChrome = {
  selection: CardSelectionControl
  editActions: Accessor<SelectionEditActions | undefined>
  filters: CardFiltersControl
  sell: UseSellModeResult
  prices: PriceRefresh
  tooltip: UseTooltipResult
  readMenu: UseReadCardMenuResult
  toolbar: ListPageToolbarView
  /** The visible cards' total, plus `pinned` and `alsoFiltered`. */
  filteredTotalPrice: Accessor<number>
  /** Whether {@link filteredTotalPrice} is an estimate (see `ListPageState.priceEstimated`). */
  filteredPriceEstimated: Accessor<boolean>
  filteredSellSummary: Accessor<SellValueSummary>
  /** The buyer's cart export, offered beside the ordinary formats in sell mode. */
  cartExportFormats: Accessor<ExtraExportFormat[]>
  /** Session-added cards carrying no tags, for the tag-filter warning. */
  untaggedAddedNames: Accessor<string[]>
  showChangelog: Accessor<boolean>
  setShowChangelog: Setter<boolean>
}

/**
 * What a page reads back. The group-by union survives inside the hook (the
 * grouping in force and the defaults keep it) and is erased here, so a page needs no argument.
 */
export type ListPageState<C extends CardData> = ListPageChrome & {
  /** The filtered main view — what the grouped sections render. */
  filteredCards: Accessor<C[]>
  /** {@link ListPageValuedCards.alsoFiltered}, filtered the same way. */
  filteredAlso: Accessor<C[]>
  cardGroups: Accessor<CardGroup<C>[]>
  /** Apply the page's live filters (and share context) to any card list. */
  filterVisible: <T extends CardData>(cards: T[]) => T[]
  /** Whether a total over `cards` is an estimate, by the page's `isEstimatedPrice`. */
  priceEstimated: (cards: readonly C[]) => boolean
}

export function useListPage<G extends GroupBy, C extends CardData>(
  config: ListPageConfig<G, C>,
): ListPageState<C> {
  const t = useT()
  const pricing = usePricing()
  const selectionStore = useContext(CardSelectionContext)
  const selection = config.selection
  // Offer this page's selection as the "Selected Cards" dialog's current-list scope.
  selectionStore.registerPage(selection)
  const editActions = createMemo(() => {
    const bulk = config.bulkEdit?.()
    return bulk ? buildSelectionEditActions(bulk, selection) : undefined
  })
  // This page's own list, or null on a multi-list surface (the combined view).
  const listRef = (): CombinedListRef | null => {
    const list = config.list
    const slug = list?.slug()
    return list && slug ? { type: list.kind, slug } : null
  }
  // The share filters never offer the page's own list — a card trivially
  // "shares" with the list it is on.
  const shareRefs = createMemo<ShareListsForPage | undefined>(() => {
    const ref = listRef()
    return ref ? shareListsExcluding(config.shareLists(), ref) : undefined
  })
  const address = useContext(ViewAddressContext)
  // The page's own list as a share key, or undefined on a multi-list surface.
  const ownShareKey = createMemo(() => shareRefs()?.selfKey)
  const sell = useSellMode({
    supported: config.enableSellMode,
    baked: config.bakedBuylist,
    // Read by the notice alone, which feeds nothing the cards read.
    hasCards: () => config.cards().length > 0,
    quotable: config.quotable,
    selected: selection.selected,
    onLeave: () => leaveSellMode(),
  })
  // Whether this page keeps its view in the address bar. It follows from where
  // the page is mounted (the public read views), never from data.
  const linkedView = useContext(LinkedViewContext)
  // The view the page's link carries, as written: what this page cannot apply
  // is ignored where the state is read, so nothing is validated here.
  const linked = linkedView ? listViewOverridesOf(address.query()) : undefined
  // A property of the list type: fixed for the page's life.
  const offersExtras = config.options.showHideExtras === true
  const toolbar = useToolbarState<GroupBy>(config.options.defaults, linked)
  const cardFilters = useCardFilters(linked?.filters, () => ({
    sell: sell.active(),
    prices: pricing.view.enabled(),
    labels: config.options.availableLabels(),
    ownShareKey: ownShareKey(),
    extras: offersExtras,
  }))
  // What the page offers now: sell mode's groupings and sort fields while it
  // is on, and the price ones only while the site displays prices. The
  // dropdowns, the grouping and sort in force and `setGroupBy` all read these.
  const offeredGroupBys = createMemo(
    () =>
      offeredGroupByOptions(
        config.options.groupByOptionsFor(sell.active()),
        pricing.view.enabled(),
      ),
    { equals: (a, b) => sameItems(a, b, sameGroupByOption) },
  )
  const offeredSorts = createMemo(
    () => offeredSortBys(config.options.sortBys, sell.active(), pricing.view.enabled()),
    { equals: sameItems },
  )
  const groupBy = createMemo<G>(() =>
    availableGroupBy(
      toolbar.groupBy(),
      { groupBys: offeredGroupBys().map((o) => o.value) },
      config.options.defaults().groupBy,
    ),
  )
  const sortLayers = createMemo(
    () =>
      availableSortLayers(
        toolbar.sortLayers(),
        { sortBys: offeredSorts() },
        config.options.defaults().sortBy,
      ),
    { equals: sameSortLayers },
  )
  // The user's exit from sell mode. Its controls go away with the toggle, so
  // what they set is cleared in the click. (A withdrawn offer clears nothing:
  // the stranded values are ignored where they are read, and apply again if the
  // user turns sell mode back on.)
  const leaveSellMode = (): void => {
    cardFilters.update({ onBuylist: [], buylistPrice: null })
    if (isSellGroupBy(toolbar.groupBy()))
      toolbar.setGroupBy(() => config.options.defaults().groupBy)
    toolbar.setSortLayers(replaceSellSortLayers(toolbar.sortLayers()))
  }
  useListViewUrlSync({
    enabled: linkedView,
    defaults: config.options.defaults,
    state: (): ListViewState => ({
      viewMode: toolbar.viewMode(),
      cardSize: toolbar.cardSize(),
      groupBy: groupBy(),
      sortLayers: sortLayers(),
      reverseGroups: toolbar.reverseGroups(),
      priceGroupStrategy: toolbar.priceGroupStrategy(),
      // False on a page that does not offer sell mode, so its link never gains a `sell=` it cannot honour.
      sellMode: sell.active(),
      buyer: pricing.sell.buyer(),
      // Only an explicit choice is shareable: sell mode's courtesy default is
      // reproduced on the recipient's side by `sell=1` itself, and writing it
      // here would promote it to an explicit pick when the link is opened.
      ...(pricing.view.explicit() ? { priceSource: pricing.view.store() } : {}),
      filters: cardFilters.everyField(),
    }),
  })
  const shareContext = useShareFilterContext(cardFilters)
  const otherShareLists = (): readonly NamedListRef[] =>
    shareRefs()?.others ?? config.shareLists() ?? []
  // A plain accessor: rebuilding a short array on read costs nothing.
  const groupByOptions = (): SelectOption[] =>
    offeredGroupBys().map((o) => ({ value: o.value, label: t(o.label) }))
  const [showChangelog, setShowChangelog] = createSignal(false)

  const tooltip = useTooltip()
  // Read-mode ⋯ menu (cross-list lookups only); edit mode uses the editor's own menu.
  const readMenu = useReadCardMenu()

  // Seed the session cache so the card search and trade page reuse this list's
  // baked data instead of re-fetching from Scryfall.
  onSettled(() => config.seed?.())

  // Wired for every render, shown only when the page opts in via
  // `enablePriceRefresh` (the public site, read-only or editing).
  const prices = usePublicPriceControls({ cards: config.cards, pricesDate: config.pricesDate })

  // Scroll to a cross-list nav target ("Find Other Printings") once cards render.
  useCardNavScroll(listRef, () => config.cards().length > 0)

  // Gated by content: the cards are rebuilt on every price change, quote
  // landing and edit, which rarely changes which sets, types or tags are present.
  const setCodeOptions = createMemo(() => collectSetCodes(config.cards()), { equals: sameItems })
  const cardTypeOptions = createMemo(() => collectCardTypes(config.cards()), {
    equals: sameItems,
  })
  const oracleTagOptions = createMemo(() => collectOracleTags(config.cards()), {
    equals: sameItems,
  })
  const artTagOptions = createMemo(() => collectArtTags(config.cards()), { equals: sameItems })
  const categoryOptions = createMemo(
    () => collectCardCategories(config.cards(), config.categoryOrder?.() ?? []),
    { equals: sameItems },
  )
  const tagOptions = createMemo(() => tagSuggestions(config.cards()), { equals: sameItems })
  const untaggedAddedNames = createMemo(
    () =>
      isTagFilterActive(cardFilters.filters)
        ? untaggedAddedCardNames(config.cards(), config.addedCardNames?.() ?? [])
        : [],
    { equals: sameItems },
  )

  const filterVisible = <T extends CardData>(cards: T[]): T[] =>
    filterCards(cards, cardFilters.filters, shareContext())

  const filterSource = (): C[] => (config.filterSource ?? config.cards)()
  // Gated by content: a filter change that leaves the same cards visible
  // regroups nothing, and an empty sideboard answers an equal `[]`.
  const filteredCards = createMemo(() => filterVisible(filterSource()), { equals: sameItems })
  const filteredAlso = createMemo(
    () => {
      const also = config.valued?.alsoFiltered
      return also ? filterVisible(also()) : []
    },
    { equals: sameItems },
  )
  // Everything the page's money figures cover, in display order. A page pinning
  // and valuing nothing extra — every flat list — gets `filteredCards()` back by
  // identity, so a keystroke in the name filter does not rebuild the list twice.
  const valuedCards = createMemo((): C[] => {
    const pinned = config.valued?.pinned?.() ?? []
    const also = filteredAlso()
    if (pinned.length === 0 && also.length === 0) return filteredCards()
    return [...pinned, ...filteredCards(), ...also]
  })
  const filteredTotalPrice = createMemo(() => groupTotalPrice(valuedCards()))
  const list = config.list
  const estimatedCard =
    config.isEstimatedPrice ??
    (list && !listTypeEstimatesPrices(list.kind) ? () => false : isEstimatedPrice)
  const priceEstimated = (cards: readonly C[]): boolean => cards.some(estimatedCard)
  const filteredPriceEstimated = createMemo(() => priceEstimated(valuedCards()))

  // A plain function, not a memo: the summary below skips it entirely while sell
  // mode is off, where a memo would map the whole list on every filter change.
  // The header's buylist total and the cart export both read it, so the figure
  // always covers exactly the cards the export ships.
  const filteredSellables = (): SellableCard[] => valuedCards().map(sellableFromCardData)
  const filteredSellSummary = createSellSummary(pricing.reads, sell.active, filteredSellables)

  // The buyer's cart for the *visible* list: the filter is part of what the user
  // is looking at, so a filtered view exports the filtered cards.
  const cartExportFormats = createMemo((): ExtraExportFormat[] => {
    const buyer = pricing.sell.cartBuyer()
    if (!buyer) return []
    return [
      {
        label: t('site.export.buyerCart', { buyer: buyerName(buyer) }),
        extension: 'csv',
        mime: 'text/csv',
        serialize: () => {
          const cart = selectionToCartCsv(pricing.reads, filteredSellables())
          return { content: cart.csv, warnings: cart.warnings.map(cartWarningRef) }
        },
      },
    ]
  })

  const cardGroups = createMemo((): CardGroup<C>[] =>
    groupAndSortCards(
      filteredCards(),
      groupBy(),
      sortLayers(),
      config.sectionOrder(),
      toolbar.priceGroupStrategy(),
      config.currency(),
      toolbar.reverseGroups(),
      config.categoryOrder?.() ?? [],
    ),
  )

  // Spread, not field-by-field: the toolbar's object is accessors and setters,
  // safe to pass through unchanged; the type above is what the shell may read.
  const toolbarView: ListPageToolbarView = {
    ...toolbar,
    // After the spread: the shell and the pages read the grouping and sort in force.
    groupBy,
    sortLayers,
    // Looked up rather than cast: the shell hands the toolbar a plain string, and
    // a value this page does not offer must not become its group-by.
    setGroupBy: (value) => {
      const option = offeredGroupBys().find((o) => o.value === value)
      if (option) toolbar.setGroupBy(() => option.value)
    },
    groupByOptions,
    sortByOptions: () => sortByOptions(offeredSorts(), config.options.sortByOverrides),
    setCodeOptions,
    cardTypeOptions,
    oracleTagOptions,
    artTagOptions,
    categoryOptions,
    tagOptions,
    availableLabels: config.options.availableLabels,
    shareLists: otherShareLists,
    cardWidth: () => CARD_SIZE_WIDTHS[toolbar.cardSize()],
    showHideExtras: offersExtras,
  }

  return {
    selection,
    editActions,
    filters: cardFilters,
    sell,
    prices,
    tooltip,
    readMenu,
    toolbar: toolbarView,
    filteredTotalPrice,
    filteredPriceEstimated,
    priceEstimated,
    filteredSellSummary,
    cartExportFormats,
    untaggedAddedNames,
    showChangelog,
    setShowChangelog,
    filteredCards,
    filteredAlso,
    cardGroups,
    filterVisible,
  }
}
