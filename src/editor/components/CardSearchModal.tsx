import type { Component } from 'solid-js'
import {
  affects,
  createDeferred,
  createEffect,
  createMemo,
  createSignal,
  isPending,
  refresh,
  Show,
  For,
} from 'solid-js'
import { Modal } from '../../ui/Modal'
import {
  type Finish,
  type Condition,
  defaultPrintingFinish,
  printingFinishes,
} from '../../card/finish-condition'
import type { ScryfallCard } from '../../scryfall/types'
import { getCardImageUrl } from '../../card/card-image'
import type { EditorDefaults } from '../useEditorDefaults'
import type { AddCardExtras, AddCardFromSearch } from '../editor-config'
import type { CardLabelTarget } from '../../card/card-labels'
import {
  addCardLabelOverride,
  readAddCardArt,
  type AddCardOptionsConfig,
  type AddCardOptionsState,
} from './AddCardOptions'
import type { SearchProvider } from '../search-provider'
import { useDocumentKeydown } from '../../ui/useDocumentKeydown'
import { filterPrintingsByQuery } from '../../card/collector-query'
import { type KeyHint, KeyChips } from '../../ui/KeyHints'
import {
  type PrintingCellOffset,
  firstCellOfPage,
  pageOfPrinting,
  printingsPageStart,
  totalPrintingPages,
} from '../printing-pagination'
import { stepQuantity } from '../../ui/quantity'
import { useT, useTKey } from '../../ui/i18n'
import { appliedLocaleTag } from '../../i18n/runtime'
import { tIn } from '../../i18n/t'
import { settled } from '../../ui/action'
import { useDebounced } from '../../ui/debounce'
import { searchDebounceMs } from '../../config/search-debounce'
import { displayLanguage, storedLanguage, type CardLanguage } from '../../card/card-language'
import { defaultLanguage } from '../default-language'
import { dedupePrintingsByKey, printingLanguages } from '../../card/card-printing'
import { resolvePrintingLanguage } from '../../card/printing-language'
import { usePrintingQuotes } from '../../list-view/printing-quotes'
import {
  applySetFilter,
  getCheapestPrinting,
  resolveAutoOptions,
  type SetFilterResult,
} from '../card-search/add-resolution'
import type { CardSearchStep, LanguageNotice } from '../card-search/dialog-state'
import { keyHintsFor } from '../card-search/key-hints'
import { SearchStep } from './card-search/SearchStep'
import { PrintingStep, type PrintingsFailure } from './card-search/PrintingStep'
import { LanguageNoticeStep } from './card-search/LanguageNoticeStep'
import { FinishConditionStep, QUANTITY_STEPPER_ID } from './card-search/FinishConditionStep'

/** Shared so the gated-off accessor keeps one identity instead of a fresh array. */
const NO_PRINTINGS: readonly ScryfallCard[] = []

/** No suggestions: the dialog is closed, or the search is too short to ask. */
const NO_NAMES: readonly string[] = []

/** No card's printings: none is selected, or the dialog never opened. */
type PrintingsNone = { readonly state: 'none' }

/** One card's printings, as fetched. */
type PrintingsLoaded = {
  readonly state: 'loaded'
  /** The card the printings were asked for. */
  readonly name: string
  /**
   * Every fetched printing, one object per language under an `all_cards` cache.
   * Mutable in type only: the shared printing helpers (`dedupePrintingsByKey`,
   * `printingLanguages`, `resolvePrintingLanguage`) and the editor's
   * `addCardData` take `ScryfallCard[]`. Nothing here writes to it.
   */
  readonly all: ScryfallCard[]
}

/** One card's printings lookup failed; the step shows the failure with Try again. */
type PrintingsFailed = {
  readonly state: 'failed'
  readonly name: string
  readonly error: unknown
}

/**
 * The printings fetched for one card. A lookup that fails is a value, not a
 * thrown load: the printing step's key handlers read it.
 */
type PrintingsLoad = PrintingsNone | PrintingsLoaded | PrintingsFailed

const NO_LOAD: PrintingsNone = { state: 'none' }

/**
 * One grid row per physical printing, narrowed by the set-code default (which
 * falls back to every printing when none matches).
 */
function narrowPrintings(all: ScryfallCard[], sets: readonly string[]): SetFilterResult {
  // An `all_cards` cache returns one object per language for the same set:cn;
  // the dedupe prefers the English (default) object.
  return applySetFilter(dedupePrintingsByKey(all), sets)
}

/**
 * Which opening the dialog is showing: the host's `subject`, or `true` for a
 * host that only opens and closes it. Compared by identity.
 */
type OpeningKey = object | true

/**
 * What one opening of the dialog starts from, copied out of the props when it
 * opens, so a defaults change while it is open does not reset a choice.
 */
type AddCardSeed = {
  /** The opening this seed was read for (see {@link OpeningKey}). */
  key: OpeningKey
  /** The change-printing flow's card; null in the add flow. */
  initialCardName: string | null
  finish: Finish
  condition: Condition
}

type CardSearchModalProps = {
  open: boolean
  onClose: () => void
  onAddCard: AddCardFromSearch
  /** Backend resolving autocomplete + printings (admin API or Scryfall). */
  search: SearchProvider
  requirePrinting?: boolean
  /**
   * Defaults applied to printing filtering and finish/condition pre-selection.
   * The defaults' `kind` also drives whether condition is tracked at all
   * (wanted lists do not).
   */
  defaults: EditorDefaults
  /**
   * When set, the modal skips the card-search step and opens straight on the
   * printing selection for this card. Used by the "change printing" flow, which
   * reuses this dialog but already knows which card is being edited. In this mode
   * "← Back" from the printing step closes the modal (there is no search to
   * return to).
   */
  initialCardName?: string
  /**
   * The identity of what this opening is about, for a host that re-aims the
   * dialog without closing it (a bulk change-printing run moving to its next
   * card): a new object is a new opening and re-seeds the dialog, so the host
   * keeps the same object for the whole of one opening. A host that only opens
   * and closes the dialog omits it; every opening without a subject shares one
   * key, and only closing and reopening starts a new one.
   */
  subject?: object
  /**
   * Change-printing flow only: whether the targeted line already pins a printing.
   * When it does not, the dialog names itself "Set printing" — there is nothing
   * to change yet.
   */
  targetHasPrinting?: boolean
  /**
   * Offer the per-card add options (label override, custom art) alongside the
   * printing. Omitted in change-printing mode and wherever the dialog is reused
   * to pick a card rather than to add one — neither commits an `add`.
   */
  addOptions?: AddCardOptionsConfig
}

/** One stop in the finish/condition step's ↑/↓ walk. See {@link finishConditionGroups}. */
type FocusGroup = {
  /** The group's root, used to test whether it currently holds focus. */
  container: HTMLElement
  /** The element focused when the group is entered. */
  entry: HTMLElement
}

type PreviewCard = {
  name: string
  imageUrl: string
}

/**
 * Log a failed autocomplete request. It runs in a fetch continuation, so it
 * words the line from the applied locale (plain state).
 */
function logAutocompleteFailed(error: unknown): void {
  console.warn(tIn(appliedLocaleTag(), 'ui.addCard.autocompleteFailedLog'), error)
}

export const CardSearchModal: Component<CardSearchModalProps> = (props) => {
  const t = useT()
  // The footer hints are message keys held in a memo, resolved at render.
  const tKey = useTKey()

  // Derived: whether this list type tracks card condition. Wanted lists do not.
  const usesCondition = createMemo(() => props.defaults.kind !== 'wanted')

  // Pull the defaulted condition (if any). Encapsulates the kind narrowing so
  // it doesn't have to be repeated at each read site.
  const defaultCondition = (): Condition | undefined => {
    const d = props.defaults
    if (d.kind === 'wanted') return undefined
    return d.condition
  }

  // Whether the dialog is open, gated on its value: the change-printing host's
  // `open` expression re-evaluates on every write to its flow, and every
  // reactive read of "open" goes through this one.
  const isOpen = createMemo(() => props.open)
  // The opening on screen, null while closed. Gated on identity, so a
  // re-evaluated `subject` expression that gives the same answer resets nothing.
  const opening = createMemo((): OpeningKey | null => (isOpen() ? (props.subject ?? true) : null))

  const readSeed = (key: OpeningKey): AddCardSeed => {
    const name = props.initialCardName
    return {
      key,
      initialCardName: name !== undefined && name !== '' ? name : null,
      finish: props.defaults.finish ?? 'nonfoil',
      condition: defaultCondition() ?? 'NM',
    }
  }
  /**
   * The props this opening started from; null while closed. Read once per
   * opening: kept while the opening is the same, read again for a new one.
   */
  const seed = createMemo<AddCardSeed | null>((prev) => {
    const key = opening()
    if (key === null) return null
    return prev?.key === key ? prev : readSeed(key)
  })

  /**
   * The function of a writable derivation that starts afresh on each opening:
   * `fromSeed` while open; while closed, the last value, kept for the exit
   * animation (`closed` before the first opening). A kept `null` or
   * `undefined` reads as "never opened" and gives `closed`.
   */
  const perOpening =
    <T,>(fromSeed: (start: AddCardSeed) => T, closed: T) =>
    (prev?: T): T => {
      const current = seed()
      return current ? fromSeed(current) : (prev ?? closed)
    }

  const [step, setStep] = createSignal<CardSearchStep>(
    perOpening<CardSearchStep>(
      (start) => (start.initialCardName === null ? 'search' : 'printing'),
      'search',
    ),
  )

  /** Whether this opening of the dialog is a change-printing flow. See {@link isAddFlow}. */
  const changePrintingMode = createMemo<boolean>(
    perOpening<boolean>((start) => start.initialCardName !== null, false),
  )

  // Step 1: Search. `query` is what the input shows (a highlighted suggestion
  // fills it in), `typedQuery` what was typed, and `searchTerm` the typed text
  // the debounce has committed, which the suggestions are asked for.
  const [query, setQuery] = createSignal<string>(perOpening<string>(() => '', ''))
  const [typedQuery, setTypedQuery] = createSignal<string>(perOpening<string>(() => '', ''))
  const [searchTerm, setSearchTerm] = createSignal<string>(perOpening<string>(() => '', ''))
  const term = createMemo(() => searchTerm().trim())

  // While closed it keeps what it showed, so the dialog keeps its content as it
  // fades out. A failed request keeps the previous suggestions: the loader
  // never rejects.
  const results = createDeferred((prev: readonly string[] = NO_NAMES) => {
    if (!isOpen()) return prev
    const text = term()
    if (text.length < 2) return NO_NAMES
    return props.search.autocomplete(text).catch((error: unknown) => {
      logAutocompleteFailed(error)
      return prev
    })
  })

  // The highlight follows the suggestions (the first one, or none) and starts
  // afresh on each opening; the handlers move it.
  const [highlightedIndex, setHighlightedIndex] = createSignal<number>((prev) =>
    seed() ? (results().length > 0 ? 0 : -1) : (prev ?? -1),
  )

  // The debounced commit of what was typed. Committing the term already asked
  // for (a character typed and deleted inside the window) changes no
  // suggestion, so it brings back the highlight the typing cleared.
  const commitSearch = useDebounced((value: string) => {
    if (value.trim() === term()) {
      setHighlightedIndex((current) => (current === -1 && results().length > 0 ? 0 : current))
    }
    setSearchTerm(value)
  }, searchDebounceMs)
  // A debounced search belongs to the opening it was typed in: it is dropped
  // when the opening ends, so it cannot fire into the next one.
  createEffect(opening, () => () => commitSearch.cancel())

  const cardImageCache = new Map<string, string>()

  // The image beside the highlighted suggestion. A lookup that fails shows no
  // image and says nothing: the preview is decoration, and the printing step
  // reports a failed lookup of its own. The loader never rejects.
  const previewName = createMemo((): string | null =>
    isOpen() && step() === 'search' ? (results()[highlightedIndex()] ?? null) : null,
  )
  const previewCard = createDeferred((): PreviewCard | null | Promise<PreviewCard | null> => {
    const name = previewName()
    if (name === null) return null
    const cached = cardImageCache.get(name)
    if (cached) return { name, imageUrl: cached }
    return props.search.printings(name).then(
      (printings): PreviewCard | null => {
        const cheapest = printings.length > 0 ? getCheapestPrinting(printings) : undefined
        const imageUrl = cheapest ? getCardImageUrl(cheapest) : undefined
        if (!imageUrl) return null
        cardImageCache.set(name, imageUrl)
        return { name, imageUrl }
      },
      () => null,
    )
  })

  // Step 2: Printing selection. The grid shows one row per physical printing
  // (`printings`, deduped by set:cn); `allLanguagePrintings` keeps the full
  // fetched list — one object per language under an `all_cards` cache — for
  // language resolution and for handing to the card-data stores.
  const [selectedCardName, setSelectedCardName] = createSignal<string>(
    perOpening<string>((start) => start.initialCardName ?? '', ''),
  )
  // The fetch source, which the handlers act on: nothing while closed, so a
  // reopen for the same card has nothing to act on until its own answer lands.
  // A re-aim to a card of the same name asks nothing (neither `isOpen` nor the
  // name changes).
  const printingsLoad = createMemo((): PrintingsLoad | Promise<PrintingsLoad> => {
    if (!isOpen()) return NO_LOAD
    const name = selectedCardName()
    if (name === '') return NO_LOAD
    return props.search.printings(name).then(
      (all): PrintingsLoad => ({ state: 'loaded', name, all }),
      (error: unknown): PrintingsLoad => ({ state: 'failed', name, error }),
    )
  })
  /**
   * The load for the card now selected. While another card's load is still on
   * screen (the new card's is out), it reads as nothing loaded, so no handler
   * acts on the previous card's printings.
   */
  const currentLoad = (): PrintingsLoad => {
    const load = printingsLoad()
    return load.state !== 'none' && load.name === selectedCardName() ? load : NO_LOAD
  }
  /**
   * What the step renders: the current load while open; while closed, the last
   * one shown, so the dialog keeps its content as it fades out. Display only:
   * handlers read {@link currentLoad}.
   */
  const shownLoad = createMemo<PrintingsLoad>((prev) =>
    isOpen() ? currentLoad() : (prev ?? NO_LOAD),
  )
  const allLanguagePrintings = (): ScryfallCard[] => {
    const load = currentLoad()
    return load.state === 'loaded' ? load.all : []
  }
  const filtered = createMemo(() => {
    const load = shownLoad()
    return narrowPrintings(load.state === 'loaded' ? load.all : [], props.defaults.sets)
  })
  const printings = (): ScryfallCard[] => filtered().printings

  // Collector query narrowing the grid (`ds 12`, `mkm:123`) — the sites' twin
  // of the CLI's collector mode. Typed from anywhere in the step; the visible
  // input is never auto-focused so the arrow keys keep driving the grid.
  const [printingFilter, setPrintingFilter] = createSignal<string>(perOpening<string>(() => '', ''))
  // A query edit reshapes the whole grid, so the highlight and page restart at
  // the first remaining cell; so does each opening.
  const [printingHighlightIndex, setPrintingHighlightIndex] = createSignal<number>(() => {
    seed()
    printingFilter()
    return 0
  })
  const [printingsPage, setPrintingsPage] = createSignal<number>(() => {
    seed()
    printingFilter()
    return 0
  })

  // Step 2b: language notice — the picked printing does not exist in the
  // configured default language, so the user confirms the stamped language.
  const [languageNotice, setLanguageNotice] = createSignal<LanguageNotice | null>(
    perOpening<LanguageNotice | null>(() => null, null),
  )

  /** The grid's rows: the fetched printings narrowed by the collector query. */
  const visiblePrintings = createMemo(() => filterPrintingsByQuery(printingFilter(), printings()))

  // Card Kingdom quotes for the printings on offer. These come from
  // `/api/card-printings` and can be any card at all, so — unlike a list page's
  // — they are never baked and are always requested on demand. Gated on the
  // step and on the dialog being open: the printings stay through a close (so
  // the dialog keeps its content while it fades out), and an ungated demand
  // would quote the last card looked at whenever the price source changed
  // somewhere else on the page. Deferred with a synchronous first value, so the
  // quote effect waits on nothing: a newly picked card's printings still
  // loading never hold the click that picked it.
  const quotablePrintings = createDeferred((): readonly ScryfallCard[] =>
    isOpen() && step() === 'printing' ? printings() : NO_PRINTINGS,
  )
  usePrintingQuotes(quotablePrintings)

  /**
   * Cells the "No specific printing" tile takes from the first page. It also
   * shifts every printing one place along in the keyboard highlight index, which
   * runs over grid cells rather than printings. A live collector query hides
   * the tile — filtering by set or number means a specific printing is wanted,
   * and the tile has no set or number for the query to match.
   */
  const cellOffset = (): PrintingCellOffset =>
    props.requirePrinting || printingFilter().trim() !== '' ? 0 : 1

  const totalPrintingsPages = createMemo(() =>
    totalPrintingPages(visiblePrintings().length, cellOffset()),
  )
  /** Index into `visiblePrintings()` of the first printing on the current page. */
  const pageStart = createMemo(() => printingsPageStart(printingsPage(), cellOffset()))
  const paginatedPrintings = createMemo(() =>
    visiblePrintings().slice(pageStart(), printingsPageStart(printingsPage() + 1, cellOffset())),
  )

  /**
   * Page the grid, moving the highlight onto the new page's first cell — leaving
   * it on cell 0 would highlight nothing (the "No specific printing" tile renders
   * on page 0 only) while Enter still committed that tile's choice.
   */
  const goToPage = (page: number): void => {
    setPrintingsPage(page)
    setPrintingHighlightIndex(firstCellOfPage(page))
  }

  // Step 3: Finish & condition
  const [selectedPrinting, setSelectedPrinting] = createSignal<ScryfallCard | null>(
    perOpening<ScryfallCard | null>(() => null, null),
  )
  const [selectedFinish, setSelectedFinish] = createSignal<Finish>(
    perOpening<Finish>((start) => start.finish, 'nonfoil'),
  )
  const [selectedCondition, setSelectedCondition] = createSignal<Condition>(
    perOpening<Condition>((start) => start.condition, 'NM'),
  )
  // The language the committed entry will be stamped with (undefined = English,
  // which writes a bare line). Resolved when the printing is picked; adding
  // never asks about language beyond the availability notice step.
  const [selectedAddLanguage, setSelectedAddLanguage] = createSignal<CardLanguage | undefined>(
    perOpening<CardLanguage | undefined>(() => undefined, undefined),
  )
  const [quantity, setQuantity] = createSignal<number>(perOpening<number>(() => 1, 1))

  // The per-card add options (see AddCardOptions). Held at dialog level, not per
  // step: the printing grid and the finish/condition step show the same row, and
  // a value typed on one must survive the walk to the other.
  const [addLabels, setAddLabels] = createSignal<CardLabelTarget>(
    perOpening<CardLabelTarget>(() => 'default', 'default'),
  )
  const [addArt, setAddArt] = createSignal<string>(perOpening<string>(() => '', ''))

  /** The typed art, parsed. `invalid` blocks every commit path in the add flow. */
  const addArtInput = createMemo(() => readAddCardArt(addArt()))
  /** The options row's live state, read lazily by whichever step is showing the row. */
  const addCardOptions: AddCardOptionsState = {
    get labels() {
      return addLabels()
    },
    setLabels: setAddLabels,
    get art() {
      return addArt()
    },
    setArt: setAddArt,
    get artInput() {
      return addArtInput()
    },
  }
  const addOptionsBlocked = (): boolean =>
    props.addOptions !== undefined && addArtInput().state === 'invalid'

  /** What the add options contribute to a commit, or undefined when they say nothing. */
  const addExtras = (): AddCardExtras | undefined => {
    if (props.addOptions === undefined) return undefined
    const parsed = addArtInput()
    const labels = addCardLabelOverride(addLabels(), props.addOptions.listDefault)
    const extras: AddCardExtras = {}
    if (labels !== undefined) extras.labels = labels
    if (parsed.state === 'valid') extras.art = parsed.art
    return extras.labels === undefined && extras.art === undefined ? undefined : extras
  }

  let inputRef: HTMLInputElement | undefined
  let modalRef: HTMLDivElement | undefined
  let printingGridRef: HTMLDivElement | undefined
  let finishConditionRef: HTMLDivElement | undefined

  // Back to a fresh search, for "Add Another Card", which restarts the flow in
  // place. It writes what each opening starts from. A debounced search armed by
  // the previous search must not survive the reset, or it would fill the
  // results back in with the stale query when it fires.
  const resetToSearch = (): void => {
    const start = seed()
    commitSearch.cancel()
    setStep('search')
    setQuery('')
    setTypedQuery('')
    setSearchTerm('')
    setHighlightedIndex(-1)
    setSelectedCardName('')
    setLanguageNotice(null)
    setPrintingHighlightIndex(0)
    setPrintingsPage(0)
    setPrintingFilter('')
    setSelectedPrinting(null)
    setSelectedFinish(start?.finish ?? 'nonfoil')
    setSelectedCondition(start?.condition ?? 'NM')
    setSelectedAddLanguage(undefined)
    setQuantity(1)
    // Cleared for "Add Another Card" as well as for a fresh open: a label or an
    // image belongs to the card it was typed for, and carrying either onto the
    // next card silently would be a worse default than re-picking it.
    setAddLabels('default')
    setAddArt('')
  }

  // "Change printing" mode opens on the printing step for the known card (the
  // seeds above); this only starts the wait for its printings, which may pick
  // the one printing the set default narrows to. Keyed on the opening (the
  // seed changes exactly when it does), so each card of a bulk run, the same
  // card twice included, gets its own.
  createEffect(seed, (opened) => {
    const name = opened?.initialCardName
    if (name) void autoPickSinglePrinting(name, opened)
  })

  // Auto-focus search input when modal opens or returns to search step
  createEffect(
    () => isOpen() && step() === 'search',
    (searching) => {
      if (!searching) return
      const id = setTimeout(() => inputRef?.focus(), 50)
      return () => clearTimeout(id)
    },
  )

  const handleInputChange = (value: string) => {
    setQuery(value)
    setTypedQuery(value)
    setHighlightedIndex(-1)
    commitSearch(value)
  }

  // Select card name → move to printing selection
  const selectCardName = (cardName: string): void => {
    setSelectedCardName(cardName)
    setStep('printing')
    setPrintingHighlightIndex(0)
    setPrintingsPage(0)
    setPrintingFilter('')
    void autoPickSinglePrinting(cardName, seed())
  }

  /**
   * Wait for `cardName`'s printings and, when the set-code default narrows them
   * to a single printing with no fallback, pick it: the batch-entry shortcut
   * that mirrors the CLI's session filters. `start` is the opening the wait
   * was started in; nothing happens if the dialog has closed or moved to
   * another opening meanwhile (a bulk run's next card, even one of the same
   * name), if another card was picked, or if the lookup failed (the step shows
   * the failure).
   */
  const autoPickSinglePrinting = async (
    cardName: string,
    start: AddCardSeed | null,
  ): Promise<void> => {
    if (start === null) return
    const load = await settled(printingsLoad).catch(() => null)
    if (
      seed() !== start ||
      load?.state !== 'loaded' ||
      load.name !== cardName ||
      selectedCardName() !== cardName
    ) {
      return
    }
    const { printings: matches, fellBack } = narrowPrintings(load.all, props.defaults.sets)
    const [only] = matches
    if (only && matches.length === 1 && !fellBack && props.defaults.sets.length > 0) {
      selectPrinting(only, load.all)
    }
  }

  // Set while a Try again is out, so a second click cannot start a second
  // wait (a read of `isPending` lags the click that started the retry).
  let retrying = false

  /** Ask for the selected card's printings again after a failed lookup. */
  const retryPrintings = (): void => {
    if (retrying) return
    retrying = true
    const cardName = selectedCardName()
    const start = seed()
    // A bare `refresh` is quiet; the mark makes the lookup read as pending
    // until its answer lands, which disables Try again meanwhile.
    affects(printingsLoad)
    void refresh(printingsLoad)
    void autoPickSinglePrinting(cardName, start).finally(() => {
      retrying = false
    })
  }

  // Select a printing → add directly or move to finish/condition step, via the
  // language-notice step when the printing is unavailable in the configured
  // default language. `unfilteredPrintings` is the full list to surface to the
  // consumer, used when the grid was narrowed by the set-code default (or
  // deduped by language) but the parent still wants the full set.
  const selectPrinting = (printing: ScryfallCard | null, unfilteredPrintings?: ScryfallCard[]) => {
    // An unreadable art reference stops the commit where it was typed — the row
    // is showing why — rather than adding the card without the image asked for.
    // Nothing commits from a dialog that is closing (a click during the fade).
    if (!isOpen() || addOptionsBlocked()) return
    const allPrintings = unfilteredPrintings ?? allLanguagePrintings()
    if (!printing) {
      // No language is ever stamped here: without a set:cn there is no printing
      // whose available languages could be checked, so the entry stays bare (en).
      // Cheapest over one row per printing — foreign objects carry no prices of
      // their own and must not shadow the priced English object.
      const deduped = dedupePrintingsByKey(allPrintings)
      const cheapest = deduped.length > 0 ? getCheapestPrinting(deduped) : undefined
      props.onAddCard(selectedCardName(), undefined, cheapest, allPrintings, 1, addExtras())
      closeAfterCommit()
      return
    }

    const available = printingLanguages(allPrintings, printing.set, printing.collector_number)
    const { language, honoredPreferred } = resolvePrintingLanguage(
      allPrintings,
      printing.set,
      printing.collector_number,
      displayLanguage(defaultLanguage()),
    )
    if (!honoredPreferred) {
      // The printing is not available in the default language: surface a notice
      // with Continue (stamps `language`) and Back. This is the only language
      // interaction adding a card ever has. Deliberately stricter than
      // TradePrintingPicker (which notices only when the picked row itself is
      // non-default): the grid shows one row per set:cn, so the user never
      // explicitly chose a language and must be told when one is forced.
      setLanguageNotice({ printing, language, available, allPrintings })
      setStep('language-notice')
      return
    }
    commitPrinting(printing, language, allPrintings)
  }

  /**
   * Dismiss the dialog after a successful commit — but only in the add flow.
   *
   * In change-printing mode the parent owns what happens next: it may advance a
   * bulk run to the next selected card, move on to a quantity prompt, or close.
   * It expresses all three by driving this dialog's `open` prop, so the commit
   * has already closed (or re-aimed) the dialog by the time this runs. Calling
   * `onClose` on top of that would run the parent's *dismissal* path over its own
   * just-committed state — which is how a bulk run used to skip every other card.
   */
  const closeAfterCommit = (): void => {
    if (isAddFlow()) props.onClose()
  }

  /** Proceed with a picked printing whose entry language has been resolved. */
  const commitPrinting = (
    printing: ScryfallCard,
    language: CardLanguage,
    allPrintings: ScryfallCard[],
  ) => {
    // English writes a bare line, so it is stamped as "no token".
    const languageOption = storedLanguage(language)
    const auto = resolveAutoOptions(printing, {
      defaultFinish: props.defaults.finish,
      defaultCondition: defaultCondition(),
      usesCondition: usesCondition(),
      requirePrinting: props.requirePrinting ?? false,
    })
    if (auto) {
      props.onAddCard(
        selectedCardName(),
        {
          set: auto.printing.set,
          collectorNumber: auto.printing.collector_number,
          finish: auto.finish,
          condition: auto.condition,
          language: languageOption,
        },
        auto.printing,
        allPrintings,
        1,
        addExtras(),
      )
      closeAfterCommit()
      return
    }

    // Fall through to the finish/condition step — pre-fill from defaults where
    // possible so the user only confirms unspecified fields.
    setSelectedPrinting(printing)
    setSelectedAddLanguage(languageOption)
    // `printingFinishes` (not a bare `.filter(isFinish)`) so a printing that
    // models no usable finish still offers nonfoil rather than nothing.
    const availableFinishes = printingFinishes(printing)
    setSelectedFinish(
      props.defaults.finish && availableFinishes.includes(props.defaults.finish)
        ? props.defaults.finish
        : defaultPrintingFinish(printing),
    )
    setSelectedCondition(defaultCondition() ?? 'NM')
    setStep('finish-condition')
  }

  // Keyboard navigation for search results
  const handleSearchKeyDown = (e: KeyboardEvent) => {
    // An IME owns Escape and Enter while composing (Safari reports keyCode 229
    // just after compositionend).
    if (e.isComposing || e.keyCode === 229) return
    const currentResults = results()
    const currentIndex = highlightedIndex()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = Math.min(currentIndex + 1, currentResults.length - 1)
      setHighlightedIndex(next)
      const name = currentResults[next]
      if (name) setQuery(name)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (currentIndex <= 0) {
        setQuery(typedQuery())
        setHighlightedIndex(-1)
      } else {
        const next = currentIndex - 1
        setHighlightedIndex(next)
        const name = currentResults[next]
        if (name) setQuery(name)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const index = currentIndex >= 0 ? currentIndex : 0
      const name = currentResults[index]
      if (name) selectCardName(name)
    } else if (e.key === 'Escape') {
      // Esc clears what was typed first; only an empty search lets it through
      // to the dialog, which closes. The printing step's filter works the same.
      if (query() === '') return
      e.preventDefault()
      e.stopPropagation()
      commitSearch.cancel()
      setTypedQuery('')
      setQuery('')
      setSearchTerm('')
      setHighlightedIndex(-1)
    } else if (e.key === 'Backspace') {
      if (currentIndex >= 0 && query() !== typedQuery()) {
        e.preventDefault()
        setQuery(typedQuery())
        setHighlightedIndex(-1)
      }
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Printable character during navigation — restore original query and append
      if (currentIndex >= 0) {
        e.preventDefault()
        const newQuery = typedQuery() + e.key
        setTypedQuery(newQuery)
        setQuery(newQuery)
        setHighlightedIndex(-1)
        commitSearch(newQuery)
      }
    }
  }

  /**
   * Columns the printing grid is currently laid out with, read back from the
   * resolved `grid-template-columns` so ↑/↓ step a whole row of whatever the
   * responsive `auto-fill` layout produced rather than a hardcoded count.
   */
  const printingGridColumns = (): number => {
    // The grid unmounts while a newly picked card's printings load, and a bare
    // ref is never cleared — so check it is still in the document before
    // measuring, or a detached node would report no tracks at all.
    if (!printingGridRef?.isConnected) return 1
    const template = getComputedStyle(printingGridRef).gridTemplateColumns
    const columns = template.split(' ').filter((track) => track !== '').length
    return Math.max(1, columns)
  }

  /** Whether the dialog is showing step `s` — the document-keydown gates. */
  const onStep = (s: CardSearchStep) => () => isOpen() && step() === s

  // Keyboard navigation for printing grid
  useDocumentKeydown((e) => {
    // No grid while the card's printings load or after the lookup failed, so
    // there is no cell (not even "No specific printing") for a key to act on.
    if (currentLoad().state !== 'loaded') return
    // The "No specific printing" tile, when offered, occupies highlight index 0
    // and shifts every printing one place along.
    const offset = cellOffset()
    const currentPrintings = visiblePrintings()
    const totalItems = currentPrintings.length + offset
    if (totalItems === 0) return
    // ←/→ step one card; ↑/↓ step one grid row. Both clamp to the ends of the
    // full printing list and pull the containing page into view.
    // The updater form, so keys pressed faster than the flush each step from
    // the last one rather than from the value the screen last showed.
    const moveHighlight = (delta: number) => {
      const next = setPrintingHighlightIndex((current) =>
        Math.min(Math.max(current + delta, 0), totalItems - 1),
      )
      const printingIdx = next - offset
      setPrintingsPage(printingIdx >= 0 ? pageOfPrinting(printingIdx, offset) : 0)
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      moveHighlight(1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      moveHighlight(-1)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      moveHighlight(printingGridColumns())
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      moveHighlight(-printingGridColumns())
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const idx = printingHighlightIndex()
      if (offset > 0 && idx === 0) {
        selectPrinting(null)
      } else {
        const printing = currentPrintings[idx - offset]
        if (printing) selectPrinting(printing)
      }
    }
  }, onStep('printing'))

  /**
   * True in the normal add flow, false in change-printing mode (which reuses this
   * dialog to re-target an existing card). Both extras of the finish/condition
   * step hang off it, along with the commit button's wording: there is no
   * "another" card to add when editing one, and the copy count was already
   * answered by the quantity prompt that opened the flow.
   *
   * Latched when the dialog opens rather than read live off `initialCardName`:
   * the parent clears that prop as part of closing, and the dialog stays mounted
   * through its exit animation — reading it live would visibly flip the closing
   * dialog back to add-card chrome mid-fade.
   */
  const isAddFlow = () => !changePrintingMode()
  const canAddAnother = isAddFlow
  const usesQuantity = isAddFlow

  const adjustQuantity = (delta: number) => setQuantity((q) => stepQuantity(q, delta))

  // Add card with selected finish and condition. With `addAnother`, the modal
  // returns to a fresh search step instead of closing.
  const handleAddWithOptions = (addAnother = false) => {
    // Nothing commits from a dialog that is closing (a click during the fade).
    if (!isOpen()) return
    const printing = selectedPrinting()
    if (!printing || addOptionsBlocked()) return
    props.onAddCard(
      selectedCardName(),
      {
        set: printing.set,
        collectorNumber: printing.collector_number,
        finish: selectedFinish(),
        condition: usesCondition() ? selectedCondition() : undefined,
        language: selectedAddLanguage(),
      },
      printing,
      allLanguagePrintings(),
      usesQuantity() ? quantity() : 1,
      addExtras(),
    )
    if (addAnother) {
      resetToSearch()
    } else {
      closeAfterCommit()
    }
  }

  // Focus the finish/condition step's first group on entry, so the arrow keys
  // drive the radios immediately (native radio-group behavior) without a Tab.
  createEffect(
    () => isOpen() && step() === 'finish-condition',
    (choosing) => {
      if (!choosing) return
      const id = setTimeout(() => finishConditionGroups()[0]?.entry.focus(), 50)
      return () => clearTimeout(id)
    },
  )

  /**
   * The finish/condition step's groups in visual order. `container` answers
   * "which group holds focus right now" (a radio group's focused option may not
   * be its checked one), `entry` is what takes focus when the group is entered.
   * ↑/↓ walk this list.
   */
  const finishConditionGroups = (): FocusGroup[] => {
    // Bare refs are never cleared, so a detached node would answer queries about
    // a step that is no longer mounted.
    if (!finishConditionRef?.isConnected) return []
    const groups: FocusGroup[] = []
    for (const group of finishConditionRef.querySelectorAll<HTMLElement>('.radio-group')) {
      const entry =
        group.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
        group.querySelector<HTMLInputElement>('input[type="radio"]')
      if (entry) groups.push({ container: group, entry })
    }
    const stepper = finishConditionRef.querySelector<HTMLElement>(`#${QUANTITY_STEPPER_ID}`)
    if (stepper) groups.push({ container: stepper, entry: stepper })
    return groups
  }

  /** Move focus between the step's groups. Wraps at both ends. */
  const moveFinishConditionGroup = (delta: number) => {
    const groups = finishConditionGroups()
    if (groups.length === 0) return
    const active = document.activeElement
    const current = groups.findIndex((g) => g.container === active || g.container.contains(active))
    // From outside any group (e.g. a focused button), ↓ enters the first group
    // and ↑ the last.
    const next = current === -1 ? (delta > 0 ? 0 : groups.length - 1) : current + delta
    groups[(next + groups.length) % groups.length]?.entry.focus()
  }

  // Keys owned by the finish/condition step:
  // - Enter adds the card with the current selections; Ctrl/Cmd+Enter adds it and
  //   starts a fresh search for another. For plain Enter, buttons are exempt so it
  //   still activates the focused one ("← Back", "Add Card") through its own
  //   default action. The chord is handled even on a focused button — it is
  //   unambiguous, and the default action would otherwise click that button.
  // - ↑/↓ move between groups (finish, condition, quantity); ←/→ stay inside the
  //   focused group, handled natively by the radios and by the ticker itself.
  // - +/- adjust the quantity from anywhere in the step, without focusing it.
  useDocumentKeydown((e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      moveFinishConditionGroup(e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (usesQuantity() && (e.key === '+' || e.key === '-')) {
      e.preventDefault()
      adjustQuantity(e.key === '+' ? 1 : -1)
      return
    }
    if (e.key !== 'Enter') return
    if (e.ctrlKey || e.metaKey) {
      if (!canAddAnother()) return
      e.preventDefault()
      handleAddWithOptions(true)
      return
    }
    if (e.target instanceof HTMLButtonElement) return
    e.preventDefault()
    handleAddWithOptions()
  }, onStep('finish-condition'))

  const goBack = () => {
    if (step() === 'language-notice') {
      setLanguageNotice(null)
      setStep('printing')
    } else if (step() === 'finish-condition') {
      setStep('printing')
      setSelectedPrinting(null)
      setSelectedAddLanguage(undefined)
      // The count belongs to the printing being confirmed: another printing may
      // be resolved by defaults and added straight from the grid, where there is
      // no ticker to show what would be committed.
      setQuantity(1)
    } else if (step() === 'printing') {
      // In change-printing mode there is no search step to return to. Read from
      // the latch, not the prop, so this agrees with the rest of the component
      // even once the parent has cleared `initialCardName` to close the dialog.
      if (!isAddFlow()) {
        props.onClose()
        return
      }
      // The search step being returned to must not have a debounced search
      // left over from before the pick fire over it.
      commitSearch.cancel()
      setStep('search')
      setQuery(typedQuery())
      setHighlightedIndex(-1)
      setQuantity(1)
      setSelectedCardName('')
      setPrintingsPage(0)
    }
  }

  /** Continue past the language notice, committing the printing with its stamped language. */
  const confirmLanguageNotice = () => {
    const notice = languageNotice()
    if (!notice) return
    setLanguageNotice(null)
    commitPrinting(notice.printing, notice.language, notice.allPrintings)
  }

  // Language-notice step keys: Enter continues (buttons exempt, so a focused
  // "← Back" still activates itself through its default action).
  useDocumentKeydown((e) => {
    if (e.key !== 'Enter') return
    if (e.target instanceof HTMLButtonElement) return
    e.preventDefault()
    confirmLanguageNotice()
  }, onStep('language-notice'))

  // Keyboard hints shown in the footer, one set per step.
  const keyHints = createMemo<KeyHint[]>(() =>
    keyHintsFor({
      step: step(),
      isAddFlow: isAddFlow(),
      usesQuantity: usesQuantity(),
      canAddAnother: canAddAnother(),
    }),
  )

  // The card preview's position beside the panel, read when the preview
  // mounts (its one reader is the `style` binding under the preview's `Show`).
  // From the panel's layout box (`offset*`, relative to the full-viewport
  // dialog shell, which does not scroll), not its bounding rect: the preview
  // can mount while the panel's entrance transform is still easing in.
  const previewPositionStyle = (): string => {
    if (!modalRef) return 'display: none;'
    const panelLeft = modalRef.offsetLeft
    const panelRight = panelLeft + modalRef.offsetWidth
    const rightSpace = window.innerWidth - panelRight
    const left = rightSpace >= 260 ? panelRight + 16 : Math.max(0, panelLeft - 256 - 16)
    return `left: ${left}px; top: ${modalRef.offsetTop}px;`
  }

  /** The failed lookup on screen, for the printing step; undefined otherwise. */
  const printingsFailure = (): PrintingsFailure | undefined => {
    const load = shownLoad()
    if (load.state !== 'failed') return undefined
    return { error: load.error, retrying: isPending(printingsLoad), onRetry: retryPrintings }
  }

  return (
    <Modal
      open={props.open}
      onClose={props.onClose}
      size="lg"
      placement="top"
      panelClass="search-modal"
      aria-label={t(
        isAddFlow()
          ? 'ui.addCard.title'
          : props.targetHasPrinting
            ? 'ui.editor.changePrintingTitle'
            : 'ui.editor.setPrintingTitle',
      )}
      panelRef={(el) => (modalRef = el)}
      overlay={
        <Show when={previewCard() && step() === 'search'}>
          <div class="search-card-preview" style={previewPositionStyle()}>
            <Show when={previewCard()}>
              {(card) => <img src={card().imageUrl} alt={card().name} />}
            </Show>
          </div>
        </Show>
      }
    >
      <Show when={step() === 'search'}>
        <SearchStep
          query={query()}
          results={results()}
          highlightedIndex={highlightedIndex()}
          sourceNote={props.search.sourceNote}
          inputRef={(el) => (inputRef = el)}
          onInput={handleInputChange}
          onKeyDown={handleSearchKeyDown}
          onPick={selectCardName}
          onHover={(name, index) => {
            setHighlightedIndex(index)
            setQuery(name)
          }}
          onLeave={() => {
            setHighlightedIndex(-1)
            setQuery(typedQuery())
          }}
        />
      </Show>

      <Show when={step() === 'printing'}>
        <PrintingStep
          cardName={selectedCardName()}
          failure={printingsFailure()}
          noMatches={visiblePrintings().length === 0 && printings().length > 0}
          paginatedPrintings={paginatedPrintings()}
          pageStart={pageStart()}
          page={printingsPage()}
          totalPages={totalPrintingsPages()}
          highlightIndex={printingHighlightIndex()}
          cellOffset={cellOffset()}
          filter={printingFilter()}
          active={isOpen() && step() === 'printing'}
          fellBackFrom={filtered().fellBack ? props.defaults.sets : undefined}
          blocked={addOptionsBlocked()}
          gridRef={(el) => (printingGridRef = el)}
          onFilter={setPrintingFilter}
          onPage={goToPage}
          onSelect={selectPrinting}
          onBack={goBack}
          addOptions={props.addOptions}
          options={addCardOptions}
        />
      </Show>

      <Show when={step() === 'language-notice' && languageNotice()}>
        {(notice) => (
          <LanguageNoticeStep
            cardName={selectedCardName()}
            notice={notice()}
            onContinue={confirmLanguageNotice}
            onBack={goBack}
          />
        )}
      </Show>

      <Show when={step() === 'finish-condition' && selectedPrinting()}>
        {(printing) => (
          <FinishConditionStep
            cardName={selectedCardName()}
            printing={printing()}
            finish={selectedFinish()}
            condition={selectedCondition()}
            quantity={quantity()}
            usesCondition={usesCondition()}
            usesQuantity={usesQuantity()}
            canAddAnother={canAddAnother()}
            isAddFlow={isAddFlow()}
            blocked={addOptionsBlocked()}
            groupRef={(el) => (finishConditionRef = el)}
            onFinish={setSelectedFinish}
            onCondition={setSelectedCondition}
            onQuantity={setQuantity}
            onAdd={handleAddWithOptions}
            onBack={goBack}
            addOptions={props.addOptions}
            options={addCardOptions}
          />
        )}
      </Show>

      <div class="search-modal-footer">
        <For each={keyHints()}>
          {(hint) => (
            <span>
              <KeyChips keys={hint.keys} />
              {tKey(hint.label)}
            </span>
          )}
        </For>
      </div>
    </Modal>
  )
}
