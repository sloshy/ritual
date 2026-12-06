import type { Component } from 'solid-js'
import { createMemo, For, onCleanup, Show, useContext } from 'solid-js'
import { SessionCacheContext } from '../list-view/session-cache'
import { SiteBackendContext } from './site-backend'
import { fetchListDetails, type ListDetailsLoad } from '../list-view/list-detail'
import type { PriceCurrency } from '../pricing/price-currency'
import type { ListType } from '../list/list-type'
import { useI18n } from '../ui/i18n'
import { formatUnitListParts } from '../i18n/format'
import { LoadBoundary } from '../ui/LoadBoundary'
import { LoadError } from '../ui/load-error'
import { CombinedCardsView } from './CombinedCardsView'
import { LinkedViewContext } from './useListViewUrlSync'
import type { SelectionListId } from '../list-view/useCardSelection'
import {
  type CombinedCardData,
  type NamedListRef,
  buildCombinedCards,
  listHref,
  listRefKey,
  mergeBakedBuylists,
  mergeSymbolMaps,
  sameListRefs,
} from '../list-view/combined-list'
import { usePricing } from '../list-view/pricing'

/**
 * One piece of the "Combining:" line: a source list (rendered as a link to it)
 * or the locale's separator text between two of them.
 */
type SourcePart = { kind: 'list'; list: NamedListRef } | { kind: 'separator'; text: string }

/** One piece's row. */
type SourcePartViewProps = { readonly part: SourcePart }

/** A source list's link, or the separator text between two of them. */
const SourcePartView: Component<SourcePartViewProps> = (props) => (
  <Show
    when={props.part.kind === 'list' ? props.part.list : undefined}
    fallback={props.part.kind === 'separator' ? props.part.text : ''}
  >
    {(list) => (
      <a class="combined-source-name" href={listHref(list().type, list().slug)}>
        {list().name}
      </a>
    )}
  </Show>
)

interface CombinedListPageProps {
  /** True when viewing every list ("All" was chosen in the modal or navbar). */
  all: boolean
  /** When `all`, restricts the view to a single list type (e.g. "all decks"). */
  allType?: ListType
  /** The resolved lists being combined (every matching list when `all`), in selection order. */
  lists: NamedListRef[]
  currency: PriceCurrency
  useScryfallImgUrls: boolean
  /** Offer "Add to Trade" in the multi-select menu (public site only). */
  enableTrade?: boolean
  /** Offer sell mode; true only on a site built with `site.sellMode` on. */
  enableSellMode?: boolean
  /** Every list on the site, for the share filters (member lists stay offered). */
  allLists?: NamedListRef[]
}

/**
 * The combined view. The selected lists' details load under the page's
 * boundary, and the view is constructed once they have their first value; a
 * later selection shows the spinner again (the boundary's `on`) while the same
 * view stays alive behind it, so its sort, grouping and filters carry over.
 */
export const CombinedListPage: Component<CombinedListPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const { t, locale } = useI18n()
  const pricing = usePricing()

  // The selection by content: a new array naming the same lists is no change.
  const refs = createMemo(() => props.lists, { equals: sameListRefs })
  const refsKey = createMemo(() => refs().map(listRefKey).join(','))
  // Every selected list's detail. The connection is read before the request,
  // so a backend that resolves or degrades re-reads from the right source; the
  // request is aborted when re-run or disposed. The loaded lists seed the
  // shared session cache, so the trade page reuses them. When some lists fail,
  // the view shows the others with a banner naming the failure; when every
  // list fails, the load fails and the boundary offers Try again.
  const load = createMemo(() => {
    const connection = backend.connection()
    const lists = refs()
    // An empty selection has nothing to request; a fresh answer per load.
    if (lists.length === 0) return { lists: [], failed: [] } satisfies ListDetailsLoad
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return fetchListDetails(
      connection,
      { cache: sessionCache, quotes: pricing.quotes },
      lists,
      controller.signal,
    ).then((result) => {
      if (result.lists.length === 0 && result.failed.length > 0) {
        throw new LoadError('site.combined.loadFailed')
      }
      return result
    })
  })

  // The source lists as the reader's locale lists them, each name a link: the
  // locale places the separators, so the line is never hand-joined in English.
  const sourceParts = createMemo<SourcePart[]>(() => {
    const lists = refs()
    let next = 0
    return formatUnitListParts(
      locale(),
      lists.map((l) => l.name),
    ).map((part): SourcePart => {
      if (part.type === 'literal') return { kind: 'separator', text: part.value }
      const list = lists[next++]
      return list ? { kind: 'list', list } : { kind: 'separator', text: part.value }
    })
  })

  // Header description for an "all" view: every list, or every list of one type.
  // `null` for an explicit selection, which enumerates its lists instead.
  // A `$select` branch per list type rather than a verb spliced onto a
  // lowercased noun: that concatenation only ever worked in English.
  const allLabel = createMemo<string | null>(() => {
    if (!props.all) return null
    return props.allType
      ? t('site.combined.viewingAllOfType', { listType: props.allType })
      : t('site.combined.viewingAll')
  })

  // Page title: "All Decks"/"All Collections"/"All Wanted Lists" for a single-type
  // "all" view, "All Cards" for every list (equivalent to all cards across types),
  // and "Combined List" for an explicit multi-list selection.
  const pageTitle = createMemo<string>(() => {
    if (!props.all) return t('site.combined.title')
    return props.allType
      ? t('site.combined.allOfType', { listType: props.allType })
      : t('site.combined.allCards')
  })

  const symbolMap = createMemo(() => mergeSymbolMaps(load().lists))

  // The baked quotes of every list in the view, merged; undefined when none of
  // them carries quotes.
  const bakedBuylist = createMemo(() => mergeBakedBuylists(load().lists))

  const combinedCards = createMemo((): CombinedCardData[] =>
    buildCombinedCards(
      pricing.reads,
      sessionCache.overlaid(),
      load().lists,
      props.currency,
      props.useScryfallImgUrls,
    ),
  )

  const selectionLists = createMemo<SelectionListId[]>(() =>
    refs().map((l) => ({ kind: l.type, name: l.name })),
  )

  return (
    <LoadBoundary on={refsKey()}>
      <Show when={load()}>
        {(loaded) => (
          <LinkedViewContext value={true}>
            <CombinedCardsView
              cards={combinedCards()}
              symbolMap={symbolMap()}
              selectionLists={selectionLists()}
              currency={props.currency}
              useScryfallImgUrls={props.useScryfallImgUrls}
              enableTrade={props.enableTrade}
              enableSellMode={props.enableSellMode}
              bakedBuylist={bakedBuylist()}
              shareLists={props.allLists}
              title={pageTitle()}
              error={loaded().failed.length > 0 ? t('site.combined.loadFailed') : undefined}
              header={
                <Show
                  when={allLabel()}
                  fallback={
                    <p class="combined-sources">
                      {t('site.combined.combining')}{' '}
                      <For each={sourceParts()} keyed={false}>
                        {(part) => <SourcePartView part={part()} />}
                      </For>
                    </p>
                  }
                >
                  {(label) => <p class="combined-sources">{label()}</p>}
                </Show>
              }
            />
          </LinkedViewContext>
        )}
      </Show>
    </LoadBoundary>
  )
}
