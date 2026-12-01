import type { JSX } from '@solidjs/web'
import { createMemo, createSignal, useContext } from 'solid-js'
import type { CardCategoriesJson } from '../../../list/card-categories-record'
import type { DeckData } from '../../../list/deck'
import type { ScryfallCard } from '../../../scryfall/types'
import type { CardLabel } from '../../../card/card-labels'
import type { CardKingdomCards } from '../../../list/site-data'
import type { CardArtRecord } from '../../../list/card-art'
import type { ListImageRef } from '../../../list/list-image'
import type { EditorSelection, ListPageConfig } from '../../../editor/editor-config'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import type { DeckCardDataActions } from '../../../editor/useDeckCardData'
import { useEditorDefaults } from '../../../editor/useEditorDefaults'
import { createApiCommit } from '../../../editor/commit'
import { DECK_MODEL_OPS, applyDeckChangePrinting } from '../../../editor/deck-config'
import {
  useDeckEditController,
  DeckEditorBody,
  type DeckLoad,
} from '../../../site/editor/DeckEditController'
import { adminSearch, fetchCardPrice } from '../editor-backend'
import * as api from '../api'
import { apiMessage } from '../../../api/result'
import { useAdminLists, listInfosToNamedRefs, moveTargetsExcluding } from '../move-targets'
import { createAdminSwapSourceProvider } from '../swap-sources'
import { usePriceView } from '../hooks/usePriceView'
import type { EditorSlugProps } from './ListEditor'
import { createArtFlush, openCardArt } from '../card-art'
import { PromptHostContext } from '../../../ui/prompt-host'
import { ListLabelsModal } from '../components/ListLabelsModal'
import { ListImageModal } from '../components/ListImageModal'
import { deckImageCardOptions, type ListImageCardOption } from '../list-image-cards'
import { sellModeEnabled } from '../sell-enabled'

type DeckDataResponse = {
  success: boolean
  deck: DeckData
  cards: Record<string, ScryfallCard | null>
  printings: Record<string, ScryfallCard[]>
  lowestPriceCards: Record<string, ScryfallCard | null>
  lowestPriceCardsEur: Record<string, ScryfallCard | null>
  lowestPriceCardsTix: Record<string, ScryfallCard | null>
  cardsCardKingdom?: CardKingdomCards
  symbolMap: Record<string, string>
  labels?: CardLabel[]
  image?: ListImageRef
  customArt?: CardArtRecord
  slug: string
  /** The list's categories sidecar, as the load route sends it (phase 3). */
  categories?: CardCategoriesJson
  /** Sidecar trouble the load route reported; absent when clean. */
  categoryWarnings?: string[]
  contentHash: string
}

/** What the admin deck page shows beside the list, from the same load. */
type AdminDeckExtras = {
  image: ListImageRef | undefined
  imageCards: readonly ListImageCardOption[]
  cardsCardKingdom: CardKingdomCards | undefined
}

/** A deck's load as the admin editor holds it: the editor's, plus what the page shows beside the list. */
type AdminDeckLoad = DeckLoad & AdminDeckExtras

export function DeckEditor(props: EditorSlugProps): JSX.Element {
  const defaults = useEditorDefaults('deck', 'admin')
  const lists = useAdminLists().lists
  const { currency: priceCurrency } = usePriceView()
  const prompts = useContext(PromptHostContext)
  const [labelsOpen, setLabelsOpen] = createSignal(false)
  const [imageOpen, setImageOpen] = createSignal(false)

  const loadDeck: ListLoader<AdminDeckLoad> = async (slug, signal) => {
    const r = await api.editorList<DeckDataResponse>('deck', slug, signal)
    return {
      slug,
      data: r.deck,
      contentHash: r.contentHash,
      // A deck derives its section order from its data.
      sectionOrder: [],
      categories: r.categories ?? null,
      categoryWarnings: r.categoryWarnings ?? [],
      labels: r.labels,
      customArt: r.customArt,
      cards: {
        cards: r.cards,
        printings: r.printings,
        lowestPriceCards: r.lowestPriceCards,
        lowestPriceCardsEur: r.lowestPriceCardsEur,
        lowestPriceCardsTix: r.lowestPriceCardsTix,
        symbolMap: r.symbolMap,
      },
      image: r.image,
      imageCards: deckImageCardOptions(r.deck, r.cards),
      cardsCardKingdom: r.cardsCardKingdom,
    }
  }

  const selection: EditorSelection = {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  }
  const source = createListSource(loadDeck, selection.slug)
  // The deck's cover image: reset by each load, and written by the Cover
  // Image modal's save (front matter is not part of the card-change
  // pipeline). Its default labels are the session's (`editor.listLabels`).
  const [listImage, setListImage] = createSignal(() => source()?.image)
  // The cover picker's rows come from the load body, so a card added in this
  // session (whose `&N` exists only client-side until the next save) is never
  // offered as a cover.
  const imageCards = (): readonly ListImageCardOption[] => source()?.imageCards ?? []
  // Card Kingdom's printing picks ride beside the editor's card store rather
  // than inside it: they are baked per load, while the store is written as
  // cards are added (an added card simply has no CK pick and falls back). Only
  // the representative map — the "Lowest Price" toggle is locked while editing.
  const ckCards = (): CardKingdomCards | undefined => source()?.cardsCardKingdom

  const page = (cardActions: DeckCardDataActions): ListPageConfig<DeckData> => ({
    currency: priceCurrency,
    fetchList: () =>
      api.listsOfType('deck', {
        fallback: apiMessage('ui.editor.loadListFailed', { listType: 'deck' }),
      }),
    commit: createApiCommit('deck'),
    listType: 'deck',
    addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
    flushArt: createArtFlush('deck'),
    onCardAdded: async (cardName, scryfallCard) => {
      const data = await fetchCardPrice(cardName)
      if (!data) return
      cardActions.setPrices(
        cardName,
        data.lowestPriceCard,
        data.lowestPriceCardEur,
        data.lowestPriceCardTix,
        scryfallCard ? undefined : (data.representative ?? undefined),
        data.printings.length > 0 ? data.printings : undefined,
      )
    },

    model: DECK_MODEL_OPS,
    applyChangePrinting: applyDeckChangePrinting,
    moveTargets: (currentSlug) => moveTargetsExcluding(lists(), 'deck', currentSlug),
    swapSources: createAdminSwapSourceProvider(lists),
  })

  // Converted once per lists() change, so the array keeps its identity (and
  // the filter menu's option memos stay warm) across re-renders.
  const shareLists = createMemo(() => listInfosToNamedRefs(lists()))

  const ctrl = useDeckEditController({
    source,
    selection,
    page,
  })

  return (
    <DeckEditorBody
      enableSellMode={sellModeEnabled()}
      ctrl={ctrl}
      defaults={defaults}
      search={adminSearch}
      currency={ctrl.editor.currency()}
      useScryfallImgUrls={true}
      enableImport={true}
      cardsCardKingdom={ckCards()}
      onEditLabels={() => setLabelsOpen(true)}
      onEditImage={() => setImageOpen(true)}
      customArt={ctrl.editor.customArt()}
      onSetCustomArt={(target) => openCardArt(prompts, ctrl.editor, 'deck', target)}
      shareLists={shareLists()}
      swap={ctrl.swapWizardProps({ currency: ctrl.editor.currency() })}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      overlays={
        <>
          <ListImageModal
            open={imageOpen()}
            onClose={() => setImageOpen(false)}
            type="deck"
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
            type="deck"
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
