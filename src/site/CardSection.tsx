import type { JSX } from '@solidjs/web'
import { Show, For, type Accessor } from 'solid-js'
import type { CardData, GroupHeading, GroupKey } from '../list-view/card-sorting'
import type { PriceCurrency } from '../pricing/price-currency'
import { TotalPrice } from './TotalPrice'
import { groupTotalPrice } from '../list-view/card-sorting'
import { usePricing } from '../list-view/pricing'
import { foldCardCategory, primaryCardCategory, type CardCategory } from '../card/card-categories'
import { useI18n } from '../ui/i18n'
import { renderSyncMessage } from '../sync/message'
import { sectionId } from './section-id'

interface CardSectionProps<T extends CardData = CardData> {
  /**
   * The section's identity, the same in every language — a group's
   * `CardGroup.key`, or `board:<name>` for a deck board rendered whole. The
   * `data-section` attribute and the heading anchor are built from it, never
   * from the heading.
   */
  sectionKey: GroupKey
  /** What the heading says, rendered here in the reader's language. */
  heading: GroupHeading
  cards: readonly T[]
  currency: PriceCurrency
  /**
   * A card's row key: unique within the page, and the same for the same line
   * when the page rebuilds its card objects (a position, not the object).
   */
  cardKey: (card: T) => string | number
  /**
   * Builds one card's tile from its row. It reads nothing itself: it returns
   * the page's tile component with `card={card()}`. One function for the
   * page's life, passed by name: an expression that re-evaluates would
   * rebuild every tile.
   */
  renderCard: (card: Accessor<T>) => JSX.Element
  /** Whether a total over these cards is an estimate — `useListPage`'s `priceEstimated`. */
  priceEstimated: (cards: readonly T[]) => boolean
  /**
   * The category this section *is*, under the "Categories (all)" grouping. When
   * given, each tile is wrapped in a `.card-slot` — every tile, so the grid stays
   * uniform — and the ones whose primary category differs get
   * `.card-slot--secondary` plus an "also" marker naming their primary. Absent
   * for every other grouping, where the tiles render exactly as before.
   */
  secondaryOf?: CardCategory
}

export function CardSection<T extends CardData = CardData>(
  props: CardSectionProps<T>,
): JSX.Element {
  const { t, locale } = useI18n()
  const pricing = usePricing()
  const anchorId = () => sectionId(props.sectionKey)
  const sectionTotal = () => groupTotalPrice(props.cards)
  const sectionEstimated = () => props.priceEstimated(props.cards)
  // Folded on both sides for the same reason the grouper buckets by fold: two
  // spellings of one category are one category.
  const isSecondary = (card: T): boolean =>
    props.secondaryOf !== undefined &&
    foldCardCategory(primaryCardCategory(card.categories) ?? '') !==
      foldCardCategory(props.secondaryOf)

  return (
    <Show when={props.cards.length > 0}>
      <div data-section={props.sectionKey}>
        <div class="section-divider" id={anchorId()}>
          <h2>
            <a
              href={`#${anchorId()}`}
              class="section-header-link"
              onClick={(e) => {
                e.preventDefault()
                document
                  .getElementById(anchorId())
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
            >
              {renderSyncMessage(props.heading, locale())}
            </a>
          </h2>
          <span class="section-count">{props.cards.reduce((sum, c) => sum + c.quantity, 0)}</span>
          <Show when={props.secondaryOf !== undefined && props.cards.some(isSecondary)}>
            <span class="section-note">{t('site.cardSection.secondaryCountNote')}</span>
          </Show>
          <Show when={pricing.view.enabled()}>
            <span class="section-price">
              <TotalPrice
                amount={sectionTotal()}
                currency={props.currency}
                estimated={sectionEstimated()}
              />
            </span>
          </Show>
        </div>
        <div class="binder-grid">
          <For each={props.cards} keyed={props.cardKey}>
            {(card) => (
              <Show when={props.secondaryOf !== undefined} fallback={props.renderCard(card)}>
                <div class={['card-slot', { 'card-slot--secondary': isSecondary(card()) }]}>
                  {props.renderCard(card)}
                  <Show when={isSecondary(card())}>
                    <span
                      class="card-secondary-marker"
                      title={t('site.cardSection.alsoTitle', {
                        primary: primaryCardCategory(card().categories) ?? '',
                      })}
                    >
                      {t('site.cardSection.alsoMarker')}
                    </span>
                  </Show>
                </div>
              </Show>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}
