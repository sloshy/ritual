/**
 * The admin site's {@link SwapSourceProvider}: each source list's full load
 * body (`GET /api/{type}/{slug}`), mapped to the planner's shape.
 */

import type { ListInfo } from '../../list/list-identity'
import type { ListType } from '../../list/list-type'
import { listRefKey, type NamedListRef } from '../../list-view/combined-list'
import { appliedLocaleTag } from '../../i18n/runtime'
import { tIn } from '../../i18n/t'
import type {
  SwapSourceList,
  SwapSourceLoad,
  SwapSourceProvider,
} from '../../editor/swap-printings'
import { deckSectionsToSwapEntries, flatEntriesToSwapEntries } from '../../editor/swap-sources'
import * as api from './api'
import { AdminApiError } from './api-client'
import { adminSearch } from './editor-backend'
import { listInfosToNamedRefs } from './move-targets'

/** The three full load bodies, as the one parsed payload may be any of them. */
type FullLoadResult = api.FullLoadBodies[ListType]

/**
 * One list's full load body as the planner reads it. The body says what it
 * is — a deck body carries `deck`, a flat one `entries` — so the shape is
 * narrowed from the payload, not trusted from the ref.
 */
function toSwapSourceList(ref: NamedListRef, body: FullLoadResult): SwapSourceList {
  const { customArt } = body
  const wearsArt = (cardId: number): boolean =>
    customArt !== undefined && Object.hasOwn(customArt, String(cardId))
  const entries =
    'deck' in body
      ? deckSectionsToSwapEntries(body.deck.sections, body.labels, wearsArt)
      : flatEntriesToSwapEntries(body.entries, body.labels, wearsArt)
  return { ref, entries, cards: body.cards, printings: body.printings }
}

/**
 * Build the provider over every admin list (`lists`, the `/api/lists`
 * resource). The edited list is not dropped here: the editor's swap controller
 * filters it out, since the admin editor switches lists without remounting. A
 * list whose load fails (a refused route or a network error) is reported in
 * `failed` rather than failing the whole load — or vanishing from it.
 */
export function createAdminSwapSourceProvider(
  lists: () => readonly ListInfo[],
): SwapSourceProvider {
  return {
    lists: () => listInfosToNamedRefs(lists()),
    load: async (refs): Promise<SwapSourceLoad> => {
      const result: SwapSourceLoad = { lists: [], failed: [] }
      const loaded = await Promise.all(
        refs.map(async (ref): Promise<SwapSourceList | null> => {
          try {
            return toSwapSourceList(ref, await api.listBody(ref.type, ref.slug))
          } catch (e) {
            // A refusal the server worded (a list deleted on disk, a lapsed
            // session) is only recorded in `failed`; anything else is logged too.
            // Worded from the applied locale as plain state: this runs after an
            // `await` inside the wizard's source, where a reactive read is untracked.
            if (!(e instanceof AdminApiError && e.worded)) {
              console.error(
                tIn(appliedLocaleTag(), 'admin.app.swapSourceLoadFailed', {
                  list: listRefKey(ref),
                }),
                e,
              )
            }
            return null
          }
        }),
      )
      loaded.forEach((list, i) => {
        if (list === null) result.failed.push(refs[i]!)
        else result.lists.push(list)
      })
      return result
    },
    printings: adminSearch.printings,
  }
}
