import { type Component, createMemo, createSignal, useContext } from 'solid-js'
import type { WantedListDetail, WantedListCardEntry } from '../../list/site-data'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { EditorSelection, ListPageConfig } from '../../editor/editor-config'
import type { EntryCardDataActions } from '../../editor/useEntryCardData'
import { useEditorDefaults } from '../../editor/useEditorDefaults'
import { applyChangeToWantedList } from '../../changes/wanted-changes'
import { useFlatListEditController, type FlatLoad } from '../../editor/flat-list-controller'
import { createListSource, type ListLoader } from '../../editor/list-source'
import {
  WANTED_MODEL_OPS,
  applyWantedChangePrinting,
  wantedPrintingOf,
} from '../../editor/wanted-config'
import { WantedEditorBody } from './WantedEditorBody'
import { frontMatterFor, wantedToMarkdown } from '../../list/list-export'
import { WantedListPage } from '../WantedListPage'
import { SessionCacheContext } from '../../list-view/session-cache'
import { createSiteSearch } from './site-search'
import { SiteBackendContext } from '../site-backend'
import { backfillImportedCard } from './backfill-added-card'
import { EditViewFrame } from './EditViewFrame'
import { sessionMemoryFor } from './edit-session-memory'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type WantedEditViewProps = {
  detail: WantedListDetail
  slug: string
  currency: PriceCurrency
  /** Offer sell mode; true only on a site built with `site.sellMode` on. */
  enableSellMode?: boolean
  onExit: () => void
  /** Other lists a card can be moved into (excludes this wanted list). */
  moveTargets?: () => ListRef[]
  /** Every list on the site, for the toolbar's share filters (the page drops itself). */
  shareLists?: readonly NamedListRef[]
}

/** Public-site wanted-list editor — mirrors {@link DeckEditView} for the flat wanted list. */
export const WantedEditView: Component<WantedEditViewProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const search = createSiteSearch(backend.connection, sessionCache)
  const defaults = useEditorDefaults('wanted')
  const [originalModalCard, setOriginalModalCard] = createSignal<string | null>(null)
  const t = useT()

  // The list as this editor opened it, for the editor's life: a detail the
  // route re-reads meanwhile (a hosted site falling back to its baked file)
  // reaches neither the session, the Original view nor a discard.
  const baseline = createMemo<WantedListDetail>((prev) => prev ?? props.detail)
  const listName = (): string => baseline().name

  // Synchronous: the public editor's load never pends and never fails.
  const loadList: ListLoader<FlatLoad<WantedListCardEntry>> = (slug) => {
    const detail = baseline()
    return {
      slug,
      data: detail.entries,
      contentHash: '',
      sectionOrder: detail.sectionOrder ?? [],
      categories: detail.categories ?? null,
      categoryWarnings: [],
      labels: undefined,
      customArt: undefined,
      cards: { cards: detail.cards, printings: detail.printings, symbolMap: detail.symbolMap },
    }
  }
  const selection: EditorSelection = { slug: () => props.slug }
  const source = createListSource(loadList, selection.slug)

  const page = (cardActions: EntryCardDataActions): ListPageConfig<WantedListCardEntry[]> => ({
    currency: () => props.currency,
    // Single preloaded item — no network. The selector is hidden.
    fetchList: () => [{ slug: props.slug, name: listName() }],
    ...sessionMemoryFor('wanted', listName),
    listType: 'wanted',
    moveTargets: () => props.moveTargets?.() ?? [],
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    onCardAdded: (cardName, scryfallCard) =>
      backfillImportedCard(search, cardName, scryfallCard, cardActions.addCard),

    model: WANTED_MODEL_OPS,
    applyChangePrinting: applyWantedChangePrinting,
  })

  const ctrl = useFlatListEditController<WantedListCardEntry>({
    source,
    selection,
    page,
    applyChange: applyChangeToWantedList,
    printingOf: wantedPrintingOf,
  })

  const safe = () => safeFilename(listName())

  return (
    <EditViewFrame
      changeCount={ctrl.editor.changeCount()}
      onDiscard={ctrl.editor.dialogs.openDiscard}
      onExit={props.onExit}
      jsonFilename={`${safe()}-edits.json`}
      kind="wanted"
      slug={props.slug}
      listName={listName()}
      onImport={(changes) => ctrl.editor.importChanges(changes)}
      countRestorable={ctrl.editor.importableCount}
      bulkEdit={ctrl.bulkEdit}
      changes={ctrl.editor.liveChanges()}
      sessionChanges={ctrl.editor.sessionChanges()}
      fileExports={[
        {
          label: () => t('site.editor.downloadWanted'),
          filename: `${safe()}.md`,
          build: () =>
            wantedToMarkdown(
              listName(),
              ctrl.editor.data() ?? [],
              ctrl.editor.sectionOrder(),
              frontMatterFor({
                description: baseline().description,
                image: baseline().listImage,
              }),
            ),
        },
      ]}
      edited={
        <WantedEditorBody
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
          cardsCardKingdom={baseline().cardsCardKingdom}
          shareLists={props.shareLists}
        />
      }
      original={
        <WantedListPage
          name={listName()}
          description={baseline().description}
          entries={baseline().entries}
          sectionOrder={baseline().sectionOrder}
          cards={baseline().cards}
          cardsCardKingdom={baseline().cardsCardKingdom}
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
          // as the edited side; the slug is what lets it exclude this wanted
          // list itself from the options.
          slug={props.slug}
          shareLists={props.shareLists}
        />
      }
    />
  )
}
