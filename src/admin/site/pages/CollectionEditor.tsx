import type { JSX } from '@solidjs/web'
import type { CollectionCardEntry } from '../../../list/site-data'
import { flatListImageCardOptions } from '../list-image-cards'
import { createListSource, type ListLoader } from '../../../editor/list-source'
import { useFlatListEditController, type FlatLoad } from '../../../editor/flat-list-controller'
import { COLLECTION_EDITOR_KIND } from '../../../editor/collection-config'
import { CollectionEditorBody } from '../../../site/editor/CollectionEditorBody'
import { adminSearch } from '../editor-backend'
import { collectionEntriesAsSent } from '../move-card-data'
import * as api from '../api'
import type { EditorSlugProps } from './ListEditor'
import { openCardArt } from '../card-art'
import { EditorMetadataDialogs } from '../components/EditorMetadataDialogs'
import {
  adminLoadShared,
  flatCardPriceLoader,
  NO_IMAGE_CARDS,
  type AdminLoadExtras,
} from '../editor-load'
import { createMetadataDialogs, useAdminEditorPage, useOpenList } from '../editor-page'

/** A collection's load as the admin editor holds it: the editor's, plus what the page shows beside the list. */
type AdminCollectionLoad = FlatLoad<CollectionCardEntry> &
  AdminLoadExtras & {
    /** The list's blurb. Read-only here: see the wanted list editor's load for why. */
    description: string | undefined
  }

const loadCollection: ListLoader<AdminCollectionLoad> = async (slug, signal) => {
  const r = await api.editorList('collection', slug, signal)
  const entries = collectionEntriesAsSent(r.entries)
  return {
    ...adminLoadShared(slug, r),
    data: entries,
    sectionOrder: r.sectionOrder ?? [],
    labels: r.labels,
    cards: api.cardDataOf(r),
    imageCards: flatListImageCardOptions(entries, r.cards),
    description: r.description,
  }
}

export function CollectionEditor(props: EditorSlugProps): JSX.Element {
  const page = useAdminEditorPage('collection', {
    slug: () => props.slug,
    select: (next) => props.onSelectSlug(next),
  })
  const source = createListSource(loadCollection, page.selection.slug)
  const ctrl = useFlatListEditController<CollectionCardEntry>({
    source,
    selection: page.selection,
    kind: COLLECTION_EDITOR_KIND,
    host: (cardActions) => ({
      ...page.host,
      swapSources: page.swapSources(),
      onCardAdded: flatCardPriceLoader(cardActions.setPrices),
    }),
  })
  useOpenList('collection', ctrl.editor)
  const dialogs = createMetadataDialogs(ctrl.editor)

  return (
    <CollectionEditorBody
      ctrl={ctrl}
      defaults={page.defaults}
      search={adminSearch}
      useScryfallImgUrls={true}
      enableImport={true}
      enableSellMode={page.sellOffered()}
      shareLists={page.shareLists()}
      name={ctrl.editor.selectedName() ?? ctrl.editor.slug() ?? ''}
      description={source()?.description}
      onEditLabels={dialogs.openLabels}
      onEditImage={dialogs.openImage}
      onSetCustomArt={(target) => openCardArt(page.prompts, ctrl.editor, 'collection', target)}
      onSwapPrintings={() => ctrl.openSwapPrintings('all')}
      overlays={
        <EditorMetadataDialogs
          listType="collection"
          editor={ctrl.editor}
          dialogs={dialogs}
          image={source()?.image}
          imageCards={source()?.imageCards ?? NO_IMAGE_CARDS}
        />
      }
    />
  )
}
