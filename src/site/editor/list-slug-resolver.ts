import type { ListRef } from '../../changes/change-event'
import { sameListName } from '../../list/list-file-name'
import type { NamedListRef } from '../../list-view/combined-list'

/**
 * The slug of the list in `lists` named by `ref`, or undefined when none is.
 * A change bundle stamps it onto each end of a move: the editors record moves
 * with a name-keyed {@link ListRef}, and the bundle also carries the slug as
 * an import hint. An exact name wins; failing that the folded name (`Café` /
 * `Cafe`, see `sameListName`), the same rule the bundle's own ref matching
 * applies.
 */
export function resolveKnownListSlug(
  lists: readonly NamedListRef[],
  ref: ListRef,
): string | undefined {
  const ofType = lists.filter((l) => l.type === ref.type)
  return (
    ofType.find((l) => l.name === ref.name)?.slug ??
    ofType.find((l) => sameListName(l.name, ref.name))?.slug
  )
}
