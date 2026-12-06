import type { Component } from 'solid-js'
import { createEffect, createMemo, createSignal, For, Show, useContext } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import {
  baseLabel,
  cardLabelBadge,
  isNegatedLabel,
  signedLabelName,
  type PricelessReason,
  type SignedCardLabel,
} from '../card/card-labels'
import { languageBadge } from '../card/card-language'
import {
  isCardSideways,
  isDoubleFacedCard,
  resolveCardImageSources,
  type CardImageSources,
} from '../card/image-sources'
import { ManaCost } from '../list-view/symbols'
import type { PriceCurrency } from '../pricing/price-currency'
import { DEFAULT_CURRENCY, formatPrice, formatPriceOrNA } from '../pricing/price-currency'
import { sitePrice } from '../list-view/price-view'
import { usePricing } from '../list-view/pricing'
import { BUYLIST_CURRENCY, type ViewMode } from '../list-view/card-sorting'
import { CardSelectionContext, type SelectionState } from '../list-view/useCardSelection'
import { finishName } from '../list-view/printing-display'
import { pricelessMarkerText } from '../list-view/priceless'
import { useT } from '../ui/i18n'
import { sameFields } from '../ui/equals'

/** Two image pairs naming the same front and back. */
const sameCardImages = sameFields<CardImageSources>({ frontImage: Object.is, backImage: Object.is })

type ButtonMouseEvent = MouseEvent & { currentTarget: HTMLButtonElement }

/** Sorting/filtering hooks exposed on the tile root as data attributes. */
type CardDataAttrs = {
  'data-name': string
  'data-cmc': number
  'data-edhrec': number
  'data-price': number
  'data-type': string
  /** The entry's persistent card ID, for cross-list navigation (see card-nav.ts). */
  'data-card-id'?: number
}

/** Wraps a callback with stopPropagation so click events don't bubble to the card container. */
const stopPropAnd =
  (fn?: () => void): ((e: ButtonMouseEvent) => void) =>
  (e) => {
    e.stopPropagation()
    fn?.()
  }

/** Like stopPropAnd but passes the button's bounding rect to the callback. */
const stopPropAndRect =
  (fn?: (rect: DOMRect) => void): ((e: ButtonMouseEvent) => void) =>
  (e) => {
    e.stopPropagation()
    fn?.(e.currentTarget.getBoundingClientRect())
  }

export interface CardItemProps {
  name: string
  quantity: number
  card: ScryfallCard | null
  /**
   * The entry's custom art (`art/<relpath>` or a URL), replacing the card's own
   * front image everywhere this tile shows it — grid, binder, stacks, and the
   * list view's hover tooltip. A double-faced card keeps its real back.
   */
  customArt?: string
  symbolMap: Record<string, string>
  viewMode: ViewMode
  hideCount?: boolean
  useScryfallImgUrls?: boolean
  onCardClick?: () => void
  onTooltipEnter?: (src: string, sideways: boolean) => void
  onTooltipLeave?: () => void
  collectionFinish?: string
  collectionCondition?: string
  /**
   * The entry's non-English language code (`ja`), when it has one. Rendered
   * uppercase beside the finish/condition chips; English entries pass nothing.
   */
  collectionLanguage?: string
  collectionSetCN?: string
  /**
   * The entry pins no printing, so the tile shows a representative one. Decks
   * and wanted lists pass this for name-only lines; collections, which always
   * pin, never do. Rendered as an always-visible ANY tag: on the art below the
   * mana cost, and inline after the name in the list view.
   */
  anyPrinting?: boolean
  collectionPrice?: number
  /**
   * The selected buyer's active per-copy offer for this printing (USD), when
   * sell mode is on and they are buying it. Rendered beside the retail price;
   * omitted or 0 renders the tile exactly as it would outside sell mode.
   */
  buylistPrice?: number
  /**
   * Label badges rendered beside the printing label. List pages pass only the
   * entry's *override*, signed — a `no-proxy` badges as "Not a proxy" (the
   * ambient list default would badge every tile); combined views pass
   * effective labels, since there is no ambient default.
   */
  labelBadges?: readonly SignedCardLabel[]
  /**
   * Why this copy carries no price, when it carries none: a marker (`PROXY` /
   * `CUSTOM`) then replaces the price text in every view. Passed rather than
   * derived, because the tile sees only the *override* labels while the rule
   * runs on the effective ones — see `cardPricelessReason`.
   */
  priceless?: PricelessReason
  currency?: PriceCurrency
  /** The entry's persistent card ID, exposed as `data-card-id` for cross-list navigation. */
  cardId?: number
  editMode?: boolean
  onIncrement?: () => void
  onDecrement?: () => void
  onContextMenu?: (rect: DOMRect) => void
  /**
   * When provided, renders a single rightward "Move To…" button in place of the
   * edit/trade controls (used by the admin Move Cards page). Receives the button's
   * bounding rect so the caller can anchor the destination menu.
   */
  onMove?: (rect: DOMRect) => void
  onAddToTrade?: () => void
  addToTradeDisabled?: boolean
  /** Show the multi-select checkbox (top-left on art views, far-left in list view). */
  selectable?: boolean
  /** Selection state of this tile: none, partial (some copies of a quantity group), or all. */
  selectState?: SelectionState
  onToggleSelect?: () => void
}

/**
 * Multi-select checkbox overlaid on a card. `overlay` variant is absolutely
 * positioned in the card's top-left corner (binder / overlap / stack); `list`
 * variant sits inline at the far left of a list-view row. Clicking toggles the
 * selection without bubbling to the card's own click (modal / tooltip). A
 * quantity group that is only partially selected shows a dash rather than a check.
 */
type SelectCheckboxProps = {
  state?: SelectionState
  onToggle?: () => void
  variant: 'overlay' | 'list'
}

const SelectCheckbox: Component<SelectCheckboxProps> = (props) => {
  const t = useT()
  const selected = () => props.state === 'all'
  const partial = () => props.state === 'partial'
  return (
    <button
      type="button"
      class={[
        'card-select-checkbox',
        `card-select-checkbox--${props.variant}`,
        { selected: selected(), partial: partial() },
      ]}
      aria-pressed={selected() ? 'true' : partial() ? 'mixed' : 'false'}
      aria-label={props.state === 'all' ? t('site.card.deselect') : t('site.card.select')}
      onClick={(e) => {
        e.stopPropagation()
        props.onToggle?.()
      }}
    >
      <span class="card-select-check" aria-hidden="true">
        {partial() ? '–' : '✓'}
      </span>
    </button>
  )
}

/**
 * Renders a card's art. For double-faced cards (a non-empty `backImage`) it
 * builds a 3D flip structure so the {@link FlipButton} can rotate the front and
 * back faces in place; otherwise it renders a plain `<img>`. The flip only
 * affects the art — surrounding badges, labels and buttons stay put.
 */
type CardFaceProps = {
  frontImage: string
  backImage: string
  flipped: boolean
  alt: string
}

const CardFace: Component<CardFaceProps> = (props) => {
  const t = useT()
  return (
    <Show
      when={props.backImage}
      fallback={<img src={props.frontImage} alt={props.alt} loading="lazy" />}
    >
      <div class={['card-flip', { flipped: props.flipped }]}>
        <img class="card-flip-front" src={props.frontImage} alt={props.alt} loading="lazy" />
        <img
          class="card-flip-back"
          src={props.backImage}
          alt={t('site.card.backFaceAlt', { name: props.alt })}
          loading="lazy"
        />
      </div>
    </Show>
  )
}

/**
 * Translucent "flip" button shown on hover over a double-faced card in the
 * image views (binder / overlap / stack). Toggles between the front and back
 * face; pressing it again on the back flips it back to the front.
 */
type FlipButtonProps = {
  flipped: boolean
  onFlip: () => void
}

const FlipButton: Component<FlipButtonProps> = (props) => {
  const t = useT()
  const label = () => (props.flipped ? t('site.card.showFront') : t('site.card.showBack'))
  return (
    <button
      type="button"
      class={['card-flip-btn', { flipped: props.flipped }]}
      onClick={(e) => stopPropAnd(props.onFlip)(e)}
      title={label()}
      aria-label={label()}
    >
      ⇄
    </button>
  )
}

/**
 * The art shown for a tile whose card never resolved: its custom art when it
 * has some, else the card's name on the empty placeholder. Custom art is the
 * entry's own image rather than the printing's, so it renders even with no
 * Scryfall object behind it — the case a proxy of an unknown card is exactly.
 */
type EmptyCardFaceProps = {
  name: string
  customArt?: string
}

const EmptyCardFace: Component<EmptyCardFaceProps> = (props) => (
  <Show when={props.customArt} fallback={<span class="card-empty-label">{props.name}</span>}>
    {(art) => <img src={art()} alt={props.name} loading="lazy" />}
  </Show>
)

export const CardItem: Component<CardItemProps> = (props) => {
  const t = useT()
  const pricing = usePricing()
  const selection = useContext(CardSelectionContext)
  // Memoized because each view mode reads it twice (the `disabled` binding and
  // the tooltip's ternary) and the callers compute it by scanning the trade
  // board — without this every board mutation runs that scan twice per tile.
  const tradeDisabled = createMemo(() => props.addToTradeDisabled)
  // Memoized: the root class and every view's checkbox read it, and the caller
  // derives it from the lines the tile stands for, one store key per line.
  const selectState = createMemo(() => props.selectState)
  // Resets to the front face when this tile shows another printing; a rebuilt
  // card object for the same printing leaves it alone.
  const printingId = createMemo(() => props.card?.id)
  const [flipped, setFlipped] = createSignal(() => {
    printingId()
    return false
  })
  const toggleFlip = () => setFlipped((f) => !f)
  let root: HTMLDivElement | undefined
  // The row can come to show another card (a line above it was removed): a
  // button focused in it must not then act on that card at the next key press.
  const shown = createMemo(() => `${props.name}\u0000${printingId() ?? ''}`)
  createEffect(
    () => shown(),
    (now, before) => {
      const focused = document.activeElement
      const moved = before !== undefined && now !== before
      if (moved && focused instanceof HTMLElement && root?.contains(focused)) focused.blur()
    },
  )
  return (
    <Show
      when={props.card}
      fallback={
        <div class="card-item" data-name={props.name.toLowerCase()} data-card-id={props.cardId}>
          <Show when={props.viewMode === 'binder'}>
            <div class={['card-binder', { 'card-binder--empty': !props.customArt }]}>
              <EmptyCardFace name={props.name} customArt={props.customArt} />
            </div>
          </Show>
          <Show when={props.viewMode === 'list'}>
            <div
              class="card-list card-list--empty"
              onMouseEnter={() => {
                if (props.customArt) props.onTooltipEnter?.(props.customArt, false)
              }}
              onMouseLeave={() => props.onTooltipLeave?.()}
            >
              <Show when={!props.hideCount}>
                <span class="list-qty">{props.quantity}</span>
              </Show>
              <span class="list-name">{props.name}</span>
            </div>
          </Show>
          <Show when={props.viewMode === 'overlap' || props.viewMode === 'stack'}>
            <div class={['card-overlap', { 'card-overlap--empty': !props.customArt }]}>
              <EmptyCardFace name={props.name} customArt={props.customArt} />
            </div>
          </Show>
        </div>
      }
    >
      {(card) => {
        // Everything derived from `card()` must be a reactive accessor, not a
        // captured const: this callback runs once per truthy transition of
        // `props.card` (untracked, per <Show>), so a plain `const` would freeze
        // its value from whatever card the tile first rendered — going stale if
        // the tile slot is reused for a different card, and likewise for the
        // asynchronously-resolved currency in the admin editors.
        const currency = () => props.currency ?? DEFAULT_CURRENCY
        const isDFC = () => isDoubleFacedCard(card())

        // Ctrl/Cmd-click toggles selection from anywhere on the card instead of
        // opening the modal (the standard multi-select modifier; Mac uses Cmd
        // since Ctrl-click maps to the context menu there). Touch selection mode
        // does the same for plain taps — touch has no modifier keys.
        const handleCardClick = (e: MouseEvent) => {
          if (props.selectable && (e.ctrlKey || e.metaKey || selection.touchMode())) {
            e.preventDefault()
            e.stopPropagation()
            props.onToggleSelect?.()
            return
          }
          props.onCardClick?.()
        }
        // A memo, not a plain accessor: every view mode reads it two or three
        // times per render (front, back, flip test), and each read would
        // otherwise rebuild the pair. Gated by content: a kept tile's card
        // object is rebuilt on every price change, which moves no image.
        const images = createMemo(
          () => resolveCardImageSources(card(), Boolean(props.useScryfallImgUrls), props.customArt),
          { equals: sameCardImages },
        )
        // A flippable face exists only for double-faced cards with a resolvable back image.
        const canFlip = () => isDFC() && Boolean(images().backImage)

        const price = () => sitePrice(pricing.reads, card(), currency())
        // What the tile shows and sorts by: the list's own figure for the entry
        // when the page passed one, else the printing's.
        const displayPrice = () =>
          props.collectionPrice !== undefined ? props.collectionPrice : price()

        const dataAttrs = (): CardDataAttrs => ({
          'data-name': props.name.toLowerCase(),
          'data-cmc': card().cmc,
          'data-edhrec': card().edhrec_rank ?? 999999,
          'data-price': displayPrice(),
          'data-type': card().type_line,
          'data-card-id': props.cardId,
        })

        const isFoil = () =>
          props.collectionFinish
            ? props.collectionFinish !== 'nonfoil'
            : card().finishes?.length === 1 && card().finishes[0] !== 'nonfoil'

        const finishLabel = () => {
          const rawFinish =
            props.collectionFinish && props.collectionFinish !== 'nonfoil'
              ? props.collectionFinish
              : !props.collectionFinish &&
                  card().finishes?.length === 1 &&
                  card().finishes[0] !== 'nonfoil'
                ? card().finishes[0]
                : null
          return rawFinish ? finishName(t, rawFinish) : null
        }

        // Uppercased for display, like set codes; null when the entry is English.
        const entryLanguageBadge = () => languageBadge(props.collectionLanguage)

        // The parenthetical after the name in the art views: finish, language, or
        // "Foil · JA" when both apply. Empty string (falsy) when neither does.
        const finishLanguageLabel = () =>
          [finishLabel(), entryLanguageBadge()]
            .filter((part): part is string => Boolean(part))
            .join(' · ')

        // The ANY tag, shared by all three view modes: an overlay on the art
        // (below the mana cost) and an inline chip in the list view. It takes
        // no pointer events, so a title tooltip could never show — the
        // explanation is its accessible name instead.
        const anyPrintingMarker = () => (
          <Show when={props.anyPrinting}>
            <span class="card-any-printing" role="img" aria-label={t('site.card.anyPrintingTitle')}>
              {t('site.card.anyPrintingMarker')}
            </span>
          </Show>
        )

        const labelBadges = () => (props.labelBadges?.length ? props.labelBadges : null)

        /**
         * The compact SALE/TRADE/KEEP/PROXY tag run, shared by all three view
         * modes, worded in the UI language: a positive label is its short badge
         * form. A negation takes an inherited label away: the list view, which
         * has room, says so in full ("Not a proxy"); a tile, whose name line
         * truncates, shows the label's badge struck through (~~PROXY~~) with
         * that wording as its accessible name and tooltip, so a long phrase
         * never pushes the card name out. The class names keep the label token.
         */
        const badgeRun = (compact: boolean) => (
          <Show when={labelBadges()}>
            {(labels) => (
              <span class="card-label-badges">
                <For each={labels()}>
                  {(label) =>
                    isNegatedLabel(label) ? (
                      compact ? (
                        <span
                          class={[
                            'card-label-badge',
                            'label-negated',
                            'label-compact',
                            `label-${label}`,
                          ]}
                          role="img"
                          aria-label={signedLabelName(label)}
                          title={signedLabelName(label)}
                        >
                          {cardLabelBadge(baseLabel(label))}
                        </span>
                      ) : (
                        <span class={['card-label-badge', 'label-negated', `label-${label}`]}>
                          {signedLabelName(label)}
                        </span>
                      )
                    ) : (
                      <span class={['card-label-badge', `label-${label}`]}>
                        {cardLabelBadge(label)}
                      </span>
                    )
                  }
                </For>
              </span>
            )}
          </Show>
        )

        // A proxy or custom-art copy shows its marker where the price would be —
        // it is worth nothing, and "$0.00" would read as a price rather than as
        // the refusal to quote one.
        const pricelessMarker = () => pricelessMarkerText(t, props.priceless)
        const showPrice = () =>
          pricing.view.enabled() && (pricelessMarker() !== undefined || displayPrice() > 0)
        const buylistPrice = () => props.buylistPrice ?? 0
        const showBuylist = () => buylistPrice() > 0
        // One source for both view modes: the label had to be corrected twice
        // the last time its wording changed.
        const buylistLabel = () =>
          t('site.card.buylistOffer', { price: formatPrice(buylistPrice(), BUYLIST_CURRENCY) })

        // Buylist quotes are always the buyer's own currency (USD cash), never
        // the page's display currency, so this is formatted with BUYLIST_CURRENCY
        // and labeled — an unlabeled second figure beside a EUR price would read
        // as another EUR price.
        const priceRun = () => (
          <Show when={showPrice() || showBuylist()}>
            <span class="card-label-prices">
              <Show when={showPrice()}>
                <span class="card-label-price">
                  {pricelessMarker() ?? formatPrice(displayPrice(), currency())}
                </span>
              </Show>
              <Show when={showBuylist()}>
                <span class="card-label-buylist" title={t('site.card.buylistTitle')}>
                  {buylistLabel()}
                </span>
              </Show>
            </span>
          </Show>
        )

        // List view groups the printing identity (set:number, finish, condition) into a
        // single parenthesised label rendered next to the card name. Reuses finishLabel so
        // the capitalised finish stays consistent with the binder/overlap views.
        const printingLabel = () => {
          const parts = [
            props.collectionSetCN,
            finishLabel(),
            props.collectionCondition,
            entryLanguageBadge(),
          ].filter((part): part is string => Boolean(part))
          return parts.length > 0 ? `(${parts.join(' · ')})` : null
        }

        return (
          <div
            ref={root}
            class={[
              'card-item',
              {
                'is-selectable': props.selectable,
                'is-selected': selectState() === 'all' || selectState() === 'partial',
                'select-mode': props.selectable && selection.touchMode(),
              },
            ]}
            {...dataAttrs()}
          >
            {/* Binder view */}
            <Show when={props.viewMode === 'binder'}>
              <div class={['card-binder', { 'foil-card': isFoil() }]} onClick={handleCardClick}>
                <Show when={props.selectable}>
                  <SelectCheckbox
                    variant="overlay"
                    state={selectState()}
                    onToggle={props.onToggleSelect}
                  />
                </Show>
                <Show when={images().frontImage}>
                  <CardFace
                    frontImage={images().frontImage}
                    backImage={images().backImage}
                    flipped={flipped()}
                    alt={props.name}
                  />
                </Show>
                <Show when={canFlip()}>
                  <FlipButton flipped={flipped()} onFlip={toggleFlip} />
                </Show>
                <Show when={!props.hideCount && props.quantity > 1}>
                  <span class="qty-badge">
                    {t('site.card.quantityBadge', { count: props.quantity })}
                  </span>
                </Show>
                {anyPrintingMarker()}
                {/* The ⋯ menu is offered whenever a handler is wired — read mode
                    included — while the quantity steppers stay edit-only. Unlike
                    its sibling buttons, the ⋯ onClick reads props.onContextMenu
                    at click time: its handler identity differs between read and
                    edit mode while the surrounding Show can stay truthy across
                    both, so an eager capture could go stale. */}
                <Show when={props.editMode || props.onContextMenu}>
                  <div class="edit-overlay">
                    <Show when={props.editMode}>
                      <button
                        class="edit-btn edit-btn-increment"
                        onClick={(e) => stopPropAnd(props.onIncrement)(e)}
                        title={t('site.card.addCopy')}
                      >
                        +
                      </button>
                      <button
                        class="edit-btn edit-btn-decrement"
                        onClick={(e) => stopPropAnd(props.onDecrement)(e)}
                        title={t('site.card.removeCopy')}
                      >
                        −
                      </button>
                    </Show>
                    <Show when={props.onContextMenu}>
                      <button
                        class="edit-btn edit-btn-context"
                        onClick={(e) => stopPropAndRect(props.onContextMenu)(e)}
                        title={t('site.card.moreOptions')}
                      >
                        ⋯
                      </button>
                    </Show>
                  </div>
                </Show>
                <Show when={props.onMove}>
                  <div class="edit-overlay">
                    <button
                      class="edit-btn edit-btn-move"
                      onClick={(e) => stopPropAndRect(props.onMove)(e)}
                      title={t('site.card.moveTo')}
                      aria-label={t('site.card.moveTo')}
                    >
                      →
                    </button>
                  </div>
                </Show>
                <Show when={props.onAddToTrade !== undefined}>
                  <button
                    class="card-trade-btn"
                    onClick={(e) => stopPropAnd(props.onAddToTrade)(e)}
                    disabled={tradeDisabled()}
                    title={
                      tradeDisabled() ? t('site.card.atMaxQuantity') : t('site.card.addToTrade')
                    }
                    aria-label={t('site.card.addToTrade')}
                  >
                    +
                  </button>
                </Show>
                <div class="card-label">
                  <span class="card-label-name">
                    {props.name}
                    <Show when={finishLanguageLabel()}>
                      {(label) => <span class="card-label-finish"> ({label()})</span>}
                    </Show>
                    {badgeRun(true)}
                  </span>
                  {priceRun()}
                </div>
              </div>
            </Show>

            {/* List view */}
            <Show when={props.viewMode === 'list'}>
              <div
                class={['card-list', { 'foil-card': isFoil() }]}
                onClick={handleCardClick}
                onMouseEnter={() => {
                  const { frontImage } = images()
                  if (frontImage) props.onTooltipEnter?.(frontImage, isCardSideways(card()))
                }}
                onMouseLeave={() => props.onTooltipLeave?.()}
              >
                <Show when={props.selectable}>
                  <SelectCheckbox
                    variant="list"
                    state={selectState()}
                    onToggle={props.onToggleSelect}
                  />
                </Show>
                <Show when={!props.hideCount}>
                  <span class="list-qty">{props.quantity}</span>
                </Show>
                <span class="list-name-group">
                  <span class="list-name">{props.name}</span>
                  <Show when={printingLabel()}>
                    {(label) => <span class="list-printing">{label()}</span>}
                  </Show>
                  {anyPrintingMarker()}
                  {badgeRun(false)}
                </span>
                <span class="list-mana">
                  <ManaCost card={card()} isDFC={isDFC()} symbolMap={props.symbolMap} />
                </span>
                <Show when={props.editMode || props.onContextMenu}>
                  <span class="edit-controls-list">
                    <Show when={props.editMode}>
                      <button
                        class="edit-btn-list"
                        onClick={(e) => stopPropAnd(props.onIncrement)(e)}
                        title={t('site.card.addCopy')}
                      >
                        +
                      </button>
                      <button
                        class="edit-btn-list"
                        onClick={(e) => stopPropAnd(props.onDecrement)(e)}
                        title={t('site.card.removeCopy')}
                      >
                        −
                      </button>
                    </Show>
                    <Show when={props.onContextMenu}>
                      <button
                        class="edit-btn-list"
                        onClick={(e) => stopPropAndRect(props.onContextMenu)(e)}
                        title={t('site.card.moreOptions')}
                      >
                        ⋯
                      </button>
                    </Show>
                  </span>
                </Show>
                <Show when={props.onMove}>
                  <span class="edit-controls-list">
                    <button
                      class="edit-btn-list edit-btn-move"
                      onClick={(e) => stopPropAndRect(props.onMove)(e)}
                      title={t('site.card.moveTo')}
                      aria-label={t('site.card.moveTo')}
                    >
                      →
                    </button>
                  </span>
                </Show>
                <Show when={props.onAddToTrade !== undefined}>
                  <button
                    class="list-trade-btn"
                    onClick={(e) => stopPropAnd(props.onAddToTrade)(e)}
                    disabled={tradeDisabled()}
                    title={
                      tradeDisabled() ? t('site.card.atMaxQuantity') : t('site.card.addToTrade')
                    }
                  >
                    {t('site.card.tradeButton')}
                  </button>
                </Show>
                <Show when={pricing.view.enabled()}>
                  <span class="list-price">
                    {pricelessMarker() ?? formatPriceOrNA(displayPrice(), currency())}
                  </span>
                </Show>
                <Show when={showBuylist()}>
                  <span class="list-buylist-price" title={t('site.card.buylistTitle')}>
                    {buylistLabel()}
                  </span>
                </Show>
              </div>
            </Show>

            {/* Overlap / Stack view */}
            <Show when={props.viewMode === 'overlap' || props.viewMode === 'stack'}>
              <div class={['card-overlap', { 'foil-card': isFoil() }]} onClick={handleCardClick}>
                <Show when={props.selectable}>
                  <SelectCheckbox
                    variant="overlay"
                    state={selectState()}
                    onToggle={props.onToggleSelect}
                  />
                </Show>
                <Show when={images().frontImage}>
                  <CardFace
                    frontImage={images().frontImage}
                    backImage={images().backImage}
                    flipped={flipped()}
                    alt={props.name}
                  />
                </Show>
                <Show when={canFlip()}>
                  <FlipButton flipped={flipped()} onFlip={toggleFlip} />
                </Show>
                <Show when={!props.hideCount && props.quantity > 1}>
                  <span class="qty-badge">
                    {t('site.card.quantityBadge', { count: props.quantity })}
                  </span>
                </Show>
                {anyPrintingMarker()}
                <Show when={props.editMode || props.onContextMenu}>
                  <div class="edit-overlay">
                    <Show when={props.editMode}>
                      <button
                        class="edit-btn edit-btn-increment"
                        onClick={(e) => stopPropAnd(props.onIncrement)(e)}
                        title={t('site.card.addCopy')}
                      >
                        +
                      </button>
                      <button
                        class="edit-btn edit-btn-decrement"
                        onClick={(e) => stopPropAnd(props.onDecrement)(e)}
                        title={t('site.card.removeCopy')}
                      >
                        −
                      </button>
                    </Show>
                    <Show when={props.onContextMenu}>
                      <button
                        class="edit-btn edit-btn-context"
                        onClick={(e) => stopPropAndRect(props.onContextMenu)(e)}
                        title={t('site.card.moreOptions')}
                      >
                        ⋯
                      </button>
                    </Show>
                  </div>
                </Show>
                <Show when={props.onMove}>
                  <div class="edit-overlay">
                    <button
                      class="edit-btn edit-btn-move"
                      onClick={(e) => stopPropAndRect(props.onMove)(e)}
                      title={t('site.card.moveTo')}
                      aria-label={t('site.card.moveTo')}
                    >
                      →
                    </button>
                  </div>
                </Show>
                <Show when={props.onAddToTrade !== undefined}>
                  <button
                    class="card-trade-btn"
                    onClick={(e) => stopPropAnd(props.onAddToTrade)(e)}
                    disabled={tradeDisabled()}
                    title={
                      tradeDisabled() ? t('site.card.atMaxQuantity') : t('site.card.addToTrade')
                    }
                    aria-label={t('site.card.addToTrade')}
                  >
                    +
                  </button>
                </Show>
                <div class="card-label">
                  <span class="card-label-name">
                    {props.name}
                    <Show when={finishLanguageLabel()}>
                      {(label) => <span class="card-label-finish"> ({label()})</span>}
                    </Show>
                    {badgeRun(true)}
                  </span>
                  {priceRun()}
                </div>
              </div>
            </Show>
          </div>
        )
      }}
    </Show>
  )
}
