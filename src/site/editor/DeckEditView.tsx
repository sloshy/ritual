import { type Component, createSignal, useContext } from 'solid-js'
import type { DeckDetail } from '../../list/site-data'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { DeckData } from '../../list/deck'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { ListPageConfig } from '../../editor/editor-config'
import type { DeckCardDataActions } from '../../editor/useDeckCardData'
import { collectDeckCardIds } from '../../card/card-id'
import { useEditorDefaults } from '../../editor/useEditorDefaults'
import {
  applyDeckChangePrinting,
  findDeckFinish,
  findDeckCardId,
  deckCountsBySection,
  findDeckCardSection,
} from '../../editor/deck-config'
import { useDeckEditController, DeckEditorBody } from './DeckEditController'
import { deckToExportText } from '../../list/deck-text'
import { cardCategoriesOf } from '../../list/card-categories-record'
import { DeckPage } from '../DeckPage'
import { SessionCacheContext } from '../../list-view/session-cache'
import { createSiteSearch } from './site-search'
import { SiteBackendContext } from '../site-backend'
import { createPublicSwapSourceProvider } from './swap-sources'
import { backfillImportedCard } from './backfill-added-card'
import { EditViewFrame } from './EditViewFrame'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type DeckEditViewProps = {
  detail: DeckDetail
  slug: string
  currency: PriceCurrency
  /** Offer sell mode; true only on a site built with `site.sellMode` on. */
  enableSellMode?: boolean
  /** Leave edit mode, returning to the published deck view. */
  onExit: () => void
  /** Other lists a card can be moved into (excludes this deck). */
  moveTargets?: () => ListRef[]
  /** Every list on the site, for the toolbar's share filters (the page drops itself). */
  shareLists?: readonly NamedListRef[]
}

/**
 * Public-site deck editor: mounts the shared editor against the already-loaded
 * deck JSON (no server). Edits are ephemeral; the visitor toggles between the
 * original and their edited copy, discards, or exports a change-list JSON / an
 * updated deck file.
 */
export const DeckEditView: Component<DeckEditViewProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const search = createSiteSearch(backend.connection, sessionCache)
  const defaults = useEditorDefaults('deck')
  const [originalModalCard, setOriginalModalCard] = createSignal<string | null>(null)
  const t = useT()

  const deckName = () => props.detail.deck.name

  const buildConfig = (cardActions: DeckCardDataActions): ListPageConfig<DeckData> => ({
    currency: () => props.currency,
    // Single preloaded item — no list, no network. The selector is hidden.
    fetchList: () => Promise.resolve(undefined),
    extractListItems: () => [{ slug: props.slug, name: deckName() }],
    fetchData: () => Promise.resolve(props.detail),
    showSelector: false,
    // The public editor exports via the banner, not a save button — commit is unused.
    commit: () => Promise.resolve(undefined),
    listType: 'deck',
    moveTargets: () => props.moveTargets?.() ?? [],
    swapSources: createPublicSwapSourceProvider(
      backend.connection,
      sessionCache,
      () => props.shareLists ?? [],
    ),

    // `applyChangeToDeck` clones on edit, so handing the editor the baked deck
    // directly is safe — the original is never mutated and a discard reloads it.
    processLoadResponse: () => ({
      data: props.detail.deck,
      poolIds: collectDeckCardIds(props.detail.deck),
      contentHash: '',
      extra: { categories: props.detail.categories ?? null },
    }),
    loadCardData: () =>
      cardActions.load({
        cards: props.detail.cards,
        printings: props.detail.printings,
        lowestPriceCards: props.detail.lowestPriceCards ?? {},
        lowestPriceCardsEur: props.detail.lowestPriceCardsEur ?? {},
        lowestPriceCardsTix: props.detail.lowestPriceCardsTix ?? {},
        symbolMap: props.detail.symbolMap,
      }),
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    onCardAdded: (cardName, scryfallCard) =>
      backfillImportedCard(search, cardName, scryfallCard, cardActions.addCard),

    applyChangePrinting: applyDeckChangePrinting,
    hasData: () => true,
    findCurrentFinish: findDeckFinish,
    // One resolver for both: the "original" side reads the same shape, just
    // the pristine copy of it.
    findOriginalFinish: findDeckFinish,
    findCardId: findDeckCardId,

    sectionsOf: (deck) => deck.sections.map((s) => s.name),
    cardCountsBySection: deckCountsBySection,
    cardSectionOf: findDeckCardSection,
  })

  const ctrl = useDeckEditController(buildConfig, props.slug, () => props.detail.labels)
  const changeCount = () => ctrl.editor.changes.changeCount()

  return (
    <EditViewFrame
      changeCount={changeCount()}
      onDiscard={ctrl.editor.dialogs.openDiscard}
      onExit={props.onExit}
      jsonFilename={`${safeFilename(deckName())}-edits.json`}
      kind="deck"
      slug={props.slug}
      listName={deckName()}
      onImport={(changes) => ctrl.editor.importChanges(changes)}
      onRestore={(changes) => ctrl.editor.restoreChanges(changes)}
      bulkEdit={ctrl.bulkEdit}
      changes={() => ctrl.editor.changes.changes()}
      ready={() => !ctrl.editor.status.loading && ctrl.editor.data() != null}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      fileExports={[
        {
          label: () => t('site.editor.downloadDeck'),
          filename: `${safeFilename(deckName())}.txt`,
          build: () => {
            const d = ctrl.editor.data()
            if (!d) return ''
            const record = ctrl.editor.categoriesRecord()
            return deckToExportText(d, (name) => cardCategoriesOf(record, name))
          },
        },
      ]}
      edited={
        <DeckEditorBody
          ctrl={ctrl}
          defaults={defaults}
          // The deck's front-matter default labels, exactly as the "Original"
          // view below gets them: without these the two sides would price an
          // inherited `proxy` differently with zero edits made.
          listLabels={props.detail.labels}
          search={search}
          currency={props.currency}
          useScryfallImgUrls={props.detail.useScryfallImgUrls}
          showSave={false}
          showDiscard={false}
          fullWidth={false}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => props.detail.buylist}
          cardsCardKingdom={props.detail.cardsCardKingdom}
          shareLists={props.shareLists}
          swap={ctrl.swapWizardProps({ currency: props.currency })}
        />
      }
      original={
        <DeckPage
          deck={props.detail.deck}
          listLabels={props.detail.labels}
          cards={props.detail.cards}
          printings={props.detail.printings ?? {}}
          categories={props.detail.categories}
          lowestPriceCards={props.detail.lowestPriceCards}
          lowestPriceCardsEur={props.detail.lowestPriceCardsEur}
          lowestPriceCardsTix={props.detail.lowestPriceCardsTix}
          cardsCardKingdom={props.detail.cardsCardKingdom}
          lowestPriceCardsCardKingdom={props.detail.lowestPriceCardsCardKingdom}
          symbolMap={props.detail.symbolMap}
          useScryfallImgUrls={props.detail.useScryfallImgUrls}
          modalCardName={originalModalCard()}
          onOpenModal={setOriginalModalCard}
          onCloseModal={() => setOriginalModalCard(null)}
          currency={props.currency}
          slug={props.slug}
          // Forwarded so the "Original" view's toolbar carries the sell control
          // that matches the buylist badges its tiles render: `buylistFieldsFor`
          // is gated on the global mode, not on this page's own support flag, so
          // without these the view would show prices with nothing to turn off.
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => props.detail.buylist}
          // Forwarded so the "Original" toolbar offers the same share filters
          // as the edited side (still excluding this deck itself).
          shareLists={props.shareLists}
        />
      }
    />
  )
}
