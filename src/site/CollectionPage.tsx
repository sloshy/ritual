import type { BuylistQuoteRequest } from '../buylist'
import { buylistFieldsFor, quoteRequestsFor, type QuotableRow } from '../list-view/buylist-quotes'
import type { JSX } from '@solidjs/web'
import type { Accessor, Component } from 'solid-js'
import { useListCategories } from './list-categories'
import { createSignal, createMemo, For, useContext } from 'solid-js'
import { CardItem } from './CardItem'
import { SessionCacheContext } from '../list-view/session-cache'
import { normalizeCardName } from '../card/term-match'
import { useI18n, useT } from '../ui/i18n'
import { ListDescriptionSection } from './ListDescription'
import { PageCountAndTotal } from './PageStats'
import type { ScryfallCard } from '../scryfall/types'
import type { CardContextInfo } from '../list-view/card-context'
import type { CollectionCardEntry } from '../list/site-data'
import type { MetaEntry } from '../list-view/meta-entry'
import {
  cardLabelsDisplay,
  effectiveLabels,
  labelFiltersFor,
  type CardLabel,
  type CardLabelSelection,
  type PricelessReason,
} from '../card/card-labels'
import { cardPriceText, cardPricelessReason, pricelessFacts } from '../list-view/priceless'
import { sitePriceForFinish } from '../list-view/price-view'
import { usePricing } from '../list-view/pricing'
import { cardGroupKey, type SortBy } from '../list-view/card-sorting'
import { collectionTradeMaxQty, collectionTradeQtyMap } from '../list-view/trade-qty'
import { CardModal } from '../list-view/CardModal'
import { ListPageShell, type ListPageChangelog, type ListPageExport } from './ListPageShell'
import type { FlatListPageProps } from './list-page-props'
import { useListPage, type ListPageList } from './useListPage'
import { finishName, rarityName } from '../list-view/printing-display'
import { conditionLabel, finishOnPrinting } from '../card/finish-condition'
import { CardSection } from './CardSection'
import {
  collectionGroupByOptions,
  useFlatListDefaults,
  type CollectionGroupBy,
} from './list-page-options'
import { sameItems } from '../ui/equals'
import { deriveSectionOrder } from '../list/section-format'
import { entryAtModalKey, entryCardKey, type EntryCardData } from '../list-view/entry-index'
import {
  buildGroupIdIndex,
  groupCardIds,
  groupDuplicateEntries,
  type GroupedEntry,
} from './collection-page-logic'
import { TradeBoardContext } from './trade-store'
import { toastTradeAdd } from './useSelectionTrade'
import type { TradeSearchEntry } from './trade-entries'
import { resolveCardPreview } from '../card/image-sources'
import {
  selectionMoveCarry,
  lineSelectKey,
  useCardSelection,
  type SelectedCard,
  type SelectionTile,
} from '../list-view/useCardSelection'
import type { BulkEditBundle } from '../list-view/selection-edit-actions'
import type { ExportFormat } from './ExportMenu'
import {
  collectionToText,
  collectionToMarkdown,
  collectionToCsv,
  frontMatterFor,
} from '../list/list-export'
import { lookupPrintingCard, printingKey } from '../card/printing-key'
import { languageLabel, storedLanguage, type CardLanguage } from '../card/card-language'

// The sort fields this page offers, in order: its toolbar's dropdown, and the
// fields a link's sort may name here (any other is ignored where the sort is read).
const COLLECTION_SORT_BYS: readonly SortBy[] = [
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

/**
 * The label chips this page offers, and the `labels=` values a shared URL may
 * name here — a collection takes the whole vocabulary. Derived rather than
 * listed, and known synchronously, as the frame's URL sync requires.
 */
const COLLECTION_LABEL_FILTERS: readonly CardLabelSelection[] = labelFiltersFor('collection')

type CollectionPageProps = FlatListPageProps<CollectionCardEntry, BulkEditBundle>

/** A collection page's card: the tile's data and the line it shows. */
type CollectionCardData = EntryCardData<CollectionCardEntry>

/** A collection tile's row: the card it shows. */
type CollectionTileProps = { readonly card: CollectionCardData }

export const CollectionPage: Component<CollectionPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const t = useT()
  const tradeBoard = useContext(TradeBoardContext)
  const { locale } = useI18n()
  const pricing = usePricing()

  // Section order, including any empty sections from the build/save payload; falls back to the
  // sections discovered in the entries (in file order) when not provided.
  const sectionOrder = createMemo(() => deriveSectionOrder(props.sectionOrder, props.entries), {
    equals: sameItems,
  })
  const hasSections = createMemo(() => sectionOrder().length >= 2)

  const defaults = useFlatListDefaults(() => props.entries)

  const [groupDuplicates, setGroupDuplicates] = createSignal(false)

  /**
   * The entry's language as a variant dimension, folded so a bare line and an
   * explicit `en` agree; `undefined` display value means "no badge".
   */
  const entryLanguage = (entry: CollectionCardEntry): CardLanguage | undefined =>
    storedLanguage(entry.language)

  /**
   * The card object an entry *displays*: the `@lang` object for a non-en entry
   * when the build baked one, else the printing's default-language object.
   * Pricing deliberately does not use this — an entry prices from its printing's
   * default object regardless of language (see `currencyEntries`).
   */
  const entryCard = (entry: CollectionCardEntry): ScryfallCard | null =>
    sessionCache.overlaid()(lookupPrintingCard(props.cards, entry))

  // Aggregate copy counts per card variant for correct trade maxQty. Shared with
  // the combined view, which caps its unmerged tiles from the same groups.
  const collectionQtyMap = createMemo(() => collectionTradeQtyMap(props.entries))

  /** An entry's effective labels: its own override applied to the list default. */
  const entryLabels = (entry: CollectionCardEntry): CardLabel[] =>
    effectiveLabels(entry.labels, props.listLabels)

  /**
   * Whether this copy carries no price by rule — a proxy (not a real card) or a
   * copy wearing custom art (not the printing a price would be for).
   */
  const entryPricelessReason = (entry: CollectionCardEntry): PricelessReason | undefined =>
    cardPricelessReason(pricelessFacts(entry, entryLabels(entry)))

  /**
   * The price cell's text for an entry: the marker when the copy carries no
   * price by rule, the formatted amount otherwise. "$0.00" would read as a
   * price rather than as the refusal to quote one.
   */
  const entryPriceText = (entry: CollectionCardEntry): string =>
    cardPriceText(t, pricelessFacts(entry, entryLabels(entry)), entry.price, props.currency)

  const buildCollectionSearchEntry = (
    entry: CollectionCardEntry,
    scryfallCard: ScryfallCard | null,
  ): TradeSearchEntry => {
    const maxQty = collectionTradeMaxQty(entry, collectionQtyMap())
    const labels = entryLabels(entry)
    return {
      name: entry.name,
      nameKey: normalizeCardName(entry.name),
      set: entry.set.toLowerCase(),
      collectorNumber: entry.collectorNumber,
      finish: entry.finish,
      condition: entry.condition,
      language: entryLanguage(entry),
      labels: labels.length > 0 ? labels : undefined,
      tags: entry.tags,
      customArt: entry.customArt,
      hasCustomArt: entry.hasCustomArt,
      note: entry.note,
      price: entry.price,
      scryfallCard,
      sourceName: props.name,
      sourceKind: 'collection',
      maxQty,
      cardIds: entry.cardId !== undefined ? [entry.cardId] : [],
    }
  }

  const handleCollectionAddToTrade = async (entry: CollectionCardEntry) => {
    const scryfallCard = entryCard(entry)
    const searchEntry = buildCollectionSearchEntry(entry, scryfallCard)
    // Guarded: a keep-labeled card confirms once before its first trade add.
    // This one handler covers both the tile "+ Trade" button and the card modal.
    if (await tradeBoard.addToLeftGuarded(searchEntry))
      toastTradeAdd(tradeBoard, searchEntry, props.useScryfallImgUrls ?? false)
  }

  const isCollectionCardAddDisabled = (entry: CollectionCardEntry): boolean => {
    const searchEntry = buildCollectionSearchEntry(entry, entryCard(entry))
    return !tradeBoard.left.canAddMore(searchEntry)
  }

  const currencyEntries = createMemo((): CollectionCardEntry[] => {
    const overlay = sessionCache.overlaid() // re-price after an in-session "Update Prices"
    return props.entries.map((entry) => {
      const cardKey = printingKey(entry.set, entry.collectorNumber)
      const card = overlay(props.cards[cardKey] ?? null)
      if (!card) return entry
      // A proxy and a custom-art copy price at 0 in every currency — the same
      // rule the bake and the price report apply, restated here because this
      // recompute replaces the baked figure whenever the currency changes or
      // prices are refreshed.
      const price =
        entryPricelessReason(entry) !== undefined
          ? 0
          : sitePriceForFinish(
              pricing.reads,
              card,
              finishOnPrinting(card, entry.finish),
              props.currency,
            )
      return { ...entry, price }
    })
  })

  const computedTotalPrice = createMemo(() => {
    return currencyEntries().reduce((sum, e) => sum + e.price, 0)
  })

  // Build flat card list from entries. The displayed card is language-resolved
  // (a `[ja]` entry shows its ja scan when baked); the price stays the one
  // `currencyEntries` computed from the printing's default-language object.
  // Resolved from the list's own record rather than read off the entry: the
  // editing panes carry no baked categories on their card data and pass the live
  // record instead. See `useListCategories`.
  const { categoriesFor, categoriesField } = useListCategories(() => props.categories)

  // A line as the quote rule sees it: the same row asks for its quote and reads it.
  // Priced and quoted at the finish the line shows on its printing
  // (`finishOnPrinting`): a bare line of a foil-only printing is that foil.
  const quoteRowOf = (entry: CollectionCardEntry): QuotableRow => {
    const card = entryCard(entry)
    return {
      card,
      finish: finishOnPrinting(card, entry.finish),
      language: entryLanguage(entry),
      priceless: pricelessFacts(entry, entryLabels(entry)),
    }
  }

  const toCardData = (
    { entry, index, count }: GroupedEntry,
    cardIds: readonly number[],
  ): CollectionCardData => {
    const row = quoteRowOf(entry)
    const card = row.card
    const labels = entryLabels(entry)
    return {
      name: entry.name,
      quantity: count,
      cmc: card?.cmc ?? 0,
      edhrec: card?.edhrec_rank ?? 999999,
      price: entry.price,
      type: card?.type_line ?? '',
      section: entry.section,
      fileOrder: entry.fileOrder,
      entryIndex: index,
      entry,
      cardIds,
      // Lowercased like the identical builder in `combined-list.ts`.
      setCode: entry.set.toLowerCase(),
      colorIdentity: card?.color_identity ?? [],
      hasPrinting: true,
      pinnedPrintingKey: printingKey(entry.set, entry.collectorNumber),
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
    }
  }

  // Built from the entries this run read, so each card's `entryIndex` is a
  // position in exactly the entries the modal looks its key up in. A card
  // carries the ids of the lines it stands for (a group's, or its entry's own),
  // so a tile's selection and its actions read its own row.
  const allCards = createMemo((): CollectionCardData[] => {
    const entries = currencyEntries()
    if (groupDuplicates()) {
      const ids = buildGroupIdIndex(entries)
      return groupDuplicateEntries(entries).map((group) =>
        toCardData(group, groupCardIds(ids, group.entry, true)),
      )
    }
    return entries.map((entry, index) =>
      toCardData({ entry, index, count: 1 }, entry.cardId !== undefined ? [entry.cardId] : []),
    )
  })

  const list: ListPageList = { kind: 'collection', name: () => props.name, slug: () => props.slug }
  const selection = useCardSelection(list)
  // The printings this page shows, for a deployment that quotes on demand.
  const quotable = (): BuylistQuoteRequest[] => quoteRequestsFor(props.entries.map(quoteRowOf))
  const page = useListPage<CollectionGroupBy, CollectionCardData>({
    selection,
    list,
    options: {
      groupByOptionsFor: (sellMode) => collectionGroupByOptions(sellMode, hasSections()),
      sortBys: COLLECTION_SORT_BYS,
      availableLabels: () => COLLECTION_LABEL_FILTERS,
      defaults,
    },
    cards: allCards,
    sectionOrder,
    categoryOrder: () => props.categories?.order ?? [],
    // Seed the session cache from this collection's baked card data so the
    // editor's card search and the trade page reuse it instead of re-fetching.
    seed: () => {
      sessionCache.seedCards(props.cards)
      sessionCache.seedPrintings(props.printings)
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

  // Language-resolved like the tiles, so a `[ja]` entry's modal shows the ja scan.
  const modalCard = createMemo((): ScryfallCard | null => {
    const entry = modalEntry()
    if (!entry) return null
    return entryCard(entry)
  })

  const modalOffersTrade = createMemo(
    () => modalEntry() !== undefined && !props.editMode && !props.onCardMove,
  )
  const handleModalAddToTrade = (): void => {
    const entry = modalEntry()
    if (entry) void handleCollectionAddToTrade(entry)
  }

  const modalAddToTradeDisabled = createMemo(() => {
    const entry = modalEntry()
    if (!entry) return true
    return isCollectionCardAddDisabled(entry)
  })

  const modalPrintings = createMemo(
    () => {
      const entry = modalEntry()
      return entry ? (props.printings[entry.name] ?? []) : []
    },
    { equals: sameItems },
  )

  // Every entry by its `&N`, so a grouped tile's move carries each copy's own
  // note and labels (grouping ignores the note) rather than the first entry's.
  const entryByCardId = createMemo(() => {
    const byId = new Map<number, CollectionCardEntry>()
    for (const e of currencyEntries()) if (e.cardId !== undefined) byId.set(e.cardId, e)
    return byId
  })

  /** The tile's lines for its move carry: its own entry first, then each grouped copy's. */
  const carryLinesOf = (
    entry: CollectionCardEntry,
    cardIds: readonly number[],
  ): CollectionCardEntry[] => [
    entry,
    ...cardIds.flatMap((id) => {
      const line = entryByCardId().get(id)
      return line === undefined ? [] : [line]
    }),
  ]

  // One card's tile. Nothing is read at the top: every value derived from the
  // row is a function, read where the JSX or a handler uses it.
  const CollectionTile = (tile: CollectionTileProps): JSX.Element => {
    const entry = () => tile.card.entry
    const showTrade = () => !props.editMode && !props.onCardMove
    const selectKey = () => lineSelectKey(entry(), tile.card.entryIndex)
    const selectTile = (): SelectionTile => ({
      key: selectKey(),
      name: tile.card.name,
      cardIds: tile.card.cardIds,
    })
    const buildSelected = (): SelectedCard => {
      const line = entry()
      const preview = resolveCardPreview(
        tile.card.card,
        Boolean(props.useScryfallImgUrls),
        tile.card.customArt,
      )
      return {
        key: selectKey(),
        name: tile.card.name,
        set: line.set.toLowerCase(),
        collectorNumber: line.collectorNumber,
        finish: line.finish,
        condition: line.condition,
        language: entryLanguage(line),
        labels: entryLabels(line),
        moveCarry: selectionMoveCarry(carryLinesOf(line, tile.card.cardIds), props.listLabels),
        tags: line.tags,
        customArt: tile.card.customArt,
        hasCustomArt: tile.card.hasCustomArt,
        note: line.note,
        quantity: tile.card.quantity,
        groupSize: tile.card.quantity,
        price: tile.card.price,
        scryfallCard: tile.card.card,
        image: preview.image || undefined,
        sideways: preview.sideways,
        sourceName: props.name,
        sourceSlug: props.slug,
        unnumbered: props.unnumbered,
        sourceKind: 'collection',
        // An ungrouped copy's trade cap is its duplicate group's size, as the
        // tile's own "+ Trade" has it, so copies ticked one by one all go.
        maxQty: groupDuplicates()
          ? tile.card.quantity
          : collectionTradeMaxQty(line, collectionQtyMap()),
        cardIds: [...tile.card.cardIds],
      }
    }
    const contextInfo = (): CardContextInfo => {
      const line = entry()
      return {
        cardName: tile.card.name,
        card: tile.card.card,
        cardIds: [...tile.card.cardIds],
        quantity: tile.card.quantity,
        set: line.set,
        collectorNumber: line.collectorNumber,
        finish: line.finish,
        condition: line.condition,
      }
    }
    const setCN = () => `${entry().set.toUpperCase()}:${entry().collectorNumber}`
    return (
      <CardItem
        name={tile.card.name}
        quantity={tile.card.quantity}
        card={tile.card.card}
        customArt={tile.card.customArt}
        symbolMap={props.symbolMap}
        buylistPrice={tile.card.buylistPrice}
        viewMode={page.toolbar.viewMode()}
        hideCount={!groupDuplicates()}
        useScryfallImgUrls={props.useScryfallImgUrls}
        onCardClick={() => props.onOpenModal(String(tile.card.entryIndex))}
        onTooltipEnter={(src, sideways) => page.tooltip.setTooltip({ src, sideways })}
        onTooltipLeave={() => page.tooltip.setTooltip(null)}
        collectionFinish={finishOnPrinting(entryCard(entry()), entry().finish)}
        collectionCondition={entry().condition}
        collectionLanguage={entryLanguage(entry())}
        collectionSetCN={setCN()}
        collectionPrice={entry().price}
        labelBadges={entry().labels}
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
        onAddToTrade={showTrade() ? () => void handleCollectionAddToTrade(entry()) : undefined}
        addToTradeDisabled={showTrade() ? isCollectionCardAddDisabled(entry()) : undefined}
        selectable={true}
        selectState={page.selection.state(selectTile())}
        onToggleSelect={() => page.selection.toggle(buildSelected())}
      />
    )
  }
  const renderTile = (card: Accessor<CollectionCardData>): JSX.Element => (
    <CollectionTile card={card()} />
  )

  const modalMeta = createMemo(() => {
    if (!modalEntry() || !modalCard()) return undefined
    const entry = modalEntry()!
    const card = modalCard()!
    const parts: MetaEntry[] = []
    if (pricing.view.enabled()) parts.push({ label: 'price', value: entryPriceText(entry) })
    parts.push({
      label: 'set',
      value: `${entry.set.toUpperCase()}:${entry.collectorNumber}`,
    })
    if (entry.finish) {
      parts.push({
        label: 'finish',
        value: finishName(t, entry.finish),
      })
    }
    if (entry.condition) {
      parts.push({ label: 'condition', value: conditionLabel(entry.condition) })
    }
    const language = entryLanguage(entry)
    if (language) {
      parts.push({ label: 'language', value: languageLabel(language, locale()) })
    }
    // The modal is the full-truth view, so it shows the *effective* labels —
    // inherited defaults included — unlike the tiles, which badge overrides only.
    const labels = entryLabels(entry)
    if (labels.length > 0) {
      parts.push({
        label: 'labels',
        value: cardLabelsDisplay(labels, locale()),
      })
    }
    parts.push({
      label: 'rarity',
      value: rarityName(t, card.rarity),
    })
    return parts
  })

  const serializeCollection = (format: ExportFormat): string => {
    switch (format) {
      case 'txt':
        return collectionToText(props.entries)
      case 'md':
        return collectionToMarkdown(
          props.name,
          props.entries,
          sectionOrder(),
          frontMatterFor({
            description: props.description,
            labels: props.listLabels,
            image: props.listImage,
          }),
        )
      case 'csv':
        return collectionToCsv(props.entries)
    }
  }

  // Built once: a stable object keeps the header's `<Show>` from flipping on every read.
  const exportFormats: ListPageExport = { serialize: serializeCollection }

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
      extraToggles={[
        {
          label: t('site.collection.groupDuplicates'),
          checked: groupDuplicates(),
          onChange: () => setGroupDuplicates((prev) => !prev),
        },
      ]}
      statsLead={
        <PageCountAndTotal
          count={props.entries.length}
          total={computedTotalPrice()}
          estimated={false}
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
      }
    />
  )
}
