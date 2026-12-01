import {
  affects,
  createMemo,
  For,
  isPending,
  refresh,
  Show,
  type Accessor,
  type Component,
} from 'solid-js'
import {
  type Finish,
  defaultPrintingFinish,
  printingFinishes,
} from '../../../card/finish-condition'
import type { ScryfallCard } from '../../../scryfall/types'
import type { PriceCurrency } from '../../../pricing/price-currency'
import { dedupePrintingsByKey, type CardPrintingsLookup } from '../../../card/card-printing'
import { filterPrintingsByQuery } from '../../../card/collector-query'
import { getCardImageUrl } from '../../../card/card-image'
import { scryfallCardLanguage, storedLanguage } from '../../../card/card-language'
import { printingLabel } from '../../../card/card-line-tail'
import { PrintingPrices } from '../../../list-view/PrintingPrices'
import { usePrintingQuotes } from '../../../list-view/printing-quotes'
import { finishChipName } from '../../../list-view/printing-display'
import { useT } from '../../../ui/i18n'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadFailed } from '../../../ui/LoadFailed'
import { PrintingFilter } from '../../../ui/PrintingFilter'
import type { ChosenPrinting } from '../../swap-printings'
import { useCardPreviewHandlers } from './shared'

export type PrintingGridProps = {
  /** The card whose every Scryfall printing is offered. */
  cardName: Accessor<string>
  printings: CardPrintingsLookup
  query: Accessor<string>
  setQuery: (query: string) => void
  /** Whether the grid is showing (gates the type-anywhere capture and the quote fetch). */
  active: Accessor<boolean>
  currency: PriceCurrency
  /** A printing was chosen at a finish (the tile's default, or a finish chip's). */
  onChoose: (card: ScryfallCard, finish: Finish) => void
}

/** One card's printings, one per set:cn, as fetched. */
type PrintingsLoaded = {
  readonly state: 'loaded'
  readonly printings: readonly ScryfallCard[]
}

/** One card's printings lookup failed; the grid shows the failure with Try again. */
type PrintingsFailed = {
  readonly state: 'failed'
  /** What the lookup threw. */
  readonly error: unknown
}

/**
 * The printings fetched for one card. A lookup that fails is a value, not a
 * thrown load: the quote effect reads the printings, and an effect's read of
 * a failed source throws.
 */
type PrintingsLoad = PrintingsLoaded | PrintingsFailed

/** No printings: the lookup failed, or the grid is not on screen (no quotes are asked). */
const NO_PRINTINGS: readonly ScryfallCard[] = Object.freeze([])

/**
 * The full printing grid the wizard chooses arbitrary printings from — for a
 * printing-less candidate (which printing is it?) and for a source list's
 * replacement (which printing does it get back?): every Scryfall printing of
 * the card under the collector-grammar type-to-filter, each tile choosing its
 * default finish and offering a chip per further finish.
 */
export const PrintingGrid: Component<PrintingGridProps> = (props) => {
  const t = useT()
  // The card, gated on its value: the host's accessor reads the plan, which is
  // a new object on every plan edit.
  const cardName = createMemo(() => props.cardName())
  // A new card is a new subject: the boundary below shows the loading note
  // for it rather than the previous card's grid.
  const printingsLoad = createMemo((): Promise<PrintingsLoad> => {
    const name = cardName()
    return props.printings(name).then(
      (all): PrintingsLoad => ({ state: 'loaded', printings: dedupePrintingsByKey(all) }),
      (error: unknown): PrintingsLoad => ({ state: 'failed', error }),
    )
  })

  // Set while a Try again is out, so a second click cannot start a second
  // lookup (a read of `isPending` lags the click that started the retry).
  let retrying = false

  /** Ask for the card's printings again after a failed lookup. */
  const retryPrintings = (): void => {
    if (retrying) return
    retrying = true
    const done = (): void => {
      retrying = false
    }
    // A bare `refresh` is quiet; the mark makes the lookup read as pending
    // until its answer lands, which disables Try again meanwhile.
    affects(printingsLoad)
    refresh(printingsLoad).then(done, done)
  }

  return (
    <>
      <PrintingFilter value={props.query()} onChange={props.setQuery} active={props.active()} />
      <LoadBoundary
        on={cardName()}
        fallback={<div class="empty-state">{t('ui.addCard.loadingPrintings')}</div>}
      >
        <GridBody
          load={printingsLoad()}
          retrying={isPending(() => printingsLoad())}
          onRetry={retryPrintings}
          query={props.query()}
          active={props.active()}
          currency={props.currency}
          onChoose={props.onChoose}
        />
      </LoadBoundary>
    </>
  )
}

/** Props of {@link GridBody}. */
type GridBodyProps = {
  load: PrintingsLoad
  /** A Try again is out: the button is disabled. */
  retrying: boolean
  onRetry: () => void
  query: string
  active: boolean
  currency: PriceCurrency
  onChoose: (card: ScryfallCard, finish: Finish) => void
}

/**
 * The grid, or the failed lookup with Try again. It is constructed inside the
 * grid's boundary, so the quote effect's read of a lookup still out waits on
 * that boundary.
 */
const GridBody: Component<GridBodyProps> = (props) => {
  const t = useT()
  const printings = (): readonly ScryfallCard[] =>
    props.load.state === 'loaded' ? props.load.printings : NO_PRINTINGS
  const gridPrintings = createMemo(() => filterPrintingsByQuery(props.query, printings()))
  // The grid prices printings no list displays, so under the Card Kingdom
  // source their quotes must be requested here — gated on the grid being
  // shown, like the add-card dialog's printing step.
  usePrintingQuotes(() => (props.active ? printings() : NO_PRINTINGS))

  return (
    <Show
      when={props.load.state === 'failed' ? props.load : undefined}
      fallback={
        <>
          <Show when={gridPrintings().length === 0}>
            <div class="empty-state">{t('ui.printingFilter.noMatches')}</div>
          </Show>
          <div class="printing-select-grid">
            <For each={gridPrintings()}>
              {(printing) => {
                const imageUrl = getCardImageUrl(printing)
                const finishes = printingFinishes(printing)
                const preview = useCardPreviewHandlers(() => printing)
                return (
                  <div class="swap-wizard-grid-tile">
                    <button
                      type="button"
                      class="printing-select-card btn-unstyled"
                      {...preview}
                      onClick={() => props.onChoose(printing, defaultPrintingFinish(printing))}
                    >
                      <Show when={imageUrl}>
                        {(url) => <img src={url()} alt={printing.name} loading="lazy" />}
                      </Show>
                      <div class="printing-label">
                        <span class="printing-label-set">
                          {printingLabel(printing.set, printing.collector_number)}
                        </span>
                        {' · '}
                        <PrintingPrices
                          printing={printing}
                          currency={props.currency}
                          class="printing-label-price"
                        />
                      </div>
                    </button>
                    <Show when={finishes.length > 1}>
                      <div class="swap-wizard-grid-finishes">
                        <For each={finishes}>
                          {(finish) => (
                            <button
                              type="button"
                              class="swap-wizard-chip swap-wizard-chip-button"
                              onClick={() => props.onChoose(printing, finish)}
                            >
                              {finishChipName(t, finish)}
                            </button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </>
      }
    >
      {(failed) => (
        <LoadFailed
          error={failed().error}
          messageKey="ui.swap.pick.printingsFailed"
          class="swap-wizard-note swap-wizard-note--warning"
          retrying={props.retrying}
          onRetry={() => props.onRetry()}
        />
      )}
    </Show>
  )
}

/** A {@link ChosenPrinting}-shaped record from a grid choice (set lowercase, language when non-English). */
export function chosenFromGrid(card: ScryfallCard, finish: Finish): ChosenPrinting {
  const printing: ChosenPrinting = {
    card,
    set: card.set.toLowerCase(),
    collectorNumber: card.collector_number,
    finish,
  }
  const language = storedLanguage(scryfallCardLanguage(card))
  if (language !== undefined) printing.language = language
  return printing
}
