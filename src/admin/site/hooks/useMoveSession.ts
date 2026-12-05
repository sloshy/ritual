import {
  listIdentityKey,
  entryListKey,
  isListIdentityKey,
  type ListIdentityKey,
  type ListInfo,
} from '../../../list/list-identity'
import { type Accessor, action, createDeferred, createMemo, createSignal, latest } from 'solid-js'
import type { ScryfallCard } from '../../../scryfall/types'
import { compareData, compareDisplay } from '../../../i18n/collate'
import type { CardIndexResponse } from '../../api/card-index'
import { createChangeId } from '../../../changes/change-event'
import { joinSentences, saveNoticeSentences } from '../../../editor/save-notices'
import type { DroppedNote } from '../../../list/move-staging'
import { t } from '../../../i18n/t'
import { apiMessage } from '../../../api/result'
import type { ApiActionMessage } from '../../../api/result'
import type { MoveCommitItem, MoveCommitResponse } from '../../api/move'
import type { MovePhysicalCard } from '../../../card/card-index-types'
import {
  type PendingMove,
  type MoveDestPrinting,
  type TileTarget,
  type CardGroup,
  overlayDeck,
  overlayCollection,
  overlayWanted,
  matchesTile,
  pendingMatchesTile,
  reconcilePendingMoves,
  groupCards,
} from '../move-overlay'
import {
  matchesNameTerms,
  normalizeCardName,
  normalizeForSearch,
  rankNameMatches,
  splitNameTerms,
} from '../../../card/term-match'
import { call, reloaded } from '../../../ui/action'
import { sameItems } from '../../../ui/equals'
import * as api from '../api'
import type { MoveCardData, MoveListDetail, RichListData } from '../api'
import { errorText } from '../api-client'
import { createNotice } from '../notice'
import { EMPTY_CARD_DATA, indexPrintingsByName, mergeCardData } from '../move-card-data'

/**
 * What a committed batch of moves did, held as **data** rather than as the
 * sentence reporting it, so the banner relabels on a language switch.
 */
export type MoveCommitStatus = {
  moved: number
  skipped: number
  droppedNotes: readonly DroppedNote[]
  /** Card names whose categories the move dropped with the list's last line of that name. */
  prunedCategories: readonly string[]
}

/**
 * The commit banner's sentence, in the active locale. The same channel the
 * editor's save tail and the CLI's `move` report: dropped notes and pruned
 * categories ride after the count. Call it in JSX so it tracks the locale.
 */
export function moveStatusText(status: MoveCommitStatus): string {
  const moved = t('admin.api.move.moved', { count: status.moved })
  return joinSentences([
    status.skipped > 0 ? t('admin.move.movedSkipped', { moved, count: status.skipped }) : moved,
    ...saveNoticeSentences({
      droppedNotes: status.droppedNotes,
      prunedCategories: status.prunedCategories,
    }),
  ])
}

/**
 * The page's state. `lists`, `viewedList` and everything derived from the card
 * index pend until the index has loaded; `viewedData` and `cardData` also pend
 * while the viewed list loads, so they are read only inside that list's boundary.
 */
export type UseMoveSessionResult = {
  /** The last commit's failure, held unrendered; render with `useApiText()` so a language switch relabels it. */
  error: Accessor<ApiActionMessage | null>
  /** The last commit's outcome, held as data; render it with {@link moveStatusText}. */
  status: Accessor<MoveCommitStatus | null>
  /** True while a save is out: the queue is locked until it has answered. */
  saving: Accessor<boolean>

  lists: Accessor<ListInfo[]>
  /**
   * The id of the list on screen, null before one is picked. It lags a new pick
   * until that list's load lands, and searching does not clear it.
   */
  viewedListId: Accessor<ListIdentityKey | null>
  /** The picker's value: the id as last picked, ahead of the load it started. */
  viewedListIdNow: Accessor<ListIdentityKey | null>
  selectList: (id: ListIdentityKey | null) => void
  viewedList: Accessor<ListInfo | null>
  /** The viewed list with the queued moves applied, for the standard list view. */
  viewedData: Accessor<RichListData | null>

  search: Accessor<string>
  setSearch: (q: string) => void
  searchResults: Accessor<CardGroup[]>

  /** The viewed list's display data plus the looked-up printings; pends while the viewed list loads. */
  cardData: Accessor<MoveCardData>
  /** Looked-up cards for the search view's hover previews (never pends). */
  searchCards: Accessor<Record<string, ScryfallCard | null>>

  pending: Accessor<PendingMove[]>
  pendingCount: Accessor<number>

  /** Lists eligible as destinations for a card currently in `fromId` (dest filter + not self). */
  destinationsFor: (fromId: ListIdentityKey) => ListInfo[]
  sourceEnabled: (id: ListIdentityKey) => boolean
  destEnabled: (id: ListIdentityKey) => boolean
  toggleSource: (id: ListIdentityKey) => void
  toggleDest: (id: ListIdentityKey) => void
  setAllSources: (on: boolean) => void
  setAllDests: (on: boolean) => void

  /** How many copies of `target` in `sourceList` can still be moved (excludes already-queued). */
  availableToMove: (sourceList: ListInfo, target: TileTarget) => number
  requestMove: (
    sourceList: ListInfo,
    target: TileTarget,
    count: number,
    dest: ListInfo,
    override?: MoveDestPrinting,
  ) => void
  removePending: (id: string) => void
  discardAll: () => void
  /** Save the queued moves; does nothing while a save is out or the queue is empty. */
  commit: () => void
}

const SOURCES_KEY = 'ritual:admin:move:disabled-sources'
const DESTS_KEY = 'ritual:admin:move:disabled-dests'

function loadDisabled(key: string): Set<ListIdentityKey> {
  if (typeof localStorage === 'undefined') return new Set()
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((v): v is ListIdentityKey => typeof v === 'string' && isListIdentityKey(v))
        : [],
    )
  } catch {
    return new Set()
  }
}

function persistDisabled(key: string, value: Set<ListIdentityKey>): void {
  if (typeof localStorage === 'undefined') return
  localStorage.setItem(key, JSON.stringify([...value]))
}

/** The same list under the same name: a re-read index does not reload or remount the viewed list. */
function sameViewedList(a: ListInfo | null, b: ListInfo | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return listIdentityKey(a) === listIdentityKey(b) && a.name === b.name
}

/** The request body item for one queued move, typed against the route's request. */
function toCommitItem(move: PendingMove): MoveCommitItem {
  return {
    cardKey: move.cardKey,
    name: move.source.name,
    toListType: move.to.listType,
    toSlug: move.to.slug,
    set: move.dest.set,
    collectorNumber: move.dest.collectorNumber,
    finish: move.dest.finish,
    condition: move.dest.condition,
  }
}

export function useMoveSession(): UseMoveSessionResult {
  const index = createMemo((): Promise<CardIndexResponse> => api.cardIndex())
  const lists = (): ListInfo[] => index().lists
  const allCards = (): MovePhysicalCard[] => index().cards

  const [pending, setPending] = createSignal<PendingMove[]>([])
  const [viewedListId, setViewedListId] = createSignal<ListIdentityKey | null>(null)
  const [search, setSearchSignal] = createSignal('')
  const [committed, setCommitted] = createSignal<MoveCommitStatus | null>(null)
  const notice = createNotice()

  const [disabledSources, setDisabledSources] = createSignal<Set<ListIdentityKey>>(
    loadDisabled(SOURCES_KEY),
  )
  const [disabledDests, setDisabledDests] = createSignal<Set<ListIdentityKey>>(
    loadDisabled(DESTS_KEY),
  )

  const viewedList = createMemo(
    (): ListInfo | null => {
      const id = viewedListId()
      return id ? (lists().find((l) => listIdentityKey(l) === id) ?? null) : null
    },
    { equals: sameViewedList },
  )

  /** The viewed list as the server stores it, before any pending move is applied. */
  const viewedBase = createMemo((): Promise<MoveListDetail> | null => {
    const list = viewedList()
    return list ? api.listDetail(list) : null
  })

  const viewedData = createMemo((): RichListData | null => {
    const list = viewedList()
    const detail = viewedBase()
    if (!list || !detail) return null
    const id = listIdentityKey(list)
    const base = detail.list
    if (base.type === 'deck') {
      return { type: 'deck', deck: overlayDeck(base.deck, pending(), id) }
    }
    if (base.type === 'collection') {
      return {
        type: 'collection',
        entries: overlayCollection(base.entries, pending(), id),
        sectionOrder: base.sectionOrder,
      }
    }
    return {
      type: 'wanted',
      entries: overlayWanted(base.entries, pending(), id),
      sectionOrder: base.sectionOrder,
    }
  })

  const pendingKeys = createMemo(() => new Set(pending().map((m) => m.cardKey)))

  // ── Filters ────────────────────────────────────────────────────────────────
  const sourceEnabled = (id: ListIdentityKey) => !disabledSources().has(id)
  const destEnabled = (id: ListIdentityKey) => !disabledDests().has(id)

  const searchResults = createMemo<CardGroup[]>(() => {
    const query = search().trim()
    if (normalizeForSearch(query).length < 2) return []
    // Term matching, as everywhere else cards are searched by name: "in tre"
    // finds "In the Trenches". Alphabetical only breaks equally close matches.
    // A query that is all punctuation leaves no terms, and no term matches
    // everything — so it searches for nothing rather than for every card.
    const terms = splitNameTerms(query)
    if (terms.length === 0) return []
    const keys = pendingKeys()
    const matches = allCards().filter(
      (c) =>
        sourceEnabled(entryListKey(c)) &&
        !keys.has(c.key) &&
        matchesNameTerms(normalizeCardName(c.name), terms),
    )
    const groups = groupCards(matches).sort((a, b) => compareDisplay(a.name, b.name))
    return rankNameMatches(groups, query, (group) => group.name)
  })

  // ── Card display data ──────────────────────────────────────────────────────
  // Printings looked up by name, once per page mount (a commit changes no card's
  // printings); a failed lookup is cached as no printings, so the card renders
  // name-only.
  const printingsCache = new Map<string, Promise<ScryfallCard[]>>()
  const loadPrintings = (name: string): Promise<ScryfallCard[]> => {
    const cached = printingsCache.get(name)
    if (cached !== undefined) return cached
    const loading = api.cardPrintings(name).catch((): ScryfallCard[] => [])
    printingsCache.set(name, loading)
    return loading
  }

  /** Cards the viewed list's own data may not cover: moved cards and search hits. */
  const previewNames = createMemo(
    () =>
      [
        ...new Set([...pending().map((m) => m.source.name), ...searchResults().map((g) => g.name)]),
      ].sort(compareData),
    { equals: sameItems },
  )

  // Deferred with a placeholder so the previews may lag without holding or
  // suspending the page: typing in the search box updates the results at once.
  // A deferred source must never reject (its readers would see `undefined` after
  // a retry); this one cannot: each lookup is caught in `loadPrintings`, and the
  // chain ends in a catch that logs and answers no cards.
  const extraCardData = createDeferred(
    (): MoveCardData | Promise<MoveCardData> => {
      const names = previewNames()
      if (names.length === 0) return EMPTY_CARD_DATA
      return Promise.all(
        names.map((name) => loadPrintings(name).then((printings) => ({ name, printings }))),
      )
        .then(indexPrintingsByName)
        .catch((error: unknown) => {
          console.error(error)
          return EMPTY_CARD_DATA
        })
    },
    { loadingValue: EMPTY_CARD_DATA },
  )

  // Reads `viewedBase`: only inside the viewed list's boundary. The list's own
  // data wins over a looked-up printing of the same key.
  const cardData = createMemo((): MoveCardData =>
    mergeCardData(viewedBase()?.cardData ?? EMPTY_CARD_DATA, extraCardData()),
  )

  const toggle = (
    get: Accessor<Set<ListIdentityKey>>,
    setSig: (v: Set<ListIdentityKey>) => void,
    storageKey: string,
    id: ListIdentityKey,
  ) => {
    const next = new Set(get())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSig(next)
    persistDisabled(storageKey, next)
  }
  const toggleSource = (id: ListIdentityKey) =>
    toggle(disabledSources, setDisabledSources, SOURCES_KEY, id)
  const toggleDest = (id: ListIdentityKey) => toggle(disabledDests, setDisabledDests, DESTS_KEY, id)

  const setAllSources = (onState: boolean) => {
    const next = onState ? new Set<ListIdentityKey>() : new Set(lists().map(listIdentityKey))
    setDisabledSources(next)
    persistDisabled(SOURCES_KEY, next)
  }
  const setAllDests = (onState: boolean) => {
    const next = onState ? new Set<ListIdentityKey>() : new Set(lists().map(listIdentityKey))
    setDisabledDests(next)
    persistDisabled(DESTS_KEY, next)
  }

  const destinationsFor = (fromId: ListIdentityKey): ListInfo[] =>
    lists().filter((l) => listIdentityKey(l) !== fromId && destEnabled(listIdentityKey(l)))

  // ── Moving ───────────────────────────────────────────────────────────────────
  const availableToMove = (sourceList: ListInfo, target: TileTarget): number => {
    const sourceId = listIdentityKey(sourceList)
    const keys = pendingKeys()
    const native = allCards().filter(
      (c) => entryListKey(c) === sourceId && matchesTile(c, target) && !keys.has(c.key),
    ).length
    const chain = pending().filter(
      (m) => listIdentityKey(m.to) === sourceId && pendingMatchesTile(m, target),
    ).length
    return native + chain
  }

  const requestMove = (
    sourceList: ListInfo,
    target: TileTarget,
    count: number,
    dest: ListInfo,
    override?: MoveDestPrinting,
  ) => {
    if (notice.busy()) return
    const cards = allCards()
    setPending((current) =>
      reconcilePendingMoves({
        pending: current,
        allCards: cards,
        sourceList,
        target,
        count,
        dest,
        override,
        newId: createChangeId,
      }),
    )
    setCommitted(null)
    notice.clear()
  }

  // The queue is locked while a save is out: the server commits what was sent.
  const removePending = (id: string) => {
    if (notice.busy()) return
    setPending((current) => current.filter((m) => m.id !== id))
  }
  const discardAll = () => {
    if (notice.busy()) return
    setPending([])
  }

  // The queue, the badge and the overlaid view stay as they are until the
  // server has answered and both re-reads have settled; then they change in one
  // frame. On a failure nothing moves and the error shows.
  const saveMoves = action(function* (moves: PendingMove[]) {
    notice.begin()
    let result: MoveCommitResponse
    try {
      result = yield* call(api.commitMoves(moves.map(toCommitItem)))
    } catch (error) {
      notice.fail(error, apiMessage('admin.move.saveFailed', { reason: errorText(error) }))
      return
    }
    yield reloaded(index, viewedBase)
    // Removed by id: what the server committed is what was sent.
    const sent = new Set(moves.map((move) => move.id))
    setPending((current) => current.filter((move) => !sent.has(move.id)))
    setCommitted({
      moved: result.moved,
      skipped: result.skipped,
      droppedNotes: result.droppedNotes,
      prunedCategories: result.prunedCategories ?? [],
    })
  })

  const commit = (): void => {
    const moves = pending()
    if (moves.length === 0 || notice.busy()) return
    void saveMoves(moves)
  }

  const selectList = (id: ListIdentityKey | null) => {
    setViewedListId(id)
    if (id) setSearchSignal('')
  }
  const setSearch = (q: string) => setSearchSignal(q)
  const pendingCount = createMemo(() => pending().length)

  return {
    error: notice.error,
    status: () => (notice.busy() ? null : committed()),
    saving: notice.busy,
    lists,
    viewedListId,
    viewedListIdNow: () => latest(viewedListId),
    selectList,
    viewedList,
    viewedData,
    search,
    setSearch,
    searchResults,
    cardData,
    searchCards: () => extraCardData().cards,
    pending,
    pendingCount,
    destinationsFor,
    sourceEnabled,
    destEnabled,
    toggleSource,
    toggleDest,
    setAllSources,
    setAllDests,
    availableToMove,
    requestMove,
    removePending,
    discardAll,
    commit,
  }
}
