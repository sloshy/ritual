import { createMemo, createSignal, createStore, deep, onSettled } from 'solid-js'
import type { Accessor } from 'solid-js'
import {
  type CardFilters,
  type FilterAvailability,
  countActiveFilters,
  countNarrowingFilters,
  createDefaultCardFilters,
  withoutUnavailableFilters,
} from './card-filters'
import { usePricing } from '../list-view/pricing'
import { sameFields, sameItems } from '../ui/equals'

export type CardFiltersControl = {
  /**
   * The filters in force: the stored values without what the page cannot
   * apply now. The store itself while nothing is stranded, so a read tracks
   * the one field it touches.
   */
  readonly filters: Readonly<CardFilters>
  /** The filters in force as a plain copy, subscribed to every field: for a computation that serialises them. */
  readonly everyField: Accessor<CardFilters>
  /** Merge a partial update into the filter state. */
  readonly update: (patch: Partial<CardFilters>) => void
  /** Reset every filter to its default. */
  readonly reset: () => void
  /**
   * Ticks on every {@link reset}. A debounced field observes it to drop a
   * commit still in flight, which a reset does not otherwise announce: clearing
   * a filter whose store value is already at its default changes nothing for
   * the field's own external-sync effect to see, and the pending value would
   * land a moment later and un-clear it. Fields inside the Filters panel are
   * reset directly by "Clear all"; this is how a field outside it hears.
   */
  readonly resetEpoch: Accessor<number>
  /** Number of filters currently active; drives the toolbar badge. */
  readonly activeCount: Accessor<number>
  /** Number of active filters that actually narrow `filterCards`'s result; drives the filtered-price stat. */
  readonly narrowingCount: Accessor<number>
}

/**
 * Two copies of the filters in force are equal when every field is. Every
 * field is listed, so a new filter field fails to compile until it is.
 */
const sameFilterCopies = sameFields<CardFilters>({
  hideLands: Object.is,
  hideUnpriced: Object.is,
  hideExtras: Object.is,
  name: Object.is,
  colors: sameItems,
  colorless: Object.is,
  colorMode: Object.is,
  setCodes: sameItems,
  setCodeMode: Object.is,
  cardTypes: sameItems,
  cardTypeMode: Object.is,
  oracleTags: sameItems,
  oracleTagMode: Object.is,
  artTags: sameItems,
  artTagMode: Object.is,
  cardCategories: sameItems,
  cardCategoryMode: Object.is,
  cardTags: sameItems,
  cardTagMode: Object.is,
  manaValue: Object.is,
  manaValueOp: Object.is,
  price: Object.is,
  priceOp: Object.is,
  buylistPrice: Object.is,
  buylistPriceOp: Object.is,
  copies: Object.is,
  copiesOp: Object.is,
  copiesMode: Object.is,
  labels: sameItems,
  onBuylist: sameItems,
  sharedWith: sameItems,
  sharedWithMode: Object.is,
  sharedWithMatch: Object.is,
  notSharedWith: sameItems,
  notSharedWithMatch: Object.is,
})

/** Make `target` hold `next`'s items, index by index, so only the indices that moved notify. */
function replaceItems<T>(target: T[], next: readonly T[]): void {
  for (let i = 0; i < next.length; i++) if (target[i] !== next[i]) target[i] = next[i] as T
  if (target.length !== next.length) target.length = next.length
}

/** Write `patch` onto the draft: an array field in place, any other by assignment. */
function writeFilters(draft: CardFilters, patch: Partial<CardFilters>): void {
  for (const key of Object.keys(patch) as (keyof CardFilters)[]) {
    const value = patch[key]
    const held = draft[key]
    if (Array.isArray(held) && Array.isArray(value)) replaceItems<unknown>(held, value)
    else (draft as Record<keyof CardFilters, unknown>)[key] = value
  }
}

/**
 * Shared toolbar filter state for the deck, collection, and wanted list pages.
 * `seed` overrides the defaults it starts from (a shared link's filters, as
 * written); `available` is what the page can apply now, which every read goes
 * through, so a value the page cannot apply is ignored, never cleared.
 */
export function useCardFilters(
  seed: Partial<CardFilters> | undefined,
  available: Accessor<FilterAvailability>,
): CardFiltersControl {
  const pricing = usePricing()
  const [stored, setStored] = createStore<CardFilters>({
    ...createDefaultCardFilters(),
    ...seed,
  })
  // The store itself while nothing is stranded, else a copy rebuilt on every
  // store write: a copy equal field by field to the last one is the same
  // filters, so its readers do not run. The store and a copy are never equal,
  // since a reader of the store tracks its fields and a reader of a copy does not.
  // An override array in one copy and the store's own array in the next compare by items: sound, as
  // a field leaves its override with other content, or in a run that read the store array's items
  // (`withoutUnavailableFilters` reads them to decide nothing is dropped), so its later change re-runs this.
  const filters = createMemo(() => withoutUnavailableFilters(stored, available()), {
    equals: (a, b) => a === b || (a !== stored && b !== stored && sameFilterCopies(a, b)),
  })
  const [resetEpoch, setResetEpoch] = createSignal(0)
  const activeCount = createMemo(() => countActiveFilters(filters()))
  const narrowingCount = createMemo(() => countNarrowingFilters(filters()))

  // A price filter is a threshold in the store's currency, so a deliberate pick
  // of another store clears it, in the pick's own frame. Not a link's store: a
  // shared link's price filter belongs with its store.
  //
  // `buylistPrice` is deliberately NOT cleared here: a buyer's offer is always
  // USD whatever the page displays, so switching store leaves that threshold
  // meaning exactly what it did before.
  onSettled(() =>
    pricing.view.onPicked(() =>
      setStored((draft) => {
        draft.price = null
      }),
    ),
  )

  return {
    get filters() {
      return filters()
    },
    everyField: () => withoutUnavailableFilters(deep(stored), available()),
    update: (patch) =>
      setStored((draft) => {
        writeFilters(draft, patch)
      }),
    reset: () => {
      setStored((draft) => {
        writeFilters(draft, createDefaultCardFilters())
      })
      setResetEpoch((n) => n + 1)
    },
    resetEpoch,
    activeCount,
    narrowingCount,
  }
}
