import type { JSX } from '@solidjs/web'
import type { CardKingdomCards, WantedListCardEntry } from '../../../list/site-data'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import { useFlatListEditController, type FlatLoad } from '../../../editor/flat-list-controller'
import { WANTED_EDITOR_KIND } from '../../../editor/wanted-config'
import { WantedEditorBody } from '../../../site/editor/WantedEditorBody'
import { adminSearch } from '../editor-backend'
import { wantedEntriesAsSent } from '../move-card-data'
import * as api from '../api'
import type { EditorSlugProps } from './ListEditor'
import { openCardArt } from '../card-art'
import { EditorMetadataDialogs } from '../components/EditorMetadataDialogs'
import { flatListImageCardOptions } from '../list-image-cards'
import {
  adminLoadShared,
  flatCardPriceLoader,
  NO_IMAGE_CARDS,
  type AdminLoadExtras,
} from '../editor-load'
import { createMetadataDialogs, useAdminEditorPage, useOpenList } from '../editor-page'

/**
 * A wanted list's load as the admin editor holds it: the editor's, plus what
 * the page shows beside the list. Its cover and its description are the two
 * front-matter keys a wanted list carries.
 */
type AdminWantedLoad = FlatLoad<WantedListCardEntry> &
  AdminLoadExtras & {
    /**
     * The list's blurb. Read-only here: the description is written by
     * `ritual metadata`, the API and the MCP tool, and the editor shows it so
     * the page reads like the public one.
     */
    description: string | undefined
    /**
     * Card Kingdom's printing picks, held beside the card store, not in it:
     * the picks are baked per load while the store is written as entries are
     * added.
     */
    cardsCardKingdom: CardKingdomCards | undefined
  }

const loadWanted: ListLoader<AdminWantedLoad> = async (slug, signal) => {
  const r = await api.editorList('wanted', slug, signal)
  const entries = wantedEntriesAsSent(r.entries)
  return {
    ...adminLoadShared(slug, r),
    data: entries,
    sectionOrder: r.sectionOrder ?? [],
    labels: undefined,
    cards: api.cardDataOf(r),
    imageCards: flatListImageCardOptions(entries, r.cards),
    description: r.description,
    cardsCardKingdom: r.cardsCardKingdom,
  }
}

export function WantedListEditor(props: EditorSlugProps): JSX.Element {
  const page = useAdminEditorPage('wanted', {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  })
  const source = createListSource(loadWanted, page.selection.slug)
  const ctrl = useFlatListEditController<WantedListCardEntry>({
    source,
    selection: page.selection,
    kind: WANTED_EDITOR_KIND,
    host: (cardActions) => ({
      ...page.host,
      onCardAdded: flatCardPriceLoader(cardActions.setPrices),
    }),
  })
  useOpenList('wanted', ctrl.editor)
  const dialogs = createMetadataDialogs(ctrl.editor)

  return (
    <WantedEditorBody
      ctrl={ctrl}
      defaults={page.defaults}
      search={adminSearch}
      useScryfallImgUrls={true}
      enableImport={true}
      enableSellMode={page.sellOffered()}
      shareLists={page.shareLists()}
      name={ctrl.editor.selectedName() ?? ctrl.editor.slug() ?? ''}
      description={source()?.description}
      cardsCardKingdom={source()?.cardsCardKingdom}
      onEditImage={dialogs.openImage}
      onSetCustomArt={(target) => openCardArt(page.prompts, ctrl.editor, 'wanted', target)}
      overlays={
        <EditorMetadataDialogs
          listType="wanted"
          editor={ctrl.editor}
          dialogs={dialogs}
          image={source()?.image}
          imageCards={source()?.imageCards ?? NO_IMAGE_CARDS}
        />
      }
    />
  )
}
