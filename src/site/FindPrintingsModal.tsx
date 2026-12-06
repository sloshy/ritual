import type { Component } from 'solid-js'
import { createMemo, createSignal, For, Show, useContext } from 'solid-js'
import { Modal } from '../ui/Modal'
import { useT } from '../ui/i18n'
import type { PriceCurrency } from '../pricing/price-currency'
import { LIST_TYPE_DISPLAY } from '../list/list-type'
import { CardItem } from './CardItem'
import { cardPricelessReason } from '../list-view/priceless'
import { CARD_SIZE_WIDTHS } from '../list-view/card-sorting'
import { SessionCacheContext } from '../list-view/session-cache'
import { SiteDataContext } from './site-data'
import { NO_LISTS, useListDetailsSource } from './list-details-source'
import { FailedListsNote } from './FailedListsNote'
import { TooltipOverlay } from '../ui/TooltipOverlay'
import { useTooltip } from '../ui/useTooltip'
import { sameItems } from '../ui/equals'
import { SiteSessionContext } from './site-session'
import {
  type FindPrintingsCopy,
  type FindPrintingsGroup,
  FIND_PRINTINGS_PROMPT,
  buildFindPrintingsGroups,
  countFindPrintingsCopies,
} from '../list-view/find-printings'
import { usePrompt } from '../ui/prompt-host'
import {
  type LoadedListDetail,
  type NamedListRef,
  buildCombinedCards,
  listHref,
  mergeSymbolMaps,
} from '../list-view/combined-list'
import { usePricing } from '../list-view/pricing'

/** How the found copies are displayed: card-art grid or compact text rows. */
type FindPrintingsViewMode = 'binder' | 'list'

/** No lists to search: before the first lookup, on a site without lists, or after a failed download. */
const NO_LOADED_LISTS: readonly LoadedListDetail[] = Object.freeze([])

export interface FindPrintingsModalProps {
  /** The single list currently in view, if any — clicks on it skip navigation. */
  current: NamedListRef | undefined
  currency: PriceCurrency
  useScryfallImgUrls: boolean
}

/**
 * The "Find Other Printings" dialog: every copy of one card across every list,
 * grouped by list, viewable as a binder grid or a list with hover previews.
 * Clicking a copy closes the dialog and navigates to that copy in its list.
 * Rendered once at the app root and driven by the app's
 * {@link FIND_PRINTINGS_PROMPT} request.
 */
export const FindPrintingsModal: Component<FindPrintingsModalProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const site = useContext(SiteDataContext)
  const session = useContext(SiteSessionContext)
  // The dialog is mounted once at the app root, so its own signal keeps the
  // chosen view across closing and reopening it.
  const [viewMode, setViewMode] = createSignal<FindPrintingsViewMode>('binder')
  const t = useT()
  const pricing = usePricing()
  const { pending: request, close } = usePrompt(FIND_PRINTINGS_PROMPT)

  // Every list's detail, downloaded on the first lookup and kept: the
  // component outlives page navigation. A list the site gains or loses
  // re-downloads them, with the results on screen kept meanwhile. Deferred and
  // never rejecting, so opening the dialog holds nothing and it needs no
  // boundary; a list that fails is logged by the shared loader and named in
  // the note under the controls.
  const requested = createMemo((prev: boolean = false) => prev || request() !== null)
  const {
    value: loaded,
    busy: searching,
    failed,
  } = useListDetailsSource({
    lists: () => (requested() ? site.lists() : NO_LISTS),
    seedSessionCache: true,
    build: (load): readonly LoadedListDetail[] => load.lists,
    none: NO_LOADED_LISTS,
  })

  const symbolMap = createMemo(() => mergeSymbolMaps(loaded()))

  // Rebuilt reactively so prices follow the header's store picker and an
  // in-session "Update Prices" (through `overlaid()`). Gated so a rebuild with
  // no lists (before the first lookup) does not re-run the groups.
  const allCards = createMemo(
    () =>
      buildCombinedCards(
        pricing.reads,
        sessionCache.overlaid(),
        loaded(),
        props.currency,
        props.useScryfallImgUrls,
      ),
    { equals: sameItems },
  )

  const groups = createMemo<FindPrintingsGroup[]>(() => {
    const req = request()
    if (!req) return []
    return buildFindPrintingsGroups(allCards(), req.cardName, props.current)
  })

  const copyCount = createMemo(() => countFindPrintingsCopies(groups()))

  // Hover preview for the list view, rendered in the Modal's overlay slot so it
  // escapes the panel's overflow clipping (same pattern as SelectionModal).
  // A close or a new request hides it: the row under the pointer is gone, so
  // no mouseleave will.
  const { tooltip, tooltipPos, tooltipRef, setTooltip } = useTooltip({ resetOn: [request] })

  const handlePick = (group: FindPrintingsGroup, copy: FindPrintingsCopy): void => {
    const tile = copy.tile
    session.cardNav.request({
      type: group.kind,
      slug: group.slug,
      cardId: tile.selectedTile.cardIds[0],
      name: tile.name,
    })
    close()
    // Already viewing the list: the pending nav is consumed in place.
    if (!group.isCurrent) window.location.hash = listHref(group.kind, group.slug)
  }

  return (
    <Modal
      open={Boolean(request())}
      onClose={close}
      size="xl"
      panelClass="find-printings-modal"
      aria-label={t('site.findPrintings.aria', {
        name: request()?.cardName ?? t('site.findPrintings.unknownCard'),
      })}
      overlay={
        <TooltipOverlay
          tooltip={tooltip()}
          pos={tooltipPos()}
          tooltipRef={tooltipRef}
          class="find-printings-tooltip"
        />
      }
    >
      <div class="find-printings-header">
        <div class="find-printings-heading">
          <span class="find-printings-title">{t('site.findPrintings.title')}</span>
          <span class="find-printings-card-name">{request()?.cardName}</span>
        </div>
        <button
          type="button"
          class="find-printings-close"
          aria-label={t('ui.dialog.close')}
          onClick={close}
        >
          ×
        </button>
      </div>

      <div class="find-printings-controls">
        <span class="find-printings-summary" role="status">
          <Show when={!searching()} fallback={t('site.findPrintings.searching')}>
            {t('site.findPrintings.summary', {
              count: copyCount(),
              lists: t('domain.count.lists', { count: groups().length }),
            })}
          </Show>
        </span>
        <div class="view-toggle">
          <button
            type="button"
            class={{ active: viewMode() === 'binder' }}
            onClick={() => setViewMode('binder')}
          >
            {t('site.findPrintings.viewBinder')}
          </button>
          <button
            type="button"
            class={{ active: viewMode() === 'list' }}
            onClick={() => setViewMode('list')}
          >
            {t('site.findPrintings.viewList')}
          </button>
        </div>
      </div>
      <Show when={!searching()}>
        <FailedListsNote lists={failed()} />
      </Show>

      <div
        class={[
          'find-printings-results',
          'card-sections',
          { 'view-binder': viewMode() === 'binder', 'view-list': viewMode() === 'list' },
        ]}
        style={{ '--card-width': `${CARD_SIZE_WIDTHS.small}px` }}
      >
        <Show
          when={groups().length > 0}
          fallback={
            <Show when={!searching()}>
              <div class="find-printings-empty">{t('site.findPrintings.empty')}</div>
            </Show>
          }
        >
          <For each={groups()}>
            {(group) => (
              <div class="find-printings-group">
                <div class="find-printings-group-header">
                  <span class="find-printings-group-kind" aria-hidden="true">
                    {LIST_TYPE_DISPLAY[group.kind].icon}
                  </span>
                  <span class="find-printings-group-name">
                    <Show when={group.isCurrent}>
                      <span class="find-printings-group-current">
                        {t('site.findPrintings.currentList')}{' '}
                      </span>
                    </Show>
                    {group.name}
                  </span>
                  <span class="find-printings-group-count">{group.copies.length}</span>
                </div>
                <div class="binder-grid">
                  <For each={group.copies}>
                    {(copy) => (
                      <CardItem
                        name={copy.tile.name}
                        quantity={1}
                        hideCount
                        card={copy.tile.card}
                        customArt={copy.tile.customArt}
                        // Same rule as every other tile: a proxy or a custom-art
                        // copy reads its marker where the price would be, rather
                        // than showing nothing at all because it computed 0.
                        priceless={cardPricelessReason(copy.tile)}
                        symbolMap={symbolMap()}
                        viewMode={viewMode()}
                        useScryfallImgUrls={props.useScryfallImgUrls}
                        onCardClick={() => handlePick(group, copy)}
                        onTooltipEnter={(src, sideways) => setTooltip({ src, sideways })}
                        onTooltipLeave={() => setTooltip(null)}
                        collectionFinish={copy.tile.selectedTile.finish}
                        collectionCondition={copy.tile.selectedTile.condition}
                        collectionLanguage={copy.tile.selectedTile.language}
                        collectionSetCN={
                          copy.tile.hasPrinting && copy.tile.selectedTile.set
                            ? `${copy.tile.selectedTile.set.toUpperCase()}:${copy.tile.selectedTile.collectorNumber}`
                            : undefined
                        }
                        collectionPrice={copy.tile.price}
                        currency={props.currency}
                        cardId={copy.tile.selectedTile.cardIds[0]}
                      />
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </Show>
      </div>
    </Modal>
  )
}
