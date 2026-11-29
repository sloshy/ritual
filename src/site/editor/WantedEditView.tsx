import { type Component, createSignal, useContext } from 'solid-js'
import type { WantedListDetail, WantedListCardEntry } from '../../list/site-data'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { ListPageConfig } from '../../editor/editor-config'
import type { EntryCardDataActions } from '../../editor/useEntryCardData'
import { collectExistingIds } from '../../card/card-id'
import { useEditorDefaults } from '../../editor/useEditorDefaults'
import { applyChangeToWantedList } from '../../changes/wanted-changes'
import { countsBySection, sectionOfTarget } from '../../editor/section-helpers'
import { findEntryByIdOrName } from '../../changes/entry-targeting'
import { useFlatListEditController } from '../../editor/flat-list-controller'
import { applyWantedChangePrinting, wantedPrintingOf } from '../../editor/wanted-config'
import { WantedEditorBody } from './WantedEditorBody'
import { frontMatterFor, wantedToMarkdown } from '../../list/list-export'
import { WantedListPage } from '../WantedListPage'
import { SessionCacheContext } from '../../list-view/session-cache'
import { createSiteSearch } from './site-search'
import { SiteBackendContext } from '../site-backend'
import { backfillImportedCard } from './backfill-added-card'
import { EditViewFrame } from './EditViewFrame'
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

  const buildConfig = (
    cardActions: EntryCardDataActions,
  ): ListPageConfig<WantedListCardEntry[]> => ({
    currency: () => props.currency,
    fetchList: () => Promise.resolve(undefined),
    extractListItems: () => [{ slug: props.slug, name: props.detail.name }],
    fetchData: () => Promise.resolve(props.detail),
    showSelector: false,
    commit: () => Promise.resolve(undefined),
    listType: 'wanted',
    moveTargets: () => props.moveTargets?.() ?? [],

    processLoadResponse: () => ({
      data: props.detail.entries,
      poolIds: collectExistingIds(props.detail.entries),
      contentHash: '',
      extra: {
        sectionOrder: props.detail.sectionOrder ?? [],
        categories: props.detail.categories ?? null,
      },
    }),
    loadCardData: () =>
      cardActions.load({
        cards: props.detail.cards,
        printings: props.detail.printings,
        symbolMap: props.detail.symbolMap,
      }),
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    onCardAdded: (cardName, scryfallCard) =>
      backfillImportedCard(search, cardName, scryfallCard, cardActions.addCard),

    applyChangePrinting: applyWantedChangePrinting,
    hasData: (entries) => entries.length > 0,

    findCurrentFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findOriginalFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findCardId: (entries, cardName) => entries.find((e) => e.name === cardName)?.cardId,

    cardCountsBySection: countsBySection,
    cardSectionOf: sectionOfTarget,
  })

  const ctrl = useFlatListEditController<WantedListCardEntry>({
    buildConfig,
    initialSlug: props.slug,
    applyChange: applyChangeToWantedList,
    printingOf: wantedPrintingOf,
    // A wanted list carries no labels, so it has no default for a move to carry.
    listLabels: () => undefined,
  })

  const changeCount = () => ctrl.editor.changes.changeCount()

  const safe = () => safeFilename(props.detail.name)

  return (
    <EditViewFrame
      changeCount={changeCount()}
      onDiscard={ctrl.editor.dialogs.openDiscard}
      onExit={props.onExit}
      jsonFilename={`${safe()}-edits.json`}
      kind="wanted"
      slug={props.slug}
      listName={props.detail.name}
      onImport={(changes) => ctrl.editor.importChanges(changes)}
      onRestore={(changes) => ctrl.editor.restoreChanges(changes)}
      bulkEdit={ctrl.bulkEdit}
      changes={() => ctrl.editor.changes.changes()}
      ready={() => !ctrl.editor.status.loading && ctrl.editor.data() != null}
      fileExports={[
        {
          label: () => t('site.editor.downloadWanted'),
          filename: `${safe()}.md`,
          build: () =>
            wantedToMarkdown(
              props.detail.name,
              ctrl.editor.data() ?? [],
              ctrl.editor.sectionOrder(),
              frontMatterFor({
                description: props.detail.description,
                image: props.detail.listImage,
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
          useScryfallImgUrls={props.detail.useScryfallImgUrls}
          name={props.detail.name}
          description={props.detail.description}
          showSave={false}
          showDiscard={false}
          fullWidth={false}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => props.detail.buylist}
          cardsCardKingdom={props.detail.cardsCardKingdom}
          shareLists={props.shareLists}
        />
      }
      original={
        <WantedListPage
          name={props.detail.name}
          description={props.detail.description}
          entries={props.detail.entries}
          sectionOrder={props.detail.sectionOrder}
          cards={props.detail.cards}
          cardsCardKingdom={props.detail.cardsCardKingdom}
          printings={props.detail.printings ?? {}}
          categories={props.detail.categories}
          symbolMap={props.detail.symbolMap}
          useScryfallImgUrls={props.detail.useScryfallImgUrls}
          totalPrice={props.detail.totalPrice}
          modalCardKey={originalModalCard()}
          onOpenModal={setOriginalModalCard}
          onCloseModal={() => setOriginalModalCard(null)}
          currency={props.currency}
          // Forwarded so the "Original" view's toolbar carries the sell control
          // that matches the buylist badges its tiles render: `buylistFieldsFor`
          // is gated on the global mode, not on this page's own support flag, so
          // without these the view would show prices with nothing to turn off.
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => props.detail.buylist}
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
