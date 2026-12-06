import type { CardData } from './card-sorting'

/**
 * A flat page's card: the tile's data, the entry it shows, and that entry's
 * position in the page's entries (under Group Duplicates, the group's first
 * entry). The position is the tile's row key and its modal key; its selection
 * key is its line (`lineSelectKey`). The tile's handlers act on `entry`, the
 * line it shows.
 */
export interface EntryCardData<E> extends CardData {
  readonly entryIndex: number
  readonly entry: E
  /**
   * The `&N` of each line the tile stands for: under Group Duplicates its
   * group's, otherwise its entry's own; none for a line with no id yet.
   */
  readonly cardIds: readonly number[]
}

/** The row key of a flat page's tile. */
export const entryCardKey = <E>(card: EntryCardData<E>): number => card.entryIndex

/**
 * The entry a flat page's card modal is open on. The key is a position in the
 * page's current card list, as a string; one naming a position no longer there,
 * or not a position at all, answers `undefined` rather than the wrong line.
 */
export function entryAtModalKey<E>(entries: readonly E[], key: string | null): E | undefined {
  if (key === null) return undefined
  const index = Number.parseInt(key, 10)
  return Number.isNaN(index) ? undefined : entries[index]
}
