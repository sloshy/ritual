import { type Component, createMemo, createSignal } from 'solid-js'
import type { CollectionDetail, CollectionCardEntry } from '../../list/site-data'
import { useFlatListEditController, type FlatLoad } from '../../editor/flat-list-controller'
import { createListSource, type ListLoader } from '../../editor/list-source'
import { COLLECTION_EDITOR_KIND } from '../../editor/collection-config'
import { CollectionEditorBody } from './CollectionEditorBody'
import { collectionToMarkdown, collectionToCsv, frontMatterFor } from '../../list/list-export'
import { CollectionPage } from '../CollectionPage'
import { EditViewFrame } from './EditViewFrame'
import { usePublicEditorPage, type PublicEditViewProps } from './public-editor-page'
import { publicLoadShared } from './public-editor-load'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type CollectionEditViewProps = PublicEditViewProps & {
  detail: CollectionDetail
}

/** Public-site collection editor — mirrors {@link DeckEditView} for the flat collection list. */
export const CollectionEditView: Component<CollectionEditViewProps> = (props) => {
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
      ...publicLoadShared(slug, detail),
      data: detail.entries,
      sectionOrder: detail.sectionOrder ?? [],
      labels: detail.labels,
      cards: { cards: detail.cards, printings: detail.printings, symbolMap: detail.symbolMap },
    }
  }
  const page = usePublicEditorPage('collection', {
    slug: () => props.slug,
    name: listName,
    currency: () => props.currency,
    moveTargets: () => props.moveTargets?.() ?? [],
    shareLists: () => props.shareLists ?? [],
  })
  const source = createListSource(loadList, page.selection.slug)
  const ctrl = useFlatListEditController<CollectionCardEntry>({
    source,
    selection: page.selection,
    kind: COLLECTION_EDITOR_KIND,
    host: (cardActions) => ({
      ...page.host(cardActions.addCard),
      swapSources: page.swapSources(),
    }),
  })

  const safe = () => safeFilename(listName())

  return (
    <EditViewFrame
      editor={ctrl.editor}
      onExit={props.onExit}
      jsonFilename={`${safe()}-edits.json`}
      kind="collection"
      slug={props.slug}
      listName={listName()}
      bulkEdit={ctrl.bulkEdit}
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
          defaults={page.defaults}
          search={page.search}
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
