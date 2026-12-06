/**
 * The list routes. `App` mounts one per list (its `<Match>` is keyed on the
 * slug), so the detail request, its boundary, the page and the edit view are
 * constructed per list: page state starts again for each list, and a new list
 * shows the spinner. The page is constructed once the detail has its first
 * value (the inner `Show`), so its setup reads see a settled detail. The detail
 * reads the backend's connection before its request, so a backend that
 * degrades re-reads it from the baked file and holds the page meanwhile.
 */

import type { JSX } from '@solidjs/web'
import { createMemo, onCleanup, Show, useContext, type Accessor } from 'solid-js'
import type { ListRef } from '../changes/change-event'
import type { ListType } from '../list/list-type'
import type { BakedBuylist } from '../list/site-data'
import type { DataConnection } from '../list-view/api-base'
import { fetchCollectionDetail, fetchDeckDetail, fetchWantedDetail } from '../list-view/list-detail'
import { usePricing } from '../list-view/pricing'
import { LoadBoundary } from '../ui/LoadBoundary'
import { CollectionPage } from './CollectionPage'
import { DeckPage } from './DeckPage'
import { CollectionEditView } from './editor/CollectionEditView'
import { DeckEditView } from './editor/DeckEditView'
import { WantedEditView } from './editor/WantedEditView'
import { SiteBackendContext } from './site-backend'
import { SiteDataContext, type SiteData } from './site-data'
import { LinkedViewContext } from './useListViewUrlSync'
import { WantedListPage } from './WantedListPage'

/** Props every list route takes. */
export type ListRouteProps = {
  slug: string
  editMode: boolean
  onExitEdit: () => void
  modalCard: string | null
  onOpenModal: (cardKey: string) => void
  onCloseModal: () => void
  onCombine: () => void
}

/** Props of {@link DeckRoute}. */
export type DeckRouteProps = ListRouteProps & {
  primerOpen: boolean
  sectionId: string | undefined
}

/** One of `list-detail.ts`'s per-type fetchers. */
type DetailFetcher<T> = (
  connection: DataConnection,
  slug: string,
  signal: AbortSignal,
) => Promise<T>

/** What every list detail carries for the quote book: its baked quotes, when it has any. */
type QuotedDetail = { buylist?: BakedBuylist | undefined }

/**
 * A route's detail: an async memo over the backend's connection (read before
 * the request) and the slug, whose request is aborted when it is re-run or
 * disposed.
 */
function createListDetail<T extends QuotedDetail>(
  fetcher: DetailFetcher<T>,
  slug: Accessor<string>,
): Accessor<T> {
  const backend = useContext(SiteBackendContext)
  const pricing = usePricing()
  return createMemo(() => {
    const connection = backend.connection()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return fetcher(connection, slug(), controller.signal).then((detail) => {
      // The list arrives quoted: its quotes join the session's where they land,
      // before the page that prices from them is built.
      pricing.quotes.absorb(detail.buylist)
      return detail
    })
  })
}

/**
 * The other lists a card of this list can move to: every list on the site but
 * this one.
 */
function createMoveTargets(
  site: SiteData,
  type: ListType,
  slug: Accessor<string>,
): Accessor<ListRef[]> {
  // `site.lists()` keeps its identity until a list is added, removed or
  // renamed, so the targets stay one array for the route's life.
  return createMemo(() =>
    site
      .lists()
      .filter((list) => !(list.type === type && list.slug === slug()))
      .map((list) => ({ type: list.type, name: list.name })),
  )
}

/** Props of {@link ListRouteFrame}. */
type ListRouteFrameProps<T> = {
  /** The route's detail; pends while it loads, read inside the boundary. */
  detail: T
  editMode: boolean
  /** The read-only page, given the settled detail. */
  page: (detail: Accessor<T>) => JSX.Element
  /** The edit view, given the settled detail. */
  editor: (detail: Accessor<T>) => JSX.Element
}

/**
 * A route's boundary and gate: the spinner while the detail loads, its failure
 * with Try again, and the page or the edit view, built once the detail has its
 * first value.
 */
function ListRouteFrame<T>(props: ListRouteFrameProps<T>): JSX.Element {
  return (
    <LoadBoundary>
      <Show when={props.detail}>
        {(loaded) => (
          <Show
            when={props.editMode}
            fallback={<LinkedViewContext value={true}>{props.page(loaded)}</LinkedViewContext>}
          >
            {props.editor(loaded)}
          </Show>
        )}
      </Show>
    </LoadBoundary>
  )
}

export function DeckRoute(props: DeckRouteProps): JSX.Element {
  const site = useContext(SiteDataContext)
  const pricing = usePricing()
  const detail = createListDetail(fetchDeckDetail, () => props.slug)
  const moveTargets = createMoveTargets(site, 'deck', () => props.slug)
  return (
    <ListRouteFrame
      detail={detail()}
      editMode={props.editMode}
      page={(loaded) => (
        <DeckPage
          deck={loaded().deck}
          categories={loaded().categories}
          listLabels={loaded().labels}
          cards={loaded().cards}
          printings={loaded().printings}
          lowestPriceCards={loaded().lowestPriceCards}
          lowestPriceCardsEur={loaded().lowestPriceCardsEur}
          lowestPriceCardsTix={loaded().lowestPriceCardsTix}
          cardsCardKingdom={loaded().cardsCardKingdom}
          lowestPriceCardsCardKingdom={loaded().lowestPriceCardsCardKingdom}
          symbolMap={loaded().symbolMap}
          enableExport={true}
          useScryfallImgUrls={loaded().useScryfallImgUrls}
          modalCardName={props.modalCard}
          onOpenModal={props.onOpenModal}
          onCloseModal={props.onCloseModal}
          currency={pricing.view.currency()}
          missingCards={loaded().missingCards}
          pricesDate={loaded().pricesDate}
          slug={props.slug}
          primerOpen={props.primerOpen}
          sectionId={props.sectionId}
          changelog={loaded().changelog}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={site.sellMode()}
          bakedBuylist={loaded().buylist}
          onCombine={props.onCombine}
          shareLists={site.lists()}
        />
      )}
      editor={(loaded) => (
        <DeckEditView
          enableSellMode={site.sellMode()}
          detail={loaded()}
          slug={props.slug}
          currency={pricing.view.currency()}
          onExit={props.onExitEdit}
          moveTargets={moveTargets}
          shareLists={site.lists()}
        />
      )}
    />
  )
}

export function CollectionRoute(props: ListRouteProps): JSX.Element {
  const site = useContext(SiteDataContext)
  const pricing = usePricing()
  const detail = createListDetail(fetchCollectionDetail, () => props.slug)
  const moveTargets = createMoveTargets(site, 'collection', () => props.slug)
  return (
    <ListRouteFrame
      detail={detail()}
      editMode={props.editMode}
      page={(loaded) => (
        <CollectionPage
          name={loaded().name}
          slug={props.slug}
          entries={loaded().entries}
          sectionOrder={loaded().sectionOrder}
          categories={loaded().categories}
          description={loaded().description}
          listLabels={loaded().labels}
          listImage={loaded().listImage}
          cards={loaded().cards}
          printings={loaded().printings}
          symbolMap={loaded().symbolMap}
          useScryfallImgUrls={loaded().useScryfallImgUrls}
          totalPrice={loaded().totalPrice}
          enableExport={true}
          pricesDate={loaded().pricesDate}
          modalCardKey={props.modalCard}
          onOpenModal={props.onOpenModal}
          onCloseModal={props.onCloseModal}
          currency={pricing.view.currency()}
          changelog={loaded().changelog}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={site.sellMode()}
          bakedBuylist={loaded().buylist}
          onCombine={props.onCombine}
          shareLists={site.lists()}
        />
      )}
      editor={(loaded) => (
        <CollectionEditView
          enableSellMode={site.sellMode()}
          detail={loaded()}
          slug={props.slug}
          currency={pricing.view.currency()}
          onExit={props.onExitEdit}
          moveTargets={moveTargets}
          shareLists={site.lists()}
        />
      )}
    />
  )
}

export function WantedRoute(props: ListRouteProps): JSX.Element {
  const site = useContext(SiteDataContext)
  const pricing = usePricing()
  const detail = createListDetail(fetchWantedDetail, () => props.slug)
  const moveTargets = createMoveTargets(site, 'wanted', () => props.slug)
  return (
    <ListRouteFrame
      detail={detail()}
      editMode={props.editMode}
      page={(loaded) => (
        <WantedListPage
          name={loaded().name}
          slug={props.slug}
          entries={loaded().entries}
          sectionOrder={loaded().sectionOrder}
          categories={loaded().categories}
          description={loaded().description}
          listImage={loaded().listImage}
          cards={loaded().cards}
          cardsCardKingdom={loaded().cardsCardKingdom}
          printings={loaded().printings}
          symbolMap={loaded().symbolMap}
          useScryfallImgUrls={loaded().useScryfallImgUrls}
          totalPrice={loaded().totalPrice}
          enableExport={true}
          pricesDate={loaded().pricesDate}
          modalCardKey={props.modalCard}
          onOpenModal={props.onOpenModal}
          onCloseModal={props.onCloseModal}
          currency={pricing.view.currency()}
          changelog={loaded().changelog}
          enablePriceRefresh={true}
          enableTrade={true}
          enableSellMode={site.sellMode()}
          bakedBuylist={loaded().buylist}
          onCombine={props.onCombine}
          shareLists={site.lists()}
        />
      )}
      editor={(loaded) => (
        <WantedEditView
          enableSellMode={site.sellMode()}
          detail={loaded()}
          slug={props.slug}
          currency={pricing.view.currency()}
          onExit={props.onExitEdit}
          moveTargets={moveTargets}
          shareLists={site.lists()}
        />
      )}
    />
  )
}
