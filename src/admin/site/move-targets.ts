import { createSignal, type Accessor } from 'solid-js'
import type { ListRef } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { ListType } from '../../list/list-type'
import type { ListInfo } from '../../list/list-identity'
import { sameItems } from '../../ui/equals'
import * as api from './api'

/** Every list across the three types, for the destination menus, and how to re-ask it. */
export type AdminLists = {
  /** The lists last read; empty until the first answer, and kept when a re-ask fails. */
  lists: Accessor<readonly ListInfo[]>
  /**
   * Re-ask `GET /api/lists` in the background. One request at a time: a re-ask
   * asked for while one is out is made once that one settles.
   */
  revalidate: () => void
}

/** Two list rows name the same list under the same name. */
function sameListInfo(a: ListInfo, b: ListInfo): boolean {
  return a.listType === b.listType && a.slug === b.slug && a.name === b.name
}

/** Two answers list the same lists in the same order. */
function sameLists(a: readonly ListInfo[], b: readonly ListInfo[]): boolean {
  return sameItems(a, b, sameListInfo)
}

/**
 * The "Move to list" destinations of the admin editors and the navbar's
 * cross-list move: `GET /api/lists`, asked once at creation and again on each
 * {@link AdminLists.revalidate}. A plain signal rather than an async source, so
 * nothing ever waits on it: a menu built before the first answer is empty, and
 * a component constructed while a re-ask is out reads the lists in force. A
 * failure is logged and leaves the lists as they were; an answer equal to the
 * lists in force notifies nobody.
 */
export function useAdminLists(): AdminLists {
  const [lists, setLists] = createSignal<readonly ListInfo[]>([], { equals: sameLists })
  let asking = false
  let askAgain = false
  const revalidate = (): void => {
    if (asking) {
      askAgain = true
      return
    }
    asking = true
    api
      .lists()
      .then(
        (next) => setLists(next),
        (error: unknown) => console.error(error),
      )
      .finally(() => {
        asking = false
        if (askAgain) {
          askAgain = false
          revalidate()
        }
      })
  }
  revalidate()
  return { lists, revalidate }
}

/** All lists as {@link ListRef}s, dropping the one matching `type` + `slug` (the current list). */
export function moveTargetsExcluding(
  lists: readonly ListInfo[],
  type: ListType,
  slug: string | null,
): ListRef[] {
  return lists
    .filter((l) => !(l.listType === type && l.slug === slug))
    .map((l) => ({ type: l.listType, name: l.name }))
}

/** Every list as a slug-bearing {@link NamedListRef} (no exclusion) — for the cross-list navbar move. */
export function listInfosToNamedRefs(lists: readonly ListInfo[]): NamedListRef[] {
  return lists.map((l) => ({ type: l.listType, slug: l.slug, name: l.name }))
}
