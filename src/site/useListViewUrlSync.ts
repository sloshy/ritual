import { createEffect, createMemo, useContext, type Accessor } from 'solid-js'
import { ViewAddressContext } from './routing'
import {
  type ListViewDefaults,
  type ListViewState,
  listViewQuery,
  withListViewQuery,
} from './list-view-url'

export type UseListViewUrlSyncConfig = {
  /** Whether this page keeps the address bar showing its view: the public read views. */
  readonly enabled: boolean
  /** The page's view as a link would carry it: what is in force, never a stranded value. Read in the mirror's compute. */
  readonly state: Accessor<ListViewState>
  /** The page's default group and sort, which stay out of the link. */
  readonly defaults: ListViewDefaults
}

/**
 * Keeps the address bar showing a list view's state, by `history.replaceState`
 * (no history entry, no route change), so the view on screen is always
 * shareable by link. It writes through the view's address: nothing is written
 * once the address bar names another view.
 */
export function useListViewUrlSync(config: UseListViewUrlSyncConfig): void {
  const address = useContext(ViewAddressContext)
  if (!config.enabled) return
  // The view as the link would carry it. A string, so a re-run of the page's
  // state that changes nothing the link carries (the combined view's label
  // chips following a new selection) ends here and leaves the address alone.
  const view = createMemo(() => listViewQuery(config.state(), config.defaults))
  createEffect(
    // Also after a navigation that leaves this page on screen and names no
    // view (an in-page anchor, a session key alone): the serial moves, and the
    // address shows the view again.
    () => ({ serial: address.serial(), view: view() }),
    ({ view }) => {
      address.replace((hash) => withListViewQuery(hash, view))
    },
  )
}
