import type { LineCombine } from '../../../changes/deck-combine'
import type { UnnumberedLines } from '../../../list/numbered-lines'
import {
  listIdentityKey,
  entryListKey,
  isListIdentityKey,
  type ListIdentityKey,
  type ListInfo,
} from '../../../list/list-identity'
import {
  type Accessor,
  action,
  createDeferred,
  createMemo,
  createOptimistic,
  createSignal,
  latest,
  onCleanup,
  onFlush,
  useContext,
} from 'solid-js'
import type { ScryfallCard } from '../../../scryfall/types'
import { compareData, compareDisplay } from '../../../i18n/collate'
import type { CardIndexResponse } from '../../api/card-index'
import { createChangeId } from '../../../changes/change-event'
import { joinSentences, saveNoticeSentences } from '../../../editor/save-notices'
import { t } from '../../../i18n/t'
import { apiMessage } from '../../../api/result'
import type { ApiActionMessage } from '../../../api/result'
import type { MoveCommitItem, MoveCommitResponse } from '../../api/move'
import type { MovePhysicalCard } from '../../../card/card-index-types'
import {
  type PendingMove,
  type MoveDestPrinting,
  type TileTarget,
  type TileAvailability,
  type CardGroup,
  overlayDeck,
  overlayCollection,
  overlayWanted,
  reconcilePendingMoves,
  groupCards,
  indexCopies,
  backedMoves,
  tileCopies,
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
import { ListWritesContext } from '../list-writes'

/**
 * What a committed batch of moves did, held as **data** rather than as the
 * sentence reporting it, so the banner relabels on a language switch.
 */
export type MoveCommitStatus = {
  moved: number
  skipped: number
  /** Card names whose categories the move dropped with the list's last line of that name. */
  prunedCategories: readonly string[]
  /** Identical deck lines the move combined on the lists it wrote. */
  linesCombined: readonly LineCombine[]
}

/**
 * The commit banner's sentence, in the active locale. The same channel the
 * editor's save tail and the CLI's `move` report: combined lines and
 * pruned categories ride after the count. Call it in JSX so it tracks the locale.
 */
export function moveStatusText(status: MoveCommitStatus): string {
  const moved = t('admin.api.move.moved', { count: status.moved })
  return joinSentences([
    status.skipped > 0 ? t('admin.move.movedSkipped', { moved, count: status.skipped }) : moved,
    ...saveNoticeSentences({
      linesCombined: status.linesCombined,
      prunedCategories: status.prunedCategories,
    }),
  ])
}

/**
 * The page's state. `lists`, `viewedList` and everything derived from the card
 * index pend until the index has loaded; `viewedData` and `cardData` also pend
 * while the viewed list loads, so they are read only inside that list's boundary.
 * `pending`, `pendingCount` and `droppedCount` read the card index: inside its
 * boundary. `queuedCount` reads the stored queue alone, for what sits outside.
 */
export type UseMoveSessionResult = {
  /** The last commit's failure, held unrendered; render with `useApiText()` so a language switch relabels it. */
  error: Accessor<ApiActionMessage | null>
  /** The last commit's outcome, held as data; render it with {@link moveStatusText}. */
  status: Accessor<MoveCommitStatus | null>
  /** True while a save is out (the Save button's label). */
  saving: Accessor<boolean>
  /** True while a save or a re-read of the lists is out: the queue is locked until it has answered. */
  locked: Accessor<boolean>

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
  /** The viewed list's lines its file has not numbered yet, for a selection made on its page. */
  viewedUnnumbered: Accessor<UnnumberedLines | undefined>
  /** Looked-up cards for the search view's hover previews (never pends). */
  searchCards: Accessor<Record<string, ScryfallCard | null>>

  /** The queued moves the card index still backs: what is shown and sent. */
  pending: Accessor<PendingMove[]>
  pendingCount: Accessor<number>
  /** How many moves are queued, backed or not (the navigation guard, Discard). */
  queuedCount: Accessor<number>
  /** Queued moves the card index no longer backs: held back from the view and the save. */
  droppedCount: Accessor<number>

  /** Lists eligible as destinations for a card currently in `fromId` (dest filter + not self). */
  destinationsFor: (fromId: ListIdentityKey) => ListInfo[]
  sourceEnabled: (id: ListIdentityKey) => boolean
  destEnabled: (id: ListIdentityKey) => boolean
  toggleSource: (id: ListIdentityKey) => void
  toggleDest: (id: ListIdentityKey) => void
  setAllSources: (on: boolean) => void
  setAllDests: (on: boolean) => void

  /** How many copies of `target` in `sourceList` can still be moved, and how many are on a line that cannot be split. */
  availableToMove: (sourceList: ListInfo, target: TileTarget) => TileAvailability
  /** Say why no copy of `cardName` was offered: its line cannot be split into copies. */
  reportUnsplit: (cardName: string) => void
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
    contentHash: move.source.contentHash,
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

  // The queue as the user built it. What is shown and sent is the part the
  // card index still backs, judged again whenever the index lands.
  const [queue, setQueue] = createSignal<PendingMove[]>([])
  const copies = createMemo(() => indexCopies(index()))
  const pending = createMemo(() => backedMoves(queue(), copies()), { equals: sameItems })
  const queuedCount = (): number => queue().length
  const droppedCount = createMemo(() => queue().length - pending().length)
  const [viewedListId, setViewedListId] = createSignal<ListIdentityKey | null>(null)
  const [search, setSearchSignal] = createSignal('')
  const [committed, setCommitted] = createSignal<MoveCommitStatus | null>(null)
  const notice = createNotice()
  const [rereading, setRereading] = createOptimistic(false)
  const locked = (): boolean => notice.busy() || rereading()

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

  const viewedUnnumbered = (): UnnumberedLines | undefined => viewedBase()?.unnumbered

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

  /**
   * Cards the viewed list's own data may not cover: moved cards and search
   * hits. Named from the stored queue, not the moves the index backs, so the
   * lookups below read the index only through the search.
   */
  const previewNames = createMemo(
    () =>
      [
        ...new Set([...queue().map((m) => m.source.name), ...searchResults().map((g) => g.name)]),
      ].sort(compareData),
    { equals: sameItems },
  )

  // Deferred with a placeholder so the previews may lag without holding or
  // suspending the page: typing in the search box updates the results at once.
  // A deferred source must never reject (its readers would see `undefined` after
  // a retry); this one's lookups cannot: each is caught in `loadPrintings`, and
  // the chain ends in a catch that logs and answers no cards. It can throw the
  // card index's error, though: with a search of two or more characters,
  // `previewNames` reads `searchResults`, which reads the index, so a failed
  // re-read (a failed save's, or one after a header action) throws here. That is
  // harmless: every reader (the search rows' previews, `cardData`) sits inside
  // the index's boundary, which shows the load failure in their place, and Try
  // again re-reads the index, after which this recomputes from it (pinned by
  // the Move Cards test "a search survives a failed save and a failed re-read").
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
  const availableToMove = (sourceList: ListInfo, target: TileTarget): TileAvailability => {
    const tile = tileCopies({ pending: pending(), copies: copies(), sourceList, target })
    return {
      available: tile.named.length + tile.chain.length,
      unsplit: tile.unsplit,
    }
  }

  const reportUnsplit = (cardName: string): void => {
    if (locked()) return
    setCommitted(null)
    notice.failWith(apiMessage('admin.moveCards.unsplitLine', { name: cardName }))
  }

  const requestMove = (
    sourceList: ListInfo,
    target: TileTarget,
    count: number,
    dest: ListInfo,
    override?: MoveDestPrinting,
  ) => {
    if (locked()) return
    const view = copies()
    setQueue((current) =>
      reconcilePendingMoves({
        pending: backedMoves(current, view),
        copies: view,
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

  // The queue is locked while a save or a re-read is out: the server commits
  // what was sent. A change to the queue drops what the index no longer backs.
  const removePending = (id: string) => {
    if (locked()) return
    const view = copies()
    setQueue((current) => backedMoves(current, view).filter((m) => m.id !== id))
  }
  const discardAll = () => {
    if (locked()) return
    setQueue([])
  }

  // The queue, the badge and the overlaid view stay as they are until the
  // server has answered and both re-reads have settled; then they change in one
  // frame. On a failure the error shows and the lists are read again (the
  // server may have written before it failed): a queued move they no longer
  // back leaves the view and the next save.
  const saveMoves = action(function* (moves: PendingMove[]) {
    notice.begin()
    let result: MoveCommitResponse
    try {
      result = yield* call(api.commitMoves(moves.map(toCommitItem)))
    } catch (error) {
      notice.fail(error, apiMessage('admin.move.saveFailed', { reason: errorText(error) }))
      yield reloaded(index, viewedBase)
      return
    }
    yield reloaded(index, viewedBase)
    // Removed by id: what the server committed is what was sent.
    const sent = new Set(moves.map((move) => move.id))
    setQueue((current) => current.filter((move) => !sent.has(move.id)))
    setCommitted({
      moved: result.moved,
      skipped: result.skipped,
      prunedCategories: result.prunedCategories ?? [],
      linesCombined: result.linesCombined ?? [],
    })
  })

  const commit = (): void => {
    const moves = pending()
    if (moves.length === 0 || locked()) return
    void saveMoves(moves)
  }

  // A list was written from outside the page (the header's bulk actions): read
  // the index and the viewed list again; the queue is judged against them.
  const rereadLists = action(function* () {
    setRereading(true)
    yield reloaded(index, viewedBase)
  })
  const writes = useContext(ListWritesContext)
  // In the body: the registration must exist before the page settles. The
  // queue holds no unsaved work a write could strand (it is judged against the
  // index as re-read), but a save of its own must answer before another write.
  onCleanup(
    writes.register({
      blocksWriteTo: () => (notice.busy() ? 'saving' : null),
      changed: () => onFlush(() => void rereadLists()),
    }),
  )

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
    locked,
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
    viewedUnnumbered,
    searchCards: () => extraCardData().cards,
    pending,
    pendingCount,
    queuedCount,
    droppedCount,
    destinationsFor,
    sourceEnabled,
    destEnabled,
    toggleSource,
    toggleDest,
    setAllSources,
    setAllDests,
    availableToMove,
    reportUnsplit,
    requestMove,
    removePending,
    discardAll,
    commit,
  }
}
