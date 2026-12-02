/**
 * The header's price-store picker: which store every price in view comes
 * from, anywhere in the app — the index tiles and Quick Switch included. A
 * store names its currency (TCGplayer and Card Kingdom are USD, Cardmarket is
 * EUR, Cardhoarder is MTGO tix), so this one control replaces a currency
 * switcher and a USD-source switcher. Both SPAs render it in their header.
 *
 * Renders nothing unless there is a real choice: a deployment offering one
 * store (or none — `priceSources: []`) shows no dropdown.
 */

import { For, Show, type Component } from 'solid-js'
import { useT } from '../ui/i18n'
import { PRICE_SOURCE_LABELS, isPriceSource } from '../pricing/price-source'
import { usePricing } from './pricing'

/**
 * A pick is an explicit choice, which neither a config change nor sell mode's
 * courtesy default overrides; it clears price filters pinned to the old
 * figures (`PriceView.pick`).
 */
export const PriceStoreSelect: Component = () => {
  const t = useT()
  const pricing = usePricing()
  return (
    <Show when={pricing.view.offered().length > 1}>
      <div class="currency-selector price-store-selector">
        <label class="currency-label" for="price-store">
          {t('site.header.pricesLabel')}
        </label>
        <select
          id="price-store"
          class="currency-select"
          value={pricing.view.store()}
          onChange={(e) => {
            // The options below are the only values this can produce, but go
            // through the guard rather than asserting the union onto a string.
            // A change event means the user moved the value: no comparison with
            // the store in view, which can lag a pick that is still held.
            const next = e.currentTarget.value
            if (isPriceSource(next)) pricing.view.pick(next)
          }}
        >
          {/* The ids themselves: an option keeps its node while its store
              stays offered, so the select's value survives a changed list. */}
          <For each={pricing.view.offered()}>
            {(source) => (
              <option value={source}>
                {/* The store name alone: its currency shows on every price, and
                    the header has no width to spare for a longer label. */}
                {t(PRICE_SOURCE_LABELS[source])}
              </option>
            )}
          </For>
        </select>
      </div>
    </Show>
  )
}
