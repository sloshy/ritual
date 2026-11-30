import type { TradeCardEntry } from '../list/site-data'
import type { PriceCurrency } from '../pricing/price-currency'
import { compareDisplay } from '../i18n/collate'
import { tradeRowPrice } from './trade-board'

export type TradeSortBy = 'name' | 'price'

export interface TradeSortState {
  by: TradeSortBy
  reverse: boolean
}

/** `cards` in the column's order; a price sort compares each row's price in `currency`. */
export function sortTradeCards(
  cards: readonly TradeCardEntry[],
  sort: TradeSortState,
  currency: PriceCurrency,
): TradeCardEntry[] {
  const sorted = [...cards].sort((a, b) => {
    if (sort.by === 'name') return compareDisplay(a.name, b.name)
    return tradeRowPrice(a, currency) - tradeRowPrice(b, currency)
  })
  return sort.reverse ? sorted.reverse() : sorted
}
