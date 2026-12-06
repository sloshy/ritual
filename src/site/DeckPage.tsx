import type { BuylistQuoteRequest } from '../buylist'
import { buylistFieldsFor, quoteRequestsFor, type QuotableRow } from '../list-view/buylist-quotes'
import type { SellModeProps } from '../list-view/sell-mode'
import { useListCategories } from './list-categories'
import type { Component } from 'solid-js'
import { createSignal, createMemo, createEffect, For, Show, useContext } from 'solid-js'
import { CardItem } from './CardItem'
import { SessionCacheContext } from '../list-view/session-cache'
import { normalizeCardName } from '../card/term-match'
import { useI18n, useT, useTSegments } from '../ui/i18n'
import type { Card } from '../card/card'
import type { ScryfallCard } from '../scryfall/types'
import type { Finish } from '../card/finish-condition'
import type { CardContextInfo } from '../list-view/card-context'
import type { BakedDeckCard, BakedDeckData, CardKingdomCards } from '../list/site-data'
import { sourceCards } from '../list-view/source-cards'
import {
  cardLabelsDisplay,
  effectiveLabels,
  labelFiltersFor,
  type CardLabel,
  type CardLabelSelection,
} from '../card/card-labels'
import {
  cardPricelessReason,
  isPricelessCard,
  pricelessFacts,
  pricelessMarkerText,
} from '../list-view/priceless'
import type { MetaEntry } from '../list-view/meta-entry'
import { finishName, rarityName } from '../list-view/printing-display'
import { findPrinting, hasSpecificPrinting } from '../card/card-printing'
import { languageLabel, storedLanguage } from '../card/card-language'
import { ListDescription } from './ListDescription'
import type { PriceCurrency } from '../pricing/price-currency'
import { formatPrice } from '../pricing/price-currency'
import { TotalPriceMessage } from './TotalPrice'
import { sitePriceForEntry, type PricedEntryTokens } from '../list-view/price-view'
import { usePricing } from '../list-view/pricing'
import {
  type GroupBy,
  type SortBy,
  type CardData,
  groupTotalPrice,
} from '../list-view/card-sorting'
import { deckGroupByOptions } from './list-page-options'
import { deckPrimerHash, partitionDeckCards } from './deck-page-logic'
import {
  boardSectionKey,
  groupDeckBoardsByCategory,
  isCategoryGroupBy,
  type DeckBoardCards,
  type DeckBoardGroup,
} from './deck-category-groups'
import { MAIN_BOARD } from '../list/deck'
import { CardModal } from '../list-view/CardModal'
import { ListPageShell, type ListPageChangelog, type ListPageExport } from './ListPageShell'
import type { ListPageCommonProps } from './list-page-props'
import { useListPage, type ListPageList } from './useListPage'
import { TradePrintingPicker } from './TradePrintingPicker'
import { TradeBoardContext } from './trade-store'
import { addAndToast, addPickedPrintingToTrade } from './useSelectionTrade'
import type { TradeSearchEntry } from './trade-entries'
import { resolveCardPreview } from '../card/image-sources'
import { CardSection } from './CardSection'
import { printingKey } from '../card/printing-key'
import { PrimerRenderer, buildToc } from './PrimerRenderer'
import type { PrimerHeading } from '../list/primer-parser'
import { hasViewAddress, ViewAddressContext } from './routing'
import {
  selectionMoveCarry,
  useCardSelection,
  type SelectedCard,
} from '../list-view/useCardSelection'
import type { DeckBulkEditBundle } from '../list-view/selection-edit-actions'
import type { ExportFormat } from './ExportMenu'
import {
  canonicalSectionName,
  COMMANDER_SECTION,
  isCommanderSection,
  isExtraSection,
  isSideboardSection,
  sectionNameParam,
} from '../list/deck-format'
import { deckToExportText, deckToMarkdown } from '../list/deck-text'
import { deckToCsv } from '../list/list-export'

type DeckTradePicker = { cardName: string; printings: ScryfallCard[]; deckEntry: Card }

/**
 * The label chips a deck's filter row offers, and the `labels=` values a shared
 * URL may name here. Derived from the vocabulary (decks carry `proxy` alone),
 * so the row cannot drift from what a deck line can actually hold — and known
 * synchronously, which is what the frame's URL sync needs at setup.
 */
const DECK_LABEL_FILTERS: readonly CardLabelSelection[] = labelFiltersFor('deck')

// The sort fields this page offers, in order: its toolbar's dropdown, and the
// fields a link's sort may name here (any other is ignored where the sort is read).
const DECK_SORT_BYS: readonly SortBy[] = [
  'name',
  'cmc',
  'price',
  'color-identity',
  'edhrec',
  'tags',
  'category',
]

export interface DeckPageProps extends SellModeProps, ListPageCommonProps {
  deck: BakedDeckData
  /**
   * The deck's default card labels from its front matter; a line's own labels
   * override adjusts it (`effectiveLabels`). Decks accept `proxy` alone.
   */
  listLabels?: readonly CardLabel[]
  lowestPriceCards?: Record<string, ScryfallCard | null>
  lowestPriceCardsEur?: Record<string, ScryfallCard | null>
  lowestPriceCardsTix?: Record<string, ScryfallCard | null>
  /** Card Kingdom's own printing picks, read while the USD source is Card Kingdom. */
  cardsCardKingdom?: CardKingdomCards
  lowestPriceCardsCardKingdom?: CardKingdomCards
  /**
   * Tiles are keyed by card *name*, not printing: a deck shows one tile per
   * name, so the modal opens on the name rather than a `set:cn` key.
   */
  modalCardName: string | null
  onOpenModal: (cardName: string) => void
  missingCards?: Partial<Record<PriceCurrency, string[]>>
  slug: string
  primerOpen?: boolean
  sectionId?: string
  onCardIncrement?: (cardName: string, cardId: number | undefined) => void
  onCardDecrement?: (cardName: string, cardId: number | undefined) => void
  /** When provided (edit mode), enables bulk edit actions in the multi-select menu. */
  bulkEdit?: DeckBulkEditBundle
}

export const DeckPage: Component<DeckPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const tradeBoard = useContext(TradeBoardContext)
  const t = useT()
  const tSegments = useTSegments()
  const { locale } = useI18n()
  const pricing = usePricing()

  const [lowestPriceRequested, setLowestPriceRequested] = createSignal(false)
  /**
   * "Lowest Price" re-targets every entry at the cheapest printing of its card,
   * which is the opposite of what editing does — the edit surface acts on the
   * printing each entry actually names (change-printing, per-printing quantity).
   * Editing therefore forces the view back to the real printings and locks the
   * toggle out rather than silently letting the two fight.
   */
  const lowestPrice = (): boolean => !props.editMode && lowestPriceRequested()
  const [missingCardsExpanded, setMissingCardsExpanded] = createSignal(false)

  const [deckTradePicker, setDeckTradePicker] = createSignal<DeckTradePicker | null>(null)

  /** A line's effective labels: its own override applied to the deck's front-matter default. */
  const entryLabels = (entry: BakedDeckCard): CardLabel[] =>
    effectiveLabels(entry.labels, props.listLabels)

  // Build a fileOrder → original Card entry lookup for trade support.
  // Mirrors the order counter in allCards() so indices align.
  const deckEntryByOrder = createMemo(() => {
    const map = new Map<number, BakedDeckCard>()
    let order = 0
    for (const section of props.deck.sections) {
      for (const entry of section.cards) {
        map.set(order++, entry)
      }
    }
    return map
  })

  // First-occurrence name lookup used for the modal's "Add to Trade" button.
  const deckEntryByName = createMemo(() => {
    const map = new Map<string, BakedDeckCard>()
    for (const section of props.deck.sections) {
      for (const entry of section.cards) {
        if (!map.has(entry.name)) map.set(entry.name, entry)
      }
    }
    return map
  })

  const buildDeckSearchEntry = (
    cardName: string,
    entry: BakedDeckCard,
    scryfallCard: ScryfallCard | null,
    maxQty: number,
  ): TradeSearchEntry => ({
    name: cardName,
    nameKey: normalizeCardName(cardName),
    set: entry.set?.toLowerCase(),
    collectorNumber: entry.collectorNumber,
    finish: entry.finish,
    labels: entryLabels(entry),
    tags: entry.tags,
    // The board shows the real printing — it is the card being handed over —
    // but a proxy and a custom-art copy carry no price, so the rule has to
    // travel with the row or it is valued at the printing's retail.
    customArt: entry.customArt,
    hasCustomArt: entry.hasCustomArt,
    scryfallCard,
    sourceName: props.deck.name,
    sourceKind: 'deck',
    maxQty,
    cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
  })

  const handleDeckAddToTrade = (c: CardData, deckEntry: Card) => {
    if (!hasSpecificPrinting(deckEntry)) {
      setDeckTradePicker({
        cardName: c.name,
        printings: props.printings[c.name] ?? [],
        deckEntry,
      })
      return
    }
    const entry = buildDeckSearchEntry(c.name, deckEntry, c.card, c.quantity)
    addAndToast(tradeBoard, entry, props.useScryfallImgUrls ?? false)
  }

  const handleDeckTradePickerSelect = (printing: ScryfallCard, finish: Finish) => {
    const picker = deckTradePicker()
    if (!picker) return
    setDeckTradePicker(null)
    addPickedPrintingToTrade(tradeBoard, printing, finish, {
      sourceName: props.deck.name,
      sourceKind: 'deck',
      maxQty: picker.deckEntry.quantity ?? 1,
      cardIds: picker.deckEntry.cardId !== undefined ? [picker.deckEntry.cardId] : [],
      useScryfallImgUrls: props.useScryfallImgUrls ?? false,
    })
  }

  const isDeckCardAddDisabled = (c: CardData, deckEntry: Card): boolean => {
    const entry = buildDeckSearchEntry(c.name, deckEntry, c.card, c.quantity)
    return !tradeBoard.left.canAddMore(entry)
  }

  // The line whose tile opened the modal, so a deck holding two lines of one
  // name (two pinned arts, a main and a sideboard copy) shows the one clicked.
  // A deep link or the primer opens by name alone and falls back to the first.
  const [modalOrder, setModalOrder] = createSignal<number | undefined>()
  const modalDeckEntry = createMemo(() => {
    const name = props.modalCardName
    if (!name) return undefined
    const order = modalOrder()
    const clicked = order === undefined ? undefined : deckEntryByOrder().get(order)
    return clicked?.name === name ? clicked : deckEntryByName().get(name)
  })

  // Active card map based on lowest price toggle, currency, and USD source. The
  // store that priced a printing is the store that gets to pick it: under Card
  // Kingdom both the default and the cheapest pick come from CK's catalog, or
  // the tile would show a printing CK never stocked and price it at nothing.
  const activeCards = createMemo(() => {
    if (lowestPrice()) {
      if (props.currency === 'eur' && props.lowestPriceCardsEur) return props.lowestPriceCardsEur
      if (props.currency === 'tix' && props.lowestPriceCardsTix) return props.lowestPriceCardsTix
      if (props.lowestPriceCards) {
        return sourceCards({
          cards: props.lowestPriceCards,
          cardKingdom: props.lowestPriceCardsCardKingdom,
          currency: props.currency,
          usdSource: pricing.reads.usdSource(),
        })
      }
    }
    return sourceCards({
      cards: props.cards,
      cardKingdom: props.cardsCardKingdom,
      currency: props.currency,
      usdSource: pricing.reads.usdSource(),
    })
  })

  const hasLowestPriceCards = createMemo(() =>
    Boolean(
      props.lowestPriceCards ||
      props.lowestPriceCardsEur ||
      props.lowestPriceCardsTix ||
      props.lowestPriceCardsCardKingdom,
    ),
  )

  // Resolve the ScryfallCard to display for a deck entry. Each entry resolves its
  // own printing from the card's full printing list, so two entries of the same
  // card with different set/collector numbers render distinct art and price. The
  // "Lowest Price" toggle intentionally ignores the entry's printing (it shows
  // the cheapest printing per card name); name-only entries fall back to the
  // representative card.
  /**
   * The tokens a line is priced by. Under Lowest Price the tile shows the
   * name's cheapest printing rather than the line's pin, and a finish is a claim
   * about the pinned printing, so it does not carry over.
   */
  const pricedTokens = (entry: Card): PricedEntryTokens =>
    lowestPrice() ? { language: entry.language } : entry

  const resolveEntryCard = (entry: Card): ScryfallCard | null => {
    if (!lowestPrice() && hasSpecificPrinting(entry)) {
      const match = findPrinting(props.printings[entry.name], entry.set, entry.collectorNumber)
      if (match) return sessionCache.overlaid()(match)
    }
    return sessionCache.overlaid()(activeCards()[entry.name] ?? null)
  }

  // A line as the quote rule sees it: the same row asks for its quote and reads it.
  const quoteRowOf = (entry: BakedDeckCard): QuotableRow => ({
    card: resolveEntryCard(entry),
    finish: entry.finish,
    language: storedLanguage(entry.language),
    priceless: pricelessFacts(entry, entryLabels(entry)),
  })

  const handleModalAddToTrade = () => {
    const cardName = props.modalCardName
    const entry = modalDeckEntry()
    if (!cardName || !entry) return
    if (!hasSpecificPrinting(entry)) {
      props.onCloseModal()
      setDeckTradePicker({
        cardName,
        printings: props.printings[cardName] ?? [],
        deckEntry: entry,
      })
      return
    }
    // The printing the modal shows, which is the one the tile's own Add sends.
    const searchEntry = buildDeckSearchEntry(cardName, entry, modalCard(), entry.quantity)
    addAndToast(tradeBoard, searchEntry, props.useScryfallImgUrls ?? false)
  }

  const modalAddToTradeDisabled = createMemo(() => {
    const cardName = props.modalCardName
    const entry = modalDeckEntry()
    if (!cardName || !entry) return true
    if (!hasSpecificPrinting(entry)) return false // picker will handle
    const searchEntry = buildDeckSearchEntry(cardName, entry, modalCard(), entry.quantity)
    return !tradeBoard.left.canAddMore(searchEntry)
  })

  // Missing cards for current currency
  const currentMissingCards = createMemo(() => {
    if (!props.missingCards) return []
    return props.missingCards[props.currency] ?? []
  })

  // Build flat card list with metadata
  // Resolved from the list's own record rather than read off the entry: the
  // editing panes carry no baked categories on their card data and pass the live
  // record instead. See `useListCategories`.
  const { categoriesFor, categoriesField } = useListCategories(() => props.categories)

  const allCards = createMemo((): CardData[] => {
    const result: CardData[] = []
    let order = 0
    for (const section of props.deck.sections) {
      for (const entry of section.cards) {
        const row = quoteRowOf(entry)
        const card = row.card
        const labels = entryLabels(entry)
        result.push({
          name: entry.name,
          quantity: entry.quantity,
          cmc: card?.cmc ?? 0,
          edhrec: card?.edhrec_rank ?? 999999,
          // A proxy is not a real card, and a copy wearing custom art is not the
          // printing a price would be for: neither carries a price in any
          // currency — the same rule the bake and the price report apply.
          price:
            card && !isPricelessCard(pricelessFacts(entry, labels))
              ? sitePriceForEntry(pricing.reads, card, pricedTokens(entry), props.currency)
              : 0,
          type: card?.type_line ?? '',
          section: section.name,
          fileOrder: order++,
          setCode: card?.set ?? '',
          colorIdentity: card?.color_identity ?? [],
          hasPrinting: hasSpecificPrinting(entry),
          pinnedPrintingKey: hasSpecificPrinting(entry)
            ? printingKey(entry.set, entry.collectorNumber)
            : undefined,
          oracleTags: card?.oracleTags ?? [],
          artTags: card?.artTags ?? [],
          labels,
          tags: entry.tags,
          ...categoriesField(entry.name),
          customArt: entry.customArt,
          hasCustomArt: entry.hasCustomArt,
          finish: entry.finish,
          language: row.language,
          ...buylistFieldsFor(pricing.reads, row),
          card,
        })
      }
    }
    return result
  })

  const sectionOrder = createMemo(() => {
    return props.deck.sections.map((s) => s.name)
  })

  // Partition all cards into categories in a single O(n) pass so we avoid
  // re-scanning allCards separately for commander, sideboard, extras, and
  // mainboard.  cardGroups can then depend on mainboardCards rather than
  // allCards, so toolbar changes (groupBy, sortBy…) no longer re-trigger the
  // categorisation step.
  const partitioned = createMemo(() => partitionDeckCards(allCards()))

  // Deck price = mainboard + commander + sideboard only
  const mainAndSideboardCards = createMemo(() => {
    const p = partitioned()
    return [...p.commanderCards, ...p.mainboardCards, ...p.sideboardCards]
  })

  const totalPrice = createMemo(() => {
    return groupTotalPrice(mainAndSideboardCards())
  })

  // Extras price (maybeboard, tokens)
  const extrasPrice = createMemo(() => {
    return groupTotalPrice(partitioned().extraCards)
  })

  const list: ListPageList = { kind: 'deck', name: () => props.deck.name, slug: () => props.slug }
  const selection = useCardSelection(list)
  // The printings this page shows, for a deployment that quotes on demand.
  const quotable = (): BuylistQuoteRequest[] =>
    quoteRequestsFor(props.deck.sections.flatMap((section) => section.cards.map(quoteRowOf)))
  const page = useListPage<GroupBy, CardData>({
    selection,
    list,
    options: {
      groupByOptionsFor: deckGroupByOptions,
      sortBys: DECK_SORT_BYS,
      availableLabels: () => DECK_LABEL_FILTERS,
      defaults: { groupBy: 'type', sortBy: 'name' },
    },
    cards: allCards,
    // The commander is the deck's identity, and the sideboard and extras render
    // in their own sections, so only the mainboard is filtered and grouped.
    filterSource: () => partitioned().mainboardCards,
    // Deck price = commander + mainboard + sideboard; extras are excluded.
    valued: {
      pinned: () => partitioned().commanderCards,
      alsoFiltered: () => partitioned().sideboardCards,
    },
    sectionOrder,
    categoryOrder: () => props.categories?.order ?? [],
    seed: () => {
      sessionCache.seedCards(props.cards)
      sessionCache.seedPrintings(props.printings)
      if (props.lowestPriceCards) sessionCache.seedCards(props.lowestPriceCards)
      if (props.lowestPriceCardsEur) sessionCache.seedCards(props.lowestPriceCardsEur)
      if (props.lowestPriceCardsTix) sessionCache.seedCards(props.lowestPriceCardsTix)
      if (props.cardsCardKingdom) sessionCache.seedCards(props.cardsCardKingdom)
      if (props.lowestPriceCardsCardKingdom)
        sessionCache.seedCards(props.lowestPriceCardsCardKingdom)
    },
    currency: () => props.currency,
    pricesDate: () => props.pricesDate,
    enableSellMode: () => Boolean(props.enableSellMode),
    bakedBuylist: () => props.bakedBuylist,
    quotable,
    enableUrlState: () => props.enableUrlState,
    shareLists: () => props.shareLists,
    addedCardNames: () => props.addedCardNames,
    bulkEdit: () => props.bulkEdit,
  })

  const totalEstimated = createMemo(() => page.priceEstimated(mainAndSideboardCards()))
  const allCardsEstimated = createMemo(
    () => totalEstimated() || page.priceEstimated(partitioned().extraCards),
  )

  // Modal card data
  // The printing the line's tile shows (its pin, unless Lowest Price is on),
  // so the modal describes and prices the same card the tile does rather than
  // the deck's representative for the name.
  const modalCard = createMemo((): ScryfallCard | null => {
    if (!props.modalCardName) return null
    const entry = modalDeckEntry()
    return entry ? resolveEntryCard(entry) : (activeCards()[props.modalCardName] ?? null)
  })

  /**
   * The modal's meta row, built here rather than left to the modal's own
   * default: the modal holds only the Scryfall card, whose retail price a proxy
   * or custom-art copy does not have. Labels are the *effective* ones —
   * inherited deck default included — since the modal is the full-truth view,
   * unlike the tiles, which badge overrides only.
   */
  const modalMeta = createMemo((): MetaEntry[] | undefined => {
    const card = modalCard()
    const entry = modalDeckEntry()
    if (!card || !entry) return undefined
    const labels = entryLabels(entry)
    const marker = pricelessMarkerText(t, cardPricelessReason(pricelessFacts(entry, labels)))
    const price =
      marker === undefined
        ? sitePriceForEntry(pricing.reads, card, pricedTokens(entry), props.currency)
        : 0
    const parts: MetaEntry[] = []
    if (pricing.view.enabled()) {
      if (marker !== undefined) parts.push({ label: 'price', value: marker })
      else if (price > 0) {
        parts.push({ label: 'price', value: formatPrice(price, props.currency) })
      }
    }
    parts.push({ label: 'set', value: `${card.set_name} (#${card.collector_number})` })
    if (entry.finish) parts.push({ label: 'finish', value: finishName(t, entry.finish) })
    const language = storedLanguage(entry.language)
    if (language) parts.push({ label: 'language', value: languageLabel(language, locale()) })
    if (labels.length > 0) {
      parts.push({ label: 'labels', value: cardLabelsDisplay(labels, locale()) })
    }
    parts.push({ label: 'rarity', value: rarityName(t, card.rarity) })
    return parts
  })

  const serializeDeck = (format: ExportFormat): string => {
    switch (format) {
      case 'txt':
        return deckToExportText(props.deck, categoriesFor)
      case 'md':
        return deckToMarkdown(props.deck)
      case 'csv':
        return deckToCsv(props.deck)
    }
  }

  // Built once: a stable object keeps the header's `<Show>` from flipping on every read.
  const exportFormats: ListPageExport = { serialize: serializeDeck }

  /** The changelog slot — the pages and the card data they render with, together. */
  const changelogBundle = createMemo((): ListPageChangelog | undefined =>
    props.changelog
      ? { pages: props.changelog, cards: props.cards, printings: props.printings }
      : undefined,
  )

  const renderDeckCard = (hideCount: boolean) => (c: CardData) => {
    const entryAt = () => deckEntryByOrder().get(c.fileOrder)
    const showTrade = () => !props.editMode && !props.onCardMove && entryAt() !== undefined
    const selectKey = String(c.fileOrder)
    // Name-only deck entries carry no pinned printing, so leave set/CN unset and
    // ship the printings list — adding such a card to a trade prompts for one.
    const isSpecific = (deckEntry: Card | undefined): boolean =>
      deckEntry !== undefined && hasSpecificPrinting(deckEntry)
    const buildSelected = (): SelectedCard => {
      const deckEntry = entryAt()
      const specific = isSpecific(deckEntry)
      const preview = resolveCardPreview(c.card, Boolean(props.useScryfallImgUrls), c.customArt)
      return {
        key: selectKey,
        name: c.name,
        set: specific ? deckEntry?.set?.toLowerCase() : undefined,
        collectorNumber: specific ? deckEntry?.collectorNumber : undefined,
        finish: deckEntry?.finish,
        condition: deckEntry?.condition,
        language: storedLanguage(deckEntry?.language),
        labels: c.labels.length > 0 ? c.labels : undefined,
        moveCarry: selectionMoveCarry(deckEntry ? [deckEntry] : [], props.listLabels),
        tags: c.tags,
        customArt: c.customArt,
        hasCustomArt: c.hasCustomArt,
        quantity: c.quantity,
        groupSize: c.quantity,
        price: c.price,
        scryfallCard: c.card,
        image: preview.image || undefined,
        sideways: preview.sideways,
        printings: specific ? undefined : (props.printings[c.name] ?? []),
        sourceName: props.deck.name,
        sourceSlug: props.slug,
        sourceKind: 'deck',
        maxQty: c.quantity,
        cardIds: deckEntry?.cardId !== undefined ? [deckEntry.cardId] : [],
      }
    }
    const contextInfo = (): CardContextInfo => {
      const deckEntry = entryAt()
      return {
        cardName: c.name,
        card: c.card,
        cardIds: deckEntry?.cardId !== undefined ? [deckEntry.cardId] : [],
        quantity: c.quantity,
        set: deckEntry?.set,
        collectorNumber: deckEntry?.collectorNumber,
        finish: deckEntry?.finish,
        condition: deckEntry?.condition,
      }
    }
    return (
      <CardItem
        name={c.name}
        quantity={c.quantity}
        card={c.card}
        customArt={c.customArt}
        symbolMap={props.symbolMap}
        buylistPrice={c.buylistPrice}
        viewMode={page.toolbar.viewMode()}
        hideCount={hideCount}
        useScryfallImgUrls={props.useScryfallImgUrls}
        onCardClick={() => {
          setModalOrder(c.fileOrder)
          props.onOpenModal(c.name)
        }}
        onTooltipEnter={(src, sideways) => page.tooltip.setTooltip({ src, sideways })}
        onTooltipLeave={() => page.tooltip.setTooltip(null)}
        collectionFinish={entryAt()?.finish}
        collectionLanguage={c.language}
        anyPrinting={entryAt() !== undefined && !isSpecific(entryAt())}
        // The entry's own price, not the printing's: a proxy computed 0 above,
        // and letting the tile re-derive from the Scryfall card would print a
        // retail figure the deck total does not include.
        collectionPrice={c.price}
        labelBadges={entryAt()?.labels}
        priceless={cardPricelessReason(c)}
        currency={props.currency}
        cardId={entryAt()?.cardId}
        editMode={props.editMode}
        onIncrement={
          props.editMode ? () => props.onCardIncrement?.(c.name, entryAt()?.cardId) : undefined
        }
        onDecrement={
          props.editMode ? () => props.onCardDecrement?.(c.name, entryAt()?.cardId) : undefined
        }
        onContextMenu={
          props.editMode
            ? (rect) => props.onCardContextMenu?.(contextInfo(), rect)
            : !props.onCardMove && page.readMenu.enabled()
              ? (rect) => page.readMenu.open(contextInfo(), rect)
              : undefined
        }
        onMove={props.onCardMove ? (rect) => props.onCardMove!(contextInfo(), rect) : undefined}
        onAddToTrade={
          showTrade()
            ? () => {
                const deckEntry = entryAt()
                if (deckEntry) handleDeckAddToTrade(c, deckEntry)
              }
            : undefined
        }
        addToTradeDisabled={showTrade() ? isDeckCardAddDisabled(c, entryAt()!) : undefined}
        selectable
        selectState={page.selection.state(selectKey)}
        onToggleSelect={() => page.selection.toggle(buildSelected())}
      />
    )
  }

  const modalPrintings = createMemo(() => {
    if (!props.modalCardName) return []
    const direct = props.printings[props.modalCardName]
    if (direct) return direct
    // Fall back to the card's actual Scryfall name — primer keys may differ in
    // punctuation/casing from the deck's card name key used to index printings.
    const actualName = modalCard()?.name
    return (actualName ? props.printings[actualName] : undefined) ?? []
  })

  // Pre-compute extra sections for reactive rendering
  const extraSections = createMemo(() => {
    if (page.filters.filters.hideExtras || partitioned().extraCards.length === 0) return []
    const extraCards = page.filterVisible(partitioned().extraCards)
    return props.deck.sections
      .filter((s) => isExtraSection(s.name))
      .map((s) => ({
        name: s.name,
        cards: extraCards.filter((c) => c.section === s.name),
      }))
      .filter((s) => s.cards.length > 0)
  })

  // The two board names the deck may spell for itself — its own section names,
  // the identity behind each heading's anchor. Extracted so the nested and flat
  // branches below can never disagree about a heading; each is shown through
  // `sectionNameParam`, which translates a standard board for the reader.
  const commanderLabel = () =>
    props.deck.sections.find((s) => isCommanderSection(s.name))?.name ?? COMMANDER_SECTION
  const sideboardLabel = () =>
    props.deck.sections.find((s) => isSideboardSection(s.name))?.name ??
    canonicalSectionName('sideboard')

  // The two category groupings nest inside
  // every board — `Sideboard › Draw` — while every other grouping keeps grouping
  // the mainboard alone. Empty (and unrendered) for those other groupings.
  const nestedCategoryGroups = createMemo((): DeckBoardGroup<CardData>[] => {
    const groupBy = page.toolbar.groupBy()
    if (!isCategoryGroupBy(groupBy)) return []
    const boards: DeckBoardCards<CardData>[] = []
    const commanderCards = partitioned().commanderCards
    // The commander is the deck's identity, so it stays unfiltered and keeps its
    // count-free tiles; nesting changes where it is headed, not what reaches it.
    if (commanderCards.length > 0) {
      boards.push({ label: commanderLabel(), cards: commanderCards, hideCount: true })
    }
    boards.push({ label: MAIN_BOARD, cards: page.filteredCards(), hideCount: false })
    boards.push({ label: sideboardLabel(), cards: page.filteredAlso(), hideCount: false })
    for (const section of extraSections()) {
      boards.push({ label: section.name, cards: section.cards, hideCount: false })
    }
    return groupDeckBoardsByCategory(boards, {
      groupBy,
      sortLayers: page.toolbar.sortLayers(),
      reverseGroups: page.toolbar.reverseGroups(),
      categoryOrder: props.categories?.order ?? [],
    })
  })
  return (
    <ListPageShell
      page={page}
      title={props.deck.name}
      fullWidth={Boolean(props.fullWidth ?? (props.editMode || props.onCardMove))}
      currency={props.currency}
      symbolMap={props.symbolMap}
      useScryfallImgUrls={props.useScryfallImgUrls}
      enableTrade={props.enableTrade}
      onCombine={props.onCombine}
      export={props.enableExport ? exportFormats : undefined}
      changelog={changelogBundle()}
      enablePriceRefresh={props.enablePriceRefresh}
      showHideExtras
      extraToggles={
        hasLowestPriceCards()
          ? [
              {
                label: t('site.deck.lowestPrice'),
                checked: lowestPrice(),
                onChange: () => setLowestPriceRequested((prev) => !prev),
                locked: props.editMode
                  ? { reason: t('site.deck.lowestPriceEditDisabled') }
                  : undefined,
              },
            ]
          : undefined
      }
      statsLead={
        <>
          <Show when={pricing.view.enabled()}>
            {/* `amount` is a placeholder: TotalPriceMessage renders that segment itself. */}
            <TotalPriceMessage
              segments={tSegments('site.stats.total', { amount: '' })}
              amount={totalPrice()}
              currency={props.currency}
              estimated={totalEstimated()}
            />
          </Show>
          <Show
            when={
              pricing.view.enabled() &&
              !page.filters.filters.hideExtras &&
              partitioned().extraCards.length > 0
            }
          >
            <span class="page-stats-label">
              {' '}
              <TotalPriceMessage
                segments={tSegments('site.deck.allCardsPrice', { amount: '' })}
                amount={totalPrice() + extrasPrice()}
                currency={props.currency}
                estimated={allCardsEstimated()}
              />
            </span>
          </Show>
        </>
      }
      headerExtra={
        <Show when={props.deck.sourceUrl}>
          <a href={props.deck.sourceUrl} target="_blank" rel="noreferrer" class="copy-link">
            {t('site.deck.importedFrom', {
              source: (() => {
                // i18n-exempt: site names are proper nouns and stay as spelled.
                if (props.deck.sourceUrl!.includes('moxfield.com')) return 'Moxfield'
                if (props.deck.sourceUrl!.includes('archidekt.com')) return 'Archidekt'
                if (props.deck.sourceUrl!.includes('mtggoldfish.com')) return 'MTGGoldfish'
                return t('site.deck.sourceGeneric')
              })(),
            })}
          </a>
        </Show>
      }
      beforeCards={
        <>
          {/* Description / Primer */}
          <Show when={props.deck.description || props.deck.primer}>
            <div class="list-description-section">
              <ListDescription description={props.deck.description} symbolMap={props.symbolMap} />
              <Show when={props.deck.primer}>
                <div class="deck-primer">
                  <ExpandablePrimer
                    primer={props.deck.primer!}
                    slug={props.slug}
                    cards={activeCards()}
                    onOpenModal={props.onOpenModal}
                    primerOpen={props.primerOpen}
                    sectionId={props.sectionId}
                  />
                </div>
              </Show>
            </div>
          </Show>

          {/* Missing cards warning banner */}
          <Show when={currentMissingCards().length > 0}>
            <div class="missing-cards-banner">
              <button
                type="button"
                class="missing-cards-banner-toggle"
                onClick={() => setMissingCardsExpanded((prev) => !prev)}
              >
                <span>⚠️</span>
                <span class="missing-toggle-label">
                  {t('site.deck.missingPricing', {
                    count: currentMissingCards().length,
                    currency: props.currency.toUpperCase(),
                  })}
                </span>
                <span class="missing-toggle-arrow">{missingCardsExpanded() ? '▲' : '▼'}</span>
              </button>
              <Show when={missingCardsExpanded()}>
                <div class="missing-cards-banner-list">
                  <ul>
                    <For each={currentMissingCards()}>{(name) => <li>{name}</li>}</For>
                  </ul>
                </div>
              </Show>
            </div>
          </Show>
        </>
      }
      sections={
        <Show
          when={isCategoryGroupBy(page.toolbar.groupBy())}
          fallback={
            <>
              {/* Commander section always shown first */}
              <Show when={partitioned().commanderCards.length > 0}>
                <CardSection
                  priceEstimated={page.priceEstimated}
                  sectionKey={boardSectionKey(commanderLabel())}
                  heading={sectionNameParam(commanderLabel())}
                  cards={partitioned().commanderCards}
                  currency={props.currency}
                  renderCard={renderDeckCard(true)}
                />
              </Show>

              {/* Dynamic sorted/grouped sections (mainboard only) */}
              <For keyed={false} each={page.cardGroups()}>
                {(group) => (
                  <CardSection
                    priceEstimated={page.priceEstimated}
                    sectionKey={group().key}
                    heading={group().heading}
                    cards={group().cards}
                    currency={props.currency}
                    renderCard={renderDeckCard(false)}
                  />
                )}
              </For>

              {/* Sideboard always shown at bottom, ungrouped */}
              <Show when={page.filteredAlso().length > 0}>
                <CardSection
                  priceEstimated={page.priceEstimated}
                  sectionKey={boardSectionKey(sideboardLabel())}
                  heading={sectionNameParam(sideboardLabel())}
                  cards={page.filteredAlso()}
                  currency={props.currency}
                  renderCard={renderDeckCard(false)}
                />
              </Show>

              {/* Extras (maybeboard, tokens) shown below sideboard, ungrouped */}
              <For each={extraSections()}>
                {(s) => (
                  <CardSection
                    priceEstimated={page.priceEstimated}
                    sectionKey={boardSectionKey(s.name)}
                    heading={sectionNameParam(s.name)}
                    cards={s.cards}
                    currency={props.currency}
                    renderCard={renderDeckCard(false)}
                  />
                )}
              </For>
            </>
          }
        >
          {/* Every board's categories, nested under it. */}
          <For keyed={false} each={nestedCategoryGroups()}>
            {(group) => (
              <CardSection
                priceEstimated={page.priceEstimated}
                sectionKey={group().key}
                heading={group().heading}
                cards={group().cards}
                currency={props.currency}
                secondaryOf={group().category}
                renderCard={renderDeckCard(group().hideCount)}
              />
            )}
          </For>
        </Show>
      }
      overlays={
        <>
          {/* Card detail modal */}
          <CardModal
            open={Boolean(modalCard())}
            card={modalCard()}
            customArt={modalDeckEntry()?.customArt}
            hasCustomArt={modalDeckEntry()?.hasCustomArt}
            cardName={props.modalCardName}
            symbolMap={props.symbolMap}
            useScryfallImgUrls={props.useScryfallImgUrls}
            currency={props.currency}
            printings={modalPrintings()}
            onClose={props.onCloseModal}
            meta={modalMeta()}
            tags={modalDeckEntry()?.tags}
            categories={categoriesFor(modalDeckEntry()?.name)}
            onAddToTrade={!props.editMode && !props.onCardMove ? handleModalAddToTrade : undefined}
            addToTradeDisabled={
              !props.editMode && !props.onCardMove ? modalAddToTradeDisabled() : undefined
            }
          />

          {/* Trade printing picker for deck cards without specific printings */}
          <Show when={deckTradePicker()}>
            {(picker) => (
              <TradePrintingPicker
                cardName={picker().cardName}
                printings={picker().printings}
                loading={false}
                useScryfallImgUrls={props.useScryfallImgUrls}
                currency={props.currency}
                onSelect={handleDeckTradePickerSelect}
                onClose={() => setDeckTradePicker(null)}
              />
            )}
          </Show>
        </>
      }
    />
  )
}

// Expandable primer component with Markdown rendering and an optional TOC sidebar
type ExpandablePrimerProps = {
  primer: string
  slug: string
  cards: Record<string, ScryfallCard | null>
  onOpenModal: (cardName: string) => void
  primerOpen?: boolean
  sectionId?: string
}

/** A contents entry's text: the heading without its emphasis markers. */
const tocLabel = (heading: PrimerHeading): string => heading.text.replace(/\*+/g, '')

function ExpandablePrimer(props: ExpandablePrimerProps) {
  // The view's address. The admin has none: there the primer only expands,
  // and a contents entry is a button.
  const address = useContext(ViewAddressContext)
  const t = useT()
  // Re-expands whenever the route navigates to the primer or a specific section,
  // and otherwise keeps whatever the reader chose.
  const [expanded, setExpanded] = createSignal<boolean>(
    (prev) => Boolean(props.primerOpen || props.sectionId) || (prev ?? false),
  )

  // buildToc is a fast O(n) line-scan; createMemo with auto-tracking ensures it only
  // recomputes when the primer text changes, not on every re-render.
  const toc = createMemo(() => buildToc(props.primer))

  let rootEl: HTMLDivElement | undefined
  /** Bring a section's heading into view. Scoped to this primer's own headings. */
  const scrollToSection = (id: string): void => {
    // A heading with no letter or digit in it has no id, and `#` alone is not a selector.
    if (id === '') return
    rootEl
      ?.querySelector(`#${CSS.escape(id)}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // Scroll to the target section after the primer is expanded
  createEffect(
    () => (expanded() ? props.sectionId : undefined),
    (sectionId) => {
      if (sectionId) scrollToSection(sectionId)
    },
  )

  return (
    <div ref={rootEl}>
      <Show
        when={expanded()}
        fallback={
          <div>
            <p class="text-hint">{t('site.deck.hasPrimer')}</p>
            <button
              class="link-action"
              aria-expanded="false"
              onClick={() => {
                setExpanded(true)
                const slug = props.slug
                address.repath((hash) => deckPrimerHash(slug, true, hash))
              }}
            >
              {t('site.list.readMore')}
            </button>
          </div>
        }
      >
        <div>
          <div class={['primer-layout', { 'primer-layout--with-toc': toc().length > 0 }]}>
            <Show when={toc().length > 0}>
              <nav class="primer-toc">
                <p class="primer-toc-title">{t('site.deck.primerContents')}</p>
                <ul>
                  <For each={toc()}>
                    {(h) => (
                      <li class={['primer-toc-item', `primer-toc-level-${h.level}`]}>
                        <Show
                          when={hasViewAddress(address)}
                          fallback={
                            <button
                              type="button"
                              class="primer-toc-entry"
                              onClick={() => scrollToSection(h.id)}
                            >
                              {tocLabel(h)}
                            </button>
                          }
                        >
                          {/* A link: the address names the section, and the click scrolls to it. */}
                          <a
                            href={`#/deck/${props.slug}/primer/${h.id}`}
                            onClick={(event) => {
                              // A click that opens the link elsewhere leaves this page where it is.
                              if (
                                event.metaKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.altKey
                              ) {
                                return
                              }
                              scrollToSection(h.id)
                            }}
                          >
                            {tocLabel(h)}
                          </a>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </nav>
            </Show>
            <PrimerRenderer
              primerMarkdown={props.primer}
              cards={props.cards}
              onOpenModal={props.onOpenModal}
            />
          </div>
          <button
            class="link-action link-action-block"
            aria-expanded="true"
            onClick={() => {
              setExpanded(false)
              const slug = props.slug
              address.repath((hash) => deckPrimerHash(slug, false, hash))
            }}
          >
            {t('site.list.showLess')}
          </button>
        </div>
      </Show>
    </div>
  )
}
