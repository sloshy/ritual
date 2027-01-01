import type { BuylistQuoteRequest } from '../buylist'
import { buylistFieldsFor, quoteRequestsFor, type QuotableRow } from '../list-view/buylist-quotes'
import type { JSX } from '@solidjs/web'
import type { Accessor, Component } from 'solid-js'
import { useListCategories } from './list-categories'
import { createSignal, createMemo, For, Show, useContext } from 'solid-js'
import { CardItem } from './CardItem'
import { SessionCacheContext } from '../list-view/session-cache'
import { normalizeCardName } from '../card/term-match'
import { useI18n, useT } from '../ui/i18n'
import type { Finish } from '../card/finish-condition'
import { languageLabel, storedLanguage } from '../card/card-language'
import { ListDescriptionSection } from './ListDescription'
import { PageCountAndTotal } from './PageStats'
import type { ScryfallCard } from '../scryfall/types'
import type { CardContextInfo } from '../list-view/card-context'
import type { WantedListCardEntry } from '../list/site-data'
import { sitePriceForEntry } from '../list-view/price-view'
import { usePricing } from '../list-view/pricing'
import { cardGroupKey, type GroupBy, type SortBy } from '../list-view/card-sorting'
import { CardModal } from '../list-view/CardModal'
import { ListPageShell, type ListPageChangelog, type ListPageExport } from './ListPageShell'
import type { FlatListPageProps } from './list-page-props'
import { useListPage, type ListPageList } from './useListPage'
import { finishName, rarityName } from '../list-view/printing-display'
import { CardSection } from './CardSection'
import { labelFiltersFor, type CardLabelSelection } from '../card/card-labels'
import { deriveSectionOrder } from '../list/section-format'
import { TradePrintingPicker } from './TradePrintingPicker'
import { TradeBoardContext } from './trade-store'
import { addAndToast, addPickedPrintingToTrade } from './useSelectionTrade'
import type { TradeSearchEntry } from './trade-entries'
import { resolveCardPreview } from '../card/image-sources'
import { hasSpecificPrinting, type SpecificPrinting } from '../card/card-printing'
import { printingKey } from '../card/printing-key'
import { resolveWantedCardEntry } from '../list-view/resolve-card'
import type { SourceCardMaps } from '../list-view/source-cards'
import {
  cardPriceText,
  cardPricelessReason,
  isPricelessCard,
  pricelessFacts,
} from '../list-view/priceless'
import {
  selectionMoveCarry,
  lineSelectKey,
  useCardSelection,
  type SelectedCard,
  type SelectionTile,
} from '../list-view/useCardSelection'
import type { WantedBulkEditBundle } from '../list-view/selection-edit-actions'
import type { ExportFormat } from './ExportMenu'
import { frontMatterFor, wantedToText, wantedToMarkdown, wantedToCsv } from '../list/list-export'
import type { MetaEntry } from '../list-view/meta-entry'
import { useFlatListDefaults, wantedGroupByOptions } from './list-page-options'
import { sameItems } from '../ui/equals'
import { entryAtModalKey, entryCardKey, type EntryCardData } from '../list-view/entry-index'
import { wantedStateLabel } from './wanted-page-logic'

/**
 * The label chips this page offers. Hoisted to module scope like the deck's and
 * the collection's: it is a property of the list *type*, and
 * the frame's URL sync reads it once at setup either way.
 *
 * Wanted-list entries carry no labels at all, so this is empty and every
 * `labels=` value a pasted link brings is dropped rather than filtering the page
 * to nothing.
 */
const WANTED_LABEL_FILTERS: readonly CardLabelSelection[] = labelFiltersFor('wanted')

// The sort fields this page offers, in order: its toolbar's dropdown, and the
// fields a link's sort may name here (any other is ignored where the sort is read).
const WANTED_SORT_BYS: readonly SortBy[] = [
  'file-order',
  'name',
  'cmc',
  'price',
  'color-identity',
  'set-code',
  'edhrec',
  'tags',
  'category',
]
type WantedTradePicker = {
  cardName: string
  printings: ScryfallCard[]
  wantedEntry: WantedListCardEntry
}

type WantedListPageProps = FlatListPageProps<WantedListCardEntry, WantedBulkEditBundle>

/** A wanted-list page's card: the tile's data and the line it shows. */
type WantedCardData = EntryCardData<WantedListCardEntry>

/** A wanted-list tile's row: the card it shows. */
type WantedTileProps = { readonly card: WantedCardData }

export const WantedListPage: Component<WantedListPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const tradeBoard = useContext(TradeBoardContext)
  const t = useT()
  const { locale } = useI18n()
  const pricing = usePricing()

  // Section order, including any empty sections from the build/save payload; falls back to the
  // sections discovered in the entries (in file order) when not provided.
  const sectionOrder = createMemo(() => deriveSectionOrder(props.sectionOrder, props.entries), {
    equals: sameItems,
  })
  const hasSections = createMemo(() => sectionOrder().length >= 2)

  const defaults = useFlatListDefaults(() => props.entries)

  const [wantedTradePicker, setWantedTradePicker] = createSignal<WantedTradePicker | null>(null)

  const buildWantedSearchEntry = (
    entry: WantedListCardEntry,
    scryfallCard: ScryfallCard | null,
  ): TradeSearchEntry => ({
    name: entry.name,
    nameKey: normalizeCardName(entry.name),
    set: entry.set?.toLowerCase(),
    collectorNumber: entry.collectorNumber,
    finish: entry.finish,
    // The row shows the real printing — it is the card being asked for — but a
    // copy wearing art of its own carries no price, so the rule travels with it.
    tags: entry.tags,
    customArt: entry.customArt,
    hasCustomArt: entry.hasCustomArt,
    note: entry.note,
    price: entry.price,
    scryfallCard,
    sourceName: props.name,
    sourceKind: 'wanted',
    maxQty: 1,
    cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
  })

  const handleWantedAddToTrade = (
    entry: WantedListCardEntry,
    scryfallCard: ScryfallCard | null,
  ) => {
    if (!hasSpecificPrinting(entry)) {
      setWantedTradePicker({
        cardName: entry.name,
        printings: props.printings[entry.name] ?? [],
        wantedEntry: entry,
      })
      return
    }
    const searchEntry = buildWantedSearchEntry(entry, scryfallCard)
    addAndToast(tradeBoard, searchEntry, props.useScryfallImgUrls ?? false)
  }

  const handleWantedTradePickerSelect = (printing: ScryfallCard, finish: Finish) => {
    const picker = wantedTradePicker()
    if (!picker) return
    setWantedTradePicker(null)
    addPickedPrintingToTrade(tradeBoard, printing, finish, {
      sourceName: props.name,
      sourceKind: 'wanted',
      maxQty: 1,
      cardIds: picker.wantedEntry.cardId !== undefined ? [picker.wantedEntry.cardId] : [],
      useScryfallImgUrls: props.useScryfallImgUrls ?? false,
    })
  }

  const isWantedCardAddDisabled = (
    entry: WantedListCardEntry,
    scryfallCard: ScryfallCard | null,
  ): boolean => {
    if (!hasSpecificPrinting(entry)) return false
    const searchEntry = buildWantedSearchEntry(entry, scryfallCard)
    return !tradeBoard.right.canAddMore(searchEntry)
  }

  /**
   * The card maps every entry resolves against — one object, rebuilt only when
   * the currency, the USD store in force or the baked maps change, rather than
   * per entry per pass.
   */
  const cardMaps = createMemo((): SourceCardMaps => ({
    cards: props.cards,
    cardKingdom: props.cardsCardKingdom,
    currency: props.currency,
    usdSource: pricing.reads.usdSource(),
  }))

  // Reads the session overlay, so a caller re-runs after an in-session "Update Prices".
  const entryCard = (entry: WantedListCardEntry): ScryfallCard | null =>
    resolveWantedCardEntry(sessionCache.overlaid(), entry, cardMaps())

  // A line as the quote rule sees it: the same row asks for its quote and reads it.
  // Wanted lines carry no labels, so their art is the only way one can be
  // priceless — and the sidecar fact, not the display URL, is what says so.
  const quoteRowOf = (entry: WantedListCardEntry): QuotableRow => ({
    card: entryCard(entry),
    finish: entry.finish,
    language: storedLanguage(entry.language),
    priceless: pricelessFacts(entry),
  })

  const currencyEntries = createMemo((): WantedListCardEntry[] => {
    return props.entries.map((entry) => {
      const card = entryCard(entry)
      if (!card) return entry

      // A copy wearing custom art is not the printing a price would be for, so
      // it prices at nothing — the same rule the bake applies. (Wanted lines
      // carry no labels, so custom art is the only way one can be priceless.)
      //
      // An entry with no finish token is read at the printing's default finish,
      // not flatly as nonfoil: a foil-only printing has no nonfoil price to quote.
      const price = isPricelessCard(pricelessFacts(entry))
        ? 0
        : sitePriceForEntry(pricing.reads, card, entry, props.currency)
      return { ...entry, price }
    })
  })

  const computedTotalPrice = createMemo(() => {
    return currencyEntries().reduce((sum, e) => sum + e.price, 0)
  })

  // Resolved from the list's own record rather than read off the entry: the
  // editing panes carry no baked categories on their card data and pass the live
  // record instead. See `useListCategories`.
  const { categoriesFor, categoriesField } = useListCategories(() => props.categories)

  const allCards = createMemo((): WantedCardData[] => {
    return currencyEntries().map((entry, entryIndex) => {
      const row = quoteRowOf(entry)
      const card = row.card
      return {
        name: entry.name,
        quantity: 1,
        cmc: card?.cmc ?? 0,
        edhrec: card?.edhrec_rank ?? 999999,
        price: entry.price,
        type: card?.type_line ?? '',
        section: entry.section,
        fileOrder: entry.fileOrder,
        entryIndex,
        entry,
        cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
        setCode: entry.set ?? '',
        colorIdentity: card?.color_identity ?? [],
        hasPrinting: hasSpecificPrinting(entry),
        pinnedPrintingKey: hasSpecificPrinting(entry)
          ? printingKey(entry.set, entry.collectorNumber)
          : undefined,
        oracleTags: card?.oracleTags ?? [],
        artTags: card?.artTags ?? [],
        labels: [],
        tags: entry.tags,
        ...categoriesField(entry.name),
        customArt: entry.customArt,
        hasCustomArt: entry.hasCustomArt,
        finish: entry.finish,
        language: row.language,
        ...buylistFieldsFor(pricing.reads, row),
        card,
      }
    })
  })

  const list: ListPageList = { kind: 'wanted', name: () => props.name, slug: () => props.slug }
  const selection = useCardSelection(list)
  // The printings this page shows, for a deployment that quotes on demand.
  const quotable = (): BuylistQuoteRequest[] => quoteRequestsFor(props.entries.map(quoteRowOf))
  const page = useListPage<GroupBy, WantedCardData>({
    selection,
    list,
    options: {
      groupByOptionsFor: (sellMode) => wantedGroupByOptions(sellMode, hasSections()),
      sortBys: WANTED_SORT_BYS,
      availableLabels: () => WANTED_LABEL_FILTERS,
      defaults,
    },
    cards: allCards,
    sectionOrder,
    categoryOrder: () => props.categories?.order ?? [],
    // Seed the session cache from this list's baked card data so the editor's
    // card search and the trade page reuse it instead of re-fetching.
    seed: () => {
      sessionCache.seedCards(props.cards)
      sessionCache.seedPrintings(props.printings)
      if (props.cardsCardKingdom) sessionCache.seedCards(props.cardsCardKingdom)
    },
    currency: () => props.currency,
    pricesDate: () => props.pricesDate,
    enableSellMode: () => Boolean(props.enableSellMode),
    bakedBuylist: () => props.bakedBuylist,
    quotable,
    shareLists: () => props.shareLists,
    addedCardNames: () => props.addedCardNames,
    bulkEdit: () => props.bulkEdit,
  })

  const modalEntry = createMemo(() => entryAtModalKey(currencyEntries(), props.modalCardKey))

  const modalCard = createMemo((): ScryfallCard | null => {
    const entry = modalEntry()
    return entry ? entryCard(entry) : null
  })

  const modalOffersTrade = createMemo(
    () => modalEntry() !== undefined && !props.editMode && !props.onCardMove,
  )
  const handleModalAddToTrade = (): void => {
    const entry = modalEntry()
    if (entry) handleWantedAddToTrade(entry, modalCard())
  }

  const modalAddToTradeDisabled = createMemo(() => {
    const entry = modalEntry()
    if (!entry || !hasSpecificPrinting(entry)) return false
    const scryfallCard = modalCard()
    return isWantedCardAddDisabled(entry, scryfallCard)
  })

  const modalPrintings = createMemo(
    () => {
      const entry = modalEntry()
      return entry ? (props.printings[entry.name] ?? []) : []
    },
    { equals: sameItems },
  )

  // One card's tile. Nothing is read at the top: every value derived from the
  // row is a function, read where the JSX or a handler uses it.
  const WantedTile = (tile: WantedTileProps): JSX.Element => {
    const entry = () => tile.card.entry
    const selectKey = () => lineSelectKey(entry(), tile.card.entryIndex)
    /** The entry when it pins a printing, else undefined (the type guard's narrowing, kept). */
    const pinned = (): (WantedListCardEntry & SpecificPrinting) | undefined => {
      const line = entry()
      return hasSpecificPrinting(line) ? line : undefined
    }
    const showTrade = () => !props.editMode && !props.onCardMove
    const selectTile = (): SelectionTile => ({
      key: selectKey(),
      name: tile.card.name,
      cardIds: tile.card.cardIds,
    })
    const setCN = (): string | undefined => {
      const printing = pinned()
      return printing ? `${printing.set.toUpperCase()}:${printing.collectorNumber}` : undefined
    }
    const buildSelected = (): SelectedCard => {
      const line = entry()
      const printing = pinned()
      const preview = resolveCardPreview(
        tile.card.card,
        Boolean(props.useScryfallImgUrls),
        tile.card.customArt,
      )
      return {
        key: selectKey(),
        name: tile.card.name,
        set: printing?.set.toLowerCase(),
        collectorNumber: printing?.collectorNumber,
        finish: line.finish,
        language: storedLanguage(line.language),
        note: line.note,
        tags: line.tags,
        moveCarry: selectionMoveCarry([line]),
        quantity: 1,
        groupSize: 1,
        price: tile.card.price,
        scryfallCard: tile.card.card,
        image: preview.image || undefined,
        sideways: preview.sideways,
        customArt: tile.card.customArt,
        hasCustomArt: tile.card.hasCustomArt,
        printings: printing ? undefined : (props.printings[tile.card.name] ?? []),
        sourceName: props.name,
        sourceSlug: props.slug,
        unnumbered: props.unnumbered,
        sourceKind: 'wanted',
        maxQty: 1,
        cardIds: [...tile.card.cardIds],
      }
    }
    const contextInfo = (): CardContextInfo => {
      const line = entry()
      return {
        cardName: tile.card.name,
        card: tile.card.card,
        cardIds: [...tile.card.cardIds],
        quantity: 1,
        set: line.set,
        collectorNumber: line.collectorNumber,
        finish: line.finish,
      }
    }
    return (
      <CardItem
        name={tile.card.name}
        quantity={tile.card.quantity}
        card={tile.card.card}
        customArt={tile.card.customArt}
        symbolMap={props.symbolMap}
        buylistPrice={tile.card.buylistPrice}
        viewMode={page.toolbar.viewMode()}
        hideCount={true}
        useScryfallImgUrls={props.useScryfallImgUrls}
        onCardClick={() => props.onOpenModal(String(tile.card.entryIndex))}
        onTooltipEnter={(src, sideways) => page.tooltip.setTooltip({ src, sideways })}
        onTooltipLeave={() => page.tooltip.setTooltip(null)}
        collectionFinish={entry().finish}
        collectionLanguage={storedLanguage(entry().language)}
        collectionSetCN={setCN()}
        anyPrinting={pinned() === undefined}
        collectionPrice={entry().price}
        priceless={cardPricelessReason(tile.card)}
        currency={props.currency}
        cardId={entry().cardId}
        editMode={props.editMode}
        onIncrement={props.editMode ? () => props.onCardIncrement?.(entry()) : undefined}
        onDecrement={props.editMode ? () => props.onCardDecrement?.(entry()) : undefined}
        onContextMenu={
          props.editMode
            ? (rect) => props.onCardContextMenu?.(contextInfo(), rect)
            : !props.onCardMove && page.readMenu.enabled()
              ? (rect) => page.readMenu.open(contextInfo(), rect)
              : undefined
        }
        onMove={props.onCardMove ? (rect) => props.onCardMove!(contextInfo(), rect) : undefined}
        onAddToTrade={
          showTrade() ? () => handleWantedAddToTrade(entry(), tile.card.card) : undefined
        }
        addToTradeDisabled={
          showTrade() ? isWantedCardAddDisabled(entry(), tile.card.card) : undefined
        }
        selectable={true}
        selectState={page.selection.state(selectTile())}
        onToggleSelect={() => page.selection.toggle(buildSelected())}
      />
    )
  }
  const renderTile = (card: Accessor<WantedCardData>): JSX.Element => <WantedTile card={card()} />

  const modalMeta = createMemo(() => {
    if (!modalEntry() || !modalCard()) return undefined
    const entry = modalEntry()!
    const card = modalCard()!
    const parts: MetaEntry[] = []
    if (pricing.view.enabled()) {
      parts.push({
        label: 'price',
        value: cardPriceText(t, entry, entry.price, props.currency),
      })
    }
    if (hasSpecificPrinting(entry)) {
      parts.push({
        label: 'set',
        value: `${entry.set.toUpperCase()}:${entry.collectorNumber}`,
      })
    }
    if (entry.finish) {
      parts.push({
        label: 'finish',
        value: finishName(t, entry.finish),
      })
    }
    const language = storedLanguage(entry.language)
    if (language) parts.push({ label: 'language', value: languageLabel(language, locale()) })
    const stateLabel = wantedStateLabel(t, entry.state)
    if (stateLabel !== undefined) {
      parts.push({ label: 'specificity', value: stateLabel })
    }
    parts.push({
      label: 'rarity',
      value: rarityName(t, card.rarity),
    })
    return parts
  })

  const serializeWanted = (format: ExportFormat): string => {
    switch (format) {
      case 'txt':
        return wantedToText(props.entries)
      case 'md':
        return wantedToMarkdown(
          props.name,
          props.entries,
          sectionOrder(),
          frontMatterFor({ description: props.description, image: props.listImage }),
        )
      case 'csv':
        return wantedToCsv(props.entries)
    }
  }

  // Built once: a stable object keeps the header's `<Show>` from flipping on every read.
  const exportFormats: ListPageExport = { serialize: serializeWanted }

  /** The changelog slot — the pages and the card data they render with, together. */
  const changelogBundle = createMemo((): ListPageChangelog | undefined =>
    props.changelog
      ? { pages: props.changelog, cards: props.cards, printings: props.printings }
      : undefined,
  )

  return (
    <ListPageShell
      page={page}
      title={props.name}
      fullWidth={Boolean(props.fullWidth ?? (props.editMode || props.onCardMove))}
      currency={props.currency}
      symbolMap={props.symbolMap}
      useScryfallImgUrls={props.useScryfallImgUrls}
      enableTrade={props.enableTrade}
      onCombine={props.onCombine}
      export={props.enableExport ? exportFormats : undefined}
      changelog={changelogBundle()}
      enablePriceRefresh={props.enablePriceRefresh}
      statsLead={
        <PageCountAndTotal
          count={props.entries.length}
          total={computedTotalPrice()}
          estimated={page.priceEstimated(allCards())}
          currency={props.currency}
        />
      }
      beforeCards={
        <ListDescriptionSection description={props.description} symbolMap={props.symbolMap} />
      }
      sections={
        <For each={page.cardGroups()} keyed={cardGroupKey}>
          {(group) => (
            <CardSection
              priceEstimated={page.priceEstimated}
              sectionKey={group().key}
              heading={group().heading}
              cards={group().cards}
              currency={props.currency}
              secondaryOf={page.toolbar.groupBy() === 'categories' ? group().category : undefined}
              cardKey={entryCardKey}
              renderCard={renderTile}
            />
          )}
        </For>
      }
      overlays={
        <>
          <CardModal
            open={Boolean(modalCard())}
            card={modalCard()}
            customArt={modalEntry()?.customArt}
            hasCustomArt={modalEntry()?.hasCustomArt}
            cardName={modalEntry()?.name ?? null}
            symbolMap={props.symbolMap}
            useScryfallImgUrls={props.useScryfallImgUrls}
            currency={props.currency}
            printings={modalPrintings()}
            onClose={props.onCloseModal}
            meta={modalMeta()}
            note={modalEntry()?.note}
            tags={modalEntry()?.tags}
            categories={categoriesFor(modalEntry()?.name)}
            onAddToTrade={modalOffersTrade() ? handleModalAddToTrade : undefined}
            addToTradeDisabled={modalAddToTradeDisabled()}
          />

          {/* Trade printing picker for wanted cards without specific printings */}
          <Show when={wantedTradePicker()}>
            {(picker) => (
              <TradePrintingPicker
                cardName={picker().cardName}
                printings={picker().printings}
                preferredFinish={picker().wantedEntry.finish}
                loading={false}
                useScryfallImgUrls={props.useScryfallImgUrls}
                currency={props.currency}
                onSelect={handleWantedTradePickerSelect}
                onClose={() => setWantedTradePicker(null)}
              />
            )}
          </Show>
        </>
      }
    />
  )
}
