/**
 * The list editor's reactive adapter. It holds the editor model's state for the
 * loaded list (`editor-model.ts`) in one latest-valued signal and publishes
 * every edit as one write of the next state: the handlers run the model's
 * operations through an edit transaction ({@link UseEditorResult.transact}),
 * and the save runs `beginSave` → commit → art flush → `settleSave` against
 * the state as the last write left it.
 *
 * The controllers write through a temporary facade (the marked block below):
 * slices of the state written one at a time, reconciled with the model's own
 * rules where the model has one.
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
import type { Finish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { PriceCurrency } from '../pricing/price-currency'
import { DEFAULT_CURRENCY } from '../pricing/price-currency'
import {
  movedCopyOf,
  printingOptionsFrom,
  type CardPrintingOptions,
  type ChangeEvent,
  type ChangeInput,
} from '../changes/change-event'
import { allocateId, clonePool, createIdPool } from '../card/card-id'
import type { ContextMenuState, CardContextInfo } from '../list-view/card-context'
import { statusMessage, statusText, type EditorStatusMessage } from './editor-status'
import { useEditorStatus } from './useEditorStatus'
import type { ListType } from '../list/list-type'
import { useT } from '../ui/i18n'
import { useDialogState } from './useDialogState'
import { foldGoneCardCategories, recordChange } from './change-log'
import {
  addedCardNamesOf,
  createEditorState,
  discard,
  liveCategoriesOf,
  liveChangesOf,
  poolAfterLines,
  reloadDue,
  replayedCategoriesOf,
  sectionOrderOf,
  type EditorModelOps,
  type EditorState,
  type ListLoad,
  type MetadataAdoption,
} from './editor-model'
import {
  abandonSave,
  beginSave,
  planSaveArtFlush,
  settleSave,
  type SaveTicket,
} from './editor-save'
import { NO_ART_FLUSH, artDisplay, stagedArtOnLines, type ArtFlush } from './editor-art'
import { fileArtRestoresByRemoval } from './pending-art'
import { createEditTransaction, type EditTransaction } from './edit-transaction'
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
  EditorChangesFacade,
  EditorConfig,
  EditorPoolFacade,
  ImportResult,
  ListItem,
  SectionInfo,
  TextPromptState,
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

/**
 * What a facade data write does with the staged art of the lines it drops:
 * files it on the undo entry that removed each line, or only drops it.
 */
type ArtRestoreFiling = 'on-undo' | 'drop'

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

export function useEditor<TData, TCardEntry = unknown>(
  config: EditorConfig<TData>,
  initialSlug?: string | null,
): UseEditorResult<TData, TCardEntry> {
  const [slug, setSlug] = createLatestSignal<string | null>(null)
  const [list, setList] = createLatestSignal<ListItem[]>([])
  // The model's state for the loaded list, replaced by every load. Latest-
  // valued: a handler that edits reads the state the last write left, and the
  // facade's writers read back what they just wrote.
  const [session, setSession] = createLatestSignal<EditorState<TData, TCardEntry> | null>(null)
  const [contextMenuCard, setContextMenuCard] = createLatestSignal<ContextMenuState | null>(null)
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
    cardNamesById: config.getOriginalCardNames,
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
  const transact = <R>(fn: (tx: EditTransaction<TData, TCardEntry>) => R): R | undefined => {
    if (transacting) throw insideTransaction('transact')
    const prev = session()
    if (prev === null || !editsLoaded()) return undefined
    const tx = createEditTransaction(prev, ops)
    transacting = true
    let result: R
    try {
      result = fn(tx)
    } finally {
      transacting = false
    }
    if (tx.state !== prev) publish(tx.state)
    return result
  }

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

  // ---------------------------------------------------------------------------
  // TEMPORARY FACADE. The controllers' write path until they edit through
  // `transact` (`changes`, `pool`, `data`, `setData`, `getOriginal`). Each
  // member writes one slice of the session (its log, pool or data) as the last
  // write left it. It exists only so the controllers compile: add no caller.

  /**
   * Replace the session with `fn`'s answer. Nothing while no list is loaded,
   * or while the one loaded is not the selected one (as `transact`).
   */
  const writeSession = (
    fn: (prev: EditorState<TData, TCardEntry>) => EditorState<TData, TCardEntry>,
  ): void => {
    const prev = session()
    if (prev === null || !editsLoaded()) return
    const next = fn(prev)
    if (next !== prev) publish(next)
  }

  /**
   * Record one change. While a save is out, a change it is sending is never
   * taken back: the opposite is recorded beside it (`sentChangeIds`).
   */
  const recordFacade = (input: ChangeInput, removedCardData?: TCardEntry): void =>
    writeSession((prev) => ({
      ...prev,
      log: recordChange(prev.log, input, removedCardData, prev.sentChangeIds).log,
    }))

  /** The pending changes: the pending list without its dormant category events. */
  const liveChanges = (): readonly ChangeEvent[] => {
    const state = session()
    return state === null ? [] : liveChangesOf(state, ops)
  }

  const changes: EditorChangesFacade<TCardEntry> = {
    changes: liveChanges,
    changeCount: () => liveChanges().length,
    canUndo: () => (session()?.log.undoStack.length ?? 0) > 0,
    addChange: (change, removedCardData) => recordFacade(change, removedCardData),
    decrementCard: (cardName, cardId, removedCardData, labels, tags) =>
      recordFacade({ action: 'remove', cardName, cardId, labels, tags }, removedCardData),
    addCard: (cardName, options) => recordFacade({ action: 'add', cardName, ...options }),
    removeCard: (cardName, options, removedCardData) =>
      recordFacade({ action: 'remove', cardName, ...options }, removedCardData),
    moveCardToList: (cardName, to, options = {}, removedCardData) =>
      // The payload goes through the one normalization every move event does,
      // as the transaction's `moveCardToList` does.
      recordFacade(
        {
          action: 'move-from',
          cardName,
          ...printingOptionsFrom(options),
          ...movedCopyOf(options),
          to,
        },
        removedCardData,
      ),
    // The model's latest-wins edit, which reads the line's own original.
    setLabel: (cardName, labels, cardId) =>
      void transact((tx) => tx.setLabel(cardName, labels, cardId)),
    // The shell's fold of a gone card's category events onto the removal's undo
    // entry. It has no frozen set: a sent `set-categories` of the card leaves
    // the pending list with the others (the settle drops a sent event by id).
    foldGoneCardCategories: (cardName) =>
      writeSession((prev) => {
        const log = foldGoneCardCategories(prev.log, cardName)
        return log === prev.log ? prev : { ...prev, log }
      }),
  }

  const pool: EditorPoolFacade = {
    allocate: () => {
      const prev = session()
      // With no editable list there is no pool to write: the id it would draw.
      if (prev === null || !editsLoaded()) {
        return allocateId(prev === null ? createIdPool([]) : clonePool(prev.pool))
      }
      const next = clonePool(prev.pool)
      const id = allocateId(next)
      publish({ ...prev, pool: next })
      return id
    },
    // The pool follows the lines: `setData` releases an id when its last line
    // leaves (I2), whatever the controller decided.
    release: () => {},
  }

  /**
   * `prev` with `data` as its data, the rest reconciled with what happened to
   * the lines by the model's rules: the pool releases every id whose line left
   * and claims every new one (I1, I2), and the staged art of an id that left is
   * dropped (I3). After a user's gesture (`filing: 'on-undo'`) that art is
   * filed on the undo entry whose step removed it, so undoing that step brings
   * it back with the line; otherwise (`'drop'`) it is only dropped.
   */
  const withFacadeData = (
    prev: EditorState<TData, TCardEntry>,
    data: TData,
    filing: ArtRestoreFiling,
  ): EditorState<TData, TCardEntry> => {
    const { pool } = poolAfterLines(
      ops,
      prev.data,
      data,
      prev.pool,
      prev.log.changes,
      prev.inFlightIds,
    )
    const { art, restores } = stagedArtOnLines(prev.art, ops.cardNamesById(data))
    const undoStack =
      filing === 'on-undo'
        ? fileArtRestoresByRemoval(prev.log.undoStack, restores)
        : prev.log.undoStack
    const log =
      undoStack === prev.log.undoStack ? prev.log : { changes: prev.log.changes, undoStack }
    return { ...prev, data, pool, art, log }
  }

  /** Replace the session's data ({@link withFacadeData}). */
  const setData = (update: (prev: TData | null) => TData | null): void =>
    writeSession((prev) => {
      const data = update(prev.data)
      return data === null || data === prev.data ? prev : withFacadeData(prev, data, 'on-undo')
    })

  const data = (): TData | null => session()?.data ?? null
  const getOriginal = (): TData | null => session()?.baseline ?? null

  // END OF TEMPORARY FACADE.
  // ---------------------------------------------------------------------------

  const contentHash = (): string => session()?.contentHash ?? ''
  const sessionChanges = (): readonly ChangeEvent[] => session()?.log.changes ?? []

  /**
   * Route a navigation through the discard guard. With unsaved changes the
   * action is stashed and the discard dialog opened (it runs on confirm via
   * {@link handleDiscard}, and `onCancel` runs instead if the user backs out);
   * otherwise it runs immediately. Returns true when it ran synchronously.
   */
  const guardedNavigate = (proceed: () => void, onCancel?: () => void): boolean => {
    if (changes.changeCount() > 0) {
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
      isDirty: () => changes.changeCount() > 0,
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

  /**
   * Set an explicit finish on one targeted card (vs {@link handleSetFoil}'s toggle).
   * `cardId` should be supplied by the caller when a specific copy is meant — flat
   * lists have one entry per copy, so resolving by name alone would be ambiguous.
   * An edit the engine refuses (a foil token on a line that pins no printing)
   * records nothing, so a mixed bulk selection foils the pinned cards and
   * skips the name-only ones.
   */
  const handleSetFinishFor = (cardName: string, finish: Finish, cardId?: number) => {
    transact((tx) => tx.setFinish(cardName, finish, cardId))
  }

  /** Set an explicit language on one targeted card, as {@link handleSetFinishFor} does a finish. */
  const handleSetLanguageFor = (cardName: string, language: CardLanguage, cardId?: number) => {
    transact((tx) => tx.setLanguage(cardName, language, cardId))
  }

  /** `_currentTags` is not read: the edit reads the line's live tags from the session. */
  const handleSetTagsFor = (
    cardName: string,
    tags: readonly CardTag[],
    _currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ) => {
    transact((tx) => {
      const id = cardId ?? tx.ops.findCardId(tx.data, cardName)
      return tx.setTags({
        cardName,
        cardId: id,
        tags,
        currentTags: tx.ops.findTags(tx.data, cardName, id),
      })
    })
  }

  const handleSetFoil = () => {
    const menu = contextMenuCard()
    if (!menu) return
    // The tile's own id decides which copy toggles, and which copy's finish
    // decides the direction; a tile without one resolves by name.
    transact((tx) => toggleFoil(tx, menu.cardName, menu.cardIds[0]))
    setContextMenuCard(null)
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
    const outcome = transact((tx) =>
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
    if (outcome === undefined || outcome.copies.length === 0) return
    config.addCardData(cardName, scryfallCard, allPrintings)
    // A price hook failure doesn't block adding the card.
    void Promise.resolve(config.onCardAdded?.(cardName, scryfallCard)).catch(() => {})
  }

  const startChangePrinting = (target: CardContextInfo) => {
    if (!config.applyChangePrinting) return
    setPrintingFlow((prev) => startPrintingFlow(prev, target))
  }

  const confirmChangePrintingCount = (count: number) => {
    setPrintingFlow((prev) => confirmPrintingCount(prev, count))
  }

  /** Begin a sequential change-printing run over many targets (bulk multi-select). */
  const startBulkChangePrinting = (targets: CardContextInfo[]) => {
    if (!config.applyChangePrinting || targets.length === 0) return
    setPrintingFlow((prev) => startBulkPrintingFlow(prev, targets))
  }

  // Close the flow; while a bulk run is active this opens the next queued card's.
  const cancelChangePrinting = () => setPrintingFlow(advancePrintingFlow)

  const handleChangePrintingSelect = (
    options?: CardPrintingOptions,
    scryfallCard?: ScryfallCard,
    allPrintings?: ScryfallCard[],
  ) => {
    const flow = changePrinting()
    const apply = config.applyChangePrinting
    if (flow && apply && editsLoaded()) {
      // Register the chosen printing's card data so the editor immediately
      // shows the new printing's image/price. The card-data store is separate
      // from the entry list and is keyed by name and set:collector_number, so
      // without this the entry would update but its rendered card would not.
      config.addCardData(flow.target.cardName, scryfallCard, allPrintings)
      // The set code is lowercased at this boundary, as an add's is.
      const printing: CardPrintingOptions = options
        ? { ...options, set: options.set?.toLowerCase() }
        : {}
      transact((tx) => apply(tx, { target: flow.target, count: flow.count, options: printing }))
    }
    setPrintingFlow(advancePrintingFlow)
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

  const handleSetCategoriesFor = (cardName: string, categories: CardCategory[]) => {
    transact((tx) => tx.setCategories(cardName, categories))
  }

  const handleRenameCategory = (from: CardCategory, to: CardCategory) => {
    transact((tx) => renameCategory(tx, from, to))
  }

  const handleSetCategoryOrder = (order: CardCategory[]) => {
    transact((tx) => tx.addChange({ action: 'set-category-order', order }))
  }

  const handleRemoveCategory = (category: CardCategory) => {
    transact((tx) => removeCategory(tx, category))
  }

  const handleAddSection = (name: string) => {
    transact((tx) => addSection(tx, name))
  }

  const handleRenameSection = (oldName: string, newName: string) => {
    transact((tx) => renameSection(tx, oldName, newName))
  }

  const handleRemoveSection = (name: string) => {
    transact((tx) => removeSection(tx, name))
  }

  /**
   * Move one or more targeted cards into a section, creating it if needed.
   * Backs both the single-card menu move and the bulk multi-select move.
   */
  const handleMoveCardsToSection = (targets: CardContextInfo[], section: string) => {
    transact((tx) => moveCardsToSection(tx, targets, section))
  }

  const handleMoveCardToSection = (target: CardContextInfo, section: string) => {
    handleMoveCardsToSection([target], section)
    setContextMenuCard(null)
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

  const promptNewSectionForCards = (targets: CardContextInfo[]) => {
    // Close the editor-level menu; the deck editor's parallel menu state is cleared by its wrapper.
    setContextMenuCard(null)
    setTextPrompt({
      title: t('ui.editor.moveToNewSection'),
      label: t('ui.editor.newSectionName'),
      initialValue: '',
      confirmLabel: t('ui.editor.move'),
      validate: (v) => sectionNameMessage(v),
      onConfirm: (v) => {
        handleMoveCardsToSection(targets, v.trim())
        closeTextPrompt()
      },
    })
  }

  const promptNewSectionForCard = (target: CardContextInfo) => promptNewSectionForCards([target])

  const promptRenameSection = (oldName: string) => {
    setTextPrompt({
      title: t('ui.editor.renameSection'),
      label: t('ui.editor.sectionName'),
      initialValue: oldName,
      confirmLabel: t('ui.editor.rename'),
      validate: (v) => sectionNameMessage(v, oldName),
      onConfirm: (v) => {
        handleRenameSection(oldName, v.trim())
        closeTextPrompt()
      },
    })
  }

  const promptRenameCategory = (oldName: CardCategory) => {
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
        handleRenameCategory(oldName, v.trim())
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
    const due = transact((tx) => {
      tx.undo()
      return reloadDue(tx.state, tx.ops)
    })
    if (due === true) reload()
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
    // Facade: a facade write can leave the data apart from the replay of the
    // pending list (the model's handlers cannot), so the screen takes what
    // the save sends. Not a user's gesture: the staged art of a line the
    // replay does not have is dropped, filed on no undo entry.
    const sending = ops.sameLines(ticket.replayed, begun.state.data)
      ? begun.state
      : withFacadeData(begun.state, ticket.replayed, 'drop')
    if (sending !== prev) publish(sending)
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
    const outcome = transact((tx) => tx.importChanges(imported))
    if (outcome === undefined) return { kind: 'imported', loaded: 0, conflicts: [] }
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
    transact((tx) => tx.restore(restored))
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
    setData,
    getOriginal,
    contentHash,
    adoptMetadata: (adoption: MetadataAdoption, setsLabels: boolean) =>
      void transact((tx) => tx.adoptMetadata(adoption, setsLabels)),
    currency,
    isDataReady,

    transact,
    read,
    customArt,
    sessionChanges,

    status,
    statusActions,
    dialogs,
    contextMenuCard,
    setContextMenuCard: (state) => setContextMenuCard(state),

    changePrinting,
    startChangePrinting,
    startBulkChangePrinting,
    confirmChangePrintingCount,
    handleChangePrintingSelect,
    cancelChangePrinting,

    changes,
    addedCardNames,
    pool,

    handleSelect,
    handleCancelDiscard,
    handleSetFoil,
    handleSetFinishFor,
    handleSetLanguageFor,
    handleSetTagsFor,
    handleAddCardFromSearch,
    handleUndo,
    handleSave,
    handleDiscard,
    importChanges,
    restoreChanges,

    sectionOrder,
    categoriesRecord,
    categoriesJson,
    handleSetCategoriesFor,
    handleRenameCategory,
    handleSetCategoryOrder,
    handleRemoveCategory,
    sectionInfo,
    handleAddSection,
    handleRenameSection,
    handleRemoveSection,
    handleMoveCardToSection,
    handleMoveCardsToSection,
    moveTargets: () => config.moveTargets?.(slug()) ?? [],
    swapSources: () => config.swapSources,

    textPrompt,
    closeTextPrompt,
    promptNewSectionForCard,
    promptNewSectionForCards,
    promptRenameSection,
    promptRenameCategory,
  }
}
