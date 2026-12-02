import type { JSX } from '@solidjs/web'
import { Show, createMemo, type Accessor } from 'solid-js'
import type { CardData } from '../list-view/card-sorting'
import { usePriceRefresh, type PriceRefresh, type PriceCardRef } from './usePriceRefresh'
import { usePricing } from '../list-view/pricing'
import { useT } from '../ui/i18n'

type PublicPriceControlsInput = {
  /** The page's resolved cards, reactive — usually the page's `allCards` memo. */
  cards: Accessor<CardData[]>
  /** Build-time price date (ISO), used to anchor the staleness calculation. */
  pricesDate?: Accessor<string | undefined>
}

/**
 * Shared wiring for the "Update Prices" + price-staleness controls. Derives the
 * price-card refs from the page's resolved cards. Whether the controls actually
 * render is decided by the page's `enablePriceRefresh` prop (true on the public
 * site, read-only or editing; false for the admin editor / Move Cards reuse).
 */
export function usePublicPriceControls(input: PublicPriceControlsInput): PriceRefresh {
  const priceCardRefs = createMemo<PriceCardRef[]>(() =>
    input
      .cards()
      .filter((c) => c.card)
      .map((c) => ({ id: c.card!.id, name: c.name })),
  )
  return usePriceRefresh({ cards: priceCardRefs, pricesDate: input.pricesDate })
}

type UpdatePricesButtonProps = {
  prices: PriceRefresh
}

/**
 * The header "Update Prices" button shared by the public list pages, and the
 * message beside it when the last refresh fetched nothing. Hides itself with
 * the rest of the price UI when `priceSources` is empty.
 */
export function UpdatePricesButton(props: UpdatePricesButtonProps): JSX.Element {
  const t = useT()
  const pricing = usePricing()
  return (
    <Show when={pricing.view.enabled()}>
      <button
        type="button"
        onClick={() => props.prices.refresh()}
        disabled={props.prices.refreshing()}
        class="btn btn-primary btn-update-prices"
        aria-label={t('site.prices.update')}
        title={t('site.prices.update')}
      >
        {props.prices.refreshing() ? t('site.prices.updating') : t('site.prices.update')}
      </button>
      <span class="price-refresh-failed" role="status">
        {props.prices.failed() ? t('site.prices.updateFailed') : ''}
      </span>
    </Show>
  )
}
