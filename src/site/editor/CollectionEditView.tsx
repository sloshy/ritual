import { type Component, createMemo, createSignal, useContext } from 'solid-js'
import type { CollectionDetail, CollectionCardEntry } from '../../list/site-data'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { EditorSelection, ListPageConfig } from '../../editor/editor-config'
import type { EntryCardDataActions } from '../../editor/useEntryCardData'
import { useEditorDefaults } from '../../editor/useEditorDefaults'
import { applyChangeToCollection } from '../../changes/collection-changes'
import { useFlatListEditController, type FlatLoad } from '../../editor/flat-list-controller'
import { createListSource, type ListLoader } from '../../editor/list-source'
import {
  COLLECTION_MODEL_OPS,
  applyCollectionChangePrinting,
  collectionPrintingOf,
} from '../../editor/collection-config'
import { CollectionEditorBody } from './CollectionEditorBody'
import { collectionToMarkdown, collectionToCsv, frontMatterFor } from '../../list/list-export'
import { CollectionPage } from '../CollectionPage'
import { SessionCacheContext } from '../../list-view/session-cache'
import { createSiteSearch } from './site-search'
import { SiteBackendContext } from '../site-backend'
import { createPublicSwapSourceProvider } from './swap-sources'
import { backfillImportedCard } from './backfill-added-card'
import { EditViewFrame } from './EditViewFrame'
import { sessionMemoryFor } from './edit-session-memory'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type CollectionEditViewProps = {
  detail: CollectionDetail
  slug: string
  currency: PriceCurrency
  /** Offer sell mode; true only on a site built with `site.sellMode` on. */
  enableSellMode?: boolean
  onExit: () => void
  /** Other lists a card can be moved into (excludes this collection). */
  moveTargets?: () => ListRef[]
  /** Every list on the site, for the toolbar's share filters (the page drops itself). */
  shareLists?: readonly NamedListRef[]
}

/** Public-site collection editor — mirrors {@link DeckEditView} for the flat collection list. */
export const CollectionEditView: Component<CollectionEditViewProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const search = createSiteSearch(backend.connection, sessionCache)
  const defaults = useEditorDefaults('collection')
  const [originalModalCard, setOriginalModalCard] = createSignal<string | null>(null)
  const t = useT()

  // The list as this editor opened it, for the editor's life: a detail the
  // route re-reads meanwhile (a hosted site falling back to its baked file)
  // reaches neither the session, the Original view nor a discard.
  const baseline = createMemo<CollectionDetail>((prev) => prev ?? props.detail)
  const listName = (): string => baseline().name

  // Synchronous: the public editor's load never pends and never fails.
  const loadList: ListLoader<FlatLoad<CollectionCardEntry>> = (slug) => {
    const detail = baseline()
    return {
      slug,
      data: detail.entries,
      contentHash: '',
      sectionOrder: detail.sectionOrder ?? [],
      categories: detail.categories ?? null,
      categoryWarnings: [],
      labels: detail.labels,
      customArt: undefined,
      cards: { cards: detail.cards, printings: detail.printings, symbolMap: detail.symbolMap },
    }
  }
  const selection: EditorSelection = { slug: () => props.slug }
  const source = createListSource(loadList, selection.slug)

  const page = (cardActions: EntryCardDataActions): ListPageConfig<CollectionCardEntry[]> => ({
    currency: () => props.currency,
    // Single preloaded item — no network. The selector is hidden.
    fetchList: () => [{ slug: props.slug, name: listName() }],
    ...sessionMemoryFor('collection', listName),
    listType: 'collection',
    moveTargets: () => props.moveTargets?.() ?? [],
    swapSources: createPublicSwapSourceProvider(
      backend.connection,
      sessionCache,
      () => props.shareLists ?? [],
    ),
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    onCardAdded: (cardName, scryfallCard) =>
      backfillImportedCard(search, cardName, scryfallCard, cardActions.addCard),

    model: COLLECTION_MODEL_OPS,
    applyChangePrinting: applyCollectionChangePrinting,
  })

  const ctrl = useFlatListEditController<CollectionCardEntry>({
    source,
    selection,
    page,
    applyChange: applyChangeToCollection,
    printingOf: collectionPrintingOf,
  })

  const safe = () => safeFilename(listName())

  return (
    <EditViewFrame
      changeCount={ctrl.editor.changeCount()}
      onDiscard={ctrl.editor.dialogs.openDiscard}
      onExit={props.onExit}
      jsonFilename={`${safe()}-edits.json`}
      kind="collection"
      slug={props.slug}
      listName={listName()}
      onImport={(changes) => ctrl.editor.importChanges(changes)}
      countRestorable={ctrl.editor.importableCount}
      bulkEdit={ctrl.bulkEdit}
      changes={ctrl.editor.liveChanges()}
      sessionChanges={ctrl.editor.sessionChanges()}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      fileExports={[
        {
          label: () => t('site.editor.downloadCollection'),
          filename: `${safe()}.md`,
          build: () =>
            collectionToMarkdown(
              listName(),
              ctrl.editor.data() ?? [],
              ctrl.editor.sectionOrder(),
              frontMatterFor({
                description: baseline().description,
                labels: baseline().labels,
                image: baseline().listImage,
              }),
            ),
        },
        {
          label: () => t('site.editor.downloadCollectionCsv'),
          filename: `${safe()}.csv`,
          mime: 'text/csv',
          build: () => collectionToCsv(ctrl.editor.data() ?? []),
        },
      ]}
      edited={
        <CollectionEditorBody
          ctrl={ctrl}
          defaults={defaults}
          search={search}
          currency={props.currency}
          useScryfallImgUrls={baseline().useScryfallImgUrls}
          name={listName()}
          description={baseline().description}
          showSave={false}
          showDiscard={false}
          fullWidth={false}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => baseline().buylist}
          shareLists={props.shareLists}
          swap={ctrl.swapWizardProps({ currency: props.currency })}
        />
      }
      original={
        <CollectionPage
          name={listName()}
          description={baseline().description}
          entries={baseline().entries}
          sectionOrder={baseline().sectionOrder}
          listLabels={baseline().labels}
          cards={baseline().cards}
          printings={baseline().printings ?? {}}
          categories={baseline().categories}
          symbolMap={baseline().symbolMap}
          useScryfallImgUrls={baseline().useScryfallImgUrls}
          totalPrice={baseline().totalPrice}
          modalCardKey={originalModalCard()}
          onOpenModal={setOriginalModalCard}
          onCloseModal={() => setOriginalModalCard(null)}
          currency={props.currency}
          // Forwarded so the "Original" view's toolbar carries the sell control
          // that matches the buylist badges its tiles render: `buylistFieldsFor`
          // is gated on the global mode, not on this page's own support flag, so
          // without these the view would show prices with nothing to turn off.
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => baseline().buylist}
          // Forwarded so the "Original" toolbar offers the same share filters
          // as the edited side; the slug is what lets it exclude this
          // collection itself from the options.
          slug={props.slug}
          shareLists={props.shareLists}
        />
      }
    />
  )
}
