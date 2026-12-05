/**
 * Sell mode's page-level wiring, shared by every list page.
 *
 * One hook owns the whole feature per page: whether it is offered at all, the
 * toolbar control, the page's quote demand, and the selection's sell value. A
 * page adds sell mode by calling this and forwarding three values: the
 * Toolbar's `sell` prop, `sellMode()`, and the summary.
 *
 * Where a page's quotes come from is the app's (`usePricing().quotes.source`):
 * the public site's lists arrive quoted, the admin editors ask. A page hands
 * over what both kinds need.
 */

import { createEffect, createMemo, type Accessor } from 'solid-js'
import type { BuylistQuoteRequest } from '../buylist'
import { NO_QUOTE_REQUESTS, hasBakedQuotes } from '../list-view/buylist-quotes'
import type { BakedBuylist } from '../list/site-data'
import type { QuoteReads } from '../list-view/price-view'
import { usePricing } from '../list-view/pricing'
import { syncRef, type SyncMessageRef } from '../sync/message'
import type { SortBy, SortLayer } from '../list-view/card-sorting'
import { SELL_GROUP_BYS, SELL_SORT_BYS } from '../list-view/card-sorting'
import type { CardFilters } from './card-filters'
import type { CardFiltersControl } from './useCardFilters'
import { summarizeSellValue, type SellableCard, type SellValueSummary } from './sell-value'
import type { SellModeControl } from '../list-view/sell-mode'
import type { SelectedCard } from '../list-view/useCardSelection'
import type { UseToolbarStateResult } from './useToolbarState'

/**
 * The toolbar slice this hook drives; kept narrow so pages can pass their whole
 * toolbar. Generic over the page's own grouping union rather than widened to
 * `string`, so the grouping this hook restores on exit is one the page's
 * dropdown can actually show.
 */
type SellToolbarState<G extends string> = Pick<
  UseToolbarStateResult<G>,
  'sortLayers' | 'setSortLayers' | 'groupBy' | 'setGroupBy'
>

/** What grouping and sorting revert to when a buylist choice is abandoned. */
export type SellModeDefaults<G extends string> = {
  groupBy: G
  sortBy: SortBy
}

export type UseSellModeInput<G extends string> = {
  toolbar: SellToolbarState<G>
  /**
   * Whether this page can offer sell mode: the deployment offers it. Settled
   * when the page mounts (below the boot gate), and reactive because it changes
   * under a mounted page when a live index re-ask or an admin Settings save
   * withdraws or restores the offer.
   */
  supported: Accessor<boolean>
  /**
   * The quotes baked into this page's list data: undefined on a deployment
   * that quotes on demand, and for a list built without a buyer feed. Read
   * only to explain a page that has no buylist prices.
   */
  baked: Accessor<BakedBuylist | undefined>
  /** Whether the page has any card, so an empty page explains nothing. */
  hasCards: Accessor<boolean>
  /**
   * The printings on the page, for a deployment that quotes on demand: built
   * from the list's lines and the cards they resolve to, before any price.
   * Read only there, and only while quotes are wanted.
   */
  quotable: Accessor<readonly BuylistQuoteRequest[]>
  /** The page's own selection scope (never the cross-list one). */
  selected: Accessor<SelectedCard[]>
  /** The page's filter store, so leaving sell mode can clear the buylist chips. */
  filters: CardFiltersControl
  /** What grouping and sorting revert to when a buylist choice is abandoned. */
  defaults: SellModeDefaults<G>
}

export type UseSellModeResult = {
  /** Whether sell mode is on. False whenever the page cannot offer it. */
  active: Accessor<boolean>
  /** The Toolbar's `sell` prop; undefined when the page cannot offer sell mode. */
  control: Accessor<SellModeControl | undefined>
  /** The selection's budget-capped sell value and shortfall counts. */
  summary: Accessor<SellValueSummary>
  /** Why this page has no buylist prices to show, or null. Null whenever neither sell mode nor the Card Kingdom view is on. */
  unavailable: Accessor<SyncMessageRef | null>
}

/** Why a quoted page has no buylist prices: the build carried no buyer feed. */
const NOT_BAKED = syncRef('site.sell.notBaked')

export function useSellMode<G extends string>(input: UseSellModeInput<G>): UseSellModeResult {
  const pricing = usePricing()
  // Sell mode can be left on in the toolbar (or arrive via a shared URL) on a
  // page that turns out not to support it; gating the read here means no
  // consumer has to remember to check both.
  const active = createMemo(() => input.supported() && pricing.sell.active())

  // Quotes are wanted from the click that engages sell mode, so the request is
  // out before the page rebuilds and the toggle is busy on its first paint, and
  // under the Card Kingdom price view, whose retail prices ride on the quotes
  // with sell mode on or off. The view is not gated on `supported`: a site can
  // offer the Card Kingdom store with sell mode off.
  const quotesWanted = (): boolean =>
    (input.supported() && (pricing.sell.active() || pricing.sell.engaging())) ||
    pricing.view.store() === 'cardkingdom'
  // A deployment whose lists arrive quoted asks nothing here: a card added in a
  // public edit session has no baked quote and reads as "not on the buylist".
  const quotesOnDemand = pricing.quotes.source === 'live'
  const demand = pricing.quotes.demand(() =>
    quotesOnDemand && quotesWanted() ? input.quotable() : NO_QUOTE_REQUESTS,
  )

  const unavailable = createMemo<SyncMessageRef | null>(() => {
    if (!active() && pricing.view.store() !== 'cardkingdom') return null
    // A list built without the buyer's feed, said only once there is something to price.
    if (!quotesOnDemand && !hasBakedQuotes(input.baked(), pricing.sell.buyer()) && input.hasCards())
      return NOT_BAKED
    return pricing.quotes.error()
  })

  const toggle = (): void => {
    // Reads the engaging flag too, so a second click during the deferral turns
    // the mode back off, matching the pressed button the user is clicking
    // rather than the mode that has not landed yet. `set` cancels the pending
    // flip.
    if (pricing.sell.active() || pricing.sell.engaging()) {
      pricing.sell.set(false)
      return
    }
    pricing.sell.engage()
  }

  const control = createMemo((): SellModeControl | undefined =>
    input.supported()
      ? {
          active: pricing.sell.active(),
          engaging: pricing.sell.engaging,
          loading: demand.loading,
          onToggle: toggle,
          buyer: pricing.sell.buyer(),
          onBuyerChange: pricing.sell.setBuyer,
        }
      : undefined,
  )

  const summary = createSellSummary(pricing.reads, active, input.selected)

  // Leaving sell mode must not strand the state its controls set. The buylist
  // chips, the buylist groupings and the buylist sort all disappear with the
  // toggle, so anything still selecting them would keep narrowing or reordering
  // the list with no visible control to undo it. The filter and toolbar reads
  // below are deliberately in the apply phase: snapshots taken on the exit
  // edge, not dependencies that should re-run it.
  // Until the page ignores stranded sell state where it reads it (the list
  // page's filters, grouping and sort), this effect is also what unwinds a
  // withdrawn offer.
  createEffect(active, (isActive, wasActive) => {
    if (isActive || wasActive !== true) return
    // Guarded per field, not written unconditionally: handing the store a
    // fresh `[]` would count as a change and re-run every filter memo, the
    // badge, and the URL sync on an exit that changed nothing.
    const cleared: Partial<CardFilters> = {}
    if (input.filters.filters.onBuylist.length > 0) cleared.onBuylist = []
    if (input.filters.filters.buylistPrice !== null) cleared.buylistPrice = null
    if (Object.keys(cleared).length > 0) input.filters.update(cleared)
    if (isSellGroupBy(input.toolbar.groupBy())) {
      input.toolbar.setGroupBy(() => input.defaults.groupBy)
    }
    const current = input.toolbar.sortLayers()
    const layers = replaceSellSortLayers(current)
    if (layers.length !== current.length || layers.some((l, i) => l !== current[i])) {
      input.toolbar.setSortLayers(
        layers.length > 0 ? layers : [{ sortBy: input.defaults.sortBy, reverse: false }],
      )
    }
  })

  return { active, control, summary, unavailable }
}

/**
 * What a set of cards is worth to the buyer, recomputed as they change: the
 * selection behind the header's "Sell value", or a page's filtered cards behind
 * its "Buylist total".
 *
 * Off the mode it summarizes nothing, and does not even read `cards`: memos stay
 * hot whether or not anything observes them, so without the guard a page showing
 * no buylist at all would re-walk and re-budget every tile on each filter
 * keystroke. Every consumer is gated on sell mode too, so the empty summary is
 * never rendered.
 *
 * The filtered variant is created by the page rather than inside
 * {@link useSellMode}, because the filtered set is derived from state declared
 * well below the hook call: this memo evaluates eagerly, and a URL-restored
 * `sell=1` makes `active()` true on that very first run, so even a deferred
 * arrow would reach the accessor before it exists.
 */
export function createSellSummary(
  reads: QuoteReads,
  active: Accessor<boolean>,
  cards: Accessor<readonly SellableCard[]>,
): Accessor<SellValueSummary> {
  return createMemo(() => summarizeSellValue(reads, active() ? cards() : []))
}

/** Whether a grouping is one sell mode contributes (and therefore hides on exit). */
function isSellGroupBy(groupBy: string): boolean {
  return SELL_GROUP_BYS.some((value) => value === groupBy)
}

/** Whether a sort field is one sell mode contributes. */
function isSellSortBy(sortBy: SortLayer['sortBy']): boolean {
  return (SELL_SORT_BYS as readonly SortBy[]).includes(sortBy)
}

/**
 * Swap each buylist sort layer for its ordinary equivalent, keeping the layer's
 * direction. Both buylist fields order by money, so `price` is the sort that
 * survives the mode — dropping the layer outright would instead throw away the
 * ordering the user asked for. A layer whose replacement is already sorted on
 * is dropped rather than duplicated; every page offering sell mode offers
 * `price`, so the replacement is always a field its dropdown can show.
 */
function replaceSellSortLayers(layers: SortLayer[]): SortLayer[] {
  const kept: SortLayer[] = []
  const seen = new Set<SortBy>()
  for (const layer of layers) {
    const sortBy = isSellSortBy(layer.sortBy) ? 'price' : layer.sortBy
    if (seen.has(sortBy)) continue
    seen.add(sortBy)
    kept.push(sortBy === layer.sortBy ? layer : { ...layer, sortBy })
  }
  return kept
}
