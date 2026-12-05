/**
 * What the three public edit views share: the site's search, the add-card
 * defaults, the fixed selection, the swap wizard's sources and the host half
 * of the editor config (the session memory, the move targets and the
 * backfill of an added card).
 */

import { useContext, type Accessor } from 'solid-js'
import type { ListRef } from '../../changes/change-event'
import type { AddCardToStore } from '../../editor/card-data-utils'
import type { EditorHostConfig, FixedSelection } from '../../editor/editor-config'
import type { SearchProvider } from '../../editor/search-provider'
import type { SwapSourceProvider } from '../../editor/swap-printings'
import { useEditorDefaults, type UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { NamedListRef } from '../../list-view/combined-list'
import { usePricing } from '../../list-view/pricing'
import { SessionCacheContext } from '../../list-view/session-cache'
import type { ListType } from '../../list/list-type'
import type { PriceCurrency } from '../../pricing/price-currency'
import { SiteBackendContext } from '../site-backend'
import { backfillImportedCard } from './backfill-added-card'
import { sessionMemoryFor, type EditorDataByType } from './edit-session-memory'
import { createSiteSearch } from './site-search'
import { createPublicSwapSourceProvider } from './swap-sources'

/** The props the three public edit views take identically. */
export type PublicEditViewProps = {
  slug: string
  currency: PriceCurrency
  /** Offer sell mode; true only on a site built with `site.sellMode` on. */
  enableSellMode?: boolean
  /** Leave edit mode, returning to the published list view. */
  onExit: () => void
  /** Other lists a card can be moved into (excludes this list). */
  moveTargets?: () => ListRef[]
  /** Every list on the site, for the toolbar's share filters (the page drops itself). */
  shareLists?: readonly NamedListRef[]
}

/** What a public edit view hands the shared half: accessors over its props and its latched baseline. */
type PublicEditorInput = {
  readonly slug: Accessor<string>
  /** The list's display name (the latched baseline's). */
  readonly name: Accessor<string>
  readonly currency: Accessor<PriceCurrency>
  /** Other lists a card can be moved into. */
  readonly moveTargets: () => ListRef[]
  /** Every list on the site: the swap wizard's sources. */
  readonly shareLists: Accessor<readonly NamedListRef[]>
}

/** What the three public edit views share. */
export type PublicEditorPage<K extends ListType> = {
  readonly search: SearchProvider
  readonly defaults: UseEditorDefaultsResult
  readonly selection: FixedSelection
  /**
   * The swap wizard's sources over the site's lists (the deck and collection
   * views pass it). Each call builds a provider: a host calls it once.
   */
  readonly swapSources: () => SwapSourceProvider
  /** The host half of the editor config, given the card store's `addCard` for backfilling an added card. */
  readonly host: (addCard: AddCardToStore) => EditorHostConfig<EditorDataByType[K]>
}

/**
 * The public edit view's shared half for one list type. A hook: it reads
 * context, so a view calls it once, at the top of its body.
 */
export function usePublicEditorPage<K extends ListType>(
  kind: K,
  input: PublicEditorInput,
): PublicEditorPage<K> {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const pricing = usePricing()
  const search = createSiteSearch(backend.connection, sessionCache)
  return {
    search,
    defaults: useEditorDefaults(kind),
    selection: { kind: 'fixed', slug: input.slug, name: input.name },
    swapSources: () =>
      createPublicSwapSourceProvider(
        backend.connection,
        { cache: sessionCache, quotes: pricing.quotes },
        input.shareLists,
      ),
    host: (addCard) => ({
      currency: input.currency,
      ...sessionMemoryFor(kind, input.name),
      moveTargets: input.moveTargets,
      onCardAdded: (cardName, scryfallCard) =>
        backfillImportedCard(search, cardName, scryfallCard, addCard),
    }),
  }
}
