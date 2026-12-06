import { appliedLocaleTag } from '../../i18n/runtime'
import { tIn } from '../../i18n/t'
import * as api from './api'
import { AdminApiError } from './api-client'
import {
  buildListShareKeys,
  type ListShareSource,
  type ShareEntryRef,
} from '../../site/list-shares'
import { listRefKey, type CombinedListRef } from '../../list-view/combined-list'
import type { ListShareKeys } from '../../site/card-filters'
import type { ListType } from '../../list/list-type'

/** The request `createAdminListShareSource` loads through — injectable for tests. */
export type AdminListBodyLoader = <K extends ListType>(
  listType: K,
  slug: string,
) => Promise<api.FullLoadBodies[K]>

/**
 * Admin-side share source for the "Shares cards with" filters: the list's
 * saved contents via the credentialed load routes
 * (`GET /api/deck|collection|wanted/:slug`, default `view=full`), which carry
 * the entries plus the resolved cards map — the same two inputs the public
 * detail JSON provides, so membership semantics are identical on both sites.
 * In-memory editor sessions are deliberately not consulted (saved contents
 * only). The request is injectable so tests can drive the branch and
 * failure handling without a server. A load that fails yields null: a refusal
 * the server worded (a list deleted on disk, a lapsed session) in silence,
 * anything else logged.
 */
export function createAdminListShareSource(
  load: AdminListBodyLoader = api.listBody,
): ListShareSource {
  return {
    async load(ref: CombinedListRef): Promise<ListShareKeys | null> {
      try {
        if (ref.type === 'deck') {
          const result = await load('deck', ref.slug)
          const entries: ShareEntryRef[] = result.deck.sections.flatMap((section) => section.cards)
          return buildListShareKeys(entries, result.cards)
        }
        const result = await load(ref.type, ref.slug)
        return buildListShareKeys(result.entries, result.cards)
      } catch (e) {
        if (!(e instanceof AdminApiError && e.worded)) {
          console.error(
            tIn(appliedLocaleTag(), 'site.filter.shareLoadFailedLog', { list: listRefKey(ref) }),
            e,
          )
        }
        return null
      }
    },
  }
}

/**
 * The admin site's share source over the real credentialed transport.
 * The admin providers hand it to `ListShareContext`, and each page builds its
 * own cache over it.
 */
export const adminListShareSource: ListShareSource = createAdminListShareSource()
