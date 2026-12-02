/**
 * The in-dialog price-source selector: which store the USD prices in view come
 * from, offered inside the card modal's other-printings grid and the printing
 * pickers (the header's `PriceStoreSelect` is the page-level control).
 *
 * One component rather than one control per dialog, because the choice is the
 * app's one store pick (`PriceView.pick`): switching it in a dialog switches
 * the header and the page too — which is exactly the "the picker follows the
 * page" behaviour a second, local copy of the state would break.
 *
 * Renders nothing unless there is a real choice to make
 * (`PriceView.offersUsdChoice`: the USD view with more than one USD store
 * enabled), so a deployment with a single store never shows a one-option
 * dropdown.
 *
 * A pick here is a pick like the header's: it clears price filters pinned to
 * the old figures (`PriceView.pick`).
 */

import { For, Show, type Component } from 'solid-js'
import { useT } from '../ui/i18n'
import type { PriceCurrency } from '../pricing/price-currency'
import { PRICE_SOURCE_LABELS } from '../pricing/price-source'
import { usePricing } from './pricing'

/**
 * The mounted instances, enumerated so a duplicate id is a compile error rather
 * than two controls sharing a `<label for>`.
 */
export type PriceSourceSelectId =
  'card-modal-price-source' | 'trade-picker-price-source' | 'add-card-price-source'

export type PriceSourceSelectProps = {
  /** The currency in view; the control hides itself outside USD. */
  currency: PriceCurrency
  /** DOM id for the select, so the label points at it. */
  id: PriceSourceSelectId
  /** Extra class on the wrapper, for a host that has its own group styling. */
  groupClass?: string
  /** Extra class on the label, for a host that has its own label styling. */
  labelClass?: string
  /** Extra class on the select, for a host that has its own control styling. */
  selectClass?: string
}

export const PriceSourceSelect: Component<PriceSourceSelectProps> = (props) => {
  const t = useT()
  const pricing = usePricing()

  return (
    <Show when={pricing.view.offersUsdChoice(props.currency)}>
      <div class={['price-source-control', props.groupClass]}>
        <label class={['price-source-label', props.labelClass]} for={props.id}>
          {t('site.priceSource.label')}
        </label>
        <select
          id={props.id}
          class={['price-source-select', props.selectClass]}
          value={pricing.view.usdSource()}
          onChange={(e) => {
            const raw = e.currentTarget.value
            const choice = pricing.view.usdChoices().find((source) => source === raw)
            // A change event means the user moved the value: no comparison with
            // the store in view, which can lag a pick that is still held.
            if (choice) pricing.view.pick(choice)
          }}
        >
          {/* The ids themselves, so the select's value survives a changed list. */}
          <For each={pricing.view.usdChoices()}>
            {(source) => <option value={source}>{t(PRICE_SOURCE_LABELS[source])}</option>}
          </For>
        </select>
      </div>
    </Show>
  )
}
