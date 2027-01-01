/**
 * The editor's type contract: the config a list page supplies to
 * {@link import('./useEditor').useEditor}, the result it hands back, and the
 * shapes the two share with the dialogs and controllers.
 */

import type { UnnumberedLines } from '../list/numbered-lines'
import type { Accessor } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import type { CardCategory } from '../card/card-categories'
import type { CardCategoriesJson, CardCategoriesRecord } from '../list/card-categories-record'
import type { CardLabel, LabelOverride } from '../card/card-labels'
import type { CardArtRef } from '../list/card-art'
import type { PriceCurrency } from '../pricing/price-currency'
import type { ListType } from '../list/list-type'
import type {
  ChangeEvent,
  ChangeInput,
  CardPrintingOptions,
  ListRef,
} from '../changes/change-event'
import type { ImportConflict } from './import-changes'
import type { CardContextInfo } from '../list-view/card-context'
import type { EditorStatusMessage } from './editor-status'
import type { DialogState } from './useDialogState'
import type {
  CopyModel,
  EditorModelOps,
  EditorState,
  EndedLine,
  LoadMarker,
  RememberedSession,
  TransactBinding,
} from './editor-model'
import type { EditTransaction, TransactOptions } from './edit-transaction'
import type { CommitSink } from './commit'
import type { ApplyChange } from '../changes/apply-batch'
import type { IdReplayOps } from '../changes/replay-ids'
import type { PendingArt } from './pending-art'
import type { CardArtRefs } from './card-art-view'
import type { SwapSourceProvider } from './swap-printings'
import type { ManagerRow } from './manager-row'
import type { ListSource } from './list-source'
import type { PromptHost } from '../ui/prompt-host'

export type ListItem = { slug: string; name: string }

/** Why the selector's items could not be loaded: the request's rejection, whatever its reason. */
export type SelectorFailure = { readonly error: unknown }

/** A list picked from the host's own (the admin editors): the editor shows a selector over `lists`. */
export type PickedSelection = {
  readonly kind: 'pick'
  /** The selected list's slug, or null with none selected. */
  readonly slug: Accessor<string | null>
  /** Select another list, or none. */
  readonly select: (slug: string | null) => void
  /** The selector's items. Rejects with a `SyncMessageError`. Asked once per editor, and again by the selector's Try again. */
  readonly lists: () => Promise<readonly ListItem[]>
}

/** One list for the editor's life (the public editor): no selector. */
export type FixedSelection = {
  readonly kind: 'fixed'
  readonly slug: Accessor<string>
  /** The list's display name. */
  readonly name: Accessor<string>
}

/** Which list the editor edits, owned by the host. The kind is fixed for the editor's life. */
export type EditorSelection = PickedSelection | FixedSelection

/** The list selector's state, where the host lets the user pick a list. */
export type EditorSelector = {
  /** The selector's items; empty while they load and when they could not be loaded. Never pends, never throws. */
  readonly items: Accessor<readonly ListItem[]>
  /** Why the items could not be loaded, or null. */
  readonly failure: Accessor<SelectorFailure | null>
  /** A retry of the items is out. */
  readonly retrying: Accessor<boolean>
  /** Ask for the items again. */
  readonly retry: () => void
  /** The `<select>`'s change handler: routes the pick through the discard guard. */
  readonly handleSelect: (event: Event) => void
}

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

export type EditorConfig<TData> = {
  /** See {@link CopyModel}. Supplied by the deck / flat-list controller. */
  copyModel: CopyModel
  /**
   * The session remembered for a list, to resume when it is loaded (the
   * public editor's session memory). A plain, non-reactive read.
   */
  resume?: (slug: string) => RememberedSession<TData> | undefined
  /**
   * Called from the frame that published a new session (a handler frame, a
   * promise continuation or an action's body; so it never opens a prompt and
   * never calls `flush()`), with what a resume needs and its live changes.
   * Never called from a computation.
   */
  remember?: (slug: string, session: RememberedSession<TData>, live: readonly ChangeEvent[]) => void
  /**
   * Called from the frame that published a session in which lines of the list
   * ended (their `&N` left it, or went to another card), with those lines and
   * the list's data as published: a handler frame, a promise continuation or
   * an action's body; so it never opens a prompt and never calls `flush()`.
   * Supplied by the deck / flat-list controller. Never called from a
   * computation, and not for a load: a load, a re-read from disk and a save's
   * settle (its reload, or a renumbering of the lines it gave an `&N`) replace
   * the session outside a gesture, so they never call it. The one exception is
   * a save that combined identical lines: it calls this with the folded ones,
   * whose numbers are free again, and the list as it was sent.
   */
  linesEnded?: (lines: readonly EndedLine[], data: TData) => void
  /**
   * Called when a landed save has given lines another id, with what each old id is
   * called now (a new line's `&N` by its placeholder, a folded line's survivor) and
   * the list as it was sent, in the same frame as {@link linesEnded} and after it.
   */
  linesRenamed?: (ids: ReadonlyMap<number, number>, data: TData) => void
  /**
   * Persist the pending edits. See {@link CommitSink}. Omitted where there is
   * no server (the public editor exports instead).
   */
  commit?: CommitSink
  /** See {@link ArtFlushSink}. Omitted where art cannot be written (the public editor). */
  flushArt?: ArtFlushSink
  /** The list type's half of the editor model's ops. See {@link ListModelOps}. */
  model: ListModelOps<TData>
  /**
   * Which kind of list this editor edits. Names the entity in status text
   * ("Loading deck…") by selecting a per-type message rather than splicing a
   * noun into a frame.
   */
  listType: ListType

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
   * when it starts a new line — the reducer's own probe, given the list's
   * default labels by the model. Decks fold a repeat of
   * the same printing (and label override) into one entry, so a fresh
   * placeholder would name no line, and art staged against it would never be
   * written. Art is per line, so the copies share the target line's.
   *
   * An Add Card carries that line's id instead of drawing a fresh one, art
   * staged for it lands on that line, and an import's replay folds copies by
   * the same probe. Omitted by list types whose adds never merge.
   */
  mergeLine?: IdReplayOps<TData>['mergeLine']
  /**
   * The list type's reducer, unwrapped: the model hands it the list's default
   * labels (`EditorState.listLabels`) on every apply.
   */
  applyChange: ApplyChange<TData, ChangeInput>
  /**
   * Apply a "change printing" action through an edit transaction, which
   * records each change and applies it in one step. List types differ — decks
   * split a multi-copy entry into decrement + new-printing add, while
   * collections/wanted retarget individual entries — so each editor provides
   * its own implementation. Answers whether every step took effect (the
   * editor keeps the transaction only then).
   */
  applyChangePrinting: <TCardEntry>(
    tx: EditTransaction<TData, TCardEntry>,
    request: ChangePrintingRequest,
  ) => boolean

  /**
   * The card name on every line, keyed by its `&N` or placeholder. The names let an import keep an exported id only where it still names
   * the same card. Supplied by the deck / flat-list controller.
   */
  cardNamesById: (data: TData) => ReadonlyMap<number, string>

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
   * public editors pass the site's active currency.
   */
  currency: Accessor<PriceCurrency>
}

export type { ManagerRow } from './manager-row'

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

/**
 * What a transaction did: it ran (`published` when the session took its
 * state), or nothing ran (no list loaded, the loaded list not the selected
 * one, a list being loaded or re-read, or a binding that no longer holds).
 */
export type TransactResult<R> = { kind: 'ran'; result: R; published: boolean } | { kind: 'not-run' }

/**
 * Run one gesture against the session as the last write left it, and publish
 * what it did in one write (see {@link TransactOptions.keep}).
 */
export type Transact<TData, TCardEntry> = <R>(
  fn: (tx: EditTransaction<TData, TCardEntry>) => R,
  options?: TransactOptions<R>,
) => TransactResult<R>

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

/**
 * Why a mounted view will not have its lists written from outside right now:
 * it holds changes a re-read would throw away, or a save of its own is out.
 */
export type ListWriteBlock = 'unsaved' | 'saving'

export type UseEditorResult<TData, TCardEntry> = {
  /**
   * The selected list's slug: a memo of the host's selection, so its readers
   * re-run only when the value changes. It never pends.
   */
  slug: Accessor<string | null>
  /** The list selector's state; null where the list is fixed ({@link FixedSelection}). */
  selector: EditorSelector | null
  /**
   * The selected list's display name: the fixed selection's own, or the picked
   * list's row in the selector's items (undefined with none selected, while
   * the items load and when they could not be loaded). For rendering.
   */
  selectedName: Accessor<string | undefined>
  /**
   * The loaded list as edited (the latest session's data), for rendering. A
   * handler reads through {@link UseEditorResult.read}; edits go through
   * {@link UseEditorResult.transact}.
   */
  data: Accessor<TData | null>
  contentHash: Accessor<string>
  /**
   * What the lines held as `cardIds` are called now: a line added this session
   * gets its `&N` from a save, and a menu may have been opened on it before. For
   * rendering; a gesture asks its transaction (`EditTransaction.currentId`).
   */
  currentIds: (cardIds: readonly number[]) => number[]
  /**
   * The lines the file has not numbered yet, as the load reported them. None once
   * this session has saved: a save numbers every line.
   */
  unnumbered: Accessor<UnnumberedLines | undefined>
  /** The list's default labels, as the session holds them (the load's, or the Labels modal's). */
  listLabels: Accessor<readonly CardLabel[] | undefined>
  /** The currency price displays use (the config's accessor). */
  currency: Accessor<PriceCurrency>
  /**
   * The load whose content is on screen: null while none has landed, while
   * the loaded list is not the selected one, and while it is being re-read.
   * For rendering, under the editor's boundary.
   */
  shown: Accessor<LoadMarker | null>
  /** `shown() !== null`. For rendering, under the editor's boundary. */
  hasContent: Accessor<boolean>
  /**
   * Whether a list is loaded, selected and not being re-read: the handler's
   * form of `hasContent` (it reads no computation over the load).
   */
  isLoaded: () => boolean
  /**
   * Why the list on screen must not be written from outside the editor now:
   * `'saving'` while a save is out, else `'unsaved'` while it has pending
   * changes, else null. For a caller about to write the list's file (a
   * handler). The shell's list-writes registry answers with the same words.
   */
  writeBlock: () => ListWriteBlock | null
  /**
   * Re-read the selected list because its file was written from outside the
   * editor. The session is replaced when the load lands (a caller checks
   * `writeBlock` first). While a load is out it waits for it and re-reads
   * once after, since that load may have been read before the write. For
   * handlers and promise continuations.
   */
  rereadFromDisk: () => void
  /**
   * The app's prompt host for this editor: what is opened through it is
   * dismissed when the editor is disposed.
   */
  prompts: PromptHost
  /** A save's request for the list on screen is out (the model's flag). For rendering. */
  saving: Accessor<boolean>
  /**
   * What a handler raised for the selected list, or null. Reset when another
   * list is selected, when a gesture re-reads the list and when a save starts.
   */
  error: Accessor<EditorStatusMessage | null>
  /** The last save's result for the selected list, or null. Reset as `error` is. */
  saveStatus: Accessor<EditorStatusMessage | null>
  /** What the load itself reported (the categories sidecar's warnings), or null. Under the editor's boundary. */
  loadWarning: Accessor<EditorStatusMessage | null>
  /** Show `message` in the editor's error slot. */
  raise: (message: EditorStatusMessage) => void
  /**
   * Raise what the resume of the list on screen could not place, once. For
   * the shell's settled frame under the editor's boundary: a handler-like
   * frame after the session's derivation ran, never a computation.
   */
  reportResume: () => void

  /** See {@link Transact}. */
  transact: Transact<TData, TCardEntry>
  /**
   * `transact` for a gesture made on one card (a stepper, the foil toggle, a
   * commander toggle), given the tile's `&N`. A tile without one is refused
   * before anything runs ({@link UseEditorResult.refusesLineWithoutId}); when
   * the model refuses the gesture for want of the line it names as shown
   * (`isLineRefusal`), the editor's error status says so. Bulk actions go
   * through `transact` and say nothing.
   */
  transactCard: <R>(
    cardId: number | undefined,
    fn: (tx: EditTransaction<TData, TCardEntry>) => R,
  ) => TransactResult<R>
  /**
   * Whether a tile is one the editor does not edit: it has no `&N` (`cardIds`
   * empty). When it is, the editor's error status says the line has no id
   * yet. A context-menu item that would open a dialog or picker asks this at
   * its click, so nothing opens for such a tile.
   */
  refusesLineWithoutId: (cardIds: readonly number[]) => boolean
  /**
   * A {@link Transact} bound to the list as it stands now, for a callback
   * that answers later than the gesture that opened it (a dialog's confirm).
   * At call time it runs nothing (`not-run`) and shows the editor's error
   * status when the session holds another load, when the selected list is not
   * the loaded one, or when a landed save has changed lines the session could not
   * follow since it was bound. A new line's `&N` is followed.
   * Null while no list is on screen: the caller opens nothing.
   */
  boundTransact: () => Transact<TData, TCardEntry> | null
  /**
   * The loaded list's load and renumberings while it is the selected list,
   * null while another is selected (its load not landed yet) or none is
   * loaded. Changes exactly when the selection moves to another list, the
   * loaded list is replaced or a landed save changes lines the session cannot
   * follow: what a context
   * menu's state derives from, so a menu opened on the old list closes.
   */
  listEpoch: Accessor<TransactBinding | null>
  /**
   * The session as the last write left it, for a handler that changes nothing.
   * Undefined as for `transact`. It goes through the session's setter, so it is
   * for event handlers, `onSettled` and promise continuations only, never a
   * memo, an effect's compute or a component body.
   */
  read: <R>(
    fn: (state: EditorState<TData, TCardEntry>, ops: EditorModelOps<TData>) => R,
  ) => R | undefined
  /** The custom art to render: the sidecar's, with the session's staged edits over it. */
  customArt: Accessor<CardArtRefs>
  /**
   * What `remember` would be told of the session now: the whole pending list
   * (dormant category events included, so one survives a reload), the
   * baseline it stands on and the list's default labels. For rendering; a
   * host that marks a list as opened hands it to its memory. Everything that
   * means "the pending changes" reads {@link UseEditorResult.liveChanges}
   * instead.
   */
  remembered: Accessor<RememberedSession<TData>>
  /**
   * The pending changes: the pending list without its dormant category
   * events. What the badge counts, the Changes dialog lists, an export
   * writes and a save sends. For rendering.
   */
  liveChanges: Accessor<readonly ChangeEvent[]>
  /** How many {@link UseEditorResult.liveChanges} there are. For rendering. */
  changeCount: Accessor<number>
  /** Whether the undo stack holds a step. For rendering. */
  canUndo: Accessor<boolean>

  dialogs: DialogState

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

  /** Card names added this session (not pre-existing, not moved from another list). */
  addedCardNames: () => string[]

  handleCancelDiscard: () => void
  /**
   * Toggle one line's foil (foil or etched becomes nonfoil, anything else
   * foil); `cardId` is the tile's own, so the copy clicked is the one that
   * toggles and decides the direction.
   */
  handleToggleFoil: (cardName: string, cardId: number | undefined) => void
  /** The list's categories as loaded, with the session's pending category events replayed. */
  categoriesRecord: Accessor<CardCategoriesRecord>
  /**
   * {@link categoriesRecord} in the JSON shape the read pages take, memoized —
   * one derivation for the three editor bodies, and one stable identity per
   * change rather than a fresh object per render.
   */
  categoriesJson: Accessor<CardCategoriesJson>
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
  /**
   * How many pending changes {@link UseEditorResult.importChanges} would add
   * for `changes`, without importing them (what it would load, less the
   * events it would leave dormant). 0 while no list is on screen.
   */
  importableCount: (changes: readonly ChangeEvent[]) => number

  /** Current section names in display order, including empty sections. */
  sectionOrder: Accessor<string[]>
  /** Sections with their current card counts, in display order. */
  sectionInfo: Accessor<SectionInfo[]>
  /** Create a new, empty section. No-op if a section with that name already exists. */
  handleAddSection: (name: string) => void
  /** Delete a section. Only takes effect when the section is empty. */
  handleRemoveSection: (name: string) => void
  /** Move many targeted cards into a section in one pass (creating it once if needed). */
  handleMoveCardsToSection: (targets: CardContextInfo[], section: string) => void

  /** The other lists a card here can be moved to (excludes the current list). */
  moveTargets: () => ListRef[]
  /** The swap wizard's source provider, when the config supplies one. Fixed for the editor's life. */
  swapSources: SwapSourceProvider | undefined

  /** The active in-app text prompt (section naming), or null when none is open. */
  textPrompt: Accessor<TextPromptState | null>
  /** Dismiss the active text prompt without confirming. */
  closeTextPrompt: () => void
  /**
   * Open a styled prompt to name a new section and move the targeted cards
   * into it. Its confirm edits through `transact`, by default bound when the
   * prompt opens; a prompt opened from another dialog passes that dialog's.
   */
  promptNewSectionForCards: (
    targets: CardContextInfo[],
    transact?: Transact<TData, TCardEntry>,
  ) => void
  /** Open a styled prompt to rename an existing section. */
  promptRenameSection: (oldName: string) => void
  /** Open the shell's text prompt to rename one category across the whole list. */
  promptRenameCategory: (oldName: CardCategory) => void
}

/** What a list type contributes to its editor, the same in every host. */
export type ListEditorKind<TData> = Readonly<
  Pick<EditorConfig<TData>, 'listType' | 'model' | 'applyChangePrinting'>
>

/**
 * What a host supplies of the editor's config: its transport, its memory and
 * its lookups. The list type's kind and the deck / flat-list controller supply
 * the rest: the reducer and the merge probe, to which the model hands the
 * list's own default labels on every call (so a `move-to` lands in the editor
 * exactly as the save route replays it).
 */
export type EditorHostConfig<TData> = Pick<
  EditorConfig<TData>,
  | 'resume'
  | 'remember'
  | 'commit'
  | 'flushArt'
  | 'onCardAdded'
  | 'moveTargets'
  | 'swapSources'
  | 'currency'
>

/** What an editor's host hands its controller. */
export type EditorControllerParams<TLoad, TData, TCardActions> = {
  /** The selected list's load, created by the host (`createListSource`). */
  readonly source: ListSource<TLoad>
  readonly selection: EditorSelection
  /** The host's half of the editor config, given the card store's actions for its price and backfill hooks. */
  readonly host: (cardActions: TCardActions) => EditorHostConfig<TData>
}
