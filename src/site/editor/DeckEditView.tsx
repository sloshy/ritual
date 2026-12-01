import { type Component, createMemo, createSignal, useContext } from 'solid-js'
import type { DeckDetail } from '../../list/site-data'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { DeckData } from '../../list/deck'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { EditorSelection, ListPageConfig } from '../../editor/editor-config'
import type { DeckCardDataActions } from '../../editor/useDeckCardData'
import { createListSource, type ListLoader } from '../../editor/list-source'
import { useEditorDefaults } from '../../editor/useEditorDefaults'
import { DECK_MODEL_OPS, applyDeckChangePrinting } from '../../editor/deck-config'
import { useDeckEditController, DeckEditorBody, type DeckLoad } from './DeckEditController'
import { deckToExportText } from '../../list/deck-text'
import { cardCategoriesOf } from '../../list/card-categories-record'
import { DeckPage } from '../DeckPage'
import { SessionCacheContext } from '../../list-view/session-cache'
import { createSiteSearch } from './site-search'
import { SiteBackendContext } from '../site-backend'
import { createPublicSwapSourceProvider } from './swap-sources'
import { backfillImportedCard } from './backfill-added-card'
import { EditViewFrame } from './EditViewFrame'
import { sessionMemoryFor } from './edit-session-memory'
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

  // The deck as this editor opened it, for the editor's life: a detail the
  // route re-reads meanwhile (a hosted site falling back to its baked file)
  // reaches neither the session, the Original view nor a discard.
  const baseline = createMemo<DeckDetail>((prev) => prev ?? props.detail)
  const deckName = (): string => baseline().deck.name

  // Synchronous: the public editor's load never pends and never fails.
  // `applyChangeToDeck` clones on edit, so handing the editor the baked deck
  // directly is safe — the original is never mutated and a discard reloads it.
  const loadDeck: ListLoader<DeckLoad> = (slug) => {
    const detail = baseline()
    return {
      slug,
      data: detail.deck,
      contentHash: '',
      sectionOrder: [],
      categories: detail.categories ?? null,
      categoryWarnings: [],
      labels: detail.labels,
      customArt: undefined,
      cards: {
        cards: detail.cards,
        printings: detail.printings,
        lowestPriceCards: detail.lowestPriceCards ?? {},
        lowestPriceCardsEur: detail.lowestPriceCardsEur ?? {},
        lowestPriceCardsTix: detail.lowestPriceCardsTix ?? {},
        symbolMap: detail.symbolMap,
      },
    }
  }
  const selection: EditorSelection = { slug: () => props.slug }
  const source = createListSource(loadDeck, selection.slug)

  const page = (cardActions: DeckCardDataActions): ListPageConfig<DeckData> => ({
    currency: () => props.currency,
    // Single preloaded item — no network. The selector is hidden.
    fetchList: () => [{ slug: props.slug, name: deckName() }],
    ...sessionMemoryFor('deck', deckName),
    listType: 'deck',
    moveTargets: () => props.moveTargets?.() ?? [],
    swapSources: createPublicSwapSourceProvider(
      backend.connection,
      sessionCache,
      () => props.shareLists ?? [],
    ),
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    onCardAdded: (cardName, scryfallCard) =>
      backfillImportedCard(search, cardName, scryfallCard, cardActions.addCard),

    model: DECK_MODEL_OPS,
    applyChangePrinting: applyDeckChangePrinting,
  })

  const ctrl = useDeckEditController({ source, selection, page })

  return (
    <EditViewFrame
      changeCount={ctrl.editor.changeCount()}
      onDiscard={ctrl.editor.dialogs.openDiscard}
      onExit={props.onExit}
      jsonFilename={`${safeFilename(deckName())}-edits.json`}
      kind="deck"
      slug={props.slug}
      listName={deckName()}
      onImport={(changes) => ctrl.editor.importChanges(changes)}
      countRestorable={ctrl.editor.importableCount}
      bulkEdit={ctrl.bulkEdit}
      changes={ctrl.editor.liveChanges()}
      sessionChanges={ctrl.editor.sessionChanges()}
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
          search={search}
          currency={props.currency}
          useScryfallImgUrls={baseline().useScryfallImgUrls}
          showSave={false}
          showDiscard={false}
          fullWidth={false}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={props.enableSellMode}
          bakedBuylist={() => baseline().buylist}
          cardsCardKingdom={baseline().cardsCardKingdom}
          shareLists={props.shareLists}
          swap={ctrl.swapWizardProps({ currency: props.currency })}
        />
      }
      original={
        <DeckPage
          deck={baseline().deck}
          listLabels={baseline().labels}
          cards={baseline().cards}
          printings={baseline().printings ?? {}}
          categories={baseline().categories}
          lowestPriceCards={baseline().lowestPriceCards}
          lowestPriceCardsEur={baseline().lowestPriceCardsEur}
          lowestPriceCardsTix={baseline().lowestPriceCardsTix}
          cardsCardKingdom={baseline().cardsCardKingdom}
          lowestPriceCardsCardKingdom={baseline().lowestPriceCardsCardKingdom}
          symbolMap={baseline().symbolMap}
          useScryfallImgUrls={baseline().useScryfallImgUrls}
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
          bakedBuylist={() => baseline().buylist}
          // Forwarded so the "Original" toolbar offers the same share filters
          // as the edited side (still excluding this deck itself).
          shareLists={props.shareLists}
        />
      }
    />
  )
}
