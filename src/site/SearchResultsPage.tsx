import type { Component } from 'solid-js'
import { createMemo, For, Show, useContext } from 'solid-js'
import type { PriceCurrency } from '../pricing/price-currency'
import { SessionCacheContext } from '../list-view/session-cache'
import { CombinedCardsView } from './CombinedCardsView'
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
import { SiteSessionContext } from './site-session'
import { useI18n } from '../ui/i18n'
import { usePricing } from '../list-view/pricing'
import { sameFields, sameItems } from '../ui/equals'

interface SearchResultsPageProps {
  currency: PriceCurrency
  useScryfallImgUrls: boolean
  /**
   * Every list on the site, for the toolbar's share filters. A synthetic
   * cross-list view has no "self" to exclude, matching the combined page.
   */
  shareLists?: readonly NamedListRef[]
  /** Offer sell mode; true only on a site built with it. */
  enableSellMode?: boolean
}

const sameSelectionList = sameFields<SelectionListId>({ kind: Object.is, name: Object.is })

/**
 * "View As List" target for the Find page: renders the matched cards through the
 * shared combined-cards view as a synthetic list named "Search Results". Reads
 * the matched subset from the site session's hand-off; a direct visit with no
 * pending search shows an empty state pointing back to Find.
 */
export const SearchResultsPage: Component<SearchResultsPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const { searchResults } = useContext(SiteSessionContext)
  const { t, tSegments } = useI18n()
  const pricing = usePricing()
  const symbolMap = createMemo(() => mergeSymbolMaps(searchResults()?.loaded ?? []))
  // The baked quotes of the lists the results came from, for the page's notice.
  // The quotes themselves joined the quote book when the Find page downloaded
  // those lists.
  const bakedBuylist = createMemo(() => mergeBakedBuylists(searchResults()?.loaded ?? []))

  const cards = createMemo((): CombinedCardData[] => {
    const data = searchResults()
    if (!data) return []
    return buildCombinedCards(
      pricing.reads,
      sessionCache.overlaid(),
      data.loaded,
      props.currency,
      props.useScryfallImgUrls,
    ).filter((c) => data.matchedKeys.has(c.selectKey))
  })

  // Distinct source lists among the matched cards, scoping the multi-select
  // menu. Gated by content (as `sources` below): the cards are rebuilt on every
  // price change, which moves no card between lists.
  const selectionLists = createMemo<SelectionListId[]>(
    () => {
      const seen = new Set<string>()
      const out: SelectionListId[] = []
      for (const c of cards()) {
        const key = `${c.sourceKind} ${c.sourceName}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ kind: c.sourceKind, name: c.sourceName })
      }
      return out
    },
    { equals: (a, b) => sameItems(a, b, sameSelectionList) },
  )

  // The source lists contributing matches, for the header line (links back to each).
  const sources = createMemo<NamedListRef[]>(
    () => {
      const seen = new Set<string>()
      const out: NamedListRef[] = []
      for (const c of cards()) {
        const ref: NamedListRef = { type: c.sourceKind, slug: c.sourceSlug, name: c.sourceName }
        const key = listRefKey(ref)
        if (seen.has(key)) continue
        seen.add(key)
        out.push(ref)
      }
      return out
    },
    { equals: sameListRefs },
  )

  return (
    <Show
      when={searchResults()}
      fallback={
        <div class="page-container">
          {/* Segments, not concatenation: the link sits mid-sentence and a
              translator must be free to move it. */}
          <div class="combined-empty">
            <For
              each={tSegments('site.searchResults.none', {
                link: t('site.searchResults.goToFind'),
              })}
            >
              {(segment) =>
                segment.kind === 'param' ? <a href="#/find">{segment.value}</a> : segment.value
              }
            </For>
          </div>
        </div>
      }
    >
      <CombinedCardsView
        cards={cards()}
        symbolMap={symbolMap()}
        selectionLists={selectionLists()}
        currency={props.currency}
        useScryfallImgUrls={props.useScryfallImgUrls}
        shareLists={props.shareLists}
        bakedBuylist={bakedBuylist()}
        enableSellMode={props.enableSellMode}
        enableTrade
        title={t('site.searchResults.title')}
        emptyMessage={t('site.searchResults.empty')}
        header={
          <Show when={sources().length > 0}>
            <p class="combined-sources">
              {t('site.searchResults.from')}{' '}
              <For each={sources()}>
                {(s, i) => (
                  <>
                    <Show when={i() > 0}>{', '}</Show>
                    <a class="combined-source-name" href={listHref(s.type, s.slug)}>
                      {s.name}
                    </a>
                  </>
                )}
              </For>
            </p>
          </Show>
        }
      />
    </Show>
  )
}
