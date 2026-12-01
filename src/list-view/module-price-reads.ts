/**
 * The price reads over the module price state (`price-view`, `sell-mode`,
 * `buylist-quotes`). Transitional: the pricing store's `reads` replaces it.
 */

import { quoteFor } from './buylist-quotes'
import { activeUsdSource, type PriceReads } from './price-view'
import { sellModeActive } from './sell-mode'

export const MODULE_PRICE_READS: PriceReads = {
  usdSource: activeUsdSource,
  sellActive: sellModeActive,
  quoteFor,
}
