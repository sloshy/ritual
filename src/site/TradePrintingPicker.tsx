import type { Component } from 'solid-js'
import { createSignal, createMemo, For, Show, useContext } from 'solid-js'
import { Modal } from '../ui/Modal'
import type { ScryfallCard } from '../scryfall/types'
import type { Finish } from '../card/finish-condition'
import type { PriceCurrency } from '../pricing/price-currency'
import { isCardSideways, resolveCardImageSources } from '../card/image-sources'
import { offeredFinishes, startingFinishFor } from './trade-finish'
import { printingKey } from '../card/printing-key'
import { resolvePrintingLanguage } from '../card/printing-language'
import { formatLanguageList, type CardLanguage } from '../card/card-language'
import { EditorSettingsContext } from '../editor/editor-settings'
import { pickedPrintingLanguage } from '../list-view/printing-prompt'
import { finishChipName } from '../list-view/printing-display'
import { PriceSourceSelect } from '../list-view/PriceSourceSelect'
import { PrintingPrices } from '../list-view/PrintingPrices'
import { usePrintingQuotes } from '../list-view/printing-quotes'
import { useI18n, useT } from '../ui/i18n'
import { TooltipOverlay } from '../ui/TooltipOverlay'
import { useTooltip } from '../ui/useTooltip'
import { PrintingFilter } from '../ui/PrintingFilter'
import { filterPrintingsByQuery } from '../card/collector-query'
import { sameItems } from '../ui/equals'
import { LoadFailed } from '../ui/LoadFailed'
import type { PrintingsFailure } from './useCardSearch'

export interface TradePrintingPickerProps {
  cardName: string
  printings: ScryfallCard[]
  /**
   * `set:collectorNumber` keys of the printings a wanted list asks for. They are
   * floated to the top of the list and badged — a hint about what you wanted,
   * never a substitute for choosing the printing actually on offer.
   */
  desiredPrintings?: string[]
  loading: boolean
  /**
   * The lookup failed: shown in place of the list, with Try again. `null` is a
   * lookup that has not failed; `undefined` is a caller whose printings are
   * already in hand and cannot fail.
   */
  failure?: PrintingsFailure | null
  useScryfallImgUrls?: boolean
  currency: PriceCurrency
  /**
   * The finish the card already carries: a picked printing starts on it where
   * the printing offers it, and on its default otherwise.
   */
  preferredFinish?: Finish
  onSelect: (printing: ScryfallCard, finish: Finish) => void
  onClose: () => void
}

const PRINTINGS_PAGE_SIZE = 8

/** The printing chosen in the picker and the finish chosen for it, set together. */
type PickerSelection = { printing: ScryfallCard; finish: Finish }

interface PickerItemProps {
  printing: ScryfallCard
  desired: boolean
  useScryfallImgUrls?: boolean
  currency: PriceCurrency
  selectedPrinting: ScryfallCard | null
  selectedFinish: Finish
  onSelectPrinting: (printing: ScryfallCard) => void
  onSelectFinish: (printing: ScryfallCard, finish: Finish) => void
  onTooltipEnter: (src: string, sideways: boolean) => void
  onTooltipLeave: () => void
}

const PickerItem: Component<PickerItemProps> = (props) => {
  const t = useT()
  const frontImage = createMemo(
    () => resolveCardImageSources(props.printing, Boolean(props.useScryfallImgUrls)).frontImage,
  )
  const finishes = createMemo((): Finish[] => offeredFinishes(props.printing))
  const handleEnter = () => {
    const src = frontImage()
    if (src) props.onTooltipEnter(src, isCardSideways(props.printing))
  }
  const isSelected = () => props.selectedPrinting?.id === props.printing.id

  return (
    <div
      class={[
        'trade-picker-item',
        {
          'trade-picker-item-selected': isSelected(),
          'trade-picker-item-desired': props.desired,
        },
      ]}
      role="button"
      tabindex={0}
      onClick={() => props.onSelectPrinting(props.printing)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') props.onSelectPrinting(props.printing)
      }}
      onMouseEnter={handleEnter}
      onMouseLeave={() => props.onTooltipLeave()}
    >
      <Show when={frontImage()}>
        <img src={frontImage()} alt={props.printing.name} class="trade-picker-thumb" />
      </Show>
      <div class="trade-picker-item-info">
        <span class="trade-picker-set">
          {props.printing.set.toUpperCase()}:{props.printing.collector_number}
          <Show when={pickedPrintingLanguage(props.printing)}>
            {(lang) => <> · {lang().toUpperCase()}</>}
          </Show>
          <Show when={props.desired}>
            <span class="trade-picker-wanted-tag">{t('site.tradePicker.wantedTag')}</span>
          </Show>
        </span>
        <span class="trade-picker-release">{props.printing.released_at ?? ''}</span>
        <PrintingPrices
          printing={props.printing}
          currency={props.currency}
          class="trade-picker-price"
        />
      </div>
      <div class="trade-picker-finish-btns">
        <For each={finishes()}>
          {(finish) => (
            <button
              class={[
                'trade-picker-finish-btn',
                { active: isSelected() && props.selectedFinish === finish },
              ]}
              onClick={(e) => {
                e.stopPropagation()
                props.onSelectFinish(props.printing, finish)
              }}
            >
              {finishChipName(t, finish)}
            </button>
          )}
        </For>
      </div>
    </div>
  )
}

export const TradePrintingPicker: Component<TradePrintingPickerProps> = (props) => {
  const { t, locale } = useI18n()
  const settings = useContext(EditorSettingsContext)
  // One value, so a finish clicked on a printing not yet selected is written
  // with that printing rather than replaced by its default a flush later.
  const [selection, setSelection] = createSignal<PickerSelection | null>(null)
  const selectedPrinting = createMemo(() => selection()?.printing ?? null)
  const selectedFinish = (): Finish => selection()?.finish ?? 'nonfoil'
  // Picking a different printing starts on the card's own finish where that
  // printing offers it, else on its default; picking the selected one again
  // keeps the finish already chosen.
  const selectPrinting = (printing: ScryfallCard): void => {
    setSelection((current) =>
      current?.printing === printing
        ? current
        : { printing, finish: startingFinishFor(printing, props.preferredFinish) },
    )
  }
  const selectFinish = (printing: ScryfallCard, finish: Finish): void => {
    setSelection({ printing, finish })
  }
  const [filterText, setFilterText] = createSignal('')
  // A new set of printings or a new filter starts over on the first page.
  const [page, setPage] = createSignal(() => {
    void props.printings
    void props.desiredPrintings
    filterText()
    return 0
  })
  // Set when confirming a printing that exists only in a non-default language:
  // the pick pauses on a "Only available in <language>" notice whose Continue
  // stamps that language (the object itself carries it) and whose Back returns
  // to the list. A deliberate pick of an alternate-language object *alongside*
  // a default-language one is badged in the list and needs no notice.
  // Picking a different printing dismisses a pending notice; a finish change on
  // the same printing does not (the memo it reads stays equal).
  const [languageNotice, setLanguageNotice] = createSignal<CardLanguage | null>(() => {
    selectedPrinting()
    return null
  })

  // Card Kingdom quotes for the printings on offer; nothing is requested on the
  // Scryfall-priced views or where the details already carry them baked.
  usePrintingQuotes(() => props.printings)

  const desired = createMemo(() => new Set(props.desiredPrintings ?? []))
  const isDesired = (printing: ScryfallCard): boolean =>
    desired().has(printingKey(printing.set, printing.collector_number))

  // The collector query grammar shared with the CLI and the add-card grid:
  // set code by substring, collector number by prefix, `ds 12` / `mkm:123`
  // splitting into both halves.
  const filteredPrintings = createMemo(
    () => filterPrintingsByQuery(filterText(), props.printings),
    { equals: sameItems },
  )

  // Wanted printings lead so they're on the first page rather than buried
  // several pages into a heavily reprinted card; the rest keep their order.
  const orderedPrintings = createMemo(
    () => {
      const printings = filteredPrintings()
      if (desired().size === 0) return printings
      const wanted: ScryfallCard[] = []
      const rest: ScryfallCard[] = []
      for (const printing of printings) (isDesired(printing) ? wanted : rest).push(printing)
      return [...wanted, ...rest]
    },
    { equals: sameItems },
  )

  const totalPages = createMemo(() =>
    Math.max(1, Math.ceil(orderedPrintings().length / PRINTINGS_PAGE_SIZE)),
  )

  const pagedPrintings = createMemo(
    () => {
      const start = page() * PRINTINGS_PAGE_SIZE
      return orderedPrintings().slice(start, start + PRINTINGS_PAGE_SIZE)
    },
    { equals: sameItems },
  )

  const handleConfirm = () => {
    const p = selectedPrinting()
    if (!p) return
    const language = pickedPrintingLanguage(p)
    // Notices only when the default language is unavailable — unlike
    // CardSearchModal's always-notice rule, because this list shows one row per
    // language, so picking a non-default row is already an explicit choice.
    if (language && languageNotice() === null) {
      const resolved = resolvePrintingLanguage(
        props.printings,
        p.set,
        p.collector_number,
        settings.defaultLanguage(),
      )
      if (!resolved.honoredPreferred) {
        setLanguageNotice(language)
        return
      }
    }
    props.onSelect(p, selectedFinish())
  }

  // Own the hover preview so it renders inside the dialog's top layer (a
  // page-level tooltip would be occluded by the modal backdrop).
  const tip = useTooltip()

  return (
    <Modal
      open
      onClose={props.onClose}
      size="lg"
      aria-label={t('site.tradePicker.aria', { name: props.cardName })}
      panelClass="trade-picker-modal"
      overlay={
        <TooltipOverlay
          tooltip={tip.tooltip()}
          pos={tip.tooltipPos()}
          tooltipRef={tip.tooltipRef}
        />
      }
    >
      <div class="trade-picker-header">
        <span class="trade-picker-title">
          {t('site.tradePicker.title', { name: props.cardName })}
        </span>
        <PriceSourceSelect currency={props.currency} id="trade-picker-price-source" />
        <button class="trade-picker-close" onClick={() => props.onClose()}>
          ×
        </button>
      </div>
      {/* Typing anywhere in the dialog feeds the box, but not while the
          language notice is up — its Continue/Back must own the keyboard. */}
      <PrintingFilter
        value={filterText()}
        onChange={setFilterText}
        active={!props.loading && !props.failure && languageNotice() === null}
      />
      <Show when={props.loading}>
        <div class="trade-picker-loading">{t('site.tradePicker.loading')}</div>
      </Show>
      <Show when={!props.loading}>
        <Show
          when={props.failure}
          fallback={
            <>
              <div class="trade-picker-list">
                <Show when={orderedPrintings().length === 0 && props.printings.length > 0}>
                  <div class="empty-state">{t('ui.printingFilter.noMatches')}</div>
                </Show>
                <For each={pagedPrintings()}>
                  {(printing) => (
                    <PickerItem
                      printing={printing}
                      desired={isDesired(printing)}
                      useScryfallImgUrls={props.useScryfallImgUrls}
                      currency={props.currency}
                      selectedPrinting={selectedPrinting()}
                      selectedFinish={selectedFinish()}
                      onSelectPrinting={selectPrinting}
                      onSelectFinish={selectFinish}
                      onTooltipEnter={(src, sideways) => tip.setTooltip({ src, sideways })}
                      onTooltipLeave={() => tip.setTooltip(null)}
                    />
                  )}
                </For>
              </div>
              <Show when={totalPages() > 1}>
                <div class="trade-picker-pagination">
                  <button
                    class="btn btn-secondary"
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page() === 0}
                  >
                    {t('site.pagination.prev')}
                  </button>
                  <span class="trade-picker-pagination-info">
                    {t('site.tradePicker.pageInfo', {
                      page: page() + 1,
                      total: totalPages(),
                      count: orderedPrintings().length,
                    })}
                  </span>
                  <button
                    class="btn btn-secondary"
                    onClick={() => setPage((p) => Math.min(totalPages() - 1, p + 1))}
                    disabled={page() >= totalPages() - 1}
                  >
                    {t('site.pagination.next')}
                  </button>
                </div>
              </Show>
              <Show when={selectedPrinting()}>
                <Show
                  when={languageNotice()}
                  fallback={
                    <div class="trade-picker-actions">
                      <button class="btn btn-success" onClick={handleConfirm}>
                        {t('site.trade.addAction')}
                      </button>
                      <button class="btn btn-secondary" onClick={() => props.onClose()}>
                        {t('ui.dialog.cancel')}
                      </button>
                    </div>
                  }
                >
                  {(notice) => (
                    <div class="trade-picker-actions">
                      <span class="trade-picker-language-notice">
                        {t('site.tradePicker.languageNotice', {
                          language: formatLanguageList([notice()], locale()),
                          token: notice(),
                        })}
                      </span>
                      <button class="btn btn-success" onClick={handleConfirm}>
                        {t('site.tradePicker.continue')}
                      </button>
                      <button class="btn btn-secondary" onClick={() => setLanguageNotice(null)}>
                        {t('site.tradePicker.back')}
                      </button>
                    </div>
                  )}
                </Show>
              </Show>
            </>
          }
        >
          {(failure) => (
            <LoadFailed
              error={failure().error}
              messageKey="site.tradePicker.printingsFailed"
              retrying={failure().retrying}
              onRetry={() => failure().onRetry()}
            />
          )}
        </Show>
      </Show>
    </Modal>
  )
}
