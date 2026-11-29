/**
 * The editor's type contract: the config a list page supplies to
 * {@link import('./useEditor').useEditor}, the result it hands back, and the
 * shapes the two share with the dialogs and controllers.
 */

import type { Accessor } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { CardCategory } from '../card/card-categories'
import type { CardCategoriesJson, CardCategoriesRecord } from '../list/card-categories-record'
import type { LabelOverride } from '../card/card-labels'
import type { CardArtRef } from '../list/card-art'
import type { Finish } from '../card/finish-condition'
import type { PriceCurrency } from '../pricing/price-currency'
import type { ListType } from '../list/list-type'
import type {
  ChangeEvent,
  ChangeInput,
  CardPrintingOptions,
  ListRef,
} from '../changes/change-event'
import type { ImportConflict } from './import-changes'
import type { ContextMenuState, CardContextInfo } from '../list-view/card-context'
import type { EditorStatus, EditorStatusActions } from './useEditorStatus'
import type { EditorStatusMessage } from './editor-status'
import type { DialogState } from './useDialogState'
import type {
  AddCardOptions,
  CopyModel,
  EditorModelOps,
  EditorState,
  ListLoad,
  MetadataAdoption,
  MoveCardOptions,
} from './editor-model'
import type { EditTransaction } from './edit-transaction'
import type { CommitSink } from './commit'
import type { ApplyChange } from '../changes/apply-batch'
import type { IdReplayOps } from '../changes/replay-ids'
import type { PendingArt } from './pending-art'
import type { CardArtRefs } from './card-art-view'
import type { SwapSourceProvider } from './swap-printings'

export type ListItem = { slug: string; name: string }

/**
 * What a "change printing" action applies: the targeted tile, how many of its
 * copies to retarget, and the chosen printing (set code already lowercased).
 */
export type ChangePrintingRequest = {
  /** Identity + current printing of the targeted tile. */
  target: CardContextInfo
  /** How many copies to retarget (1..target.quantity). */
  count: number
  /** The chosen printing (set/collectorNumber/finish/condition); empty = no specific printing. */
  options: CardPrintingOptions
}

/** UI state for the multi-step change-printing flow. */
export type ChangePrintingFlow = {
  target: CardContextInfo
  step: 'quantity' | 'printing'
  count: number
}

/** What a host's `processLoadResponse` makes of a load: the model's load, but for the slug the editor knows. */
export type LoadResult<TData> = Omit<ListLoad<TData>, 'slug'>

/** The model ops the deck / flat-list controller supplies: the reducer, the copy model, the id map and the merge probe. */
export type ControllerModelKeys =
  'listType' | 'copyModel' | 'applyChange' | 'cardNamesById' | 'mergeLine'

/**
 * Every reader the editor model needs off a list type: the model's ops
 * without the ones the controller supplies. Each list type's config module
 * exports its own (`DECK_MODEL_OPS`, `COLLECTION_MODEL_OPS`,
 * `WANTED_MODEL_OPS`).
 */
export type ListModelOps<TData> = Omit<EditorModelOps<TData>, ControllerModelKeys>

/** What an art flush wrote, and its first failure worded for the editor's banner. */
export type ArtFlushResult = { landed: readonly PendingArt[]; failure: EditorStatusMessage | null }

/**
 * Write the custom art a landed save released (the staged art of lines the
 * save gave an `&N`), for the list `slug`. Never rejects.
 */
export type ArtFlushSink = (slug: string, writes: readonly PendingArt[]) => Promise<ArtFlushResult>

/**
 * Commit a card chosen in the search dialog. Every argument past the name is
 * optional, so the dialog, the shell, and the editor share one type rather than
 * three hand-written copies that can silently drop a trailing argument.
 */
export type AddCardFromSearch = (
  cardName: string,
  options?: CardPrintingOptions,
  scryfallCard?: ScryfallCard,
  allPrintings?: ScryfallCard[],
  /** Copies to add. Defaults to 1. */
  quantity?: number,
  extras?: AddCardExtras,
) => void

/**
 * What the add dialog can attach to the new card beyond its printing: the label
 * override it starts under, and custom art for the line it becomes.
 *
 * Kept apart from {@link CardPrintingOptions} because neither is part of a
 * printing's identity — the labels ride the `add` event, while the art is list
 * metadata the editor stages against the id it allocates (see
 * `pending-art.ts`).
 */
export type AddCardExtras = {
  labels?: LabelOverride
  art?: CardArtRef
}

/**
 * The editor config a list page supplies. The copy model and the id→name map
 * are not part of it: they follow from the data shape, so the deck / flat-list
 * controller fills them in.
 */
export type ListEditorConfig<TData> = Omit<
  EditorConfig<TData>,
  'copyModel' | 'getOriginalCardNames'
>

export type EditorConfig<TData> = {
  /** See {@link CopyModel}. Supplied by the deck / flat-list controller. */
  copyModel: CopyModel
  /**
   * Fetch the raw list-of-items payload (passed to {@link EditorConfig.extractListItems}).
   * Admin hits `/api/decks` etc.; the public site resolves a single preloaded
   * item without a network call.
   */
  fetchList: () => Promise<unknown>
  /** Extract the list items from the {@link EditorConfig.fetchList} payload. */
  extractListItems: (response: unknown) => ListItem[]
  /**
   * Fetch the raw payload for one item (passed to {@link EditorConfig.processLoadResponse}).
   * Admin hits `/api/deck/{slug}`; the public site resolves its preloaded data.
   */
  fetchData: (slug: string, signal: AbortSignal) => Promise<unknown>
  /**
   * Persist the pending edits. See {@link CommitSink}. Omitted where there is
   * no server (the public editor exports instead).
   */
  commit?: CommitSink
  /** See {@link ArtFlushSink}. Omitted where art cannot be written (the public editor). */
  flushArt?: ArtFlushSink
  /** The list type's half of the editor model's ops. See {@link ListModelOps}. */
  model: ListModelOps<TData>
  /** Whether to render the list selector dropdown. Defaults to true (admin); the public single-item editor hides it. */
  showSelector?: boolean
  /**
   * Which kind of list this editor edits. Names the entity in status text
   * ("Loading deck…") by selecting a per-type message rather than splicing a
   * noun into a frame.
   */
  listType: ListType

  /** Process the load payload into editor state. Return null on failure. */
  processLoadResponse: (response: unknown) => LoadResult<TData> | null

  /** Load card display data from the full load payload */
  loadCardData: (response: unknown) => void
  /** Add a single card's display data after search selection */
  addCardData: (cardName: string, card?: ScryfallCard, printings?: ScryfallCard[]) => void
  /**
   * Hook run after a card is added from search, to load and apply its prices.
   * Admin fetches `/api/card-price`; the public site uses the printing already in
   * hand or its session cache. Optional — adding still works without prices.
   */
  onCardAdded?: (cardName: string, scryfallCard?: ScryfallCard) => Promise<void> | void
  /**
   * The line an add (or arriving move) of this card *merges* into, or `null`
   * when it starts a new line — the reducer's own probe, bound to the list's
   * default labels (so the third argument is not read). Decks fold a repeat of
   * the same printing (and label override) into one entry, so a fresh id would
   * never reach a card line — it would be logged as a phantom `&N`, burn a pool
   * id, and art staged against it would be written for a line that does not
   * exist. Art is per line, so the copies share the target line's.
   *
   * An Add Card carries that line's id instead of drawing a fresh one, art
   * staged for it lands on that line, and an import's replay folds copies by
   * the same probe. Omitted by list types whose adds never merge.
   */
  mergeLine?: IdReplayOps<TData>['mergeLine']
  /** Apply a change to the in-memory data, returning updated data */
  applyChange: ApplyChange<TData, ChangeInput>
  /**
   * Apply a "change printing" action through an edit transaction, which
   * records each change and applies it in one step. List types differ — decks
   * split a multi-copy entry into decrement + new-printing add, while
   * collections/wanted retarget individual entries — so each editor provides
   * its own implementation. Omitted to disable the feature for a list.
   */
  applyChangePrinting?: <TCardEntry>(
    tx: EditTransaction<TData, TCardEntry>,
    request: ChangePrintingRequest,
  ) => void
  /** Whether the loaded data is non-empty (e.g. entries.length > 0) */
  hasData: (data: TData) => boolean

  /**
   * Not read: the controllers still pass it. The model's language reader is
   * `model.findLanguage`.
   */
  findOriginalLanguage?: (
    original: TData,
    cardName: string,
    cardId?: number,
  ) => CardLanguage | undefined

  /**
   * The card name on every line, keyed by its `&N` — the keys seed the id pool,
   * and the names let an import keep an exported id only where it still names
   * the same card. Supplied by the deck / flat-list controller.
   */
  getOriginalCardNames: (original: TData) => ReadonlyMap<number, string>

  /**
   * The other lists a card in this editor can be moved to. Drives the "Move to
   * list" menus; omit to disable cross-list moves. Receives the slug of the list
   * currently open — which changes as the user picks another one — so the
   * implementation can exclude it without tracking the selection itself.
   */
  moveTargets?: (currentSlug: string | null) => ListRef[]

  /**
   * The other lists the "Swap Printings" wizard may draw replacement copies
   * from, and how to load them. Omit to leave the wizard out of this editor
   * (wanted lists, which hold no physical cards).
   */
  swapSources?: SwapSourceProvider

  /**
   * The currency price displays should use, as a reactive accessor. The admin
   * editors pass the configured default currency (from `/api/config`); the
   * public editors pass the site's active currency. Defaults to USD.
   */
  currency?: Accessor<PriceCurrency>
}

/**
 * One row of a manager modal: a name and how many cards it currently covers.
 * The Sections modal and the Manage-categories modal render the same row markup
 * (`.section-manager-row`) from this one model, so the two cannot drift apart.
 */
export type ManagerRow = { name: string; count: number }

/** A section plus how many cards it currently holds — a {@link ManagerRow}. */
export type SectionInfo = ManagerRow

/** An in-app text-input prompt (replaces native `window.prompt` for section naming). */
export type TextPromptState = {
  title: string
  label: string
  initialValue: string
  confirmLabel: string
  /** Returns an error message for an invalid value, or null when acceptable. */
  validate?: (value: string) => string | null
  onConfirm: (value: string) => void
}

/** Outcome of importing a change file's events into the editor. */
export type ImportResult =
  | {
      kind: 'imported'
      /**
       * Number of pending changes the import loaded after re-targeting. A
       * loaded category event whose card has no line is not one: it is dormant.
       */
      loaded: number
      /** Changes that could not be re-targeted to a current card and were skipped. */
      conflicts: ImportConflict[]
    }
  /** A save of this list is in flight: nothing was loaded. */
  | { kind: 'saving' }

export type UseEditorResult<TData, TCardEntry> = {
  slug: Accessor<string | null>
  list: Accessor<ListItem[]>
  /** Whether the list selector dropdown should be shown (false for the public single-item editor). */
  showSelector: boolean
  /**
   * Temporary facade (the marked block in `useEditor.ts`): the controllers'
   * write path until they edit through {@link UseEditorResult.transact}.
   * `data` and `getOriginal` read the session as the last write left it;
   * `setData` replaces its data.
   */
  data: Accessor<TData | null>
  setData: (update: (prev: TData | null) => TData | null) => void
  getOriginal: () => TData | null
  contentHash: Accessor<string>
  /**
   * Adopt what an out-of-band write to the same file returned (the Labels or
   * Cover Image modal): its content hash, so the next card save does not 409
   * against a change this editor itself made, and with `setsLabels` the list's
   * new default labels.
   */
  adoptMetadata: (adoption: MetadataAdoption, setsLabels: boolean) => void
  /** The currency price displays use (the config's accessor, or a USD constant). */
  currency: Accessor<PriceCurrency>
  isDataReady: () => boolean

  /**
   * Run one gesture against the session as the last write left it, and
   * publish what it did in one write. Undefined (nothing run) when no list is
   * loaded or the loaded list is not the selected one.
   */
  transact: <R>(fn: (tx: EditTransaction<TData, TCardEntry>) => R) => R | undefined
  /** The session as the last write left it, for a handler that changes nothing. Undefined as for `transact`. */
  read: <R>(
    fn: (state: EditorState<TData, TCardEntry>, ops: EditorModelOps<TData>) => R,
  ) => R | undefined
  /** The custom art to render: the sidecar's, with the session's staged edits over it. */
  customArt: Accessor<CardArtRefs>
  /**
   * The whole pending list, dormant category events included: what a session
   * restore needs, so a dormant event survives a reload. Everything that means
   * "the pending changes" reads `changes.changes()` instead.
   */
  sessionChanges: Accessor<readonly ChangeEvent[]>

  status: EditorStatus
  statusActions: EditorStatusActions
  dialogs: DialogState
  contextMenuCard: Accessor<ContextMenuState | null>
  setContextMenuCard: (state: ContextMenuState | null) => void

  /** Current change-printing flow state (null when inactive). */
  changePrinting: Accessor<ChangePrintingFlow | null>
  /** Open the change-printing flow for a targeted tile. */
  startChangePrinting: (target: CardContextInfo) => void
  /** Begin a sequential change-printing run over many targets (bulk multi-select). */
  startBulkChangePrinting: (targets: CardContextInfo[]) => void
  /** Advance from the quantity prompt to the printing picker. */
  confirmChangePrintingCount: (count: number) => void
  /** Apply the chosen printing to the targeted copies. */
  handleChangePrintingSelect: (
    options?: CardPrintingOptions,
    scryfallCard?: ScryfallCard,
    allPrintings?: ScryfallCard[],
  ) => void
  /** Abandon the change-printing flow. */
  cancelChangePrinting: () => void

  /**
   * Temporary facade: the pending changes (`changes()`, `changeCount()`: the
   * live ones, dormant category events left out) and the log writes the
   * controllers make.
   */
  changes: EditorChangesFacade<TCardEntry>
  /** Card names added this session (not pre-existing, not moved from another list). */
  addedCardNames: () => string[]
  /** Temporary facade: the controllers' `&N` pool writes. */
  pool: EditorPoolFacade

  handleSelect: (e: Event) => void
  handleCancelDiscard: () => void
  handleSetFoil: () => void
  /** Set an explicit finish on one targeted card/copy (backs the bulk foil actions). */
  handleSetFinishFor: (cardName: string, finish: Finish, cardId?: number) => void
  /** Set an explicit language on one targeted card/copy (backs the menu and bulk language actions). */
  handleSetLanguageFor: (cardName: string, language: CardLanguage, cardId?: number) => void
  /**
   * Set one card's tags to exactly `tags` (backs the "Edit Tags…" menu row on
   * every list type). The edit consolidates against the line's live tags, read
   * from the session as it stands; `currentTags` is not read.
   */
  handleSetTagsFor: (
    cardName: string,
    tags: readonly CardTag[],
    currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ) => void
  /**
   * Set one card's categories to exactly `categories` (backs the "Edit
   * Categories…" menu row on every list type). Name-keyed and latest-wins, so
   * there is no `cardId` parameter: the event covers every line of the name.
   */
  handleSetCategoriesFor: (cardName: string, categories: CardCategory[]) => void
  /** The list's categories as loaded, with the session's pending category events replayed. */
  categoriesRecord: Accessor<CardCategoriesRecord>
  /**
   * {@link categoriesRecord} in the JSON shape the read pages take, memoized —
   * one derivation for the three editor bodies, and one stable identity per
   * change rather than a fresh object per render.
   */
  categoriesJson: Accessor<CardCategoriesJson>
  /** Rename a category across the whole list (`rename-category`). */
  handleRenameCategory: (from: CardCategory, to: CardCategory) => void
  /** Replace the list's declared vocabulary order (`set-category-order`). */
  handleSetCategoryOrder: (order: CardCategory[]) => void
  /**
   * Remove a category: one `set-categories` per card that held it, plus a
   * `set-category-order` without it. There is no `remove-category` action —
   * the action set stays at three.
   */
  handleRemoveCategory: (category: CardCategory) => void
  handleAddCardFromSearch: (...args: Parameters<AddCardFromSearch>) => void
  handleUndo: () => void
  handleSave: () => Promise<void>
  handleDiscard: () => void
  /** Load an imported change file's events as pending edits, re-targeted to current card IDs. */
  importChanges: (changes: readonly ChangeEvent[]) => ImportResult
  /** Resume an in-memory edit session verbatim (no re-targeting), preserving exact card IDs. */
  restoreChanges: (changes: readonly ChangeEvent[]) => void

  /** Current section names in display order, including empty sections. */
  sectionOrder: Accessor<string[]>
  /** Sections with their current card counts, in display order. */
  sectionInfo: Accessor<SectionInfo[]>
  /** Create a new, empty section. No-op if a section with that name already exists. */
  handleAddSection: (name: string) => void
  /** Rename an existing section, moving all its cards along with it. */
  handleRenameSection: (oldName: string, newName: string) => void
  /** Delete a section. Only takes effect when the section is empty. */
  handleRemoveSection: (name: string) => void
  /** Move a card (identified by the context menu target) into a section, creating it if needed. */
  handleMoveCardToSection: (target: CardContextInfo, section: string) => void
  /** Move many targeted cards into a section in one pass (creating it once if needed). */
  handleMoveCardsToSection: (targets: CardContextInfo[], section: string) => void

  /** The other lists a card here can be moved to (excludes the current list). */
  moveTargets: () => ListRef[]
  /** The swap wizard's source provider, when the config supplies one. */
  swapSources: () => SwapSourceProvider | undefined

  /** The active in-app text prompt (section naming), or null when none is open. */
  textPrompt: Accessor<TextPromptState | null>
  /** Dismiss the active text prompt without confirming. */
  closeTextPrompt: () => void
  /** Open a styled prompt to name a new section and move the targeted card into it. */
  promptNewSectionForCard: (target: CardContextInfo) => void
  /** Open a styled prompt to name a new section and move many targeted cards into it. */
  promptNewSectionForCards: (targets: CardContextInfo[]) => void
  /** Open a styled prompt to rename an existing section. */
  promptRenameSection: (oldName: string) => void
  /** Open the shell's text prompt to rename one category across the whole list. */
  promptRenameCategory: (oldName: CardCategory) => void
}

/**
 * A page's half of {@link ListEditorConfig}. The deck and flat-list controllers
 * supply the rest: the reducer and the merge probe, each handed the list's own
 * default labels — so a `move-to` lands in the editor exactly as the save route
 * replays it, and a page cannot wire a reducer that forgets them.
 */
export type ListPageConfig<TData> = Omit<ListEditorConfig<TData>, 'applyChange' | 'mergeLine'>

// ---------------------------------------------------------------------------
// TEMPORARY FACADE TYPES: the controllers' write path until they edit through
// `transact`; deleted with the facade block in `useEditor.ts`.

/** The facade's pending-change members: the reads the shell renders, and the writes the controllers make. */
export type EditorChangesFacade<T = unknown> = {
  /** The pending changes: the live ones, dormant category events left out. */
  changes: () => readonly ChangeEvent[]
  changeCount: () => number
  canUndo: () => boolean
  addChange: (change: ChangeInput, removedCardData?: T) => void
  decrementCard: (
    cardName: string,
    cardId?: number,
    removedCardData?: T,
    labels?: LabelOverride,
    tags?: CardTag[],
  ) => void
  addCard: (cardName: string, options?: AddCardOptions) => void
  removeCard: (cardName: string, options?: AddCardOptions, removedCardData?: T) => void
  moveCardToList: (
    cardName: string,
    to: ListRef,
    options?: MoveCardOptions,
    removedCardData?: T,
  ) => void
  /** The model's latest-wins label edit, which reads the line's own original and applies it. */
  setLabel: (cardName: string, labels: LabelOverride, cardId?: number) => void
  foldGoneCardCategories: (cardName: string) => void
}

/** The facade's `&N` pool members. */
export type EditorPoolFacade = {
  allocate: () => number
  /** Not read: the pool follows the lines (`setData` reconciles it). */
  release: (id: number) => void
}
