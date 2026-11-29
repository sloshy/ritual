/**
 * The list editor's reactive adapter. It holds the editor model's state for the
 * loaded list (`editor-model.ts`) in one latest-valued signal and publishes
 * every edit as one write of the next state: the handlers run the model's
 * operations through an edit transaction ({@link UseEditorResult.transact}),
 * and the save runs `beginSave` → commit → art flush → `settleSave` against
 * the state as the last write left it. A callback that answers later than the
 * gesture that opened it (a dialog's confirm) edits through a transaction
 * bound to the list it was opened on ({@link UseEditorResult.boundTransact}).
 */

import { createEffect, createMemo, onSettled, onCleanup } from 'solid-js'
import type { CardCategory } from '../card/card-categories'
import {
  cardCategoriesToJson,
  emptyCardCategoriesRecord,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import { categoryManagerOrder, categoryRenameError } from './category-edits'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLabel } from '../card/card-labels'
import type { PriceCurrency } from '../pricing/price-currency'
import { DEFAULT_CURRENCY } from '../pricing/price-currency'
import type { CardPrintingOptions, ChangeEvent } from '../changes/change-event'
import type { CardContextInfo } from '../list-view/card-context'
import { statusMessage, statusText, type EditorStatusMessage } from './editor-status'
import { useEditorStatus } from './useEditorStatus'
import type { ListType } from '../list/list-type'
import { useT } from '../ui/i18n'
import { useDialogState } from './useDialogState'
import {
  addedCardNamesOf,
  bindingIsCurrent,
  bindingOf,
  createEditorState,
  discard,
  isDirty,
  isLineRefusal,
  liveCategoriesOf,
  liveChangesOf,
  reloadDue,
  replayedCategoriesOf,
  sectionOrderOf,
  type EditorModelOps,
  type EditorState,
  type ListLoad,
  type MetadataAdoption,
  type TransactBinding,
} from './editor-model'
import {
  abandonSave,
  beginSave,
  planSaveArtFlush,
  settleSave,
  type SaveTicket,
} from './editor-save'
import { NO_ART_FLUSH, artDisplay, type ArtFlush } from './editor-art'
import { runTransaction, type EditTransaction } from './edit-transaction'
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
import { createLatestSignal } from '../ui/latest-signal'
import { sameItems } from '../ui/equals'
import type {
  AddCardExtras,
  ChangePrintingFlow,
  EditorConfig,
  ImportResult,
  ListItem,
  SectionInfo,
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

/** A navigation deferred until the user confirms discarding unsaved changes. */
type PendingNavigation = { run: () => void; cancel?: () => void }

/** No pending changes: what the editor shows while no list is loaded. */
const NO_CHANGES: readonly ChangeEvent[] = Object.freeze([])

/** Upper bound on copies a single add-from-search may commit. */
const MAX_ADD_COPIES = 999

/** The art a page renders while no list is loaded. */
const NO_ART: CardArtRefs = new Map()

/** Whether two manager rows name the same section with the same count. */
function sameRow(a: SectionInfo, b: SectionInfo): boolean {
  return a.name === b.name && a.count === b.count
}

/** What a save that did not come back through shows: a commit that threw, or a settle that did. */
const REQUEST_FAILED_MESSAGE: EditorStatusMessage = statusMessage('ui.editor.saveRequestFailed')

/** A commit that threw or rejected: the request did not come back. */
const REQUEST_FAILED: CommitResult = { kind: 'failed', message: REQUEST_FAILED_MESSAGE }

/** A transaction that did not run. */
const NOT_RUN: TransactResult<never> = { kind: 'not-run' }

export function useEditor<TData, TCardEntry = unknown>(
  config: EditorConfig<TData>,
  initialSlug?: string | null,
): UseEditorResult<TData, TCardEntry> {
  const [slug, setSlug] = createLatestSignal<string | null>(null)
  const [list, setList] = createLatestSignal<ListItem[]>([])
  // The model's state for the loaded list, replaced by every load. Latest-
  // valued: a handler that edits reads the state the last write left.
  const [session, setSession] = createLatestSignal<EditorState<TData, TCardEntry> | null>(null)
  // The change-printing flow on screen plus its bulk-run queue, as one value so
  // a transition that touches both (see `change-printing-flow.ts`) is one write.
  const [printingFlow, setPrintingFlow] = createLatestSignal<PrintingFlowState>(IDLE_PRINTING_FLOW)
  const changePrinting = (): ChangePrintingFlow | null => printingFlow().flow
  const [refreshKey, setRefreshKey] = createLatestSignal(0)
  const [pendingNav, setPendingNav] = createLatestSignal<PendingNavigation | null>(null)

  const [status, statusActions] = useEditorStatus()
  const t = useT()
  const listType = (): ListType => config.listType
  const dialogs = useDialogState()
  const navigationGuard = useNavigationGuard()

  const currency = config.currency ?? ((): PriceCurrency => DEFAULT_CURRENCY)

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

  // `slug` moves the moment another list is picked, so until that list's load
  // lands (or when it fails) the state is still the previous list's — and
  // nothing may edit it or save it as the new one.
  const editsLoaded = (): boolean => {
    const state = session()
    return state !== null && state.load.slug === slug()
  }

  const isDataReady = createMemo(() => {
    const state = session()
    return state !== null && config.hasData(state.data) && editsLoaded() && !status.loading
  })

  // Set while a transaction callback runs. The callback sees only its `tx`:
  // anything else that wrote the session meanwhile would be overwritten by the
  // transaction's own publish, and a read would answer from before its edits.
  let transacting = false
  const insideTransaction = (what: string): Error =>
    new Error(t('errors.invariant.unhandled', { value: what }))

  /** The one writer of the session. Throws inside a transaction callback. */
  const publish = (next: EditorState<TData, TCardEntry> | null): void => {
    if (transacting) throw insideTransaction('publish')
    setSession(next)
  }

  /**
   * Run one gesture against the session as the last write left it, and publish
   * what it did in one write. Nothing runs while no list is loaded or the
   * loaded list is not the selected one. A transaction runs to its end before
   * the next one starts.
   */
  const transact: Transact<TData, TCardEntry> = (fn, options) => {
    if (transacting) throw insideTransaction('transact')
    const prev = session()
    if (prev === null || !editsLoaded()) return NOT_RUN
    transacting = true
    let run
    try {
      run = runTransaction(prev, ops, fn, options)
    } finally {
      transacting = false
    }
    const published = run.next !== prev
    if (published) publish(run.next)
    return { kind: 'ran', result: run.result, published }
  }

  /** See `UseEditorResult.refusesLineWithoutId`. */
  const refusesLineWithoutId = (cardIds: readonly number[]): boolean => {
    if (cardIds.length > 0) return false
    statusActions.setError(statusMessage('ui.editor.lineHasNoId'))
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
      statusActions.setError(statusMessage('ui.editor.cardChanged'))
    }
    return run
  }

  /**
   * A transaction bound to the list as it stands now ({@link TransactBinding}).
   * At call time it runs nothing, and says so in the error status, when the
   * session holds another load, the selected list is not the loaded one, or a
   * landed save has renumbered a line since (an id it holds may name another
   * line now). Bound while no list is loaded, it is inert and says nothing.
   */
  const boundTransact = (): Transact<TData, TCardEntry> => {
    const at = editsLoaded() ? session() : null
    if (at === null) return () => NOT_RUN
    const binding = bindingOf(at)
    return (fn, options) => {
      const now = session()
      if (now === null || !bindingIsCurrent(binding, now) || !editsLoaded()) {
        // A fresh message each time: the toast is keyed on the value, so a
        // second refusal shows again.
        statusActions.setError(statusMessage('ui.editor.listChangedWhileOpen'))
        return NOT_RUN
      }
      return transact(fn, options)
    }
  }

  // The list's identity for what was opened on it: the load and its
  // renumberings while the loaded list is the selected one, null otherwise;
  // changing only when one of them does.
  const listEpoch = createMemo(
    (): TransactBinding | null => {
      const state = session()
      return state !== null && state.load.slug === slug() ? bindingOf(state) : null
    },
    {
      equals: (a, b) =>
        a === b ||
        (a !== null && b !== null && a.load === b.load && a.renumberings === b.renumberings),
    },
  )

  /**
   * The session as the last write left it, for a handler that changes nothing.
   * Throws inside a transaction callback, which reads its `tx` instead.
   */
  const read = <R>(
    fn: (state: EditorState<TData, TCardEntry>, modelOps: EditorModelOps<TData>) => R,
  ): R | undefined => {
    if (transacting) throw insideTransaction('read')
    const state = session()
    return state !== null && editsLoaded() ? fn(state, ops) : undefined
  }

  // Fetch list on mount
  onSettled(() => {
    config
      .fetchList()
      .then((response: unknown) => {
        const items = config.extractListItems(response)
        if (items) setList(items)
        // A deep-linked selection; the data-fetch effect below then loads it.
        // The two writes land in one flush, so the <select> marks its option
        // `selected` itself (see EditorShell) rather than relying on its value
        // binding running after the options render.
        if (initialSlug) setSlug(initialSlug)
      })
      .catch(() =>
        statusActions.setError(statusMessage('ui.editor.loadListFailed', { listType: listType() })),
      )
  })

  // Fetch data when slug changes
  createEffect(
    () => [slug(), refreshKey()] as const,
    ([s]) => {
      if (!s) return
      const controller = new AbortController()
      statusActions.loadStart()

      config
        .fetchData(s, controller.signal)
        .then((response: unknown) => {
          if (controller.signal.aborted) return
          const result = config.processLoadResponse(response)
          if (result) {
            const load: ListLoad<TData> = { slug: s, ...result }
            publish(createEditorState<TData, TCardEntry>(load, ops))
            config.loadCardData(response)
            statusActions.loadSuccess()
            // Sidecar trouble the load route reported (unreadable file, entries
            // for cards the list no longer holds), already rendered server-side.
            // Shown once per load, or the editor would edit a categories record
            // the server could not fully read with no sign of it.
            if (load.categoryWarnings.length > 0) {
              statusActions.setError(statusText(load.categoryWarnings.join(' ')))
            }
          } else {
            statusActions.loadError(statusMessage('ui.editor.loadFailed', { listType: listType() }))
          }
        })
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === 'AbortError') return
          statusActions.loadError(statusMessage('ui.editor.loadFailed', { listType: listType() }))
        })

      return () => controller.abort()
    },
  )

  const data = (): TData | null => session()?.data ?? null
  // A memo: the labels keep their identity across edits, so a reader re-runs
  // only when a load or the Labels modal changes them.
  const listLabels = createMemo((): readonly CardLabel[] | undefined => session()?.listLabels, {
    equals: (a, b) => a === b || (a !== undefined && b !== undefined && sameItems(a, b)),
  })

  const contentHash = (): string => session()?.contentHash ?? ''
  const sessionChanges = (): readonly ChangeEvent[] => session()?.log.changes ?? NO_CHANGES

  // For rendering. A handler reads the latest session instead (`dirtyNow`):
  // a memo answers from before a write the handler just made.
  const liveChanges = createMemo(
    (): readonly ChangeEvent[] => {
      const state = session()
      return state === null ? NO_CHANGES : liveChangesOf(state, ops)
    },
    { equals: sameItems },
  )
  const changeCount = createMemo(() => liveChanges().length)
  const canUndo = createMemo(() => (session()?.log.undoStack.length ?? 0) > 0)

  /** Whether the latest session has pending changes: what the navigation guard asks. */
  const dirtyNow = (): boolean => {
    const state = session()
    return state !== null && isDirty(state, ops)
  }

  /**
   * Route a navigation through the discard guard. With unsaved changes the
   * action is stashed and the discard dialog opened (it runs on confirm via
   * {@link handleDiscard}, and `onCancel` runs instead if the user backs out);
   * otherwise it runs immediately. Returns true when it ran synchronously.
   */
  const guardedNavigate = (proceed: () => void, onCancel?: () => void): boolean => {
    if (dirtyNow()) {
      // A second attempt (e.g. Back pressed twice before answering) supersedes
      // the first, which still has to undo whatever it did to get here.
      pendingNav()?.cancel?.()
      setPendingNav({ run: proceed, cancel: onCancel })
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
      isDirty: dirtyNow,
    }),
  )

  const handleSelect = (e: Event) => {
    const target = e.currentTarget as HTMLSelectElement
    const value = target.value || null
    if (value === slug()) return
    // The bound `value` only re-asserts when `slug` actually changes, so revert
    // the visible selection by hand when the switch is deferred for confirmation.
    if (!guardedNavigate(() => setSlug(value))) {
      target.value = slug() ?? ''
    }
  }

  const handleCancelDiscard = () => {
    const pending = pendingNav()
    setPendingNav(null)
    dialogs.closeDiscard()
    // Let the caller undo whatever it did to start the navigation (the admin
    // router restores the URL a refused Back/Forward already changed).
    pending?.cancel?.()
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
    // The search dialog opens from a keyboard shortcut even while another list
    // is loading: `transact` refuses an add then, which would land on the
    // previous list's data.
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
    if (run.kind === 'not-run' || run.result.copies.length === 0) return
    config.addCardData(cardName, scryfallCard, allPrintings)
    // A price hook failure doesn't block adding the card.
    void Promise.resolve(config.onCardAdded?.(cardName, scryfallCard)).catch(() => {})
  }

  // The change-printing flow's transaction, bound when the flow starts: the
  // printing is picked later, and a whole bulk run edits the list it began on.
  let printingTransact: Transact<TData, TCardEntry> | null = null

  const startChangePrinting = (target: CardContextInfo) => {
    if (!config.applyChangePrinting) return
    // A running bulk queue is kept behind the menu flow (`startPrintingFlow`),
    // so it keeps the binding it started with.
    if (printingFlow().queue.length === 0) printingTransact = boundTransact()
    setPrintingFlow((prev) => startPrintingFlow(prev, target))
  }

  const confirmChangePrintingCount = (count: number) => {
    setPrintingFlow((prev) => confirmPrintingCount(prev, count))
  }

  /** Begin a sequential change-printing run over many targets (bulk multi-select). */
  const startBulkChangePrinting = (selected: CardContextInfo[]) => {
    // A tile without an id is not edited: it gets no turn in the run.
    const targets = selected.filter((target) => target.cardIds.length > 0)
    if (!config.applyChangePrinting || targets.length === 0) return
    printingTransact = boundTransact()
    setPrintingFlow((prev) => startBulkPrintingFlow(prev, targets))
  }

  // The flow's binding goes with it: a flow that is over answers nothing.
  const advanceFlow = (): void => {
    const next = advancePrintingFlow(printingFlow())
    if (next.flow === null) printingTransact = null
    setPrintingFlow(next)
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
    if (flow && apply && bound) {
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
        statusActions.setError(statusMessage('ui.editor.printingChangeNotApplied'))
      }
    }
    advanceFlow()
  }

  // Sections live in the data for decks (`sectionsOf`) and in a separate order
  // for flat lists, replayed against the section changes. Handlers read the
  // `…Now` functions over the latest-valued session (a memo would answer from
  // before a write they just made, until the flush), and rendering reads the
  // memos.
  const sectionOrderNow = (): readonly string[] => {
    const state = session()
    return state === null ? [] : sectionOrderOf(state, ops)
  }
  const sectionOrder = createMemo((): string[] => [...sectionOrderNow()], { equals: sameItems })

  const sectionInfo = createMemo<SectionInfo[]>(
    () => {
      const state = session()
      const counts = state && ops.cardCountsBySection ? ops.cardCountsBySection(state.data) : {}
      return sectionInfoFrom(sectionOrder(), counts)
    },
    { equals: (a, b) => sameItems(a, b, sameRow) },
  )

  // The record the list shows and a save writes: cards with a line only.
  const categoriesRecord = createMemo((): CardCategoriesRecord => {
    const state = session()
    return state === null ? emptyCardCategoriesRecord() : liveCategoriesOf(state, ops)
  })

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

  const [textPrompt, setTextPrompt] = createLatestSignal<TextPromptState | null>(null)
  const closeTextPrompt = () => setTextPrompt(null)

  // Validation shared by the new-section and rename prompts, worded for the dialog.
  const sectionNameMessage = (value: string, allowExisting?: string): string | null => {
    const error = sectionNameError(sectionOrderNow(), value, allowExisting)
    if (error === null) return null
    return error.kind === 'required'
      ? t('ui.editor.sectionNameRequired')
      : t('ui.editor.sectionExists', { name: error.clash })
  }

  const promptNewSectionForCards = (
    targets: CardContextInfo[],
    bound: Transact<TData, TCardEntry> = boundTransact(),
  ) => {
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
    setTextPrompt({
      title: t('ui.editor.renameCategory'),
      label: t('ui.editor.categoriesLabel'),
      initialValue: oldName,
      confirmLabel: t('ui.editor.rename'),
      placeholder: t('ui.editor.newCategoryName'),
      // The vocabulary the rename gesture validates against: every card's
      // categories, a gone card's included.
      validate: (v) => {
        const state = session()
        const record = state === null ? emptyCardCategoriesRecord() : replayedCategoriesOf(state)
        return categoryRenameError(categoryManagerOrder(record), v.trim(), oldName)
      },
      onConfirm: (v) => {
        void bound((tx) => renameCategory(tx, oldName, v.trim()))
        closeTextPrompt()
      },
    })
  }

  /** Re-read the list from disk: what a discard in place and an owed reload do. */
  const reload = (): void => {
    setRefreshKey((key) => key + 1)
  }

  const handleUndo = () => {
    // Not while a save is in flight: it is sending these changes, and the
    // staged art its flush is about to write. The model refuses it too.
    if (status.saving) return
    // An undo can empty the pending list a renumbering save left owing a
    // re-read.
    const run = transact((tx) => {
      tx.undo()
      return reloadDue(tx.state, tx.ops)
    })
    if (run.kind === 'ran' && run.result) reload()
  }

  /**
   * Save the pending changes: begin (what to send, frozen until the answer),
   * commit, write the art the landed save released, then settle the answer
   * into the session as it stands by then — edits made while the request was
   * out stay pending.
   */
  const handleSave = async (): Promise<void> => {
    const commit = config.commit
    const prev = session()
    if (!commit || prev === null || !editsLoaded()) return
    const begun = beginSave(prev, ops)
    const outcome = begun.outcome
    if (outcome.kind === 'saving') return
    if (outcome.kind === 'nothing-to-save') {
      if (begun.state !== prev) publish(begun.state)
      if (outcome.refused.length > 0) {
        statusActions.setError(
          statusMessage('ui.editor.saveDroppedRefused', { count: outcome.refused.length }),
        )
      }
      return
    }
    const { ticket } = outcome
    if (begun.state !== prev) publish(begun.state)
    statusActions.saveStart()
    let result: CommitResult
    try {
      result = await commit({
        slug: ticket.slug,
        changes: ticket.sent,
        contentHash: ticket.contentHash,
        continueSession: ticket.continueSession,
      })
    } catch {
      result = REQUEST_FAILED
    }
    try {
      await finishSave(ticket, result)
    } catch {
      // Planning the art flush or settling the answer threw: the save is
      // given up, so neither saving flag outlives it.
      const latest = session()
      if (latest !== null && latest.load === ticket.load) {
        publish(abandonSave(latest, ticket))
        statusActions.saveError(REQUEST_FAILED_MESSAGE)
      } else {
        statusActions.saveAbandoned()
      }
    }
  }

  /**
   * The rest of a save once its request came back: write the art the landed
   * save released, settle the answer into the session as it stands by then,
   * and report.
   */
  const finishSave = async (ticket: SaveTicket<TData>, result: CommitResult): Promise<void> => {
    let flush: ArtFlush = NO_ART_FLUSH
    let artFailure: EditorStatusMessage | null = null
    const flushArt = config.flushArt
    if (result.kind === 'saved' && flushArt) {
      // The staged art as it stands now, art staged while the request was out
      // included; nothing when the list was replaced meanwhile.
      const current = session()
      const plan =
        current !== null && current.load === ticket.load
          ? planSaveArtFlush(current, ops, ticket, result.effects)
          : null
      if (plan !== null && plan.writes.length > 0) {
        // A flush that throws wrote nothing this editor knows of: the art
        // stays staged.
        const flushed = await flushArt(ticket.slug, plan.writes).catch(() => null)
        if (flushed !== null) {
          flush = { writes: plan.writes, landed: flushed.landed }
          artFailure = flushed.failure
        }
      }
    }

    // The session as the requests left it: settled against the latest write.
    const latest = session()
    const settled = latest === null ? null : settleSave(latest, ops, ticket, result, flush)
    if (settled !== null && settled.state !== latest) publish(settled.state)
    // A list switch or reload during the request: the answer belongs to a
    // list no longer on screen, which shows neither its success nor its failure.
    if (settled === null || settled.outcome.kind === 'stale') {
      statusActions.saveAbandoned()
      return
    }
    if (result.kind === 'failed') {
      // One error slot: the save's own failure is what it shows. The changes
      // refused at begin were dropped by the settle all the same.
      statusActions.saveError(result.message)
      return
    }
    statusActions.saveSuccess(savedStatus(result))
    if (settled.outcome.kind !== 'saved') return
    // What the model dropped: the changes refused at begin, and those the
    // replay over the saved file refused.
    const dropped = settled.outcome.droppedRefused + settled.outcome.refused.length
    if (artFailure !== null) statusActions.setError(artFailure)
    else if (dropped > 0) {
      statusActions.setError(statusMessage('ui.editor.saveDroppedRefused', { count: dropped }))
    }
    // The server renumbered a line and nothing is pending: re-reading the list
    // is the whole fix for the number the editor's copy still holds — while
    // the list it settled is still the one selected.
    if (settled.outcome.needsReload && editsLoaded()) reload()
  }

  const importChanges = (imported: readonly ChangeEvent[]): ImportResult => {
    const run = transact((tx) => tx.importChanges(imported))
    if (run.kind === 'not-run') return { kind: 'imported', loaded: 0, conflicts: [] }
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
   * Restore a change list verbatim, without re-targeting. Unlike {@link importChanges}
   * (which re-aims an externally-authored file at the current IDs, allocating fresh
   * IDs for adds), this resumes an in-memory edit session captured from the *same*
   * baseline this editor just loaded, so every card ID — including the increments
   * behind "add a copy" — is preserved exactly rather than split into new entries.
   */
  const restoreChanges = (restored: readonly ChangeEvent[]): void => {
    void transact((tx) => tx.restore(restored))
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

  const handleDiscard = () => {
    const pending = pendingNav()
    const prev = session()
    // An in-place discard while a save is out would reload under the request,
    // and its answer would land on the pre-save list: refused. A discard to
    // leave goes ahead.
    if (pending === null && prev?.saving === true) {
      dialogs.closeDiscard()
      return
    }
    // Not through `transact`: a discard confirmed for a navigation away from a
    // list whose successor failed to load still drops the edits on screen.
    if (prev !== null) {
      const next = discard(prev, ops)
      if (next !== prev) publish(next)
    }
    dialogs.closeDiscard()
    if (pending) {
      // Discarding to leave: drop changes and run the deferred navigation. The
      // target load replaces the session, so no local refresh is needed.
      setPendingNav(null)
      pending.run()
    } else {
      // Discarding in place: reload the current selection from disk.
      reload()
    }
  }

  return {
    slug,
    list,
    showSelector: config.showSelector ?? true,
    data,
    contentHash,
    listLabels,
    adoptMetadata: (adoption: MetadataAdoption, setsLabels: boolean) =>
      void transact((tx) => tx.adoptMetadata(adoption, setsLabels)),
    currency,
    isDataReady,

    transact,
    transactCard,
    refusesLineWithoutId,
    boundTransact,
    listEpoch,
    read,
    customArt,
    sessionChanges,
    liveChanges,
    changeCount,
    canUndo,

    status,
    statusActions,
    dialogs,

    changePrinting,
    startChangePrinting,
    startBulkChangePrinting,
    confirmChangePrintingCount,
    handleChangePrintingSelect,
    cancelChangePrinting,

    addedCardNames,

    handleSelect,
    handleCancelDiscard,
    handleToggleFoil,
    handleAddCardFromSearch,
    handleUndo,
    handleSave,
    handleDiscard,
    importChanges,
    restoreChanges,

    sectionOrder,
    categoriesRecord,
    categoriesJson,
    handleSetCategoryOrder,
    handleRemoveCategory,
    sectionInfo,
    handleAddSection,
    handleRemoveSection,
    handleMoveCardsToSection,
    moveTargets: () => config.moveTargets?.(slug()) ?? [],
    swapSources: () => config.swapSources,

    textPrompt,
    closeTextPrompt,
    promptNewSectionForCards,
    promptRenameSection,
    promptRenameCategory,
  }
}
