import { type Component, createMemo, createSignal } from 'solid-js'
import type { WantedListDetail, WantedListCardEntry } from '../../list/site-data'
import { useFlatListEditController, type FlatLoad } from '../../editor/flat-list-controller'
import { createListSource, type ListLoader } from '../../editor/list-source'
import { WANTED_EDITOR_KIND } from '../../editor/wanted-config'
import { WantedEditorBody } from './WantedEditorBody'
import { frontMatterFor, wantedToMarkdown } from '../../list/list-export'
import { WantedListPage } from '../WantedListPage'
import { EditViewFrame } from './EditViewFrame'
import { usePublicEditorPage, type PublicEditViewProps } from './public-editor-page'
import { publicLoadShared } from './public-editor-load'
import { safeFilename } from './safe-filename'
import { useT } from '../../ui/i18n'

type WantedEditViewProps = PublicEditViewProps & {
  detail: WantedListDetail
}

/** Public-site wanted-list editor — mirrors {@link DeckEditView} for the flat wanted list. */
export const WantedEditView: Component<WantedEditViewProps> = (props) => {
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
      ...publicLoadShared(slug, detail),
      data: detail.entries,
      sectionOrder: detail.sectionOrder ?? [],
      labels: undefined,
      cards: { cards: detail.cards, printings: detail.printings, symbolMap: detail.symbolMap },
    }
  }
  const page = usePublicEditorPage('wanted', {
    slug: () => props.slug,
    name: listName,
    currency: () => props.currency,
    moveTargets: () => props.moveTargets?.() ?? [],
    shareLists: () => props.shareLists ?? [],
  })
  const source = createListSource(loadList, page.selection.slug)
  const ctrl = useFlatListEditController<WantedListCardEntry>({
    source,
    selection: page.selection,
    kind: WANTED_EDITOR_KIND,
    host: (cardActions) => page.host(cardActions.addCard),
  })

  const safe = () => safeFilename(listName())

  return (
    <EditViewFrame
      editor={ctrl.editor}
      onExit={props.onExit}
      jsonFilename={`${safe()}-edits.json`}
      kind="wanted"
      slug={props.slug}
      listName={listName()}
      bulkEdit={ctrl.bulkEdit}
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
