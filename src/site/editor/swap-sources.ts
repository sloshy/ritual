/**
 * The public site's {@link SwapSourceProvider}: the other lists' baked detail
 * JSON (the same loader the combined view and Find page use), seeding the
 * session cache so the wizard's printing lookups and prices resolve like
 * everywhere else on the site.
 */

import type { Accessor } from 'solid-js'
import type { LoadedListDetail, NamedListRef } from '../../list-view/combined-list'
import type { DataConnection } from '../../list-view/api-base'
import { fetchListDetails } from '../../list-view/list-detail'
import type { SessionCache } from '../../list-view/session-cache'
import type {
  SwapSourceList,
  SwapSourceLoad,
  SwapSourceProvider,
} from '../../editor/swap-printings'
import { deckSectionsToSwapEntries, flatEntriesToSwapEntries } from '../../editor/swap-sources'
import { fetchCardPrintings } from '../card-search'

/**
 * One loaded list as the planner reads it. A baked collection entry's `finish`
 * is the *resolved* display finish (see `CollectionCardEntry.finish`), passed
 * through as-is: a move planned from it names that finish explicitly, which
 * is the same physical copy — a foil-only printing's bare line and its
 * `[foil]` spelling describe one card — so the accepted divergence from the
 * admin provider (which sees the line's own token) is a token, never a copy.
 */
function toSwapSourceList(loaded: LoadedListDetail): SwapSourceList {
  const ref: NamedListRef = { ...loaded.ref, name: loaded.name }
  const entries =
    loaded.kind === 'deck'
      ? deckSectionsToSwapEntries(loaded.detail.deck.sections, loaded.detail.labels)
      : flatEntriesToSwapEntries(
          loaded.detail.entries,
          'labels' in loaded.detail ? loaded.detail.labels : undefined,
        )
  return {
    ref,
    entries,
    cards: loaded.detail.cards,
    printings: loaded.detail.printings ?? {},
  }
}

/**
 * Build the provider over every list on the site (`lists`, normally the
 * site's `allNamedLists`), through the backend `connection` (read when each
 * request starts), seeding and reading the app's session cache (`cache`). The
 * edited list is not dropped here: the editor's swap controller filters it
 * out, since only it knows which list is open. A list that fails to load is
 * reported in `failed`, as `fetchListDetails` reports it.
 */
export function createPublicSwapSourceProvider(
  connection: Accessor<DataConnection>,
  cache: SessionCache,
  lists: () => readonly NamedListRef[],
): SwapSourceProvider {
  return {
    lists: () => [...lists()],
    load: async (refs, signal): Promise<SwapSourceLoad> => {
      const loaded = await fetchListDetails(connection(), cache, refs, signal)
      return { lists: loaded.lists.map(toSwapSourceList), failed: loaded.failed }
    },
    printings: (name) => fetchCardPrintings(connection(), cache, name),
  }
}
