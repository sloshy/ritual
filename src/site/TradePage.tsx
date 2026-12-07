import type { Component } from 'solid-js'
import {
  action,
  createEffect,
  createMemo,
  createOptimistic,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  until,
  useContext,
} from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import type { Finish } from '../card/finish-condition'
import type { PriceCurrency } from '../pricing/price-currency'
import { normalizeCardName } from '../card/term-match'
import { useT } from '../ui/i18n'
import { tIn, type TranslateFn } from '../i18n/t'
import { formatUnitList } from '../i18n/format'
import { listTypeNoun, listTypeSingularTitle } from '../list/list-type'
import { appliedLocaleTag, currentLocale } from '../i18n/runtime'
import { formatPrice } from '../pricing/price-currency'
import type { TradeCardEntry, TradeCardSource } from '../list/site-data'
import { TradeColumn } from './TradeColumn'
import type { AutocompleteItem, TradeColumnMode, TradeColumnModeControl } from './TradeColumn'
import { TradePrintingPicker } from './TradePrintingPicker'
import { useTradeData } from './useTradeData'
import { FailedListsNote } from './FailedListsNote'
import type { TradeSearchEntry } from './trade-entries'
import { MIN_AUTOCOMPLETE_LENGTH, useCardSearch } from './useCardSearch'
import { encodeTradeToParams, hasTradeParams, TRADE_HASH, TRADE_PARAMS } from './trade-url-encode'
import { decodeTradeFromParams, type DecodedTrade } from './trade-url-decode'
import type { TradeDecodeWarning } from './trade-url-decode'
import { hasSpecificPrinting } from '../card/card-printing'
import { batchFetchScryfall } from './scryfall-collection'
import { batchFetchApiPrices } from './api-prices'
import { isApiActive, type DataConnection } from '../list-view/api-base'
import { SiteBackendContext } from './site-backend'
import { cardLookupSource } from './card-lookup'
import { printingKey } from '../card/printing-key'
import type { TradeSortBy, TradeSortState } from './trade-sort'
import { TooltipOverlay } from '../ui/TooltipOverlay'
import { useTooltip } from '../ui/useTooltip'
import type { UseTooltipResult } from '../ui/useTooltip'
import { tradeCount, tradeTotal, withUpdatedCards } from './trade-board'
import { TradeBoardContext, type TradeSideName } from './trade-store'
import { useStuck } from './useStuck'
import { call } from '../ui/action'
import { useDebounced } from '../ui/debounce'
import { isAbortError } from '../util/errors'
import { searchDebounceOverride } from '../config/search-debounce'
import { LoadingNote } from '../ui/LoadingNote'
import { ViewAddressContext } from './routing'

/**
 * The card-name search box's debounce. Its own, not the configured
 * `searchDebounceMs` (that key is the add-card dialog's); only the e2e
 * override applies to it too.
 */
const AUTOCOMPLETE_DEBOUNCE_MS = 300

/**
 * Render one decode warning with the component's reactive translator. The
 * list-type nouns and the ID list read the locale through the module-level
 * helpers, which track it too, so the whole warning relabels on a switch.
 */
function formatDecodeWarning(t: TranslateFn, w: TradeDecodeWarning): string {
  switch (w.kind) {
    case 'unknown-source':
      return t('site.trade.unknownSource', {
        sourceKind: listTypeSingularTitle(w.sourceKind),
        sourceName: w.sourceName,
      })
    case 'unknown-card-ids':
      return t('site.trade.unknownCardIds', {
        count: w.ids.length,
        ids: formatUnitList(currentLocale(), w.ids.map(String)),
        sourceKind: listTypeNoun(w.sourceKind),
        sourceName: w.sourceName,
      })
    case 'unknown-scryfall-id':
      return t('site.trade.unknownScryfallId', { id: w.sfId })
    case 'malformed-token':
      return t('site.trade.malformedToken', { token: w.token })
  }
}

/** The full link for a trade page hash, for the clipboard. */
function tradeUrl(hash: string): string {
  return `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`
}

/**
 * Fresh copies of the rows' printings. Live backend: by name through the
 * API's batch price endpoint, keyed back by id. Static: id-batched Scryfall.
 */
async function fetchUpdatedCards(
  connection: DataConnection,
  entries: readonly TradeCardEntry[],
): Promise<Map<string, ScryfallCard>> {
  if (isApiActive(connection.base)) {
    const names = new Set<string>()
    for (const c of entries) if (c.scryfallCard) names.add(c.scryfallCard.name)
    const cards = await batchFetchApiPrices(connection, [...names])
    return new Map(cards.map((card) => [card.id, card]))
  }
  const ids = new Set<string>()
  for (const c of entries) if (c.scryfallCard) ids.add(c.scryfallCard.id)
  return batchFetchScryfall([...ids])
}

/** What "Update prices" did: how many printings it refreshed, or that it got none. */
type PriceUpdateOutcome = { kind: 'updated'; count: number } | { kind: 'failed' }

interface PickerState {
  cardName: string
  side: TradeSideName
  source: TradeCardSource
  sourceName: string
  /**
   * The list entry being added, when the pick comes from one. Everything the
   * row needs beyond the chosen printing (condition, note, quantity cap, card
   * IDs) is carried through from here rather than re-spelled field by field.
   */
  entry?: TradeSearchEntry
  /** Original-array index of the row being edited; absent when adding a new row. */
  editIndex?: number
  /** The edited row's finish, which the picker starts on (an added entry's is on `entry`). */
  finish?: Finish
  /** `set:collectorNumber` keys a wanted list asks for, marked in the picker. */
  desiredPrintings?: string[]
}

interface TradePageProps {
  useScryfallImgUrls?: boolean
  currency: PriceCurrency
}

export const TradePage: Component<TradePageProps> = (props) => {
  const t = useT()
  const backend = useContext(SiteBackendContext)
  const board = useContext(TradeBoardContext)
  const address = useContext(ViewAddressContext)

  // The trade this page's link carries. The page is built per followed link,
  // so it is read once.
  const sharedTradeParams = new URLSearchParams(address.query())
  const linkCarriesTrade = hasTradeParams(sharedTradeParams)
  // True while this page's link is still to be applied: its lists are loading.
  // The add controls are locked meanwhile, because the link's rows replace the board's.
  const [applyingLink, setApplyingLink] = createSignal(linkCarriesTrade)
  const linkNeedsDecks = sharedTradeParams.has(TRADE_PARAMS.leftDeck)

  const [leftSort, setLeftSort] = createSignal<TradeSortState>({ by: 'name', reverse: false })
  const [leftQuery, setLeftQuery] = createSignal('')
  const [includeDecks, setIncludeDecks] = createSignal(false)
  const tradeData = useTradeData({ includeDecks, linkNeedsDecks })

  const [rightSort, setRightSort] = createSignal<TradeSortState>({ by: 'name', reverse: false })
  const [rightQuery, setRightQuery] = createSignal('')
  const [scryfallMode, setScryfallMode] = createSignal(false)

  /**
   * What the right column's search box covers. A live backend answers card
   * search from its own card cache, which holds every card — not just the ones
   * your lists mention — so the column searches the wanted lists and that cache
   * together and drops the Scryfall toggle, whose only purpose was reaching
   * cards no list holds. Without a backend the toggle stays and switches between
   * the wanted lists and Scryfall. Reactive on `backend.active`, so a remote backend
   * that degrades mid-session hands the toggle back.
   */
  const rightMode = createMemo((): TradeColumnMode => {
    if (backend.active()) return 'wanted-cache'
    return scryfallMode() ? 'scryfall' : 'wanted'
  })

  /** True while the right column's query is also sent to the card-search backend. */
  const rightSearchesCards = createMemo(() => rightMode() !== 'wanted')

  const [picker, setPicker] = createSignal<PickerState | null>(null)

  // The committed card-search term: the right column's text, debounced.
  const [cardQuery, setCardQuery] = createSignal('')
  const commitCardQuery = useDebounced(
    setCardQuery,
    () => searchDebounceOverride() ?? AUTOCOMPLETE_DEBOUNCE_MS,
  )
  const clearCardQuery = (): void => {
    commitCardQuery.cancel()
    setCardQuery('')
  }
  const cardSearch = useCardSearch({
    query: () => (rightSearchesCards() ? cardQuery() : ''),
    printingsOf: () => picker()?.cardName ?? null,
  })

  const [activePane, setActivePane] = createSignal<TradeSideName>('left')
  const tooltip: UseTooltipResult = useTooltip()
  const [decodeWarnings, setDecodeWarnings] = createSignal<TradeDecodeWarning[]>([])
  type CopyToast = { message: string; x: number; y: number }
  const [copyToast, setCopyToast] = createSignal<CopyToast | null>(null)
  let copyToastTimer: ReturnType<typeof setTimeout> | null = null
  let copyButtonRef: HTMLButtonElement | undefined
  let updatePricesButtonRef: HTMLButtonElement | undefined
  const [resetConfirmOpen, setResetConfirmOpen] = createSignal(false)
  const { stuck: primaryToolbarStuck, sentinelRef: primaryToolbarSentinelRef } = useStuck()

  onCleanup(() => {
    if (copyToastTimer !== null) clearTimeout(copyToastTimer)
  })

  // A row's price derives from its card in the shown currency, so a currency
  // switch reprices the totals without rewriting the board.
  const leftTotal = createMemo(() => tradeTotal(board.left.cards(), props.currency))
  const rightTotal = createMemo(() => tradeTotal(board.right.cards(), props.currency))
  const leftCount = createMemo(() => tradeCount(board.left.cards()))
  const rightCount = createMemo(() => tradeCount(board.right.cards()))
  const balance = createMemo(() => rightTotal() - leftTotal())
  const balanceTone = createMemo((): 'positive' | 'negative' | 'neutral' => {
    const b = balance()
    if (Math.abs(b) < 0.01) return 'neutral'
    return b > 0 ? 'positive' : 'negative'
  })

  const leftAutocompleteItems = createMemo((): AutocompleteItem[] => {
    const q = leftQuery()
    if (q.length < 2) return []
    return tradeData
      .searchLeft(q)
      .filter((entry) => !board.left.has(entry))
      .map((entry): AutocompleteItem => ({ kind: 'local', entry }))
  })

  // Wanted-list matches lead: they carry a source, printing and price, and are
  // ready the moment they're typed. Card-search names follow once they land.
  // A card both halves know about is listed twice on purpose — the wanted row
  // adds the copy that list asked for, the card-search row any other printing.
  const rightAutocompleteItems = createMemo((): AutocompleteItem[] => {
    const mode = rightMode()
    const wanted =
      mode === 'scryfall'
        ? []
        : tradeData
            .searchWanted(rightQuery())
            .filter((entry) => !board.right.has(entry))
            .map((entry): AutocompleteItem => ({ kind: 'local', entry }))
    const cards = rightSearchesCards()
      ? cardSearch.names().map((name): AutocompleteItem => ({ kind: 'search', name }))
      : []
    return [...wanted, ...cards]
  })

  const leftAutocompleteLoading = createMemo(
    () => tradeData.collections.busy() || (includeDecks() && tradeData.decks.busy()),
  )

  const rightAutocompleteLoading = createMemo(() => {
    const wanted = rightMode() !== 'scryfall' && tradeData.wanted.busy()
    return wanted || (rightSearchesCards() && cardSearch.namesBusy())
  })

  const handleScryfallModeChange = () => {
    setScryfallMode((prev) => !prev)
    clearCardQuery()
    setRightQuery('')
  }

  const rightModeControl = createMemo((): TradeColumnModeControl => {
    if (rightMode() === 'wanted-cache') {
      return { kind: 'note', text: t('site.trade.cacheNote') }
    }
    return {
      kind: 'toggle',
      label: t('site.trade.searchScryfall'),
      active: scryfallMode(),
      onChange: handleScryfallModeChange,
    }
  })

  const handleLeftSearchInput = (q: string) => {
    setLeftQuery(q)
  }

  const handleRightSearchInput = (q: string) => {
    setRightQuery(q)
    if (!rightSearchesCards()) return
    // A text too short to search clears the suggestions at once, so the old
    // term's names are never offered (nor taken by Enter) under a new text.
    if (q.trim().length < MIN_AUTOCOMPLETE_LENGTH) clearCardQuery()
    else commitCardQuery(q)
  }

  const handleLeftSelect = (item: AutocompleteItem) => {
    if (applyingLink()) return
    if (item.kind !== 'local') return
    const entry = item.entry
    if (entry.sourceKind === 'deck' && !hasSpecificPrinting(entry)) {
      setPicker({
        cardName: entry.name,
        side: 'left',
        source: 'deck',
        sourceName: entry.sourceName,
        entry,
      })
      return
    }
    // Guarded: a keep-labeled collection entry confirms once before adding.
    // (Deck entries reach here too, but never carry labels, so they pass through.)
    void board.addToLeftGuarded(entry)
  }

  /** Every printing any wanted list asks for under this card name. */
  const desiredPrintingsFor = (nameKey: string): string[] => {
    const keys = new Set<string>()
    for (const entry of tradeData.wanted.value()) {
      if (entry.nameKey !== nameKey) continue
      if (hasSpecificPrinting(entry)) keys.add(printingKey(entry.set, entry.collectorNumber))
    }
    return [...keys]
  }

  const handleRightSelect = (item: AutocompleteItem) => {
    if (applyingLink()) return
    if (item.kind === 'local') {
      // A wanted list records the printing you'd *like*, not the one being
      // offered, so it never picks for you — the picker opens with whatever the
      // list asked for marked, and the trader confirms what's actually on offer.
      const entry = item.entry
      setPicker({
        cardName: entry.name,
        side: 'right',
        source: 'wanted',
        sourceName: entry.sourceName,
        entry,
        desiredPrintings: desiredPrintingsFor(entry.nameKey),
      })
    } else {
      // A bare card name belongs to no list of yours: it becomes a Scryfall-sourced
      // row (encoded by Scryfall ID in the trade URL) whichever backend found it.
      setPicker({
        cardName: item.name,
        side: 'right',
        source: 'scryfall',
        sourceName: cardLookupSource(backend.connection()),
      })
    }
  }

  const handlePickerSelect = (printing: ScryfallCard, finish: Finish) => {
    const p = picker()
    if (!p) return
    const side = board[p.side]

    if (p.editIndex !== undefined) {
      side.setCards((prev) =>
        prev.map((c, i) =>
          i === p.editIndex
            ? {
                ...c,
                name: printing.name,
                set: printing.set.toLowerCase(),
                collectorNumber: printing.collector_number,
                finish,
                scryfallCard: printing,
                // Re-picking the printing does not make a proxy real, nor undo a
                // copy's custom art: the row keeps both labels and art.
                price: undefined,
              }
            : c,
        ),
      )
    } else if (p.entry) {
      // Route through the side's add so the card-ID-based deduplication cap is
      // enforced, and so the entry's own condition/note reach the row — they
      // take part in the dedup, and a note is what keeps two otherwise
      // identical wanted entries apart.
      const searchEntry: TradeSearchEntry = {
        ...p.entry,
        name: printing.name,
        nameKey: normalizeCardName(printing.name),
        set: printing.set.toLowerCase(),
        collectorNumber: printing.collector_number,
        finish,
        scryfallCard: printing,
        editable: true,
      }
      // Unguarded on purpose: the left picker only ever opens for name-only
      // *deck* entries, which never carry labels — the keep guard is a
      // collection concern handled in handleLeftSelect.
      side.add(searchEntry)
    } else {
      // Belongs to no list — add directly, no source cap.
      side.setCards((prev) => [
        ...prev,
        {
          name: printing.name,
          set: printing.set.toLowerCase(),
          collectorNumber: printing.collector_number,
          finish,
          scryfallCard: printing,
          source: p.source,
          sourceName: p.sourceName,
          qty: 1,
          editable: true,
        },
      ])
    }

    if (p.editIndex === undefined) {
      if (p.side === 'left') setLeftQuery('')
      else setRightQuery('')
    }
    setPicker(null)
    clearCardQuery()
  }

  const setSortFor = (side: TradeSideName) => (side === 'left' ? setLeftSort : setRightSort)

  const handleSort = (side: TradeSideName, by: TradeSortBy) => {
    setSortFor(side)((prev) => ({ by, reverse: prev.by === by ? prev.reverse : false }))
  }

  const handleRemove = (side: TradeSideName, card: TradeCardEntry) => {
    board[side].setCards((prev) => prev.filter((c) => c !== card))
    handleTooltipLeave()
  }

  const openEditPicker = (side: TradeSideName, card: TradeCardEntry) => {
    if (!card.editable) return
    const cards = board[side].cards()
    const editIndex = cards.indexOf(card)
    if (editIndex < 0) return
    setPicker({
      cardName: card.name,
      side,
      source: card.source,
      sourceName: card.sourceName,
      editIndex,
      finish: card.finish,
      // Re-editing a wanted row marks the same printings the add path did.
      desiredPrintings:
        card.source === 'wanted' ? desiredPrintingsFor(normalizeCardName(card.name)) : undefined,
    })
  }

  const clampQty = (card: TradeCardEntry, delta: number): number => {
    const cap = card.maxQty ?? Infinity
    return Math.min(cap, Math.max(1, card.qty + delta))
  }

  const handleUpdateQty = (side: TradeSideName, card: TradeCardEntry, delta: number) => {
    board[side].setCards((prev) =>
      prev.map((c) => (c === card ? { ...c, qty: clampQty(c, delta) } : c)),
    )
  }

  const handleTooltipEnter = (src: string, sideways: boolean) => {
    tooltip.setTooltip({ src, sideways })
  }

  const handleTooltipLeave = () => {
    tooltip.setTooltip(null)
  }

  // Ends the shared link's wait with the page, and on a Reset.
  const linkWait = new AbortController()
  onCleanup(() => linkWait.abort())

  const handleResetRequest = () => {
    if (board.left.cards().length === 0 && board.right.cards().length === 0) {
      // An empty board has nothing to confirm; a link still being applied is
      // dropped at once.
      if (applyingLink()) handleResetConfirm()
      return
    }
    setResetConfirmOpen(true)
  }

  const handleResetConfirm = () => {
    board.left.setCards([])
    board.right.setCards([])
    board.releaseLink()
    linkWait.abort()
    setApplyingLink(false)
    address.replace(() => TRADE_HASH)
    setResetConfirmOpen(false)
  }

  createEffect(resetConfirmOpen, (open) => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setResetConfirmOpen(false)
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  })

  const showToast = (message: string, anchor?: HTMLElement) => {
    const rect = anchor?.getBoundingClientRect()
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
    const y = rect ? rect.top - 6 : 24
    setCopyToast({ message, x, y })
    if (copyToastTimer !== null) clearTimeout(copyToastTimer)
    copyToastTimer = setTimeout(() => {
      setCopyToast(null)
      copyToastTimer = null
    }, 5000)
  }

  const handleCopyLink = () => {
    const params = encodeTradeToParams(board.left.cards(), board.right.cards())
    const hash = params.toString().length > 0 ? `${TRADE_HASH}?${params.toString()}` : TRADE_HASH
    // The board already holds this link's trade: coming back to it applies
    // nothing. Claimed only when the address took the link.
    if (address.replace(() => hash)) board.claimLink(params.toString())
    void navigator.clipboard.writeText(tradeUrl(hash)).then(
      () => showToast(t('site.trade.linkCopied'), copyButtonRef),
      () => showToast(t('site.trade.linkCopyFailed'), copyButtonRef),
    )
  }

  // "Update prices": fresh copies of the rows' printings. The rows' prices
  // derive from their cards, so swapping the cards in reprices them. The
  // writes come after the request, in the updater form, so rows added or
  // removed meanwhile are kept as they are.
  const [updatingPrices, setUpdatingPrices] = createOptimistic(false)
  const updatePrices = action(function* (
    entries: readonly TradeCardEntry[],
    connection: DataConnection,
  ) {
    setUpdatingPrices(true)
    const updated = yield* call(fetchUpdatedCards(connection, entries))
    if (updated.size === 0) return { kind: 'failed' } satisfies PriceUpdateOutcome
    board.left.setCards((prev) => withUpdatedCards(prev, updated))
    board.right.setCards((prev) => withUpdatedCards(prev, updated))
    return { kind: 'updated', count: updated.size } satisfies PriceUpdateOutcome
  })
  // A second click while a request is out does nothing. A plain flag, set
  // here and cleared when the request settles: a read of the optimistic flag
  // lags its write by a frame.
  let updateInFlight = false
  const handleUpdatePrices = (): void => {
    if (updateInFlight) return
    const entries = [...board.left.cards(), ...board.right.cards()]
    if (!entries.some((c) => c.scryfallCard)) {
      showToast(t('site.trade.noCardsToUpdate'), updatePricesButtonRef)
      return
    }
    updateInFlight = true
    // The toast is shown once the action has settled: written inside it, it
    // would be held with the action and its timer would start early.
    void updatePrices(entries, backend.connection())
      .then(
        (outcome: PriceUpdateOutcome) =>
          showToast(
            outcome.kind === 'updated'
              ? t('site.trade.pricesUpdated', { count: outcome.count })
              : t('site.trade.priceUpdateFailed'),
            updatePricesButtonRef,
          ),
        () => showToast(t('site.trade.priceUpdateFailed'), updatePricesButtonRef),
      )
      .finally(() => {
        updateInFlight = false
      })
  }

  // A shared link's trade, applied once its lists' entries have loaded: a
  // plain continuation (nothing is saved, nothing is optimistic). The wait
  // starts a microtask after settle and ends with the page. The connection is
  // read when the link decodes, so a backend that degraded meanwhile is not
  // asked. The board applies a link once: a remount with the same link in the
  // address bar (Back from a list) keeps what was added since, while a board
  // with no rows takes the link again (its lists may have failed to load the
  // first time). An applied link replaces both sides, a side it names no rows
  // for included. A decode that lands after the page went away, or after a
  // Reset, applies nothing. The three writes land in one frame.
  const linkKey = sharedTradeParams.toString()
  const applySharedTrade = (decoded: DecodedTrade): void => {
    if (linkWait.signal.aborted) return
    const boardEmpty = board.left.cards().length === 0 && board.right.cards().length === 0
    if (!board.claimLink(linkKey) && !boardEmpty) return
    // The link's trade is the whole board: a side it has no rows for is emptied.
    board.left.setCards(decoded.left)
    board.right.setCards(decoded.right)
    if (decoded.warnings.length > 0) setDecodeWarnings(decoded.warnings)
  }
  onSettled(() => {
    if (!linkCarriesTrade) return
    void Promise.resolve()
      .then(() =>
        until(
          () =>
            tradeData.collections.loaded() &&
            tradeData.wanted.loaded() &&
            (!linkNeedsDecks || tradeData.decks.loaded()),
          { signal: linkWait.signal },
        ),
      )
      .then(() =>
        decodeTradeFromParams(backend.connection(), sharedTradeParams, {
          collectionEntries: tradeData.collections.value(),
          deckEntries: linkNeedsDecks ? tradeData.decks.value() : [],
          wantedEntries: tradeData.wanted.value(),
        }),
      )
      .then(applySharedTrade)
      .catch((error: unknown) => {
        if (isAbortError(error)) return
        console.error(tIn(appliedLocaleTag(), 'site.trade.sharedLinkFailedLog'), error)
      })
      .finally(() => setApplyingLink(false))
  })

  return (
    <div class="trade-page">
      <div class="page-header">
        <h1 class="page-title">{t('site.trade.title')}</h1>
      </div>

      <div ref={primaryToolbarSentinelRef} aria-hidden="true" class="toolbar-sentinel" />
      <div class={['primary-toolbar', { 'is-stuck': primaryToolbarStuck() }]}>
        <div class="primary-toolbar-left">
          <button
            ref={updatePricesButtonRef}
            class="btn btn-primary"
            onClick={handleUpdatePrices}
            disabled={updatingPrices()}
          >
            {updatingPrices() ? t('site.trade.updatingPrices') : t('site.trade.updatePrices')}
          </button>
          <button class="btn btn-secondary" onClick={handleResetRequest}>
            {t('site.trade.reset')}
          </button>
          <span class="primary-toolbar-sep" />
          <button ref={copyButtonRef} class="btn btn-secondary" onClick={handleCopyLink}>
            {t('site.trade.copyLink')}
          </button>
        </div>
        <div class="primary-toolbar-right">
          <span class="trade-summary-side">
            <span class="trade-summary-count">
              {t('domain.count.cards', { count: leftCount() })}
            </span>
            <span style={{ color: 'var(--text-dim)' }}>·</span>
            <span class="trade-summary-price">{formatPrice(leftTotal(), props.currency)}</span>
          </span>
          <span class="primary-toolbar-arrow">→</span>
          <span class="trade-summary-side">
            <span class="trade-summary-price">{formatPrice(rightTotal(), props.currency)}</span>
            <span style={{ color: 'var(--text-dim)' }}>·</span>
            <span class="trade-summary-count">
              {t('domain.count.cards', { count: rightCount() })}
            </span>
          </span>
          <span class="primary-toolbar-sep" />
          <span class="primary-toolbar-balance">
            <span class="trade-summary-balance-label">{t('site.trade.difference')}</span>
            <span class={['trade-summary-balance-value', balanceTone()]}>
              {balance() >= 0 ? '+' : '−'}
              {formatPrice(Math.abs(balance()), props.currency)}
            </span>
          </span>
        </div>
      </div>

      <Show when={decodeWarnings().length > 0}>
        <div class="trade-decode-warnings" role="status" aria-live="polite">
          <div class="trade-decode-warnings-head">
            <strong>{t('site.trade.decodeWarningsHead')}</strong>
            <button
              class="trade-decode-warnings-dismiss"
              onClick={() => setDecodeWarnings([])}
              aria-label={t('site.trade.dismissWarnings')}
            >
              ×
            </button>
          </div>
          <ul class="trade-decode-warnings-list">
            <For each={decodeWarnings()}>{(w) => <li>{formatDecodeWarning(t, w)}</li>}</For>
          </ul>
        </div>
      </Show>

      <div class="col-toggle">
        <button class={{ active: activePane() === 'left' }} onClick={() => setActivePane('left')}>
          {t('site.trade.offering')}
          <span class="col-toggle-meta">
            {leftCount()} · {formatPrice(leftTotal(), props.currency)}
          </span>
        </button>
        <button class={{ active: activePane() === 'right' }} onClick={() => setActivePane('right')}>
          {t('site.trade.receiving')}
          <span class="col-toggle-meta">
            {rightCount()} · {formatPrice(rightTotal(), props.currency)}
          </span>
        </button>
      </div>

      <Show when={applyingLink()}>
        <LoadingNote>{t('site.trade.applyingLink')}</LoadingNote>
      </Show>
      <FailedListsNote lists={tradeData.failed()} />

      <div class="trade-columns">
        <TradeColumn
          side="left"
          cards={board.left.cards()}
          sort={leftSort()}
          currency={props.currency}
          useScryfallImgUrls={props.useScryfallImgUrls}
          onSortChange={(by) => handleSort('left', by)}
          onReverseToggle={() => setLeftSort((prev) => ({ ...prev, reverse: !prev.reverse }))}
          onRemove={(card) => handleRemove('left', card)}
          onUpdateQty={(card, delta) => handleUpdateQty('left', card, delta)}
          onEdit={(card) => openEditPicker('left', card)}
          searchQuery={leftQuery()}
          onSearchInput={handleLeftSearchInput}
          autocompleteItems={leftAutocompleteItems()}
          autocompleteLoading={leftAutocompleteLoading()}
          onAutocompleteSelect={handleLeftSelect}
          mode={includeDecks() ? 'collection-decks' : 'collection'}
          modeControl={{
            kind: 'toggle',
            label: t('site.trade.includeDecks'),
            active: includeDecks(),
            onChange: () => setIncludeDecks((prev) => !prev),
          }}
          hidden={activePane() === 'right'}
          addLocked={applyingLink()}
          onTooltipEnter={handleTooltipEnter}
          onTooltipLeave={handleTooltipLeave}
        />
        <TradeColumn
          side="right"
          cards={board.right.cards()}
          sort={rightSort()}
          currency={props.currency}
          useScryfallImgUrls={props.useScryfallImgUrls}
          onSortChange={(by) => handleSort('right', by)}
          onReverseToggle={() => setRightSort((prev) => ({ ...prev, reverse: !prev.reverse }))}
          onRemove={(card) => handleRemove('right', card)}
          onUpdateQty={(card, delta) => handleUpdateQty('right', card, delta)}
          onEdit={(card) => openEditPicker('right', card)}
          searchQuery={rightQuery()}
          onSearchInput={handleRightSearchInput}
          autocompleteItems={rightAutocompleteItems()}
          autocompleteLoading={rightAutocompleteLoading()}
          onAutocompleteSelect={handleRightSelect}
          mode={rightMode()}
          modeControl={rightModeControl()}
          hidden={activePane() === 'left'}
          addLocked={applyingLink()}
          onTooltipEnter={handleTooltipEnter}
          onTooltipLeave={handleTooltipLeave}
        />
      </div>

      <Show when={resetConfirmOpen()}>
        <div class="trade-picker-overlay" onClick={() => setResetConfirmOpen(false)}>
          <div
            class="trade-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="trade-reset-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="trade-reset-title" class="trade-confirm-title">
              {t('site.trade.clearTitle')}
            </h3>
            <p class="trade-confirm-message">{t('site.trade.clearMessage')}</p>
            <div class="trade-confirm-actions">
              <button class="btn btn-secondary" onClick={() => setResetConfirmOpen(false)}>
                {t('ui.dialog.cancel')}
              </button>
              <button class="btn btn-danger" onClick={handleResetConfirm}>
                {t('site.trade.clearConfirm')}
              </button>
            </div>
          </div>
        </div>
      </Show>

      <Show when={picker()}>
        {(p) => (
          <TradePrintingPicker
            cardName={p().cardName}
            printings={cardSearch.printings()}
            desiredPrintings={p().desiredPrintings}
            preferredFinish={p().entry?.finish ?? p().finish}
            loading={cardSearch.printingsBusy()}
            failure={cardSearch.printingsFailure()}
            useScryfallImgUrls={props.useScryfallImgUrls}
            currency={props.currency}
            onSelect={handlePickerSelect}
            onClose={() => setPicker(null)}
          />
        )}
      </Show>

      <TooltipOverlay
        tooltip={tooltip.tooltip()}
        pos={tooltip.tooltipPos()}
        tooltipRef={tooltip.tooltipRef}
        onImageError={() => tooltip.setTooltip(null)}
      />

      <Show when={copyToast()}>
        {(toast) => (
          <div class="trade-copy-toast" style={{ left: `${toast().x}px`, top: `${toast().y}px` }}>
            {toast().message}
          </div>
        )}
      </Show>
    </div>
  )
}
