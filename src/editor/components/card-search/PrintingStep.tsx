import { For, Show, type Component } from 'solid-js'
import { useI18n, useT } from '../../../ui/i18n'
import { formatUnitList } from '../../../i18n/format'
import type { ScryfallCard } from '../../../scryfall/types'
import { getCardImageUrl } from '../../../card/card-image'
import { languageBadge, scryfallCardLanguage } from '../../../card/card-language'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadFailed } from '../../../ui/LoadFailed'
import { PrintingFilter } from '../../../ui/PrintingFilter'
import { PriceSourceSelect } from '../../../list-view/PriceSourceSelect'
import { PrintingPrices } from '../../../list-view/PrintingPrices'
import type { PrintingCellOffset } from '../../printing-pagination'
import { PICKER_CURRENCY } from '../../card-search/add-resolution'
import { AddOptionsRow, type AddOptionsRowProps } from '../AddCardOptions'
import { StepHeader } from './StepHeader'

/** A failed printings lookup, as the step shows it: the error and its Try again. */
export type PrintingsFailure = {
  /** What the lookup threw. */
  error: unknown
  /** A Try again is out: the button is disabled. */
  retrying: boolean
  onRetry: () => void
}

/**
 * Props of {@link PrintingStep}. Those derived from the card's printings
 * (`failure`, `noMatches`, `paginatedPrintings`, `totalPages`, `fellBackFrom`)
 * are read only inside the step's boundary, which shows the loading note while
 * they are out.
 */
export type PrintingStepProps = AddOptionsRowProps & {
  cardName: string
  /** The printings lookup failed: the step says so and offers Try again. */
  failure: PrintingsFailure | undefined
  /** Printings were fetched but the collector query matches none of them. */
  noMatches: boolean
  /** The page of the grid's rows (narrowed by the collector query) on screen. */
  paginatedPrintings: readonly ScryfallCard[]
  /** Index into the visible printings of the first printing on the current page. */
  pageStart: number
  page: number
  totalPages: number
  highlightIndex: number
  cellOffset: PrintingCellOffset
  filter: string
  /** Whether the step is on screen — the type-to-filter capture gate. */
  active: boolean
  /**
   * The set-code default that matched nothing, so every printing is offered;
   * undefined when it matched or there is none.
   */
  fellBackFrom: readonly string[] | undefined
  /** Every commit path goes dead while the options row refuses the typed art. */
  blocked: boolean
  gridRef: (el: HTMLDivElement) => void
  onFilter: (value: string) => void
  onPage: (page: number) => void
  /** `null` commits "No specific printing". */
  onSelect: (printing: ScryfallCard | null) => void
  onBack: () => void
}

/**
 * Step 2: pick a printing from the grid. A failed lookup is a value in the
 * data, shown with the shared `LoadFailed` (which logs the error).
 */
export const PrintingStep: Component<PrintingStepProps> = (props) => {
  const t = useT()
  const { locale } = useI18n()
  return (
    <>
      <StepHeader
        onBack={props.onBack}
        heading={t('ui.addCard.selectPrinting', { name: props.cardName })}
      >
        <PriceSourceSelect currency={PICKER_CURRENCY} id="add-card-price-source" />
      </StepHeader>
      <PrintingFilter value={props.filter} onChange={props.onFilter} active={props.active} />
      {/* Keyed on the card, so a newly picked card shows the loading note rather
          than the previous card's grid while its printings load. */}
      <LoadBoundary
        on={props.cardName}
        fallback={
          <div class="search-modal-body">
            <div class="empty-state">{t('ui.addCard.loadingPrintings')}</div>
          </div>
        }
      >
        <div class="search-modal-body">
          <Show
            when={props.failure}
            fallback={
              <>
                <Show when={props.fellBackFrom}>
                  {(sets) => (
                    <div class="search-modal-hint">
                      {t('ui.addCard.setFilterFellBack', {
                        sets: formatUnitList(
                          locale(),
                          sets().map((code) => code.toUpperCase()),
                        ),
                      })}
                    </div>
                  )}
                </Show>
                <Show when={props.noMatches}>
                  <div class="empty-state">{t('ui.printingFilter.noMatches')}</div>
                </Show>
                <div class="printing-select-grid" ref={props.gridRef}>
                  <Show when={props.cellOffset === 1 && props.page === 0}>
                    <button
                      class={[
                        'printing-no-printing',
                        { 'printing-no-printing--highlighted': props.highlightIndex === 0 },
                      ]}
                      disabled={props.blocked}
                      onClick={() => props.onSelect(null)}
                    >
                      {t('ui.addCard.noSpecificPrinting')}
                    </button>
                  </Show>
                  <For each={props.paginatedPrintings}>
                    {(printing, i) => {
                      const cellIdx = (): number => props.pageStart + i() + props.cellOffset
                      const imageUrl = getCardImageUrl(printing)
                      return (
                        <button
                          class={[
                            'printing-select-card',
                            'btn-unstyled',
                            {
                              'printing-select-card--highlighted':
                                cellIdx() === props.highlightIndex,
                            },
                          ]}
                          // A tile is a commit, so it goes dead with the rest of
                          // the add flow while the options row refuses the art.
                          disabled={props.blocked}
                          onClick={() => props.onSelect(printing)}
                        >
                          <Show when={imageUrl}>
                            {(url) => <img src={url()} alt={printing.name} loading="lazy" />}
                          </Show>
                          {/* A printing whose default object is non-English (e.g. a
                        Japanese-only alternate) wears its language code. */}
                          <Show when={languageBadge(scryfallCardLanguage(printing))}>
                            {(badge) => <span class="printing-lang-badge">{badge()}</span>}
                          </Show>
                          <div class="printing-label">
                            <span class="printing-label-set">
                              {printing.set.toUpperCase()} #{printing.collector_number}
                            </span>
                            {' · '}
                            <PrintingPrices
                              printing={printing}
                              currency={PICKER_CURRENCY}
                              class="printing-label-price"
                            />
                          </div>
                        </button>
                      )
                    }}
                  </For>
                </div>
              </>
            }
          >
            {(failure) => (
              <LoadFailed
                error={failure().error}
                messageKey="ui.addCard.printingsFailed"
                retrying={failure().retrying}
                onRetry={() => failure().onRetry()}
              />
            )}
          </Show>
        </div>
        <Show when={props.totalPages > 1}>
          <div class="printing-select-pagination">
            <button disabled={props.page === 0} onClick={() => props.onPage(props.page - 1)}>
              {t('ui.addCard.prevPage')}
            </button>
            <span>
              {t('ui.addCard.pageOf', {
                page: props.page + 1,
                total: props.totalPages,
              })}
            </span>
            <button
              disabled={props.page >= props.totalPages - 1}
              onClick={() => props.onPage(props.page + 1)}
            >
              {t('ui.addCard.nextPage')}
            </button>
          </div>
        </Show>
      </LoadBoundary>
      <AddOptionsRow addOptions={props.addOptions} options={props.options} />
    </>
  )
}
