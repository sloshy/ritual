import { createApiSearchProvider } from '../../editor/search-provider'
import { createBuylistFetcher, type BuylistFetcher } from '../../list-view/buylist-quotes'
import type { CardPriceResponse, CardPriceSuccess } from '../../api/card-price'
import type { CardArtRef } from '../../list/card-art'
import type { ListType } from '../../list/list-type'
import { apiMessage } from '../../api/result'
import type { ApiActionMessage } from '../../api/result'
import { readSyncMessage } from '../../sync/message'
import type { CardArtSaveResponse } from '../api/art'
import type { ApiErrorResponse } from '../../api/http'

/**
 * Admin-side wiring for the shared editor: the strategies that talk to the admin
 * server's API (search, list/data loads, prices). The public site provides its
 * own Scryfall/preloaded equivalents instead.
 */

/** Shared admin card-search backend (hits `/api/autocomplete` + `/api/card-printings`). */
export const adminSearch = createApiSearchProvider()

/**
 * Quote transport for the admin site: same request as the public one, but
 * carrying the session cookie the admin routes require.
 */
export const adminBuylistFetcher: BuylistFetcher = createBuylistFetcher({
  url: '/api/buylist/quotes',
  credentials: 'same-origin',
})

/** A caught browser error's own text (a network failure, a body that was not JSON). */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Fetch and parse a JSON payload from an admin API endpoint (same-origin credentials). */
export function fetchAdminJson(url: string, signal?: AbortSignal): Promise<unknown> {
  return fetch(url, { credentials: 'same-origin', signal }).then((r) => r.json())
}

/**
 * What a custom-art write did: nothing more to say, or the sentence explaining
 * the refusal — held unrendered, so it relabels on a language switch.
 */
export type CardArtWriteResult = { ok: true } | { ok: false; message: ApiActionMessage }

/**
 * `PUT /api/art/:type/:slug` — set (or, with `null`, clear) one card's custom
 * art.
 *
 * Called by the editors' flush of staged art after a save, which reports a
 * refusal in the server's own words.
 */
export async function putCardArt(
  listType: ListType,
  slug: string,
  cardId: number,
  art: CardArtRef | null,
): Promise<CardArtWriteResult> {
  try {
    const resp = await fetch(`/api/art/${listType}/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardId, art }),
    })
    const body = (await resp.json()) as CardArtSaveResponse | ApiErrorResponse
    if (!resp.ok || !body.success) {
      return {
        ok: false,
        message:
          (body.success === false ? readSyncMessage(body) : null) ??
          apiMessage('admin.art.saveFailed', { status: resp.status }),
      }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, message: apiMessage('admin.art.requestFailed', { reason: errorText(e) }) }
  }
}

/** Fetch a card's prices from the admin price API; null on failure or an unsuccessful response. */
export async function fetchCardPrice(cardName: string): Promise<CardPriceSuccess | null> {
  try {
    const resp = await fetch(`/api/card-price?name=${encodeURIComponent(cardName)}`, {
      credentials: 'same-origin',
    })
    const data = (await resp.json()) as CardPriceResponse
    return data.success ? data : null
  } catch {
    return null
  }
}
