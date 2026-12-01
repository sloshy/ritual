import type { JSX } from '@solidjs/web'
import { createMemo, createSignal, useContext } from 'solid-js'
import type { CardCategoriesJson } from '../../../list/card-categories-record'
import type { ScryfallCard } from '../../../scryfall/types'
import type { CardLabel } from '../../../card/card-labels'
import type { CardArtRecord } from '../../../list/card-art'
import type { ListImageRef } from '../../../list/list-image'
import type { CollectionCardEntry } from '../../../list/site-data'
import { ListLabelsModal } from '../components/ListLabelsModal'
import { ListImageModal } from '../components/ListImageModal'
import { flatListImageCardOptions, type ListImageCardOption } from '../list-image-cards'
import type { EditorSelection, ListPageConfig } from '../../../editor/editor-config'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import type { EntryCardDataActions } from '../../../editor/useEntryCardData'
import { useEditorDefaults } from '../../../editor/useEditorDefaults'
import { createApiCommit } from '../../../editor/commit'
import { applyChangeToCollection } from '../../../changes/collection-changes'
import { useFlatListEditController, type FlatLoad } from '../../../editor/flat-list-controller'
import {
  COLLECTION_MODEL_OPS,
  applyCollectionChangePrinting,
  collectionPrintingOf,
} from '../../../editor/collection-config'
import { CollectionEditorBody } from '../../../site/editor/CollectionEditorBody'
import { adminSearch, fetchCardPrice } from '../editor-backend'
import * as api from '../api'
import { apiMessage } from '../../../api/result'
import { useAdminLists, listInfosToNamedRefs, moveTargetsExcluding } from '../move-targets'
import { createAdminSwapSourceProvider } from '../swap-sources'
import { usePriceView } from '../hooks/usePriceView'
import type { EditorSlugProps } from './ListEditor'
import { createArtFlush, openCardArt } from '../card-art'
import { PromptHostContext } from '../../../ui/prompt-host'
import { sellModeEnabled } from '../sell-enabled'

type CollectionDataResponse = {
  success: boolean
  entries: CollectionCardEntry[]
  sectionOrder?: string[]
  description?: string
  labels?: CardLabel[]
  image?: ListImageRef
  customArt?: CardArtRecord
  cards: Record<string, ScryfallCard | null>
  printings: Record<string, ScryfallCard[]>
  symbolMap: Record<string, string>
  slug: string
  /** The list's categories sidecar, as the load route sends it (phase 3). */
  categories?: CardCategoriesJson
  /** Sidecar trouble the load route reported; absent when clean. */
  categoryWarnings?: string[]
  contentHash: string
}

/** What the admin collection page shows beside the list, from the same load. */
type AdminCollectionExtras = {
  image: ListImageRef | undefined
  imageCards: readonly ListImageCardOption[]
  description: string | undefined
}

/** A collection's load as the admin editor holds it: the editor's, plus what the page shows beside the list. */
type AdminCollectionLoad = FlatLoad<CollectionCardEntry> & AdminCollectionExtras

export function CollectionEditor(props: EditorSlugProps): JSX.Element {
  const defaults = useEditorDefaults('collection', 'admin')
  const lists = useAdminLists().lists
  const { currency: priceCurrency } = usePriceView()
  const prompts = useContext(PromptHostContext)
  const [labelsOpen, setLabelsOpen] = createSignal(false)
  const [imageOpen, setImageOpen] = createSignal(false)

  const loadCollection: ListLoader<AdminCollectionLoad> = async (slug, signal) => {
    const r = await api.editorList<CollectionDataResponse>('collection', slug, signal)
    return {
      slug,
      data: r.entries,
      contentHash: r.contentHash,
      sectionOrder: r.sectionOrder ?? [],
      categories: r.categories ?? null,
      categoryWarnings: r.categoryWarnings ?? [],
      labels: r.labels,
      customArt: r.customArt,
      cards: { cards: r.cards, printings: r.printings, symbolMap: r.symbolMap },
      image: r.image,
      imageCards: flatListImageCardOptions(r.entries, r.cards),
      description: r.description,
    }
  }

  const selection: EditorSelection = {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  }
  const source = createListSource(loadCollection, selection.slug)
  // The list's cover image: reset by each load, and written by the Cover
  // Image modal's save (front matter is not part of the card-change
  // pipeline). Its default labels are the session's (`editor.listLabels`).
  const [listImage, setListImage] = createSignal(() => source()?.image)
  // The cover picker's rows come from the load body, so a card added in this
  // session (whose `&N` exists only client-side until the next save) is never
  // offered as a cover.
  const imageCards = (): readonly ListImageCardOption[] => source()?.imageCards ?? []
  // The list's blurb. Read-only here — see the wanted list editor for why.
  const description = (): string | undefined => source()?.description

  const page = (cardActions: EntryCardDataActions): ListPageConfig<CollectionCardEntry[]> => ({
    currency: priceCurrency,
    fetchList: () =>
      api.listsOfType('collection', {
        fallback: apiMessage('ui.editor.loadListFailed', { listType: 'collection' }),
      }),
    commit: createApiCommit('collection'),
    listType: 'collection',
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    flushArt: createArtFlush('collection'),
    onCardAdded: async (cardName, scryfallCard) => {
      const data = await fetchCardPrice(cardName)
      if (!data) return
      cardActions.setPrices(
        cardName,
        scryfallCard ? undefined : (data.representative ?? undefined),
        data.printings.length > 0 ? data.printings : undefined,
      )
    },

    model: COLLECTION_MODEL_OPS,
    applyChangePrinting: applyCollectionChangePrinting,

    moveTargets: (currentSlug) => moveTargetsExcluding(lists(), 'collection', currentSlug),
    swapSources: createAdminSwapSourceProvider(lists),
  })

  // Converted once per lists() change, so the array keeps its identity (and
  // the filter menu's option memos stay warm) across re-renders.
  const shareLists = createMemo(() => listInfosToNamedRefs(lists()))

  const ctrl = useFlatListEditController<CollectionCardEntry>({
    source,
    selection,
    page,
    applyChange: applyChangeToCollection,
    printingOf: collectionPrintingOf,
  })

  const name = () =>
    ctrl.editor.list().find((c) => c.slug === ctrl.editor.slug())?.name ?? ctrl.editor.slug() ?? ''

  return (
    <CollectionEditorBody
      enableSellMode={sellModeEnabled()}
      ctrl={ctrl}
      defaults={defaults}
      search={adminSearch}
      currency={ctrl.editor.currency()}
      useScryfallImgUrls={true}
      name={name()}
      description={description()}
      enableImport={true}
      onEditLabels={() => setLabelsOpen(true)}
      onEditImage={() => setImageOpen(true)}
      customArt={ctrl.editor.customArt()}
      onSetCustomArt={(target) => openCardArt(prompts, ctrl.editor, 'collection', target)}
      shareLists={shareLists()}
      swap={ctrl.swapWizardProps({ currency: ctrl.editor.currency() })}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      overlays={
        <>
          <ListImageModal
            open={imageOpen()}
            onClose={() => setImageOpen(false)}
            type="collection"
            slug={ctrl.editor.slug()}
            image={listImage()}
            cards={imageCards()}
            contentHash={ctrl.editor.contentHash()}
            onSaved={(image, contentHash) => {
              setListImage(image)
              ctrl.editor.adoptMetadata({ contentHash }, false)
            }}
          />
          <ListLabelsModal
            open={labelsOpen()}
            onClose={() => setLabelsOpen(false)}
            type="collection"
            slug={ctrl.editor.slug()}
            labels={ctrl.editor.listLabels()}
            contentHash={ctrl.editor.contentHash()}
            onSaved={(labels, contentHash) =>
              ctrl.editor.adoptMetadata({ contentHash, labels }, true)
            }
          />
        </>
      }
    />
  )
}
