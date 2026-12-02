import type { JSX } from '@solidjs/web'
import { createMemo, useContext } from 'solid-js'
import type { CollectionCardEntry } from '../../list/site-data'
import { CollectionPage } from '../CollectionPage'
import { promptCardLabels } from '../../list-view/label-prompt'
import { PromptHostContext } from '../../ui/prompt-host'
import { setLabelsForCards } from '../../editor/collection-labels'
import { contextInfoFromSelected } from '../../list-view/selected-to-context'
import { withEntryArt } from '../../editor/card-art-view'
import {
  FlatListEditorShell,
  type FlatBulkEdit,
  type FlatListEditorShellProps,
} from '../../editor/flat-list-controller'
import type { FlatEditorBodyCommonProps } from './editor-body-props'

/**
 * The flat bodies' common props with the collection-only affordances, `Pick`ed
 * off the shell they are forwarded to so the `{...props}` forwarding below is
 * checked: `onEditLabels`/`onSwapPrintings` reach the shell under the shell's
 * own names, and a renamed shell prop is a compile error instead of a silently
 * dropped callback.
 */
type CollectionEditorBodyProps = FlatEditorBodyCommonProps<CollectionCardEntry> &
  Pick<FlatListEditorShellProps<CollectionCardEntry>, 'onEditLabels' | 'onSwapPrintings'>

/**
 * Editor chrome shared by the admin and public collection editors: the
 * {@link FlatListEditorShell} wrapping a {@link CollectionPage} in edit mode.
 * Card labels are wired here — the one collection-specific layer both editors
 * share — so deck and wanted editors never see the "Set Label…" affordances.
 */
export function CollectionEditorBody(props: CollectionEditorBodyProps): JSX.Element {
  const prompts = useContext(PromptHostContext)

  // The controller's bundle with the collection's label and swap actions.
  const bulkEdit = createMemo((): FlatBulkEdit => {
    const ctrl = props.ctrl
    return {
      ...ctrl.bulkEdit,
      setLabel: (cards, target) =>
        void ctrl.editor.transact((tx) =>
          setLabelsForCards(
            tx,
            cards.map((c) => ({ cardName: c.name, cardIds: c.cardIds })),
            target,
          ),
        ),
      // The session's default, the one the edit lands changes against — so the
      // picker rows and the written override cannot disagree.
      labelDefault: () => ctrl.editor.listLabels(),
      swapPrintings: (cards) => ctrl.openSwapPrintings(cards.map(contextInfoFromSelected)),
    }
  })

  return (
    <FlatListEditorShell
      {...props}
      listType="collection"
      selectorId="collection-select"
      requirePrinting={true}
      importKind="collection"
      onSwapPrinting={(target) => props.ctrl.openSwapPrintings([target])}
      onSetLabel={(target) => {
        const labels = props.ctrl.editor.read((state) => state.listLabels)
        const transact = props.ctrl.editor.boundTransact()
        if (transact === null) return
        promptCardLabels(
          prompts,
          'collection',
          labels,
          (state) =>
            void transact((tx) =>
              setLabelsForCards(
                tx,
                [{ cardName: target.cardName, cardIds: target.cardIds }],
                state,
              ),
            ),
        )
      }}
    >
      {(entries) => {
        // Memoized: the projection clones every entry on a list that has art,
        // and the page prop is read on each of the editor's frequent re-renders.
        const entriesWithArt = createMemo(() =>
          withEntryArt(entries(), props.ctrl.editor.customArt()),
        )
        return (
          <CollectionPage
            name={props.name}
            description={props.description}
            slug={props.ctrl.editor.slug() ?? undefined}
            entries={entriesWithArt()}
            sectionOrder={props.ctrl.editor.sectionOrder()}
            listLabels={props.ctrl.editor.listLabels()}
            cards={props.ctrl.cardData.cards}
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
