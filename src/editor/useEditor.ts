import { createEffect, createMemo, onSettled, onCleanup } from 'solid-js'
import { replaySectionOrder } from '../changes/change-event'
import { hasCardCategory, withoutCardCategory, type CardCategory } from '../card/card-categories'
import {
  applyCategoryChangesToRecord,
  cardCategoriesOf,
  cardCategoriesToJson,
  recordFromJson,
  emptyCardCategoriesRecord,
  orderedCategoryEntries,
  removeCategoryFromRecord,
  type CardCategoriesJson,
  type CardCategoriesRecord,
} from '../list/card-categories-record'
import { categoryManagerOrder, categoryRenameError, recordWithoutCardNames } from './category-edits'
import type { Finish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import { applyCardTagsEdit } from './card-tags-edit'
import type { PriceCurrency } from '../pricing/price-currency'
import { DEFAULT_CURRENCY } from '../pricing/price-currency'
import type { ChangeEvent, CardPrintingOptions } from '../changes/change-event'
import { importIntoList } from './import-changes'
import { ID_LANDING } from '../changes/replay-ids'
import type { ContextMenuState, CardContextInfo } from '../list-view/card-context'
import { statusMessage, statusText } from './editor-status'
import { useEditorStatus } from './useEditorStatus'
import type { ListType } from '../list/list-type'
import { useT } from '../ui/i18n'
import { useDialogState } from './useDialogState'
import { useCardIdPool } from './useCardIdPool'
import { useCardChanges } from './useCardChanges'
import type { UndoEntry } from './change-log'
import { reconcileIdPoolForUndo, replayChanges, type ReplayResult } from './reconcile-undo'
import type { UnmatchedChange } from '../changes/apply-batch'
import {
  addCardArtPlan,
  applyArtActions,
  artUndoActions,
  type AddedCopyOutcome,
} from './pending-art'
import { useNavigationGuard } from './navigation-guard'
import { clampQuantity } from '../ui/quantity'
import { createLatestSignal } from '../ui/latest-signal'
import type {
  AddCardExtras,
  ChangePrintingFlow,
  ChangePrintingTools,
  EditorConfig,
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
import {
  canonicalSection as canonicalSectionIn,
  moveBaselineSection,
  sectionInfoFrom,
  sectionNameError,
  typedSectionHeading,
} from './section-edits'
import { addedCardNamesFrom } from './session-changes'

/** A navigation deferred until the user confirms discarding unsaved changes. */
type PendingNavigation = { run: () => void; cancel?: () => void }

/** Upper bound on copies a single add-from-search may commit. */
const MAX_ADD_COPIES = 999

/** Whether two section orders name the same sections in the same order. */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

export function useEditor<TData, TCardEntry = unknown>(
  config: EditorConfig<TData>,
  initialSlug?: string | null,
): UseEditorResult<TData, TCardEntry> {
  const [slug, setSlug] = createLatestSignal<string | null>(null)
  const [list, setList] = createLatestSignal<ListItem[]>([])
  // Every signal here is latest-valued: the editor's handlers write and then
  // read back in the same synchronous frame (did that removal take the last
  // line of a name? which flow step comes next?), and must see their writes.
  const [data, setData] = createLatestSignal<TData | null>(null as Exclude<TData | null, Function>)
  const [contentHash, setContentHash] = createLatestSignal<string>('')
  // True once this editing session has saved at least once. Subsequent saves
  // fold into the same changelog entry; reloading the list starts a new session.
  const [hasSavedThisSession, setHasSavedThisSession] = createLatestSignal(false)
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
  const pool = useCardIdPool()
  const changes = useCardChanges<TCardEntry>()
  const navigationGuard = useNavigationGuard()

  const currency = config.currency ?? ((): PriceCurrency => DEFAULT_CURRENCY)
  let original: TData | null = null
  // Section order as loaded from disk. The live order is this replayed against the
  // section-structural changes (see `sectionOrder`), so it stays correct across undo.
  // A signal (not a plain variable) so `sectionOrder` re-renders when a new list
  // loads, independent of the `changes` write that happens alongside it.
  const [originalSectionOrder, setOriginalSectionOrder] = createLatestSignal<string[]>([])
  // The categories sidecar as loaded from disk. The live record is this replayed
  // against the session's category events (see `categoriesRecord`). A signal for
  // the same reason `originalSectionOrder` is one.
  const [originalCategories, setOriginalCategories] = createLatestSignal<CardCategoriesRecord>(
    emptyCardCategoriesRecord(),
  )

  // The list `data`, `original` and `contentHash` belong to: set beside them
  // when a load lands. `slug` moves the moment another list is picked, so
  // until that list's load lands (or when it fails) the data on screen is still
  // the previous list's — and nothing may edit it or save it as the new one.
  const [loadedSlug, setLoadedSlug] = createLatestSignal<string | null>(null)
  const editsLoaded = (): boolean => loadedSlug() !== null && loadedSlug() === slug()

  const isDataReady = createMemo(() => {
    const d = data()
    return d !== null && config.hasData(d) && editsLoaded() && !status.loading
  })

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
            setData(() => result.data)
            original = result.data
            setLoadedSlug(s)
            const loadedOrder = result.extra.sectionOrder
            setOriginalSectionOrder(
              Array.isArray(loadedOrder)
                ? loadedOrder.filter((s): s is string => typeof s === 'string')
                : [],
            )
            setOriginalCategories(recordFromJson(result.extra.categories))
            pool.resetPool(result.poolIds)
            config.loadCardData(response)
            setContentHash(result.contentHash)
            changes.discardAll()
            setHasSavedThisSession(false)
            statusActions.loadSuccess()
            // Sidecar trouble the load route reported (unreadable file, entries
            // for cards the list no longer holds), already rendered server-side.
            // Shown once per load, or the editor would edit a categories record
            // the server could not fully read with no sign of it.
            const categoryWarnings = result.extra.categoryWarnings
            if (Array.isArray(categoryWarnings) && categoryWarnings.length > 0) {
              statusActions.setError(statusText(categoryWarnings.join(' ')))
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
   * Backs both the menu foil toggle and the bulk "Set as Foil/Nonfoil" actions.
   */
  const handleSetFinishFor = (cardName: string, finish: Finish, cardId?: number) => {
    const d = data()
    if (!d) return
    const id = cardId ?? config.findCardId(d, cardName)
    // Apply first, and record the change only if it landed. The engine refuses
    // a foil/etched token on a line that pins no printing, and a change event
    // for an edit the data never took would save an edit the file cannot hold.
    // Bulk callers rely on this: a mixed selection foils the pinned cards and
    // silently skips the name-only ones rather than failing as a whole.
    let missed = false
    const next = config.applyChange(
      d,
      { action: 'set-finish', cardName, finish, cardId: id },
      { onMiss: () => (missed = true) },
    )
    if (missed) return
    const originalFinish: Finish = original
      ? config.findOriginalFinish(original, cardName, id)
      : 'nonfoil'
    changes.setFinish(cardName, finish, originalFinish, id)
    setData(() => next)
  }

  /**
   * Set an explicit language on one targeted card, mirroring
   * {@link handleSetFinishFor}. `cardId` should be supplied when a specific copy
   * is meant — flat lists have one entry per copy, so resolving by name alone
   * would be ambiguous. Consolidation folds a missing original to `en` (a bare
   * line always means English), so restoring the on-disk language cancels the
   * pending change.
   */
  const handleSetLanguageFor = (cardName: string, language: CardLanguage, cardId?: number) => {
    const d = data()
    if (!d) return
    const id = cardId ?? config.findCardId(d, cardName)
    const originalLanguage = original
      ? config.findOriginalLanguage?.(original, cardName, id)
      : undefined
    changes.setLanguage(cardName, language, originalLanguage, id)
    setData((prev) =>
      prev !== null
        ? config.applyChange(prev, { action: 'set-language', cardName, language, cardId: id })
        : prev,
    )
  }

  const handleSetTagsFor = (
    cardName: string,
    tags: readonly CardTag[],
    currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ) => {
    const d = data()
    if (!d) return
    const id = cardId ?? config.findCardId(d, cardName)
    applyCardTagsEdit(
      { changes, setData, applyChange: config.applyChange },
      { cardName, cardId: id, tags, currentTags },
    )
  }

  const handleSetFoil = () => {
    const menu = contextMenuCard()
    const d = data()
    if (!menu || !d) return
    // The tile's own id decides which copy toggles — and which copy's finish
    // decides the direction. Falling back to a name lookup only when the tile
    // carries no id (a card added this session, before the save assigns one).
    const cardId = menu.cardIds[0] ?? config.findCardId(d, menu.cardName)
    const currentFinish = config.findCurrentFinish(d, menu.cardName, cardId)
    const newFinish: Finish =
      currentFinish === 'foil' || currentFinish === 'etched' ? 'nonfoil' : 'foil'
    handleSetFinishFor(menu.cardName, newFinish, cardId)
    setContextMenuCard(null)
  }

  const handleAddCardFromSearch = async (
    cardName: string,
    options?: CardPrintingOptions,
    scryfallCard?: ScryfallCard,
    allPrintings?: ScryfallCard[],
    quantity = 1,
    extras?: AddCardExtras,
  ) => {
    // The search dialog opens from a keyboard shortcut even while another list
    // is loading: an add then would land on the previous list's data.
    if (!editsLoaded()) return
    // Normalize the set code to lowercase at this single boundary so every
    // downstream consumer (change events and in-memory entries) stores it
    // lowercase, per the set-code normalization rule.
    const normalized: CardPrintingOptions = options
      ? { ...options, set: options.set?.toLowerCase() }
      : {}
    // Capped as much to keep a bad caller from emitting an unbounded run of
    // change events as to bound what the dialog can ask for.
    const copies = clampQuantity(quantity, 1, MAX_ADD_COPIES)
    const labels = extras?.labels
    const art = extras?.art ?? null
    // The copies' writes land in one flush, so the view repaints once.
    // Resolved against the data as it stands *before* the first copy is
    // applied: afterwards the new line exists and every further copy merges
    // into it.
    const currentData = data()
    const mergeTarget =
      currentData !== null
        ? (config.mergeLine?.(
            currentData,
            {
              action: 'add',
              cardName,
              set: normalized.set,
              collectorNumber: normalized.collectorNumber,
              finish: normalized.finish,
              condition: normalized.condition,
              language: normalized.language,
              labels,
            },
            undefined,
          ) ?? null)
        : null
    // One `add` event per copy — the change format has no quantity field.
    // Decks fold the copies into one entry, so they all share a card ID — the
    // line's own when the copies merge onto one the deck already has, so no id
    // is drawn for a line that never exists; flat lists store one entry per
    // copy and each needs its own.
    const shares = config.copyModel === 'quantity'
    // A merge onto a line with no id yet draws none either.
    const sharedId = !shares ? undefined : mergeTarget ? mergeTarget.cardId : pool.allocate()
    const outcomes: AddedCopyOutcome[] = []
    const entries: UndoEntry[] = []
    for (let i = 0; i < copies; i++) {
      const cardId = shares ? sharedId : pool.allocate()
      const result = changes.addCard(cardName, { ...normalized, cardId, labels })
      setData((prev) =>
        prev !== null
          ? config.applyChange(prev, {
              action: 'add',
              cardName,
              set: normalized.set,
              collectorNumber: normalized.collectorNumber,
              finish: normalized.finish,
              condition: normalized.condition,
              language: normalized.language,
              labels,
              cardId,
            })
          : prev,
      )
      entries.push(result.entry)
      outcomes.push(
        result.kind === 'cancelled'
          ? { kind: 'cancelled', cardId, survivorId: result.cancelled?.cardId }
          : { kind: 'recorded', cardId },
      )
    }
    // Where the art belongs, planned over every copy at once: a copy that
    // cancelled a removal brings its line back, and the copies after it join
    // that line rather than staging a clear over its art. Each copy's undo
    // entry keeps what its edits replaced, so undoing the copy puts back
    // exactly that. (Filed on the entry itself — written after the copy was
    // recorded, since the plan needs every copy's outcome — so the copies the
    // stack makes of an entry carry it along.)
    const staging = config.art
    if (staging) {
      const plan = addCardArtPlan({
        mergeTarget,
        art,
        copies: outcomes,
        copyModel: config.copyModel,
      })
      for (const [index, actions] of plan.entries()) {
        const entry = entries[index]
        const restores = applyArtActions(actions, staging)
        if (entry && restores.length > 0) entry.artRestores = restores
      }
    }
    config.addCardData(cardName, scryfallCard, allPrintings)

    try {
      await config.onCardAdded?.(cardName, scryfallCard)
    } catch {
      // Price hook failure doesn't block adding the card
    }
  }

  const changePrintingTools: ChangePrintingTools = {
    setPrinting: (cardName, target, original, cardId) =>
      changes.setPrinting(cardName, target, original, cardId),
    addCard: (cardName, options) => changes.addCard(cardName, options),
    decrementCard: (cardName, cardId, labels, tags) =>
      changes.decrementCard(cardName, cardId, undefined, labels, tags),
    allocateId: () => pool.allocate(),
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
    const d = data()
    if (!flow || !d || !config.applyChangePrinting) {
      setPrintingFlow(advancePrintingFlow)
      return
    }
    // Register the chosen printing's card data so the editor immediately shows
    // the new printing's image/price. The card-data store is separate from the
    // entry list and is keyed by name and set:collector_number, so without this
    // the entry would update but its rendered card would not.
    config.addCardData(flow.target.cardName, scryfallCard, allPrintings)
    // Normalize the set code to lowercase at this single boundary so every
    // downstream consumer (change events and in-memory entries) stores it
    // lowercase, per the set-code normalization rule.
    const normalizedOptions: CardPrintingOptions = options
      ? { ...options, set: options.set?.toLowerCase() }
      : {}
    config.applyChangePrinting({
      applyChange: config.applyChange,
      data: d,
      original,
      target: flow.target,
      count: flow.count,
      options: normalizedOptions,
      tools: changePrintingTools,
      setData,
    })
    setPrintingFlow(advancePrintingFlow)
  }

  // Sections live in the data for decks (`sectionsOf`) and in a separate order list for flat
  // lists, where the live order is the loaded order replayed against the section changes.
  // Two readings of each: the handlers read the `…Now` functions over the
  // latest-valued data and changes (a memo would answer from before a write
  // they just made, until the flush), and rendering reads the memos.
  const sectionOrderNow = (): string[] => {
    const d = data()
    if (config.sectionsOf && d) return config.sectionsOf(d)
    return replaySectionOrder(originalSectionOrder(), changes.changes())
  }
  const sectionOrder = createMemo(sectionOrderNow, { equals: sameStrings })

  const sectionInfo = createMemo<SectionInfo[]>(() => {
    const d = data()
    const counts = d && config.cardCountsBySection ? config.cardCountsBySection(d) : {}
    return sectionInfoFrom(sectionOrder(), counts)
  })

  const categoriesRecordNow = (): CardCategoriesRecord =>
    applyCategoryChangesToRecord(originalCategories(), changes.changes())
  const categoriesRecord = createMemo(categoriesRecordNow)

  // One derivation of the JSON shape the read pages take, so the three editor
  // bodies neither repeat it nor hand the page a fresh object every render.
  const categoriesJson = createMemo<CardCategoriesJson>(() =>
    cardCategoriesToJson(categoriesRecord()),
  )

  const handleSetCategoriesFor = (cardName: string, categories: CardCategory[]) => {
    // The baseline is the *loaded* record, never the live one: that is what makes
    // "restore the original ⇒ record nothing" work. No `setData` — categories are
    // not in the card data.
    changes.setCategories(cardName, categories, cardCategoriesOf(originalCategories(), cardName))
  }

  const handleRenameCategory = (from: CardCategory, to: CardCategory) => {
    // Validated against the *resolved* order — the same list the Manage modal
    // shows — so a rename onto a category cards use but `order` never named is
    // refused instead of silently merging two categories.
    if (categoryRenameError(categoryManagerOrder(categoriesRecordNow()), to, from) !== null) return
    changes.addChange({ action: 'rename-category', category: from, newCategory: to })
  }

  const handleSetCategoryOrder = (order: CardCategory[]) => {
    changes.addChange({ action: 'set-category-order', order })
  }

  const handleRemoveCategory = (category: CardCategory) => {
    const record = categoriesRecordNow()
    // One flush for the whole removal: each `set-categories` writes both the
    // changes and the undo signals, so an unbatched loop re-runs every memo that
    // reads them once per affected card.
    for (const entry of orderedCategoryEntries(record)) {
      if (!hasCardCategory(entry.categories, category)) continue
      handleSetCategoriesFor(entry.name, withoutCardCategory(entry.categories, category))
    }
    // The order comes from the pure helper; the events remain the source of truth.
    handleSetCategoryOrder(removeCategoryFromRecord(record, category).order)
  }

  const canonicalSection = (name: string): string | undefined =>
    canonicalSectionIn(sectionOrderNow(), name)

  const handleAddSection = (name: string) => {
    if (sectionNameError(sectionOrderNow(), name) !== null) return
    const trimmed = typedSectionHeading(sectionOrderNow(), name)
    changes.addChange({ action: 'add-section', section: trimmed })
    setData((prev) =>
      prev !== null ? config.applyChange(prev, { action: 'add-section', section: trimmed }) : prev,
    )
  }

  const handleRenameSection = (oldName: string, newName: string) => {
    if (sectionNameError(sectionOrderNow(), newName, oldName) !== null) return
    const trimmed = typedSectionHeading(sectionOrderNow(), newName)
    if (trimmed === oldName) return
    changes.addChange({ action: 'rename-section', section: oldName, newSection: trimmed })
    setData((prev) =>
      prev !== null
        ? config.applyChange(prev, {
            action: 'rename-section',
            section: oldName,
            newSection: trimmed,
          })
        : prev,
    )
  }

  const handleRemoveSection = (name: string) => {
    const info = sectionInfo().find((s) => s.name === name)
    if (!info || info.count > 0) return
    changes.addChange({ action: 'remove-section', section: name })
    setData((prev) =>
      prev !== null ? config.applyChange(prev, { action: 'remove-section', section: name }) : prev,
    )
  }

  /**
   * Move one or more targeted cards into a section, creating it if needed. The
   * destination section is resolved/created once up front, then each target's move
   * is applied. Backs both the single-card menu move and the bulk multi-select move.
   */
  const handleMoveCardsToSection = (targets: CardContextInfo[], section: string) => {
    const d = data()
    if (!d || targets.length === 0) return
    const raw = section.trim()
    if (!raw) return
    // Resolve to an existing section's canonical casing when one matches case-insensitively;
    // otherwise create the new section first so it persists even if no other card lands there.
    const existing = canonicalSection(raw)
    const trimmed = existing ?? typedSectionHeading(sectionOrderNow(), raw)
    if (!existing) handleAddSection(trimmed)
    for (const target of targets) {
      const cardId = target.cardIds[0]
      const originalSection = moveBaselineSection(original, target, config.cardSectionOf)
      changes.setSection(target.cardName, trimmed, originalSection, cardId)
      setData((prev) =>
        prev !== null
          ? config.applyChange(prev, {
              action: 'set-section',
              cardName: target.cardName,
              section: trimmed,
              cardId,
            })
          : prev,
      )
    }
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
      validate: (v) =>
        categoryRenameError(categoryManagerOrder(categoriesRecordNow()), v.trim(), oldName),
      onConfirm: (v) => {
        handleRenameCategory(oldName, v.trim())
        closeTextPrompt()
      },
    })
  }

  /**
   * Take the changes a replay refused back out of the pending list. The engines
   * are the authority on what a list can hold, so a change they will not apply
   * is not a pending edit — and a save that posted it would write a changelog
   * entry for an edit the file never took.
   */
  const dropRefusedChanges = (refused: readonly UnmatchedChange<ChangeEvent>[]) => {
    if (refused.length === 0) return
    changes.dropChanges(new Set(refused.map((item) => item.change.id)))
  }

  /**
   * Rebuild the data from the baseline, take the refused changes back out of
   * the pending list, and publish the result. Every replay goes through here so
   * the drop is part of replaying rather than something each caller remembers.
   */
  const replayAndDrop = (
    baseline: TData,
    list: readonly ChangeEvent[],
  ): ReplayResult<TData, ChangeEvent> => {
    const replayed = replayChanges(baseline, list, config.applyChange)
    // One update: memos never see the drop without the data it belongs to.
    dropRefusedChanges(replayed.refused)
    setData(() => replayed.data)
    return replayed
  }

  const handleUndo = () => {
    // Nothing to replay over: leave the stack alone rather than pop an entry
    // the list never reverts. Nor while a save is in flight: it is sending
    // these changes, and the staged art its flush is about to write.
    const origData = original
    if (!origData || status.saving) return
    const result = changes.undo()
    if (!result) return
    const { entry, remainingChanges } = result
    // A change the replay could not take is no longer a pending edit: keeping
    // it would put an edit in the changelog that the saved file does not
    // contain.
    const replayed = replayAndDrop(origData, remainingChanges)
    // Replayed first, so an undone copy whose line is still there (an
    // increment, or an add that merged onto a line) keeps that line's id out
    // of the pool — and judged against the changes that survived the replay,
    // so a refused add does not hold its id.
    const liveIds = new Set(config.getOriginalCardNames(replayed.data).keys())
    const pending = changes.changes()
    reconcileIdPoolForUndo(pool.release, pool.claim, entry, pending, liveIds)
    // The art the undone action staged goes back to what it replaced — and
    // only that, and only where nothing staged since has replaced it.
    const staging = config.art
    if (staging && entry.artRestores) {
      applyArtActions(artUndoActions(entry.artRestores, staging.staged), staging)
    }
  }

  const handleSave = async () => {
    // Saved to the list the data was loaded from, and only while that is the
    // list selected.
    const s = loadedSlug()
    const d = data()
    if (!s || !editsLoaded() || !d || !config.hasData(d)) return
    if (changes.changes().length === 0 || !original) return
    // The route replays these events over the file rather than writing what is
    // on screen, so the two must agree: replay them over the baseline first,
    // drop any the engine refuses, and show exactly what will be written.
    const baseline = original
    const checked = replayAndDrop(baseline, changes.changes())
    if (checked.refused.length > 0) {
      statusActions.setError(
        statusMessage('ui.editor.saveDroppedRefused', { count: checked.refused.length }),
      )
    }
    const sent = changes.changes()
    if (sent.length === 0) return
    // Snapshot before committing: `categoriesRecord` is the loaded record
    // replayed over the pending changes — without adopting the saved state it
    // would snap back to the pre-save vocabulary once they are cleared.
    const savedCategories = categoriesRecordNow()
    const result = await config.commit({
      slug: s,
      changes: sent,
      contentHash: contentHash(),
      continueSession: hasSavedThisSession(),
      statusActions,
    })
    if (!result?.contentHash) return
    // A list switch or reload during the request replaced the baseline: this
    // answer belongs to a list no longer on screen, which keeps its own hash.
    if (original !== baseline) return

    const sentIds = new Set(sent.map((change) => change.id))
    const touchedInFlight = changes.changes() !== sent
    const remaining = changes.changes().filter((change) => !sentIds.has(change.id))
    setContentHash(result.contentHash)
    setHasSavedThisSession(true)
    // The saved events are now part of the file, so they move from the pending
    // list into the baseline the next undo replays from — otherwise undoing a
    // later edit would replay onto the load-time list and lose this save.
    original = checked.data
    setOriginalSectionOrder(replaySectionOrder(originalSectionOrder(), sent))
    // A save is an undo boundary. Edits made while the request was in flight
    // stay pending, replayed over the new baseline so the screen shows the
    // file plus exactly those — including the case where one of them undid
    // or cancelled a change that had already been sent, which is now on disk.
    if (touchedInFlight) {
      changes.loadChanges(remaining)
      replayAndDrop(original, remaining)
    } else {
      changes.discardAll()
    }
    // What is on disk now is the new baseline for the next edit's "restore the
    // original ⇒ record nothing" test. The server's word wins on pruning: names
    // it dropped are gone from the file.
    setOriginalCategories(recordWithoutCardNames(savedCategories, result.prunedCategories ?? []))
    const effects = result.effects ?? []
    // Every id the file now holds is spoken for, including ones the server gave
    // lines this editor never numbered (a hand-added line without an `&N`):
    // the pool must not hand any of them to the next card added.
    for (const effect of effects) {
      if (effect.action !== 'removed') pool.claim(effect.cardId)
    }
    // Only on a save that actually landed: the effects say which `&N` each
    // line ended up with, which is what a staged art write has been waiting
    // for. A failed or conflicted save leaves the staging alone to be flushed
    // by the next attempt.
    void config.onSaved?.(effects)
    // The server renumbers a line only when two claimed one `&N`; the editor's
    // copy still holds the old number, which later events would aim at. With
    // nothing pending, re-reading the list is the whole fix.
    if (remaining.length === 0 && effects.some((effect) => effect.previousCardId !== undefined)) {
      setRefreshKey((key) => key + 1)
    }
  }

  const importChanges = (imported: ChangeEvent[]): ImportResult => {
    const orig = original
    const d = data()
    if (!orig || !d || !editsLoaded()) return { loaded: 0, conflicts: [] }
    // Re-target against the on-disk baseline, then give each new line its id
    // in apply order — a line the import removes first releases its id for a
    // later add, and a deck copy that merges onto a line takes that line's id.
    // The reducer and merge probe are this editor's own, bound to the list's
    // default labels, so the stamped ids are the ones a save would give.
    const importResult = importIntoList({
      data: orig,
      changes: imported,
      currentNames: config.getOriginalCardNames(orig),
      ops: {
        apply: config.applyChange,
        cardIds: (list) => [...config.getOriginalCardNames(list).keys()],
        mergeLine: config.mergeLine,
        ...ID_LANDING[config.listType],
      },
    })
    const retargeted = importResult.applied
    // Seeded from the lines the import leaves: an id an imported removal
    // freed is free again, as it would be had the edits been made here.
    pool.resetPool([...config.getOriginalCardNames(importResult.data).keys()])
    changes.loadChanges(retargeted)
    setData(() => importResult.data)

    // Load display data (image + price) for cards added by the import that the
    // list did not already contain. Reuses the same per-list hook as adding a card
    // from search; it pulls from the admin's local Scryfall cache. Fire-and-forget
    // — the tiles fill in reactively as each fetch resolves.
    for (const cardName of addedCardNamesFrom(retargeted, (name) => config.findCardId(orig, name)))
      void config.onCardAdded?.(cardName)

    return { loaded: retargeted.length, conflicts: importResult.conflicts }
  }

  /**
   * Restore a change list verbatim, without re-targeting. Unlike {@link importChanges}
   * (which re-aims an externally-authored file at the current IDs, allocating fresh
   * IDs for adds), this resumes an in-memory edit session captured from the *same*
   * baseline this editor just loaded, so every card ID — including the increments
   * behind "add a copy" — is preserved exactly rather than split into new entries.
   */
  const restoreChanges = (restored: ChangeEvent[]): void => {
    const orig = original
    if (!orig || restored.length === 0 || !editsLoaded()) return
    changes.loadChanges(restored)
    const replayed = replayAndDrop(orig, restored)
    // Seeded from the lines the resumed session holds, as an import is: an id
    // a restored removal freed is free again, as it was in the session.
    pool.resetPool([...config.getOriginalCardNames(replayed.data).keys()])
  }

  /**
   * Card names added during this session — an `add` change for a card that wasn't
   * in the on-disk original. Cards moved in from another list are recorded as
   * `move-from` on the source (not `add` here), so they're correctly excluded.
   *
   * `original` is a plain variable, not a signal, but reading it here is safe: it's
   * reassigned only on load and on a landed save, and both write the `changes`
   * signal this memo tracks in the same batch — so a stale `original` is never
   * observed.
   */
  const addedCardNames = createMemo((): string[] => {
    const orig = original
    return addedCardNamesFrom(changes.changes(), (name) =>
      orig ? config.findCardId(orig, name) : undefined,
    )
  })

  const handleDiscard = () => {
    changes.discardAll()
    if (original) {
      pool.resetPool([...config.getOriginalCardNames(original).keys()])
    }
    dialogs.closeDiscard()
    const pending = pendingNav()
    if (pending) {
      // Discarding to leave: drop changes and run the deferred navigation. The
      // target load resets pool/data, so no local refresh is needed.
      setPendingNav(null)
      pending.run()
    } else {
      // Discarding in place: reload the current selection from disk.
      setRefreshKey((k) => k + 1)
    }
  }

  return {
    slug,
    list,
    showSelector: config.showSelector ?? true,
    data,
    setData,
    contentHash,
    setContentHash: (hash: string) => setContentHash(hash),
    currency,
    getOriginal: () => original,
    isDataReady,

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
