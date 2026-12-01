import type { JSX } from '@solidjs/web'
import type { Component } from 'solid-js'
import {
  affects,
  createSignal,
  createMemo,
  createEffect,
  isPending,
  onCleanup,
  refresh,
  For,
  Show,
  useContext,
} from 'solid-js'
import type { PriceCurrency } from '../pricing/price-currency'
import { TotalPrice } from './TotalPrice'
import { activeStore, pricesEnabled } from '../list-view/price-view'
import { MODULE_PRICE_READS } from '../list-view/module-price-reads'
import { seedBuylistQuotes } from '../list-view/buylist-quotes'
import { sellModeActive } from '../list-view/sell-mode'
import { cardPriceText, cardPricelessReason } from '../list-view/priceless'
import { useT } from '../ui/i18n'
import { LIST_TYPE_DISPLAY, listTypeTitle, type ListType } from '../list/list-type'
import { CardItem } from './CardItem'
import { CardModal } from '../list-view/CardModal'
import { finishName, rarityName } from '../list-view/printing-display'
import { SessionCacheContext } from '../list-view/session-cache'
import { TooltipOverlay } from '../ui/TooltipOverlay'
import { useTooltip } from '../ui/useTooltip'
import {
  CARD_SIZE_WIDTHS,
  groupHasEstimatedPrice,
  groupTotalPrice,
} from '../list-view/card-sorting'
import { listTypeEstimatesPrices } from '../pricing/price-summary'
import { addSelectionToTrade } from './useSelectionTrade'
import { PromptHostContext } from '../ui/prompt-host'
import { TradeBoardContext } from './trade-store'
import type { SelectionState } from '../list-view/useCardSelection'
import type { MetaEntry } from '../list-view/meta-entry'
import {
  type CombinedCardData,
  type ListRefKey,
  type LoadedListDetail,
  type NamedListRef,
  buildCombinedCards,
  listHref,
  listRefKey,
  mergeBakedBuylists,
  mergeSymbolMaps,
} from '../list-view/combined-list'
import { SiteBackendContext } from './site-backend'
import { SiteDataContext } from './site-data'
import { fetchListDetails } from '../list-view/list-detail'
import { cardMatchKey, findMatchKey, parseSearchLines, partitionSearch } from '../card/find-search'
import { enabledScopeRefs, missingListRefs, unionListRefs } from '../list-view/find-scope'
import { ListScopePicker } from '../list-view/ListScopePicker'
import { SiteSessionContext } from './site-session'
import { LoadBoundary } from '../ui/LoadBoundary'
import { settled } from '../ui/action'

/** Whether a search replaces the current results or merges into them. */
type SearchMode = 'replace' | 'add'

interface FindPageProps {
  currency: PriceCurrency
  useScryfallImgUrls: boolean
}

/** Nothing requested or loaded yet. */
const NO_LOADED_LISTS: readonly LoadedListDetail[] = Object.freeze([])

/** A run of matched cards sharing one source list, for the by-source results listing. */
interface FindResultGroup {
  kind: ListType
  slug: string
  name: string
  cards: CombinedCardData[]
}

export const FindPage: Component<FindPageProps> = (props) => {
  const sessionCache = useContext(SessionCacheContext)
  const backend = useContext(SiteBackendContext)
  const site = useContext(SiteDataContext)
  const t = useT()
  const prompts = useContext(PromptHostContext)
  const session = useContext(SiteSessionContext)
  const tradeBoard = useContext(TradeBoardContext)
  const [text, setText] = createSignal('')
  const [searched, setSearched] = createSignal(false)
  const [matchedKeys, setMatchedKeys] = createSignal<Set<string>>(new Set<string>())
  const [notFoundCount, setNotFoundCount] = createSignal(0)
  const [modalTile, setModalTile] = createSignal<CombinedCardData | null>(null)

  // Page-local multi-selection (a set of select-keys). Deliberately NOT backed by
  // the global selection store — picks here are scoped to this page only.
  const [selectedKeys, setSelectedKeys] = createSignal<Set<string>>(new Set<string>())

  // Search scope, stored as an exclusion set of `type:slug` keys so every list
  // is searched by default. Applied at search time — results from an earlier
  // search stay visible if their list is excluded afterwards.
  const [excluded, setExcluded] = createSignal<Set<ListRefKey>>(new Set<ListRefKey>())

  const { tooltip, tooltipPos, tooltipRef, setTooltip } = useTooltip()

  const enabledRefs = createMemo<NamedListRef[]>(() => enabledScopeRefs(excluded(), site.lists()))

  /** Every list any search so far has had in scope; grows, never shrinks. */
  const [requested, setRequested] = createSignal<readonly NamedListRef[]>([])

  // The details of every requested list, downloaded on search: only the lists
  // in scope, so a search restricted to one collection never downloads every
  // deck. The lists already loaded are kept and a widened scope downloads just
  // what is missing; a list whose download failed is missing too, and the next
  // search that has it in scope asks again. A download that adds no list (every
  // missing one failed again) answers the previous value itself, so nothing
  // downstream rebuilds. A superseded download, or one still out when the page
  // unmounts, is aborted.
  const loaded = createMemo((prev: readonly LoadedListDetail[] = NO_LOADED_LISTS) => {
    const connection = backend.connection()
    const missing = missingListRefs(
      prev.map((list) => list.ref),
      requested(),
    )
    if (missing.length === 0) return prev
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return fetchListDetails(connection, sessionCache, missing, controller.signal).then(
      (load): readonly LoadedListDetail[] =>
        load.lists.length === 0 ? prev : [...prev, ...load.lists],
    )
  })
  /** A download is out: the results on screen are the previous search's. */
  const searching = (): boolean => isPending(() => loaded())

  // The Card Kingdom price view (and sell mode, should it arrive here via the
  // global toggle) reads the quote store, which this page must fill itself —
  // it loads its list details directly rather than through a list page's
  // sell-mode hook. Idempotent: `seedBuylistQuotes` skips what the store holds.
  createEffect(
    () =>
      activeStore() === 'cardkingdom' || sellModeActive() ? mergeBakedBuylists(loaded()) : null,
    (baked) => {
      if (baked) seedBuylistQuotes(baked)
    },
  )

  const symbolMap = createMemo(() => mergeSymbolMaps(loaded()))

  // Every card across every loaded list, rebuilt reactively so prices follow the
  // header's store picker and in-session "Update Prices". Deliberately unfiltered by
  // the scope: earlier results must survive a list being excluded afterwards.
  const allCards = createMemo<CombinedCardData[]>(() => {
    return buildCombinedCards(
      MODULE_PRICE_READS,
      sessionCache.overlaid(),
      loaded(),
      props.currency,
      props.useScryfallImgUrls,
    )
  })

  const matchedCards = createMemo<CombinedCardData[]>(() => {
    const keys = matchedKeys()
    if (keys.size === 0) return []
    return allCards().filter((c) => keys.has(c.selectKey))
  })

  const resultGroups = createMemo<FindResultGroup[]>(() => {
    const index = new Map<string, FindResultGroup>()
    const out: FindResultGroup[] = []
    for (const c of matchedCards()) {
      const key = listRefKey({ type: c.sourceKind, slug: c.sourceSlug })
      let group = index.get(key)
      if (!group) {
        group = { kind: c.sourceKind, slug: c.sourceSlug, name: c.sourceName, cards: [] }
        index.set(key, group)
        out.push(group)
      }
      group.cards.push(c)
    }
    return out
  })

  // Ends a search's wait for its download when the page unmounts.
  const unmounted = new AbortController()
  onCleanup(() => unmounted.abort())
  // Set while a search runs, so a second click cannot start a second one (a
  // read of `searching` lags the click that started the download).
  let running = false

  const runSearch = async (mode: SearchMode): Promise<void> => {
    if (running) return
    running = true
    try {
      const lines = parseSearchLines(text())
      // One scope snapshot for the whole run: a checkbox flipped while the lists
      // download must not widen the search past what was actually loaded.
      const refs = enabledRefs()
      const scope = new Set(refs.map(listRefKey))
      const before = requested()
      const next = setRequested((prev) => unionListRefs(prev, refs))
      if (next === before) {
        // Nothing new to request, but a list in scope whose download failed
        // is still missing: ask again, reading as pending until it answers.
        const unloaded = missingListRefs(
          loaded().map((list) => list.ref),
          refs,
        )
        if (unloaded.length > 0) {
          affects(loaded)
          void refresh(loaded)
        }
      }
      // Waits for the download the write (or the retry) started. The cards are
      // the reactive build, so prices follow the header's store picker. Only
      // cards from lists in the snapshotted scope are searchable.
      const built = await settled(allCards, unmounted.signal)
      const cards = built.filter((c) =>
        scope.has(listRefKey({ type: c.sourceKind, slug: c.sourceSlug })),
      )
      const querySet = new Set(lines.map(findMatchKey).filter((k) => k.length > 0))
      const matched = cards.filter((c) => querySet.has(cardMatchKey(c)))
      const presentKeys = new Set(matched.map(cardMatchKey))
      const { notFound } = partitionSearch(lines, presentKeys)
      const newKeys = matched.map((c) => c.selectKey)
      const resultingKeys =
        mode === 'add' ? new Set([...matchedKeys(), ...newKeys]) : new Set(newKeys)
      setMatchedKeys(resultingKeys)
      // Drop any page-local selections for cards no longer in the results.
      setSelectedKeys((prev) => new Set([...prev].filter((k) => resultingKeys.has(k))))
      // Leave only the unmatched names behind for the user to revise or re-search.
      setText(notFound.join('\n'))
      setNotFoundCount(notFound.length)
      setSearched(true)
    } catch (error) {
      // The page unmounted while the lists downloaded: nothing is left to show.
      // Anything else is logged, not rethrown: a click handler has no caller.
      if (unmounted.signal.aborted) return
      console.error(error)
    } finally {
      running = false
    }
  }

  // ----- Page-local selection -----

  const isSelected = (key: string): boolean => selectedKeys().has(key)

  const toggleSelect = (key: string): void => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const groupState = (group: FindResultGroup): SelectionState => {
    const selected = group.cards.filter((c) => isSelected(c.selectKey)).length
    if (selected === 0) return 'none'
    return selected === group.cards.length ? 'all' : 'partial'
  }

  // Toggle every card in a source-list group: clear them all if all are selected,
  // otherwise select the whole group (filling a partial group up to full).
  const toggleGroup = (group: FindResultGroup): void => {
    const allSelected = groupState(group) === 'all'
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (const c of group.cards) {
        if (allSelected) next.delete(c.selectKey)
        else next.add(c.selectKey)
      }
      return next
    })
  }

  const selectedCards = createMemo<CombinedCardData[]>(() =>
    matchedCards().filter((c) => isSelected(c.selectKey)),
  )
  const selectedCopies = createMemo(() => selectedCards().reduce((sum, c) => sum + c.quantity, 0))
  const allSelected = createMemo(
    () => matchedCards().length > 0 && selectedCards().length === matchedCards().length,
  )

  const selectAll = (): void => {
    setSelectedKeys(new Set(matchedCards().map((c) => c.selectKey)))
  }

  const addSelectedToTrade = async (): Promise<void> => {
    const tiles = selectedCards().map((c) => c.selectedTile)
    setSelectedKeys(new Set<string>())
    await addSelectionToTrade(tradeBoard, prompts, tiles, {
      useScryfallImgUrls: props.useScryfallImgUrls,
    })
  }

  const viewSelectedAsList = (): void => {
    const keys = selectedKeys()
    const usedLists = new Set(
      selectedCards().map((c) => listRefKey({ type: c.sourceKind, slug: c.sourceSlug })),
    )
    const subset = loaded().filter((l) => usedLists.has(listRefKey(l.ref)))
    session.showSearchResults({ loaded: subset, matchedKeys: new Set(keys) })
    window.location.hash = '#/search-results'
  }

  const canSearch = createMemo(
    () => parseSearchLines(text()).length > 0 && enabledRefs().length > 0 && !searching(),
  )
  const matchedCount = createMemo(() => matchedCards().reduce((sum, c) => sum + c.quantity, 0))

  const modalMeta = createMemo((): MetaEntry[] | undefined => {
    const card = modalTile()
    if (!card) return undefined
    const tile = card.selectedTile
    const parts: MetaEntry[] = [
      ...(pricesEnabled()
        ? [{ label: 'price', value: cardPriceText(t, card, card.price, props.currency) }]
        : []),
      { label: 'list', value: card.sourceName },
    ]
    if (card.hasPrinting && tile.set) {
      parts.push({ label: 'set', value: `${tile.set.toUpperCase()}:${tile.collectorNumber}` })
    }
    if (tile.finish) parts.push({ label: 'finish', value: finishName(t, tile.finish) })
    if (tile.condition) parts.push({ label: 'condition', value: tile.condition })
    if (card.card) parts.push({ label: 'rarity', value: rarityName(t, card.card.rarity) })
    return parts
  })

  const renderRow = (c: CombinedCardData): JSX.Element => (
    <CardItem
      name={c.name}
      quantity={c.quantity}
      card={c.card}
      customArt={c.customArt}
      priceless={cardPricelessReason(c)}
      symbolMap={symbolMap()}
      viewMode="list"
      hideCount={c.quantity <= 1}
      useScryfallImgUrls={props.useScryfallImgUrls}
      onCardClick={() => setModalTile(c)}
      onTooltipEnter={(src, sideways) => setTooltip({ src, sideways })}
      onTooltipLeave={() => setTooltip(null)}
      collectionFinish={c.selectedTile.finish}
      collectionCondition={c.selectedTile.condition}
      collectionSetCN={
        c.hasPrinting && c.selectedTile.set
          ? `${c.selectedTile.set.toUpperCase()}:${c.selectedTile.collectorNumber}`
          : undefined
      }
      anyPrinting={!c.hasPrinting}
      collectionPrice={c.price}
      currency={props.currency}
      selectable
      selectState={isSelected(c.selectKey) ? 'all' : 'none'}
      onToggleSelect={() => toggleSelect(c.selectKey)}
    />
  )

  return (
    <div class="page-container find-page">
      <div class="page-header">
        <div>
          <h1 class="page-title">{t('site.find.title')}</h1>
          <p class="page-stats">{t('site.find.subtitle')}</p>
        </div>
      </div>

      <textarea
        class="find-input"
        placeholder={t('site.find.placeholder')}
        rows={8}
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
      />

      <ListScopePicker
        lists={site.lists}
        excluded={excluded}
        setExcluded={setExcluded}
        label={t('site.find.scopeLabel')}
      />

      <div class="find-controls">
        <button
          type="button"
          class="btn btn-export"
          disabled={!canSearch()}
          onClick={() => void runSearch('replace')}
        >
          {searching() ? t('site.find.searching') : t('site.find.search')}
        </button>
        <Show when={searched()}>
          <button
            type="button"
            class="btn btn-secondary"
            disabled={!canSearch()}
            onClick={() => void runSearch('add')}
          >
            {t('site.find.addCards')}
          </button>
        </Show>
      </div>

      <Show when={searched() && notFoundCount() > 0}>
        <div class="find-warning" role="status">
          {t('site.find.notFound', { count: notFoundCount() })}
        </div>
      </Show>

      {/* The results' reads never pend on a first load (the details start as an
          empty list); the boundary is for an unexpected throw. */}
      <LoadBoundary>
        <Show when={searched()}>
          <Show
            when={matchedCards().length > 0}
            fallback={<div class="find-empty">{t('site.find.noMatches')}</div>}
          >
            <p class="find-summary">
              {t('site.find.summary', {
                cards: t('domain.count.cards', { count: matchedCount() }),
                lists: t('domain.count.lists', { count: resultGroups().length }),
              })}
            </p>

            {/* While a search downloads, a selection change would be held until it
                lands (it feeds the held results), so the selection controls and the
                results take no input meanwhile. */}
            <div
              class={['find-selection-bar', { 'is-pending': searching() }]}
              role="status"
              inert={searching()}
            >
              <span class="find-selection-count">
                {t('site.find.selected', { count: selectedCopies() })}
              </span>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={allSelected()}
                onClick={selectAll}
              >
                {t('site.find.selectAll')}
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={selectedCards().length === 0}
                onClick={() => void addSelectedToTrade()}
              >
                {t('site.find.addSelectedToTrade')}
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={selectedCards().length === 0}
                onClick={viewSelectedAsList}
              >
                {t('site.find.viewSelectedAsList')}
              </button>
              <button
                type="button"
                class="btn btn-secondary"
                disabled={selectedCards().length === 0}
                onClick={() => setSelectedKeys(new Set<string>())}
              >
                {t('site.find.clearSelection')}
              </button>
            </div>

            <div
              class={['find-results', 'card-sections', 'view-list', { 'is-pending': searching() }]}
              inert={searching()}
              style={{ '--card-width': `${CARD_SIZE_WIDTHS.medium}px` }}
            >
              <For each={resultGroups()}>
                {(group) => {
                  const state = createMemo<SelectionState>(() => groupState(group))
                  return (
                    <div data-section={group.name}>
                      <div class="section-divider find-result-divider">
                        <button
                          type="button"
                          class={[
                            'card-select-checkbox card-select-checkbox--list',
                            {
                              selected: state() === 'all',
                              partial: state() === 'partial',
                            },
                          ]}
                          aria-pressed={
                            state() === 'all' ? 'true' : state() === 'partial' ? 'mixed' : 'false'
                          }
                          aria-label={t('site.find.selectGroupAria', { name: group.name })}
                          onClick={() => toggleGroup(group)}
                        >
                          <span class="card-select-check" aria-hidden="true">
                            {state() === 'partial' ? '–' : '✓'}
                          </span>
                        </button>
                        <h2>
                          <a class="combined-source-name" href={listHref(group.kind, group.slug)}>
                            {group.name}
                          </a>
                        </h2>
                        <span class="find-result-kind">
                          <span aria-hidden="true">{LIST_TYPE_DISPLAY[group.kind].icon}</span>{' '}
                          {listTypeTitle(group.kind)}
                        </span>
                        <span class="section-count">
                          {group.cards.reduce((sum, c) => sum + c.quantity, 0)}
                        </span>
                        <Show when={pricesEnabled()}>
                          <span class="section-price">
                            <TotalPrice
                              amount={groupTotalPrice(group.cards)}
                              currency={props.currency}
                              estimated={
                                listTypeEstimatesPrices(group.kind) &&
                                groupHasEstimatedPrice(group.cards)
                              }
                            />
                          </span>
                        </Show>
                      </div>
                      <div class="binder-grid">
                        <For each={group.cards}>{(c) => renderRow(c)}</For>
                      </div>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>
        </Show>
      </LoadBoundary>

      {/* List-view hover tooltip */}
      <TooltipOverlay tooltip={tooltip()} pos={tooltipPos()} tooltipRef={tooltipRef} />

      <CardModal
        open={Boolean(modalTile())}
        card={modalTile()?.card ?? null}
        customArt={modalTile()?.customArt}
        hasCustomArt={modalTile()?.hasCustomArt}
        cardName={modalTile()?.name ?? null}
        symbolMap={symbolMap()}
        useScryfallImgUrls={props.useScryfallImgUrls}
        currency={props.currency}
        printings={modalTile()?.printings ?? []}
        onClose={() => setModalTile(null)}
        meta={modalMeta()}
        note={modalTile()?.selectedTile.note}
        tags={modalTile()?.tags}
      />
    </div>
  )
}
