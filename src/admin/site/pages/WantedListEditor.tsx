import type { JSX } from '@solidjs/web'
import { createMemo, createSignal, useContext } from 'solid-js'
import type { CardCategoriesJson } from '../../../list/card-categories-record'
import type { ScryfallCard } from '../../../scryfall/types'
import type { CardKingdomCards, WantedListCardEntry } from '../../../list/site-data'
import type { CardArtRecord } from '../../../list/card-art'
import type { ListImageRef } from '../../../list/list-image'
import type { EditorSelection, ListPageConfig } from '../../../editor/editor-config'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import type { EntryCardDataActions } from '../../../editor/useEntryCardData'
import { useEditorDefaults } from '../../../editor/useEditorDefaults'
import { createApiCommit } from '../../../editor/commit'
import { applyChangeToWantedList } from '../../../changes/wanted-changes'
import { useFlatListEditController, type FlatLoad } from '../../../editor/flat-list-controller'
import {
  WANTED_MODEL_OPS,
  applyWantedChangePrinting,
  wantedPrintingOf,
} from '../../../editor/wanted-config'
import { WantedEditorBody } from '../../../site/editor/WantedEditorBody'
import { adminSearch, fetchCardPrice } from '../editor-backend'
import * as api from '../api'
import { apiMessage } from '../../../api/result'
import { useAdminLists, listInfosToNamedRefs, moveTargetsExcluding } from '../move-targets'
import { usePriceView } from '../hooks/usePriceView'
import type { EditorSlugProps } from './ListEditor'
import { createArtFlush, openCardArt } from '../card-art'
import { PromptHostContext } from '../../../ui/prompt-host'
import { ListImageModal } from '../components/ListImageModal'
import { flatListImageCardOptions, type ListImageCardOption } from '../list-image-cards'
import { sellModeEnabled } from '../sell-enabled'

type WantedListDataResponse = {
  success: boolean
  entries: WantedListCardEntry[]
  sectionOrder?: string[]
  description?: string
  image?: ListImageRef
  customArt?: CardArtRecord
  cards: Record<string, ScryfallCard | null>
  cardsCardKingdom?: CardKingdomCards
  printings: Record<string, ScryfallCard[]>
  symbolMap: Record<string, string>
  slug: string
  /** The list's categories sidecar, as the load route sends it (phase 3). */
  categories?: CardCategoriesJson
  /** Sidecar trouble the load route reported; absent when clean. */
  categoryWarnings?: string[]
  contentHash: string
}

/** What the admin wanted-list page shows beside the list, from the same load. */
type AdminWantedExtras = {
  image: ListImageRef | undefined
  imageCards: readonly ListImageCardOption[]
  description: string | undefined
  cardsCardKingdom: CardKingdomCards | undefined
}

/** A wanted list's load as the admin editor holds it: the editor's, plus what the page shows beside the list. */
type AdminWantedLoad = FlatLoad<WantedListCardEntry> & AdminWantedExtras

export function WantedListEditor(props: EditorSlugProps): JSX.Element {
  const defaults = useEditorDefaults('wanted', 'admin')
  const lists = useAdminLists().lists
  const { currency: priceCurrency } = usePriceView()
  const prompts = useContext(PromptHostContext)
  const [imageOpen, setImageOpen] = createSignal(false)

  const loadWanted: ListLoader<AdminWantedLoad> = async (slug, signal) => {
    const r = await api.editorList<WantedListDataResponse>('wanted', slug, signal)
    return {
      slug,
      data: r.entries,
      contentHash: r.contentHash,
      sectionOrder: r.sectionOrder ?? [],
      categories: r.categories ?? null,
      categoryWarnings: r.categoryWarnings ?? [],
      labels: undefined,
      customArt: r.customArt,
      cards: { cards: r.cards, printings: r.printings, symbolMap: r.symbolMap },
      image: r.image,
      imageCards: flatListImageCardOptions(r.entries, r.cards),
      description: r.description,
      cardsCardKingdom: r.cardsCardKingdom,
    }
  }

  const selection: EditorSelection = {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  }
  const source = createListSource(loadWanted, selection.slug)
  // The list's cover image — one of the two front-matter keys a wanted list
  // carries (the other is its description, below): reset by each load, and
  // written by the Cover Image modal's save. The picker's rows come from the
  // load body, so a card added in this session (whose `&N` exists only
  // client-side until the next save) is never offered.
  const [listImage, setListImage] = createSignal(() => source()?.image)
  const imageCards = (): readonly ListImageCardOption[] => source()?.imageCards ?? []
  // The list's blurb. Read-only here: the description is written by
  // `ritual metadata`, the API and the MCP tool, and the editor shows it so
  // the page reads like the public one.
  const description = (): string | undefined => source()?.description
  // Held beside the card store, not in it: the picks are baked per load while
  // the store is written as entries are added.
  const ckCards = (): CardKingdomCards | undefined => source()?.cardsCardKingdom

  const page = (cardActions: EntryCardDataActions): ListPageConfig<WantedListCardEntry[]> => ({
    currency: priceCurrency,
    fetchList: () =>
      api.listsOfType('wanted', {
        fallback: apiMessage('ui.editor.loadListFailed', { listType: 'wanted' }),
      }),
    commit: createApiCommit('wanted'),
    listType: 'wanted',
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    flushArt: createArtFlush('wanted'),
    onCardAdded: async (cardName, scryfallCard) => {
      const data = await fetchCardPrice(cardName)
      if (!data) return
      cardActions.setPrices(
        cardName,
        scryfallCard ? undefined : (data.representative ?? undefined),
        data.printings.length > 0 ? data.printings : undefined,
      )
    },

    model: WANTED_MODEL_OPS,
    applyChangePrinting: applyWantedChangePrinting,

    moveTargets: (currentSlug) => moveTargetsExcluding(lists(), 'wanted', currentSlug),
  })

  // Converted once per lists() change, so the array keeps its identity (and
  // the filter menu's option memos stay warm) across re-renders.
  const shareLists = createMemo(() => listInfosToNamedRefs(lists()))

  const ctrl = useFlatListEditController<WantedListCardEntry>({
    source,
    selection,
    page,
    applyChange: applyChangeToWantedList,
    printingOf: wantedPrintingOf,
  })

  const name = () =>
    ctrl.editor.list().find((c) => c.slug === ctrl.editor.slug())?.name ?? ctrl.editor.slug() ?? ''

  return (
    <WantedEditorBody
      enableSellMode={sellModeEnabled()}
      ctrl={ctrl}
      defaults={defaults}
      search={adminSearch}
      currency={ctrl.editor.currency()}
      useScryfallImgUrls={true}
      name={name()}
      description={description()}
      enableImport={true}
      customArt={ctrl.editor.customArt()}
      onSetCustomArt={(target) => openCardArt(prompts, ctrl.editor, 'wanted', target)}
      cardsCardKingdom={ckCards()}
      shareLists={shareLists()}
      onEditImage={() => setImageOpen(true)}
      overlays={
        <ListImageModal
          open={imageOpen()}
          onClose={() => setImageOpen(false)}
          type="wanted"
          slug={ctrl.editor.slug()}
          image={listImage()}
          cards={imageCards()}
          contentHash={ctrl.editor.contentHash()}
          onSaved={(image, contentHash) => {
            setListImage(image)
            ctrl.editor.adoptMetadata({ contentHash }, false)
          }}
        />
      }
    />
  )
}
