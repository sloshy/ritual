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
  /** Whether this page's quote request is out. An accessor for the same reason as `engaging`. */
  loading: Accessor<boolean>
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
   * This list's baked buylist quotes, present on a deployment whose list data
   * carries them (the public site). The quotes themselves reach the app's quote
   * book where the list is loaded; this prop only lets the page say that a list
   * was built without them.
   *
   * A card added during a public edit session has no baked quote (the build
   * never saw its printing) and therefore reads as "not on the buylist"; there
   * is deliberately no fallback request, since the public site must work with
   * no backend at all.
   */
  bakedBuylist?: BakedBuylist | undefined
}
