import type { JSX } from '@solidjs/web'
import type { CardKingdomCards } from '../../../list/site-data'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import {
  useDeckEditController,
  DeckEditorBody,
  type DeckLoad,
} from '../../../site/editor/DeckEditController'
import { adminSearch } from '../editor-backend'
import * as api from '../api'
import type { EditorSlugProps } from './ListEditor'
import { openCardArt } from '../card-art'
import { EditorMetadataDialogs } from '../components/EditorMetadataDialogs'
import { deckImageCardOptions } from '../list-image-cards'
import {
  adminLoadShared,
  deckCardPriceLoader,
  NO_IMAGE_CARDS,
  type AdminLoadExtras,
} from '../editor-load'
import { createMetadataDialogs, useAdminEditorPage, useOpenList } from '../editor-page'

/** A deck's load as the admin editor holds it: the editor's, plus what the page shows beside the list. */
type AdminDeckLoad = DeckLoad &
  AdminLoadExtras & {
    /**
     * Card Kingdom's printing picks. They ride beside the editor's card store
     * rather than inside it: they are baked per load, while the store is
     * written as cards are added (an added card simply has no CK pick and
     * falls back). Only the representative map: the "Lowest Price" toggle is
     * locked while editing.
     */
    cardsCardKingdom: CardKingdomCards | undefined
  }

const loadDeck: ListLoader<AdminDeckLoad> = async (slug, signal) => {
  const r = await api.editorList('deck', slug, signal)
  return {
    ...adminLoadShared(slug, r),
    data: r.deck,
    // A deck derives its section order from its data.
    sectionOrder: [],
    labels: r.labels,
    cards: {
      ...api.cardDataOf(r),
      lowestPriceCards: r.lowestPriceCards,
      lowestPriceCardsEur: r.lowestPriceCardsEur,
      lowestPriceCardsTix: r.lowestPriceCardsTix,
    },
    imageCards: deckImageCardOptions(r.deck, r.cards),
    cardsCardKingdom: r.cardsCardKingdom,
  }
}

export function DeckEditor(props: EditorSlugProps): JSX.Element {
  const page = useAdminEditorPage('deck', {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  })
  const source = createListSource(loadDeck, page.selection.slug)
  const ctrl = useDeckEditController({
    source,
    selection: page.selection,
    host: (cardActions) => ({
      ...page.host,
      swapSources: page.swapSources(),
      onCardAdded: deckCardPriceLoader(cardActions.setPrices),
    }),
  })
  useOpenList('deck', ctrl.editor)
  const dialogs = createMetadataDialogs(ctrl.editor)

  return (
    <DeckEditorBody
      ctrl={ctrl}
      defaults={page.defaults}
      search={adminSearch}
      useScryfallImgUrls={true}
      enableImport={true}
      enableSellMode={page.sellOffered()}
      shareLists={page.shareLists()}
      cardsCardKingdom={source()?.cardsCardKingdom}
      onEditLabels={dialogs.openLabels}
      onEditImage={dialogs.openImage}
      onSetCustomArt={(target) => openCardArt(page.prompts, ctrl.editor, 'deck', target)}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      overlays={
        <EditorMetadataDialogs
          listType="deck"
          editor={ctrl.editor}
          dialogs={dialogs}
          image={source()?.image}
          imageCards={source()?.imageCards ?? NO_IMAGE_CARDS}
        />
      }
    />
  )
}
