import type { Accessor } from 'solid-js'
import type { BuyerId } from '../buylist'
import type { BakedBuylist } from '../list/site-data'

/**
 * Sell mode's toolbar controls. Passed only by pages that offer sell mode
 * (one built or served with `site.sellMode` on); absent means the toggle and
 * the buyer selector are not rendered at all.
 */
export type SellModeControl = {
  active: boolean
  /**
   * Whether a click is still waiting to turn the mode on
   * (`usePricing().sell.engaging`). An accessor rather than a boolean so reading it
   * does not make the control itself a dependency — a field would rebuild the
   * whole control, and every toolbar read of it, on both edges of every engage.
   */
  engaging: Accessor<boolean>
  onToggle: () => void
  buyer: BuyerId
  onBuyerChange: (buyer: BuyerId) => void
}

/**
 * The two props every sell-mode-capable list view takes, declared once.
 *
 * Seven components forward this pair straight through to a page, so the
 * contract has to read identically in all of them — declaring it here is what
 * makes that structural instead of seven copies of the same JSDoc.
 */
export type SellModeProps = {
  /**
   * Offer sell mode (buylist prices, the buylist filter/grouping/sorting, and
   * the sell-cart export). True on a public site built with `site.sellMode`
   * enabled — static or served, since the quotes are baked into the list data —
   * and on the admin site when its server has sell mode on.
   */
  enableSellMode?: boolean
  /**
   * This list's baked buylist quotes, as an accessor. Passing it puts sell mode
   * on the *baked* path — the public site, whose detail JSON carries the quotes
   * — so the quote API is never called and an accessor that resolves to
   * `undefined` explains itself through `usePricing().quotes.error`. The admin editors omit
   * it and keep quoting live against their credentialed API.
   *
   * A card added during a public edit session has no baked quote (the build
   * never saw its printing) and therefore reads as "not on the buylist"; there
   * is deliberately no fallback request, since the public site must work with
   * no backend at all.
   */
  bakedBuylist?: Accessor<BakedBuylist | undefined>
}
