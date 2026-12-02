import { createMemo, createSignal, createStore, onSettled } from 'solid-js'
import type { Accessor } from 'solid-js'
import {
  type CardFilters,
  countActiveFilters,
  countNarrowingFilters,
  createDefaultCardFilters,
} from './card-filters'
import { usePricing } from '../list-view/pricing'

export type CardFiltersControl = {
  /** Reactive filter values (SolidJS store proxy). */
  filters: CardFilters
  /** Merge a partial update into the filter state. */
  update: (patch: Partial<CardFilters>) => void
  /** Reset every filter to its default. */
  reset: () => void
  /**
   * Ticks on every {@link reset}. A debounced field observes it to drop a
   * commit still in flight, which a reset does not otherwise announce: clearing
   * a filter whose store value is already at its default changes nothing for
   * the field's own external-sync effect to see, and the pending value would
   * land a moment later and un-clear it. Fields inside the Filters panel are
   * reset directly by "Clear all"; this is how a field outside it hears.
   */
  resetEpoch: Accessor<number>
  /** Number of filters currently active; drives the toolbar badge. */
  activeCount: Accessor<number>
  /** Number of active filters that actually narrow `filterCards`'s result; drives the filtered-price stat. */
  narrowingCount: Accessor<number>
}

/**
 * Shared toolbar filter state for the deck, collection, and wanted list pages.
 * `seed` overrides the defaults it starts from (a shared URL's filters).
 */
export function useCardFilters(seed?: Partial<CardFilters>): CardFiltersControl {
  const pricing = usePricing()
  const [filters, setFilters] = createStore<CardFilters>({
    ...createDefaultCardFilters(),
    ...seed,
  })
  const [resetEpoch, setResetEpoch] = createSignal(0)
  const activeCount = createMemo(() => countActiveFilters(filters))
  const narrowingCount = createMemo(() => countNarrowingFilters(filters))

  // A price filter is a threshold in the store's currency, so a deliberate pick
  // of another store clears it, in the pick's own frame. Not a link's store: a
  // shared link's price filter belongs with its store.
  //
  // `buylistPrice` is deliberately NOT cleared here: a buyer's offer is always
  // USD whatever the page displays, so switching store leaves that threshold
  // meaning exactly what it did before.
  onSettled(() =>
    pricing.view.onPicked(() =>
      setFilters((draft) => {
        draft.price = null
      }),
    ),
  )

  return {
    filters,
    update: (patch) =>
      setFilters((draft) => {
        Object.assign(draft, patch)
      }),
    reset: () => {
      setFilters(() => createDefaultCardFilters())
      setResetEpoch((n) => n + 1)
    },
    resetEpoch,
    activeCount,
    narrowingCount,
  }
}
