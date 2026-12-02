import { type Component, createMemo, createSignal } from 'solid-js'
import type { DeckDetail } from '../../list/site-data'
import { createListSource, type ListLoader } from '../../editor/list-source'
import { useDeckEditController, DeckEditorBody, type DeckLoad } from './DeckEditController'
import { deckToExportText } from '../../list/deck-text'
import { cardCategoriesOf } from '../../list/card-categories-record'
import { DeckPage } from '../DeckPage'
import { EditViewFrame } from './EditViewFrame'
import { usePublicEditorPage, type PublicEditViewProps } from './public-editor-page'
import { publicLoadShared } from './public-editor-load'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type DeckEditViewProps = PublicEditViewProps & {
  detail: DeckDetail
}

/**
 * Public-site deck editor: mounts the shared editor against the already-loaded
 * deck JSON (no server). Edits are ephemeral; the visitor toggles between the
 * original and their edited copy, discards, or exports a change-list JSON / an
 * updated deck file.
 */
export const DeckEditView: Component<DeckEditViewProps> = (props) => {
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
      ...publicLoadShared(slug, detail),
      data: detail.deck,
      sectionOrder: [],
      labels: detail.labels,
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
  const page = usePublicEditorPage('deck', {
    slug: () => props.slug,
    name: deckName,
    currency: () => props.currency,
    moveTargets: () => props.moveTargets?.() ?? [],
    shareLists: () => props.shareLists ?? [],
  })
  const source = createListSource(loadDeck, page.selection.slug)
  const ctrl = useDeckEditController({
    source,
    selection: page.selection,
    host: (cardActions) => ({ ...page.host(cardActions.addCard), swapSources: page.swapSources() }),
  })

  return (
    <EditViewFrame
      editor={ctrl.editor}
      onExit={props.onExit}
      jsonFilename={`${safeFilename(deckName())}-edits.json`}
      kind="deck"
      slug={props.slug}
      listName={deckName()}
      bulkEdit={ctrl.bulkEdit}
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
          defaults={page.defaults}
          search={page.search}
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
