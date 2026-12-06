import { createSignal } from 'solid-js'
import type { Accessor, Setter } from 'solid-js'
import {
  defaultSortLayers,
  type ViewMode,
  type CardSize,
  type GroupBy,
  type SortLayer,
  type PriceGroupStrategy,
} from '../list-view/card-sorting'
import { usePointerCoarse } from '../ui/useMediaQuery'
import type { ListViewDefaults } from './list-view-url'

/** Initial toolbar state that overrides the defaults (a shared URL's), each field only when given. */
export type UseToolbarStateSeed<G extends string> = {
  viewMode?: ViewMode
  cardSize?: CardSize
  groupBy?: G
  sortLayers?: SortLayer[]
  reverseGroups?: boolean
  priceGroupStrategy?: PriceGroupStrategy
}

export type UseToolbarStateResult<G extends string> = {
  viewMode: Accessor<ViewMode>
  setViewMode: Setter<ViewMode>
  cardSize: Accessor<CardSize>
  setCardSize: Setter<CardSize>
  groupBy: Accessor<G>
  setGroupBy: Setter<G>
  /** Ordered multi-level sort. Always has at least one layer. */
  sortLayers: Accessor<SortLayer[]>
  setSortLayers: Setter<SortLayer[]>
  reverseGroups: Accessor<boolean>
  setReverseGroups: Setter<boolean>
  priceGroupStrategy: Accessor<PriceGroupStrategy>
  setPriceGroupStrategy: Setter<PriceGroupStrategy>
}

/**
 * A list page's toolbar state (built by `useListPage`): the grouping and the
 * sort start from the page's defaults when the link names none.
 */
export function useToolbarState<G extends GroupBy>(
  defaults: Accessor<ListViewDefaults<G>>,
  seed?: UseToolbarStateSeed<G>,
): UseToolbarStateResult<G> {
  const [rawViewMode, setViewMode] = createSignal<ViewMode>(seed?.viewMode ?? 'binder')
  const coarse = usePointerCoarse()
  // Overlap/stack reveal cards on hover, so touch devices degrade them to
  // binder — reachable there only via a shared URL's view= parameter, since the
  // toolbar hides those two modes on coarse pointers.
  const viewMode: Accessor<ViewMode> = () => {
    const mode = rawViewMode()
    return coarse() && (mode === 'overlap' || mode === 'stack') ? 'binder' : mode
  }
  const [cardSize, setCardSize] = createSignal<CardSize>(seed?.cardSize ?? 'large')
  // Writable derivations over the page default: a user's choice is kept, and
  // the default they start from does not change while the page is mounted.
  const [groupBy, setGroupBy] = createSignal<G>(() => seed?.groupBy ?? defaults().groupBy)
  const [sortLayers, setSortLayers] = createSignal<SortLayer[]>(
    () => seed?.sortLayers ?? defaultSortLayers(defaults().sortBy),
  )
  const [reverseGroups, setReverseGroups] = createSignal(seed?.reverseGroups ?? false)
  const [priceGroupStrategy, setPriceGroupStrategy] = createSignal<PriceGroupStrategy>(
    seed?.priceGroupStrategy ?? 'archidekt',
  )

  return {
    viewMode,
    setViewMode,
    cardSize,
    setCardSize,
    groupBy,
    setGroupBy,
    sortLayers,
    setSortLayers,
    reverseGroups,
    setReverseGroups,
    priceGroupStrategy,
    setPriceGroupStrategy,
  }
}
