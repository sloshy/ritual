import type { JSX } from '@solidjs/web'
import { createMemo } from 'solid-js'
import type { CardKingdomCards, WantedListCardEntry } from '../../list/site-data'
import type { WantedBulkEditBundle } from '../../list-view/selection-edit-actions'
import { WantedListPage } from '../WantedListPage'
import { withEntryArt } from '../../editor/card-art-view'
import { FlatListEditorShell } from '../../editor/flat-list-controller'
import type { FlatEditorBodyCommonProps } from './editor-body-props'

type WantedEditorBodyProps = FlatEditorBodyCommonProps<WantedListCardEntry> & {
  /**
   * Card Kingdom's baked printing picks for this list, forwarded to the page so
   * the editing pane swaps printings on a source switch exactly as the read
   * pane beside it does. Static for the session — an entry added while editing
   * simply has no CK pick and falls back to its Scryfall one.
   */
  cardsCardKingdom?: CardKingdomCards
}

/**
 * Editor chrome shared by the admin and public wanted-list editors: the
 * {@link FlatListEditorShell} wrapping a {@link WantedListPage} in edit mode.
 */
export function WantedEditorBody(props: WantedEditorBodyProps): JSX.Element {
  // A wanted list holds no physical cards, so the flat controller's optional
  // label and swap actions are dropped here rather than forwarded — the page's
  // `WantedBulkEditBundle` declares them absent, which is what makes this
  // explicit instead of silent.
  const bulkEdit = createMemo((): WantedBulkEditBundle => {
    const {
      setLabel: _setLabel,
      labelDefault: _labelDefault,
      swapPrintings: _swapPrintings,
      ...rest
    } = props.ctrl.bulkEdit
    return rest
  })
  return (
    <FlatListEditorShell
      {...props}
      listType="wanted"
      selectorId="wanted-list-select"
      requirePrinting={false}
      importKind="wanted"
    >
      {(entries) => {
        // Memoized: the projection clones every entry on a list that has art,
        // and the page prop is read on each of the editor's frequent re-renders.
        const entriesWithArt = createMemo(() =>
          withEntryArt(entries(), props.ctrl.editor.customArt()),
        )
        return (
          <WantedListPage
            name={props.name}
            description={props.description}
            slug={props.ctrl.editor.slug() ?? undefined}
            unnumbered={props.ctrl.editor.unnumbered()}
            entries={entriesWithArt()}
            sectionOrder={props.ctrl.editor.sectionOrder()}
            cards={props.ctrl.cardData.cards}
            cardsCardKingdom={props.cardsCardKingdom}
            printings={props.ctrl.cardData.printings}
            categories={props.ctrl.editor.categoriesJson()}
            symbolMap={props.ctrl.cardData.symbolMap}
            useScryfallImgUrls={props.useScryfallImgUrls}
            totalPrice={0}
            modalCardKey={props.ctrl.modalCardKey()}
            onOpenModal={props.ctrl.setModalCardKey}
            onCloseModal={props.ctrl.closeModal}
            currency={props.ctrl.editor.currency()}
            editMode={true}
            fullWidth={props.fullWidth}
            enablePriceRefresh={props.enablePriceRefresh}
            enableTrade={props.enableTrade}
            enableSellMode={props.enableSellMode}
            bakedBuylist={props.bakedBuylist}
            onCardIncrement={props.ctrl.handleIncrement}
            onCardDecrement={props.ctrl.handleDecrement}
            onCardContextMenu={props.ctrl.handleContextMenu}
            bulkEdit={bulkEdit()}
            unsavedChangeCount={props.ctrl.editor.changeCount()}
            addedCardNames={props.ctrl.editor.addedCardNames()}
            shareLists={props.shareLists}
          />
        )
      }}
    </FlatListEditorShell>
  )
}
