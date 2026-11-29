import type { ScryfallCard } from '../scryfall/types'
import type { CardPricesResponse } from '../api/card-prices'
import { apiUrl, type DataConnection } from '../list-view/api-base'

/** Names per request; the server caps a batch at 500. */
const PRICES_BATCH_SIZE = 400

/**
 * Batch price lookup against the live API's `POST /api/card-prices`: the server
 * refreshes stale prices from Scryfall into its cache and answers with the
 * union of each name's printings. Larger inputs are split into batches and
 * merged; a failed batch contributes nothing rather than throwing — partial
 * updates are preferable to losing everything on one network error. (Mirrors
 * `batchFetchScryfall`, the static site's id-based equivalent.)
 *
 * A failure is not reported to the site backend: a failing price endpoint must
 * not degrade the whole site to its baked data. A refresh that fetched nothing
 * is the caller's to say (the list page's `site.prices.updateFailed`, the trade
 * page's `site.trade.priceUpdateFailed` toast).
 */
export async function batchFetchApiPrices(
  connection: DataConnection,
  names: readonly string[],
): Promise<ScryfallCard[]> {
  const { base } = connection
  const cards: ScryfallCard[] = []
  if (names.length === 0) return cards
  for (let i = 0; i < names.length; i += PRICES_BATCH_SIZE) {
    const slice = names.slice(i, i + PRICES_BATCH_SIZE)
    try {
      const resp = await fetch(apiUrl(base, 'api/card-prices'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names: slice }),
      })
      if (!resp.ok) continue
      const data = (await resp.json()) as CardPricesResponse
      if (data.success) cards.push(...data.cards)
    } catch {
      continue
    }
  }
  return cards
}
