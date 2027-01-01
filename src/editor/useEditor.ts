/**
 * The list editor's reactive adapter. The host owns which list is selected
 * and hands in its load as a source (`list-source.ts`); the editor model's
 * state for that load (`editor-model.ts`) is a writable derivation over it, so
 * a new load (another list, or the same list re-read) replaces the session
 * when it lands. Every edit is published as one write of the next state: the
 * handlers run the model's operations through an edit transaction
 * ({@link UseEditorResult.transact}), and the save runs `beginSave` → commit →
 * art flush → `settleSave` against the state as the last write left it. A
 * callback that answers later than the gesture that opened it (a dialog's
 * confirm) edits through a transaction bound to the list it was opened on
 * ({@link UseEditorResult.boundTransact}).
 *
 * Handlers never read a computation over the load: during a switch, and after
 * a failed one, a memo serves the previous list's value, and before a first
 * value it throws. They reach the session through the setter's updater (the
 * gated `update`), which sees the state as the last write left it with its
 * own `load.slug` to compare, and they check `isPending` on the source first:
 * an identity write of the session while the source is re-read would hold
 * the handler's whole frame until the load lands.
 */

import {
  affects,
  createMemo,
  createSignal,
  isPending,
  onCleanup,
  onSettled,
  onFlush,
  useContext,
  type Accessor,
} from 'solid-js'
import type { UnnumberedLines } from '../list/numbered-lines'
import type { CardCategory } from '../card/card-categories'
import {
  cardCategoriesToJson,
  emptyCardCategoriesRecord,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import { categoryManagerOrder, categoryRenameError, sameCategoriesRecord } from './category-edits'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLabel } from '../card/card-labels'
import type { CardPrintingOptions, ChangeEvent } from '../changes/change-event'
import type { CardContextInfo } from '../list-view/card-context'
import { statusMessage, statusText, type EditorStatusMessage } from './editor-status'
import { useT } from '../ui/i18n'
import { PromptHostContext, createPromptScope } from '../ui/prompt-host'
import { useDialogState } from './useDialogState'
import {
  addedCardNamesOf,
  bindingIsCurrent,
  bindingOf,
  createEditorState,
  endedLines,
  isDirty,
  isLineRefusal,
  lineIsInFile,
  liveCategoriesOf,
  liveChangesOf,
  reloadDue,
  replayedCategoriesOf,
  importableCount as importableCountOf,
  resumeSession,
  sectionOrderOf,
  type EditorModelOps,
  type EditorState,
  type ListLoad,
  type LoadMarker,
  type RememberedSession,
  type ResumeOutcome,
  type Step,
  type EndedLine,
  type TransactBinding,
} from './editor-model'
import {
  abandonSave,
  beginSave,
  carriesSave,
  planSaveArtFlush,
  savedLinesOf,
  settleSave,
  type BeginSaveOutcome,
  type SaveTicket,
} from './editor-save'
import {
  NO_ART_FLUSH,
  artDisplay,
  recordFlushedArt,
  unattemptedArt,
  type ArtFlush,
  type FlushedArt,
  type FlushedArtLine,
} from './editor-art'
import type { PendingArt } from './pending-art'
import {
  runTransaction,
  type EditTransaction,
  type TransactOptions,
  type TransactionRun,
} from './edit-transaction'
import {
  addCopies,
  addSection,
  moveCardsToSection,
  removeCategory,
  removeSection,
  renameCategory,
  renameSection,
  toggleFoil,
} from './edit-gestures'
import type { CommitResult } from './commit'
import type { CardArtRefs } from './card-art-view'
import { savedStatus } from './commit'
import { useNavigationGuard } from './navigation-guard'
import { clampQuantity } from '../ui/quantity'
import { sameItems } from '../ui/equals'
import { createRetry, reloaded, settled } from '../ui/action'
import type { ListSource } from './list-source'
import type {
  AddCardExtras,
  ChangePrintingFlow,
  EditorConfig,
  EditorSelection,
  ImportResult,
  ListItem,
  EditorSelector,
  PickedSelection,
  SectionInfo,
  SelectorFailure,
  TextPromptState,
  Transact,
  TransactResult,
  UseEditorResult,
} from './editor-config'
import {
  IDLE_PRINTING_FLOW,
  advancePrintingFlow,
  confirmPrintingCount,
  startBulkPrintingFlow,
  startPrintingFlow,
  type PrintingFlowState,
} from './change-printing-flow'
import { sectionInfoFrom, sectionNameError } from './section-edits'
import { sameManagerRow } from './manager-row'
import { assertNever } from '../util/assert-never'

/**
 * A navigation deferred until the user confirms discarding unsaved changes,
 * and the list it was asked on: it runs only while that list is selected.
 */
type PendingNavigation = {
  readonly run: () => void
  readonly cancel?: () => void
  readonly slug: string | null
}

/** The selector's items, loaded. */
type SelectorItems = { readonly kind: 'loaded'; readonly items: readonly ListItem[] }

/** The selector's items could not be loaded. */
type SelectorFailed = { readonly kind: 'failed'; readonly failure: SelectorFailure }

/** The selector's items, or why they could not be loaded: a failure is a value, so only the selector shows it. */
type SelectorList = SelectorItems | SelectorFailed

/** No selector items. */
const NO_ITEMS: readonly ListItem[] = Object.freeze([])

/** The selector's items while they load. */
const NO_LIST: SelectorList = { kind: 'loaded', items: NO_ITEMS }

/** No pending changes: what the editor shows while no list is loaded. */
const NO_CHANGES: readonly ChangeEvent[] = Object.freeze([])

/** What the editor would remember while no list is loaded. */
const NO_SESSION: RememberedSession<never> = Object.freeze({
  changes: NO_CHANGES,
  baseline: null,
  listLabels: undefined,
})

/** Upper bound on copies a single add-from-search may commit. */
const MAX_ADD_COPIES = 999

/** The art a page renders while no list is loaded. */
const NO_ART: CardArtRefs = new Map()

/** What a save that did not come back through shows: a commit that threw, or a settle that did. */
const REQUEST_FAILED_MESSAGE: EditorStatusMessage = statusMessage('ui.editor.saveRequestFailed')

/** A commit that threw or rejected: the request did not come back. */
const REQUEST_FAILED: CommitResult = { kind: 'failed', message: REQUEST_FAILED_MESSAGE }

/** What a resume left out: how many remembered changes, on which load. */
type UnplacedOnResume = { readonly load: LoadMarker; readonly count: number }

/** How many remembered changes a resume left out: those a verbatim replay refused, or those a re-aim could not place. */
function droppedOnResume(outcome: ResumeOutcome): number {
  switch (outcome.kind) {
    case 'refused':
      // A resume runs on a fresh state, which is never saving.
      return 0
    case 'resumed':
      switch (outcome.how) {
        case 'verbatim':
          return outcome.refused.length
        case 're-aimed':
          return outcome.conflicts.length
        default:
          return assertNever(outcome)
      }
    default:
      return assertNever(outcome)
  }
}

/** What a save's art writes came to. */
type ArtFlushed = { readonly flush: ArtFlush; readonly failure: EditorStatusMessage | null }

/** A save that wrote no art. */
const NO_FLUSHED: ArtFlushed = { flush: NO_ART_FLUSH, failure: null }

/** A transaction that did not run. */
const NOT_RUN: TransactResult<never> = { kind: 'not-run' }

/** The selector's items as a source that never rejects, and its Try again. */
type SelectorItemsState = Pick<EditorSelector, 'items' | 'failure' | 'retrying' | 'retry'>

/**
 * The selector's items: asked once per editor mount, re-asked only by its own
 * Try again. Never rejects, so a handler or a reader inside the content never
 * throws on it.
 */
function createSelectorItems(lists: PickedSelection['lists']): SelectorItemsState {
  const listLoad = createMemo(
    (): Promise<SelectorList> =>
      lists().then(
        (items): SelectorList => ({ kind: 'loaded', items }),
        (error: unknown): SelectorList => ({ kind: 'failed', failure: { error } }),
      ),
    { loadingValue: NO_LIST },
  )
  const retryList = createRetry(listLoad)
  return {
    items: () => {
      const load = listLoad()
      return load.kind === 'loaded' ? load.items : NO_ITEMS
    },
    failure: () => {
      const load = listLoad()
      return load.kind === 'failed' ? load.failure : null
    },
    retrying: () => isPending(() => listLoad()),
    retry: () => void retryList(),
  }
}

export function useEditor<TData, TCardEntry = unknown>(
  config: EditorConfig<TData>,
  source: ListSource<ListLoad<TData>>,
  selection: EditorSelection,
): UseEditorResult<TData, TCardEntry> {
  type State = EditorState<TData, TCardEntry>

  const t = useT()
  const navigationGuard = useNavigationGuard()

  const currency = config.currency

  /**
   * What the model knows about this list type. Fixed for the editor's life.
   * The controller's keys come last, so a page's readers cannot replace them.
   */
  const ops: EditorModelOps<TData> = {
    ...config.model,
    listType: config.listType,
    copyModel: config.copyModel,
    applyChange: config.applyChange,
    cardNamesById: config.cardNamesById,
    mergeLine: config.mergeLine,
  }

  /** What a resume of `state`'s pending list needs: the list, and the list it stands on. */
  const rememberedOf = (state: State): RememberedSession<TData> => ({
    changes: state.log.changes,
    baseline: state.baseline,
    listLabels: state.listLabels,
  })

  // The one read of the host's selection. Synchronous: it never pends.
  const selected = createMemo(() => selection.slug())

  // The editor's own dialogs, closed when another list is selected.
  const dialogs = useDialogState(selected)

  // What the last resume could not place, by the load it resumed onto: noted
  // by the session's derivation (a plain closure note, not a write), and
  // raised by the shell's first settled frame (`reportResume`).
  let unplacedOnResume: UnplacedOnResume | null = null

  // The model's state for the selected list's load, replaced by every load.
  // A list this session already edited resumes its pending changes on the
  // first derivation, so the first paint already has them: verbatim over the
  // list they were recorded against, re-aimed by card name over a list that
  // changed since (`resumeSession`).
  const [session, setSession] = createSignal<State | null>(() => {
    const load = source()
    if (load === null) return null
    const initial = createEditorState<TData, TCardEntry>(load)
    const remembered = config.resume?.(load.slug)
    if (remembered === undefined || remembered.changes.length === 0) return initial
    const { state, outcome } = resumeSession(initial, ops, remembered)
    const count = droppedOnResume(outcome)
    if (count > 0) unplacedOnResume = { load: state.load, count }
    return state
  })

  // Handler-raised messages and the last save's result, for the selected
  // list: reset when another list is selected, and taken at once during any
  // load (a slot derived from the load would lose a message raised while it
  // is out).
  const [error, setError] = createSignal<EditorStatusMessage | null>(() => {
    selected()
    return null
  })
  const [saveStatus, setSaveStatus] = createSignal<EditorStatusMessage | null>(() => {
    selected()
    return null
  })
  const raise = (message: EditorStatusMessage): void => {
    setError(message)
  }

  // The change-printing flow on screen plus its bulk-run queue, as one value so
  // a transition that touches both (see `change-printing-flow.ts`) is one write.
  // Idle again whenever another list is selected.
  const [printingFlow, setPrintingFlow] = createSignal<PrintingFlowState>(() => {
    selected()
    return IDLE_PRINTING_FLOW
  })
  const changePrinting = (): ChangePrintingFlow | null => printingFlow().flow

  // Only handlers read these: plain closure state.
  let pendingNav: PendingNavigation | null = null
  // The load a reload last asked to replace: a session that was re-asked is
  // never edited again, even when its re-read fails.
  let reasked: LoadMarker | null = null
  // A prompt can answer after its editor unmounted; a disposed editor edits nothing.
  let disposed = false
  // Aborted with the editor: a wait for a load must not outlive it.
  const disposal = new AbortController()
  // The dialogs this editor opens at the app root go with it.
  const promptScope = createPromptScope(useContext(PromptHostContext))
  onCleanup(() => {
    disposed = true
    disposal.abort()
    promptScope.retire()
  })
  // Dismissing writes the host, which an `onCleanup` may not do. Requests are
  // opened from handlers, so there is none to dismiss before the first settle.
  onSettled(() => promptScope.dismiss)

  // Set while a transaction callback runs. The callback sees only its `tx`:
  // anything else that wrote the session meanwhile would be overwritten by the
  // transaction's own publish, and a read would answer from before its edits.
  let transacting = false
  const insideTransaction = (what: string): Error =>
    new Error(t('errors.invariant.unhandled', { value: what }))

  /** A switch or a re-read is out, from the frame it starts until the load lands. False during a first load. */
  const inFlight = (): boolean => isPending(() => source())

  /** Whether the session may be touched or reported on: the editor is mounted and nothing is in flight. */
  const gateOpen = (): boolean => !disposed && !inFlight()

  /** Whether `state` is a landed load of the list `slug` names that has not been re-asked. */
  const isOnScreen = (state: State, slug: string | null): boolean =>
    state.load.slug === slug && state.load !== reasked

  /**
   * The raw door: the session as the last write left it, whatever the source
   * is doing; null before a first value. For the save's continuation, and
   * for {@link update} and {@link reload} once they have checked that nothing
   * is in flight.
   *
   * The save's continuation calls it without that check. Its answer can run
   * during a switch's flight, with nothing in flight, or during a same-slug
   * re-read of another list the user switched to (save on A, switch to B,
   * discard B in place: A's answer arrives while B is re-read). An identity
   * write during a re-read holds the frame it is made in; the continuation's
   * frames are safe only because they write nothing else then (the settle of
   * A's answer is stale and returns). After a discard to leave, while the
   * next list is still loading, the session still holds the left list's
   * discarded state under the ticket's load: the settle there is not stale,
   * and clears that state's saving flag in a frame with no other write. The
   * art flush makes one `peek` per round, each alone in its frame.
   */
  const peek = (): State | null => {
    let seen = null as State | null
    setSession((prev) => {
      // `undefined` before a first value.
      seen = prev ?? null
      return prev
    })
    return seen
  }

  /** Tell the host which lines a published session no longer holds ({@link EditorConfig.linesEnded}). */
  const reportEndedLines = (before: TData, after: TData): void => {
    if (!config.linesEnded || after === before) return
    const ended = endedLines(ops.cardNamesById(before), ops.cardNamesById(after))
    if (ended.length > 0) config.linesEnded(ended, after)
  }

  /**
   * The gated door, for gestures. Runs `fn` on the session as the last write
   * left it and publishes what it returns (outside the setter, so a callback
   * that throws leaves no half-made write). Runs nothing and touches nothing
   * when the editor is disposed, when the source is in flight, or when the
   * state is not the selected list's landed load. Returns whether `fn` ran.
   */
  const update = (fn: (prev: State) => State): boolean => {
    if (transacting) throw insideTransaction('update')
    if (!gateOpen()) return false
    const prev = peek()
    if (prev === null || !isOnScreen(prev, selected())) return false
    const next = fn(prev)
    if (next !== prev) {
      setSession(() => next)
      config.remember?.(next.load.slug, rememberedOf(next), liveChangesOf(next, ops))
      reportEndedLines(prev.data, next.data)
    }
    return true
  }

  /**
   * Run one gesture against the session as the last write left it, and publish
   * what it did in one write. Nothing runs while no list is loaded, the loaded
   * list is not the selected one or a load is out. A transaction runs to its
   * end before the next one starts.
   */
  const transact: Transact<TData, TCardEntry> = <R>(
    fn: (tx: EditTransaction<TData, TCardEntry>) => R,
    options?: TransactOptions<R>,
  ): TransactResult<R> => {
    if (transacting) throw insideTransaction('transact')
    let run = undefined as TransactionRun<TData, TCardEntry, R> | undefined
    let published = false
    const ran = update((prev) => {
      transacting = true
      let done: TransactionRun<TData, TCardEntry, R>
      try {
        done = runTransaction(prev, ops, fn, options)
      } finally {
        transacting = false
      }
      run = done
      published = done.next !== prev
      return done.next
    })
    if (!ran || run === undefined) return NOT_RUN
    return { kind: 'ran', result: run.result, published }
  }

  /**
   * The session as the last write left it, for a handler that changes nothing.
   * Throws inside a transaction callback, which reads its `tx` instead.
   */
  const read = <R>(fn: (state: State, modelOps: EditorModelOps<TData>) => R): R | undefined => {
    if (transacting) throw insideTransaction('read')
    let out = undefined as R | undefined
    const ran = update((prev) => {
      out = fn(prev, ops)
      return prev
    })
    return ran ? out : undefined
  }

  const isLoaded = (): boolean => read(() => true) === true

  // Tell the user what the resume could not place: a write the derivation
  // that resumed must not make, so the shell makes it from a settled frame
  // under the boundary, once the session has been derived. Only a first load
  // resumes anything in practice: the public editor's one re-read follows a
  // discard, which leaves nothing remembered.
  const reportResume = (): void => {
    const note = unplacedOnResume
    if (note === null || read((state) => state.load === note.load) !== true) return
    unplacedOnResume = null
    raise(statusMessage('ui.editor.resumeDropped', { count: note.count }))
  }

  /** See `UseEditorResult.refusesLineWithoutId`. */
  const refusesLineWithoutId = (cardIds: readonly number[]): boolean => {
    if (cardIds.length > 0) return false
    raise(statusMessage('ui.editor.lineHasNoId'))
    return true
  }

  /** {@link transact} for a gesture on one card; see `UseEditorResult.transactCard`. */
  const transactCard = <R>(
    cardId: number | undefined,
    fn: (tx: EditTransaction<TData, TCardEntry>) => R,
  ): TransactResult<R> => {
    if (refusesLineWithoutId(cardId === undefined ? [] : [cardId])) return NOT_RUN
    const run = transact(fn)
    if (run.kind === 'ran' && isLineRefusal(run.result)) {
      raise(statusMessage('ui.editor.cardChanged'))
    }
    return run
  }

  /**
   * A transaction bound to the list as it stands now ({@link TransactBinding}).
   * At call time it runs nothing, and says so in the error status, when the
   * session holds another load, the selected list is not the loaded one, a
   * load is out, or a landed save has changed lines this copy could not follow
   * since (an id it holds may name another line now).
   * Null while no list is on screen: the caller
   * opens nothing.
   */
  const boundTransact = (): Transact<TData, TCardEntry> | null => {
    // Taken once, when bound: what the call is checked against.
    const initialBinding = read((state) => bindingOf(state))
    if (initialBinding === undefined) return null
    return (fn, options) => {
      if (read((state) => bindingIsCurrent(initialBinding, state)) !== true) {
        // A fresh message each time: the toast is keyed on the value, so a
        // second refusal shows again. Nothing to say once the editor is gone:
        // a run its disposal dismissed (a bulk move) still reaches here.
        if (!disposed) raise(statusMessage('ui.editor.listChangedWhileOpen'))
        return NOT_RUN
      }
      return transact(fn, options)
    }
  }

  // ── For rendering, under the editor's boundary ──────────────────────

  // The load whose content is on screen: null from the frame a switch or a
  // re-read starts until its load lands.
  const shown = createMemo((): LoadMarker | null => {
    const state = session()
    return state !== null && state.load.slug === selected() && !inFlight() ? state.load : null
  })
  const hasContent = (): boolean => shown() !== null

  // What the load itself reported: sidecar trouble the load route found
  // (unreadable file, entries for cards the list no longer holds), already
  // rendered server-side. A fresh message per load, so it shows once per load.
  const loadWarning = createMemo((): EditorStatusMessage | null => {
    const warnings = source()?.categoryWarnings ?? []
    return warnings.length > 0 ? statusText(warnings.join(' ')) : null
  })

  // The list's identity for what was opened on it: the load and its
  // renumberings while the loaded list is the selected one, null otherwise;
  // changing only when one of them does.
  const listEpoch = createMemo(
    (): TransactBinding | null => {
      const state = session()
      return state !== null && state.load.slug === selected() ? bindingOf(state) : null
    },
    {
      equals: (a, b) =>
        a === b ||
        (a !== null && b !== null && a.load === b.load && a.renumberings === b.renumberings),
    },
  )

  const data = (): TData | null => session()?.data ?? null
  // A memo: the labels keep their identity across edits, so a reader re-runs
  // only when a load or the Labels modal changes them.
  const listLabels = createMemo((): readonly CardLabel[] | undefined => session()?.listLabels, {
    equals: (a, b) => a === b || (a !== undefined && b !== undefined && sameItems(a, b)),
  })

  const contentHash = (): string => session()?.contentHash ?? ''
  // Follows a save's new ids; the map itself changes only when one lands.
  const settledIds = createMemo(
    (): ReadonlyMap<number, number> | undefined => session()?.settledIds,
  )
  /** See `UseEditorResult.currentIds`. */
  const currentIds = (cardIds: readonly number[]): number[] =>
    cardIds.map((cardId) => settledIds()?.get(cardId) ?? cardId)
  const unnumbered = createMemo((): UnnumberedLines | undefined => {
    const lines = session()?.unnumbered
    return lines?.contentHash === contentHash() ? lines : undefined
  })
  // Changes only when the pending list, the baseline or the default labels do.
  const remembered = createMemo(
    (): RememberedSession<TData> => {
      const state = session()
      return state === null ? NO_SESSION : rememberedOf(state)
    },
    {
      equals: (a, b) =>
        a.changes === b.changes && a.baseline === b.baseline && a.listLabels === b.listLabels,
    },
  )

  const liveChanges = createMemo(
    (): readonly ChangeEvent[] => {
      const state = session()
      return state === null ? NO_CHANGES : liveChangesOf(state, ops)
    },
    { equals: sameItems },
  )
  const changeCount = createMemo(() => liveChanges().length)
  const canUndo = createMemo(() => (session()?.log.undoStack.length ?? 0) > 0)
  // The model's flag: one per list, so another list switched to while a save
  // is out is not shown as saving.
  const saving = createMemo(() => session()?.saving ?? false)

  // ── Navigation, the selector, discard and undo (handlers) ──────────

  /** Whether the list on screen has pending changes: what the navigation guard asks. */
  const dirty = (): boolean => read(isDirty) ?? false

  /**
   * Route a navigation through the discard guard. With unsaved changes the
   * action is stashed and the discard dialog opened (it runs on confirm via
   * {@link handleDiscard}, and `onCancel` runs instead if the user backs out);
   * otherwise it runs immediately. Returns true when it ran synchronously.
   */
  const guardedNavigate = (proceed: () => void, onCancel?: () => void): boolean => {
    if (dirty()) {
      // A second attempt (e.g. Back pressed twice before answering) supersedes
      // the first, which still has to undo whatever it did to get here.
      takePendingNav()?.cancel?.()
      pendingNav = { run: proceed, cancel: onCancel, slug: selected() }
      dialogs.openDiscard()
      return false
    }
    proceed()
    return true
  }

  // Expose this editor's guard so list/tab/page navigation (and the unsaved-
  // changes unload prompt) routes through it while it is the mounted editor.
  onCleanup(
    navigationGuard.register({
      attempt: (proceed, onCancel) => void guardedNavigate(proceed, onCancel),
      isDirty: dirty,
    }),
  )

  // ── The selector, where the host lets the user pick a list ───────────
  /** The `<select>`'s change handler for a picked selection. */
  const selectHandlerFor =
    (picked: PickedSelection) =>
    (event: Event): void => {
      const target = event.currentTarget as HTMLSelectElement
      const value = target.value || null
      const current = selected()
      if (value === current) return
      // The bound `value` only re-asserts when the slug actually changes, so
      // revert the visible selection by hand when the switch is deferred for
      // confirmation.
      if (!guardedNavigate(() => picked.select(value))) target.value = current ?? ''
    }
  const selector: EditorSelector | null =
    selection.kind === 'pick'
      ? { ...createSelectorItems(selection.lists), handleSelect: selectHandlerFor(selection) }
      : null
  // The picked list's row in the selector's items.
  const pickedName = (): string | undefined => {
    const slug = selected()
    return slug === null ? undefined : selector?.items().find((item) => item.slug === slug)?.name
  }
  const selectedName: Accessor<string | undefined> =
    selection.kind === 'fixed' ? selection.name : pickedName

  /**
   * The deferred navigation, taken: cleared, and handed back only when it was
   * asked on the list still selected. One asked on another list is dropped
   * uncalled (the dialog that asked was closed with that list).
   */
  const takePendingNav = (): PendingNavigation | null => {
    const nav = pendingNav
    pendingNav = null
    return nav !== null && nav.slug === selected() ? nav : null
  }

  const handleCancelDiscard = (): void => {
    const nav = takePendingNav()
    dialogs.closeDiscard()
    // Let the caller undo whatever it did to start the navigation (the admin
    // router restores the URL a refused Back/Forward already changed).
    nav?.cancel?.()
  }

  /** What a gesture that resets the list clears. */
  const clearStatus = (): void => {
    setError(null)
    setSaveStatus(null)
  }

  /**
   * Re-read the selected list from disk: what a discard in place and an owed
   * reload do. Leaves the status slots alone. The handler's last step: the
   * re-read starts once the frame's writes have landed, and reads as pending
   * (`affects`) until the load does.
   *
   * Every caller holds "not while a save is out": `handleDiscard` and
   * `handleUndo` refuse while `state.saving`, `settleAndReport` runs once the
   * save has settled, and `rereadFromDisk` follows a write the shell refuses
   * while `writeBlock` answers `'saving'`.
   */
  const reload = (): void => {
    // Never during a flight: `peek` would be an identity write of the session
    // while it is re-read, which holds the frame until the load lands.
    if (!gateOpen()) return
    reasked = peek()?.load ?? null
    onFlush(() => {
      affects(source)
      void reloaded(source)
    })
  }

  /** See `UseEditorResult.writeBlock`. */
  const writeBlock = (): 'unsaved' | 'saving' | null =>
    read((state, modelOps) => {
      if (state.saving) return 'saving'
      return isDirty(state, modelOps) ? 'unsaved' : null
    }) ?? null

  /** See `UseEditorResult.rereadFromDisk`. */
  const rereadFromDisk = (): void => {
    const slug = selected()
    if (disposed || slug === null) return
    if (isLoaded()) {
      reload()
      return
    }
    // A load is out, and may have read the file before the write: re-read
    // once it has landed (or failed), if the same list is still selected.
    const again = (): void => {
      if (!disposed && selected() === slug) reload()
    }
    void settled(() => source(), disposal.signal).then(again, again)
  }

  const handleDiscard = (): void => {
    const nav = takePendingNav()
    // An in-place discard while a save is out would reload under the request,
    // and its answer would land on the pre-save list: refused. So is one with
    // nothing on screen (a load or a re-read out): there is nothing to discard
    // in place. A discard to leave goes ahead.
    const saving = read((state) => state.saving)
    if (nav === null && saving !== false) {
      dialogs.closeDiscard()
      return
    }
    // Through `transact`, so the session memory hears that the list has no
    // edits before the reload re-derives it.
    void transact((tx) => tx.discard())
    dialogs.closeDiscard()
    if (nav) {
      // Discarding to leave: the deferred navigation's load replaces the session.
      nav.run()
    } else {
      // Discarding in place: reload the current selection from disk.
      clearStatus()
      reload()
    }
  }

  const handleUndo = (): void => {
    // Not while a save is in flight: it is sending these changes, and the
    // staged art its flush is about to write. The model refuses it too.
    if (read((state) => state.saving) !== false) return
    // An undo can empty the pending list a save left owing a
    // re-read.
    const run = transact((tx) => {
      tx.undo()
      return reloadDue(tx.state, tx.ops)
    })
    if (run.kind === 'ran' && run.result) {
      clearStatus()
      reload()
    }
  }

  const handleToggleFoil = (cardName: string, cardId: number | undefined) => {
    void transactCard(cardId, (tx) => toggleFoil(tx, cardName, cardId))
  }

  const handleAddCardFromSearch = (
    cardName: string,
    options?: CardPrintingOptions,
    scryfallCard?: ScryfallCard,
    allPrintings?: ScryfallCard[],
    quantity = 1,
    extras?: AddCardExtras,
  ): void => {
    // Normalize the set code to lowercase at this single boundary so every
    // downstream consumer (change events and in-memory entries) stores it
    // lowercase, per the set-code normalization rule.
    const printing: CardPrintingOptions = options
      ? { ...options, set: options.set?.toLowerCase() }
      : {}
    // `transact` refuses an add while another list is loading, which would
    // land on the previous list's data.
    const run = transact((tx) =>
      addCopies(tx, {
        cardName,
        printing,
        labels: extras?.labels,
        art: extras?.art ?? null,
        // Capped as much to keep a bad caller from emitting an unbounded run
        // of change events as to bound what the dialog can ask for.
        copies: clampQuantity(quantity, 1, MAX_ADD_COPIES),
      }),
    )
    if (run.kind === 'not-run') {
      // A search dialog left open across a reload: the add is refused, and says so.
      if (!disposed && selected() !== null) raise(statusMessage('ui.editor.listChangedWhileOpen'))
      return
    }
    if (run.result.copies.length === 0) return
    config.addCardData(cardName, scryfallCard, allPrintings)
    // A price hook failure doesn't block adding the card.
    void Promise.resolve(config.onCardAdded?.(cardName, scryfallCard)).catch(() => {})
  }

  // The change-printing flow's transaction, bound when the flow starts: the
  // printing is picked later, and a whole bulk run edits the list it began on.
  let printingTransact: Transact<TData, TCardEntry> | null = null

  const startChangePrinting = (target: CardContextInfo) => {
    const bound = boundTransact()
    if (bound === null) return
    // A running bulk queue is kept behind the menu flow (`startPrintingFlow`),
    // so it keeps the binding it started with.
    let bindAfresh = false
    setPrintingFlow((prev) => {
      bindAfresh = prev.queue.length === 0
      return startPrintingFlow(prev, target)
    })
    if (bindAfresh) printingTransact = bound
  }

  const confirmChangePrintingCount = (count: number) => {
    setPrintingFlow((prev) => confirmPrintingCount(prev, count))
  }

  /** Begin a sequential change-printing run over many targets (bulk multi-select). */
  const startBulkChangePrinting = (targets: CardContextInfo[]) => {
    // A tile without an id is not edited: it gets no turn in the run.
    const runTargets = targets.filter((target) => target.cardIds.length > 0)
    if (runTargets.length === 0) return
    const bound = boundTransact()
    if (bound === null) return
    printingTransact = bound
    setPrintingFlow((prev) => startBulkPrintingFlow(prev, runTargets))
  }

  // The flow's binding goes with it: a flow that is over answers nothing.
  const advanceFlow = (): void => {
    const next = setPrintingFlow((prev) => advancePrintingFlow(prev))
    if (next.flow === null) printingTransact = null
  }

  // Close the flow; while a bulk run is active this opens the next queued card's.
  const cancelChangePrinting = advanceFlow

  const handleChangePrintingSelect = (
    options?: CardPrintingOptions,
    scryfallCard?: ScryfallCard,
    allPrintings?: ScryfallCard[],
  ) => {
    const flow = changePrinting()
    const apply = config.applyChangePrinting
    const bound = printingTransact
    if (flow && bound) {
      // The set code is lowercased at this boundary, as an add's is.
      const printing: CardPrintingOptions = options
        ? { ...options, set: options.set?.toLowerCase() }
        : {}
      // Whole or not at all: a split whose add is refused keeps no removal.
      const run = bound(
        (tx) => apply(tx, { target: flow.target, count: flow.count, options: printing }),
        { keep: (landed) => landed },
      )
      if (run.kind === 'not-run') {
        // The list changed since the flow started: the rest of a bulk run
        // names lines of a list no longer open.
        printingTransact = null
        setPrintingFlow(IDLE_PRINTING_FLOW)
        return
      }
      if (run.result) {
        // Register the chosen printing's card data so the editor immediately
        // shows the new printing's image/price. The card-data store is
        // separate from the entry list and is keyed by name and
        // set:collector_number, so without this the entry would update but
        // its rendered card would not.
        config.addCardData(flow.target.cardName, scryfallCard, allPrintings)
      } else {
        raise(statusMessage('ui.editor.printingChangeNotApplied'))
      }
    }
    advanceFlow()
  }

  // ── Sections and categories ──────────────────────────────────────────
  // Sections live in the data for decks (`sectionsOf`) and in a separate order
  // for flat lists, replayed against the section changes.
  const sectionOrder = createMemo(
    (): string[] => {
      const state = session()
      return state === null ? [] : [...sectionOrderOf(state, ops)]
    },
    { equals: sameItems },
  )

  const sectionInfo = createMemo<SectionInfo[]>(
    () => {
      const state = session()
      const counts = state && ops.cardCountsBySection ? ops.cardCountsBySection(state.data) : {}
      return sectionInfoFrom(sectionOrder(), counts)
    },
    { equals: (a, b) => sameItems(a, b, sameManagerRow) },
  )

  // The record the list shows and a save writes: cards with a line only.
  // Gated: a session write that leaves the categories alone hands the readers
  // the record they already hold.
  const categoriesRecord = createMemo(
    (): CardCategoriesRecord => {
      const state = session()
      return state === null ? emptyCardCategoriesRecord() : liveCategoriesOf(state, ops)
    },
    { equals: sameCategoriesRecord },
  )

  // The vocabulary the rename gesture validates against: every card's
  // categories, a gone card's included. Read by the rename prompt's validator,
  // which runs inside the dialog's memo.
  const replayedCategories = createMemo(
    (): CardCategoriesRecord => {
      const state = session()
      return state === null ? emptyCardCategoriesRecord() : replayedCategoriesOf(state)
    },
    { equals: sameCategoriesRecord },
  )

  // One derivation of the JSON shape the read pages take, so the three editor
  // bodies neither repeat it nor hand the page a fresh object every render.
  const categoriesJson = createMemo<CardCategoriesJson>(() =>
    cardCategoriesToJson(categoriesRecord()),
  )

  const handleSetCategoryOrder = (order: CardCategory[]) => {
    void transact((tx) => tx.addChange({ action: 'set-category-order', order }))
  }

  const handleRemoveCategory = (category: CardCategory) => {
    void transact((tx) => removeCategory(tx, category))
  }

  const handleAddSection = (name: string) => {
    void transact((tx) => addSection(tx, name))
  }

  const handleRemoveSection = (name: string) => {
    void transact((tx) => removeSection(tx, name))
  }

  /**
   * Move one or more targeted cards into a section, creating it if needed.
   * Backs both the single-card menu move and the bulk multi-select move.
   */
  const handleMoveCardsToSection = (targets: CardContextInfo[], section: string) => {
    void transact((tx) => moveCardsToSection(tx, targets, section))
  }

  // Closed whenever another list is selected.
  const [textPrompt, setTextPrompt] = createSignal<TextPromptState | null>(() => {
    selected()
    return null
  })
  const closeTextPrompt = () => setTextPrompt(null)

  // Validation shared by the new-section and rename prompts, worded for the
  // dialog. It runs inside the dialog's memo, so it reads the memo.
  const sectionNameMessage = (value: string, allowExisting?: string): string | null => {
    const error = sectionNameError(sectionOrder(), value, allowExisting)
    if (error === null) return null
    return error.kind === 'required'
      ? t('ui.editor.sectionNameRequired')
      : t('ui.editor.sectionExists', { name: error.clash })
  }

  const promptNewSectionForCards = (
    targets: CardContextInfo[],
    transact?: Transact<TData, TCardEntry>,
  ) => {
    const bound = transact ?? boundTransact()
    if (bound === null) return
    // Opened from another prompt's answer: not over a list re-read or replaced
    // since that prompt opened (the binding says so itself, and publishes
    // nothing for a no-op).
    if (transact !== undefined && transact(() => true).kind === 'not-run') return
    setTextPrompt({
      title: t('ui.editor.moveToNewSection'),
      label: t('ui.editor.newSectionName'),
      initialValue: '',
      confirmLabel: t('ui.editor.move'),
      validate: (v) => sectionNameMessage(v),
      onConfirm: (v) => {
        void bound((tx) => moveCardsToSection(tx, targets, v.trim()))
        closeTextPrompt()
      },
    })
  }

  const promptRenameSection = (oldName: string) => {
    const bound = boundTransact()
    if (bound === null) return
    setTextPrompt({
      title: t('ui.editor.renameSection'),
      label: t('ui.editor.sectionName'),
      initialValue: oldName,
      confirmLabel: t('ui.editor.rename'),
      validate: (v) => sectionNameMessage(v, oldName),
      onConfirm: (v) => {
        void bound((tx) => renameSection(tx, oldName, v.trim()))
        closeTextPrompt()
      },
    })
  }

  const promptRenameCategory = (oldName: CardCategory) => {
    const bound = boundTransact()
    if (bound === null) return
    setTextPrompt({
      title: t('ui.editor.renameCategory'),
      label: t('ui.editor.categoriesLabel'),
      initialValue: oldName,
      confirmLabel: t('ui.editor.rename'),
      placeholder: t('ui.editor.newCategoryName'),
      validate: (v) =>
        categoryRenameError(categoryManagerOrder(replayedCategories()), v.trim(), oldName),
      onConfirm: (v) => {
        void bound((tx) => renameCategory(tx, oldName, v.trim()))
        closeTextPrompt()
      },
    })
  }

  // ── Save ─────────────────────────────────────────────────────────────

  /**
   * Whether a save's answer for `state` is reported: the editor is mounted,
   * nothing is loading, and the state is the selected list's landed load. A
   * save that answers after the list was switched (or while the next list is
   * still loading) shows neither its success nor its failure.
   */
  const reportsFor = (state: State): boolean => gateOpen() && isOnScreen(state, selected())

  /** A save that is out: its ticket, and the state `beginSave` returned (what Save was clicked with). */
  type SaveOut = { readonly ticket: SaveTicket<TData>; readonly begun: State }

  /**
   * Save the pending changes: begin (what to send, frozen until the answer),
   * commit, write the art the landed save released, then settle the answer
   * into the session as it stands by then — edits made while the request was
   * out stay pending. A plain `async` handler, not an action: what `beginSave`
   * publishes must show, and so must the edits made while the request is out.
   */
  const handleSave = async (): Promise<void> => {
    const commit = config.commit
    if (!commit) return
    let step = undefined as Step<TData, TCardEntry, BeginSaveOutcome<TData>> | undefined
    const ran = update((prev) => {
      step = beginSave(prev, ops)
      return step.state
    })
    if (!ran || step === undefined) return
    const begun = step.outcome
    if (begun.kind === 'saving') return
    if (begun.kind === 'nothing-to-save') {
      if (begun.refused.length > 0) {
        raise(statusMessage('ui.editor.saveDroppedRefused', { count: begun.refused.length }))
      }
      return
    }
    const out: SaveOut = { ticket: begun.ticket, begun: step.state }
    const { ticket } = out
    // A new attempt invalidates the last one's messages, including one raised
    // after a save landed (a failed custom-art write).
    clearStatus()
    let result: CommitResult
    try {
      result = await commit({
        slug: ticket.slug,
        changes: ticket.sent,
        contentHash: ticket.contentHash,
        continueSession: ticket.continueSession,
        pendingArt: [...out.begun.art.staged.keys()],
      })
    } catch {
      result = REQUEST_FAILED
    }
    try {
      const flushed = await flushReleasedArt(out, result)
      settleAndReport(out, result, flushed)
    } catch {
      // Settling the answer threw: the save is given up, so the saving flag
      // does not outlive it.
      const latest = peek()
      if (latest !== null && latest.load === ticket.load) {
        const abandoned = abandonSave(latest, ticket)
        setSession(() => abandoned)
        if (reportsFor(abandoned)) setError(REQUEST_FAILED_MESSAGE)
      }
    }
  }

  /**
   * Write the art a landed save released, in rounds: each round plans from
   * the session as it stands (so art staged while the last round was out is
   * written too) and writes what no round attempted yet, until a round finds
   * nothing. When the list was left while the request was out (its session
   * replaced, or discarded to leave), what Save was clicked with is written,
   * once. The settle follows in the same task as the `peek` that found
   * nothing more, with no gesture between, so it sees no art the flush did
   * not. The flush makes one `peek` per round, each alone in its frame.
   *
   * Never throws: the save has landed and must be settled. A round that
   * throws while it is planned, or a sink that rejects (its contract says it
   * never does), is logged and ends the flush with what was attempted so far;
   * the art it did not write stays staged.
   */
  const flushReleasedArt = async (out: SaveOut, result: CommitResult): Promise<ArtFlushed> => {
    const flushArt = config.flushArt
    if (result.kind !== 'saved' || !flushArt) return NO_FLUSHED
    const writes: PendingArt[] = []
    const landed: PendingArt[] = []
    let failure: EditorStatusMessage | null = null
    try {
      for (;;) {
        const current = peek()
        const live = current !== null && carriesSave(current, out.ticket)
        if (!live && writes.length > 0) break
        const from = live ? current : out.begun
        const round = unattemptedArt(planSaveArtFlush(from, ops, out.ticket, result), writes)
        if (round.length === 0) break
        const flushed = await flushArt(out.ticket.slug, round)
        writes.push(...round)
        landed.push(...flushed.landed)
        failure ??= flushed.failure
        if (!live) break
      }
    } catch (error: unknown) {
      console.error(error)
    }
    return { flush: { writes, landed }, failure }
  }

  /**
   * The art a stale save's flush wrote, recorded into a later load of the same
   * list: that load may have read the list before the flush wrote it (the
   * list was left and opened again while the save was out). Each write names
   * the card the save was clicked with under the id it was staged under, and
   * is placed by the session as it stands ({@link recordFlushedArt}): on the
   * file's line of that card, on a line this session made, or on neither.
   */
  const recordStaleFlush = (latest: State, out: SaveOut, flush: ArtFlush): void => {
    if (latest.load.slug !== out.ticket.slug || flush.landed.length === 0) return
    const sentNames = ops.cardNamesById(out.ticket.replayed)
    const written = flush.landed.flatMap((write): FlushedArt[] => {
      const cardName = sentNames.get(write.stagedId)
      return cardName === undefined ? [] : [{ cardId: write.cardId, cardName, art: write.art }]
    })
    if (written.length === 0) return
    update((state) => {
      const names = ops.cardNamesById(state.data)
      const lineOf = (cardId: number): FlushedArtLine => {
        const cardName = names.get(cardId)
        if (cardName === undefined) return { kind: 'none' }
        return lineIsInFile(state, ops, cardId) ? { kind: 'file', cardName } : { kind: 'session' }
      }
      const art = recordFlushedArt(state.art, written, lineOf)
      return art === state.art ? state : { ...state, art }
    })
  }

  /**
   * Settle a save's answer into the session as the last write left it, and
   * report it when the settled list is the one on screen.
   */
  const settleAndReport = (out: SaveOut, result: CommitResult, flushed: ArtFlushed): void => {
    const latest = peek()
    const settled =
      latest === null ? null : settleSave(latest, ops, out.ticket, result, flushed.flush)
    if (settled !== null && settled.state !== latest) setSession(() => settled.state)
    // A line the save folded away is gone from the file whatever this session
    // shows by now, and its number is free: a selection still holding it would
    // act on whichever line takes the number next. The rest of a selection
    // follows its lines to the `&N` the save gave them.
    if (result.kind === 'saved') {
      const { ids, folded } = savedLinesOf(ops, out.ticket.replayed, result)
      const names = ops.cardNamesById(out.ticket.replayed)
      // A placeholder means nothing to a session that has replaced this one.
      const adopted = settled?.outcome.kind === 'saved'
      const ended = folded.flatMap((cardId): EndedLine[] => {
        const name = names.get(cardId)
        return name === undefined || (cardId < 0 && !adopted) ? [] : [{ name, cardId }]
      })
      if (ended.length > 0) config.linesEnded?.(ended, out.ticket.replayed)
      if (adopted && ids.size > 0) config.linesRenamed?.(ids, out.ticket.replayed)
    }
    if (latest !== null && settled?.outcome.kind === 'stale') {
      recordStaleFlush(latest, out, flushed.flush)
    }
    // A list switch or reload during the request: the answer belongs to a
    // list no longer on screen, which shows neither its success nor its failure.
    if (settled === null || settled.outcome.kind === 'stale' || !reportsFor(settled.state)) return
    if (result.kind === 'failed') {
      // One error slot: the save's own failure is what it shows. The changes
      // refused at begin were dropped by the settle all the same.
      setError(result.message)
      return
    }
    setSaveStatus(savedStatus(result))
    if (settled.outcome.kind !== 'saved') return
    // What the model dropped: the changes refused at begin, and those the
    // replay over the saved file refused.
    const dropped = settled.outcome.droppedRefused + settled.outcome.refused.length
    if (flushed.failure !== null) raise(flushed.failure)
    else if (settled.outcome.droppedCombined > 0) {
      raise(
        statusMessage('ui.editor.saveDroppedCombined', { count: settled.outcome.droppedCombined }),
      )
    } else if (dropped > 0) {
      raise(statusMessage('ui.editor.saveDroppedRefused', { count: dropped }))
    }
    // The save changed lines this copy could not follow and nothing is pending:
    // re-reading the list is the whole fix. The
    // save's messages stay on screen through it.
    if (settled.outcome.needsReload) reload()
  }

  const importChanges = (imported: readonly ChangeEvent[]): ImportResult => {
    const run = transact((tx) => tx.importChanges(imported))
    if (run.kind === 'not-run') {
      // The dialog answered after the list it was opened on left the screen.
      if (!disposed && selected() !== null) raise(statusMessage('ui.editor.listChangedWhileOpen'))
      return { kind: 'imported', loaded: 0, conflicts: [] }
    }
    const outcome = run.result
    // The model refuses an import while a save of this list is out.
    if (outcome.kind === 'refused') return { kind: 'saving' }
    // Load display data (image + price) for cards added by the import that the
    // list did not already contain. Fire-and-forget — the tiles fill in
    // reactively as each fetch resolves.
    for (const cardName of outcome.addedCardNames) {
      void Promise.resolve(config.onCardAdded?.(cardName)).catch(() => {})
    }
    // A loaded category event whose card has no line is dormant: not a
    // pending change, so not counted.
    return {
      kind: 'imported',
      loaded: outcome.loaded - outcome.dormant,
      conflicts: outcome.conflicts,
    }
  }

  /**
   * Card names added during this session — an `add` change for a card that wasn't
   * in the on-disk original. Cards moved in from another list are recorded as
   * `move-from` on the source (not `add` here), so they're correctly excluded.
   */
  const addedCardNames = createMemo(
    (): string[] => {
      const state = session()
      return state === null ? [] : addedCardNamesOf(state, ops)
    },
    { equals: sameItems },
  )

  // The sidecar's art with the staged edits over it, recomputed only when the
  // art itself changes.
  const artState = createMemo(() => session()?.art ?? null)
  const customArt = createMemo((): CardArtRefs => {
    const art = artState()
    return art === null ? NO_ART : artDisplay(art)
  })

  return {
    slug: selected,
    selector,
    selectedName,
    data,
    contentHash,
    currentIds,
    unnumbered,
    listLabels,
    currency,
    shown,
    hasContent,
    isLoaded,
    writeBlock,
    rereadFromDisk,
    prompts: promptScope.prompts,
    saving,
    error,
    saveStatus,
    loadWarning,
    raise,
    reportResume,

    transact,
    transactCard,
    refusesLineWithoutId,
    boundTransact,
    listEpoch,
    read,
    customArt,
    remembered,
    liveChanges,
    changeCount,
    canUndo,

    dialogs,

    changePrinting,
    startChangePrinting,
    startBulkChangePrinting,
    confirmChangePrintingCount,
    handleChangePrintingSelect,
    cancelChangePrinting,

    addedCardNames,

    handleCancelDiscard,
    handleToggleFoil,
    handleAddCardFromSearch,
    handleUndo,
    handleSave,
    handleDiscard,
    importChanges,
    importableCount: (changes) =>
      read((state, modelOps) => importableCountOf(state, modelOps, changes)) ?? 0,

    sectionOrder,
    categoriesRecord,
    categoriesJson,
    handleSetCategoryOrder,
    handleRemoveCategory,
    sectionInfo,
    handleAddSection,
    handleRemoveSection,
    handleMoveCardsToSection,
    moveTargets: () => config.moveTargets?.(selected()) ?? [],
    swapSources: config.swapSources,

    textPrompt,
    closeTextPrompt,
    promptNewSectionForCards,
    promptRenameSection,
    promptRenameCategory,
  }
}
