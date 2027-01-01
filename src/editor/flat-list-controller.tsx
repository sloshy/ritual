import type { JSX } from '@solidjs/web'
import { type Accessor, Show, createMemo, createSignal, useContext } from 'solid-js'
import type { CardTag } from '../card/card-tags'
import { addTagsTo, bulkAddTags, setTagsOn, tagSuggestions, type TagTarget } from './card-tags-edit'
import { TAGS_PROMPT } from './tags-prompt'
import { EditorSettingsContext } from './editor-settings'
import { openCategoriesPrompt } from './card-categories-edit'
import type { ListRef, PrintingTuple } from '../changes/change-event'
import { currentLineId, sectionOrderOf, type ListLoad } from './editor-model'
import type { FlatEditorKind, FlatEntry } from './flat-entry'
import type { CardContextInfo, ContextMenuState } from '../list-view/card-context'
import { removedCards, type BulkEditBundle } from '../list-view/selection-edit-actions'
import { CardSelectionContext } from '../list-view/useCardSelection'
import type { EditorControllerParams, Transact, UseEditorResult } from './editor-config'
import type { ListType } from '../list/list-type'
import { bulkMoveToList, printingForMove } from '../list-view/printing-prompt'
import { printingOf as currentPrintingOf, type PrintingFields } from '../list-view/printing-of'
import { promptListMove, promptSectionMove } from '../list-view/move-prompt'
import { promptCardLanguage } from '../list-view/language-prompt'
import { useEditor } from './useEditor'
import { sharedBulkEdit } from './shared-bulk-edit'
import type { UseEditorDefaultsResult } from './useEditorDefaults'
import type { SearchProvider } from './search-provider'
import { useEntryCardData, type EntryCardData, type EntryCardDataActions } from './useEntryCardData'
import { sectionOfTarget } from './section-helpers'
import { CardContextMenu } from './components/CardContextMenu'
import { canSetFinish, hasSpecificPrinting } from '../card/card-printing'
import { findEntryByIdOrName } from '../changes/entry-targeting'
import { EditorShell, type EditorShellProps } from './components/EditorShell'
import { createSwapController, type SwapController } from './swap-controller'
import { flatSwapTargets } from './swap-targets'
import { cardNamesById } from '../card/card-id'
import { moveCardsToSection, setLanguageOn } from './edit-gestures'
import {
  addCopyOfEach,
  decrementFlatCard,
  flatEntryOf,
  incrementFlatCard,
  moveFlatCopiesToList,
  removeAllOf,
  removeCopyOfEach,
  steppedCopyId,
  type FlatEntryRef,
  type FlatTileRef,
} from './flat-gestures'
import { moveStepOf } from './move-printing'

/**
 * Bulk edit operations over a multi-select of flat-list cards (collections/wanted).
 * Flat entries are one-per-copy with their own `cardId`, so every edit targets
 * the entries the selection's `cardIds` name — never by name. No commander.
 */
export type FlatBulkEdit = Omit<BulkEditBundle, 'setCommander'>

/**
 * Shared controller for the flat-list editors (collections and wanted lists):
 * owns the entry card-data store, the {@link useEditor} instance, the context
 * menu, and the quantity-stepper / context-menu / change-printing handlers.
 * Collections and wanted lists differ only in their entry shape and
 * `applyChange`, so both drive their UI from this generic controller.
 */
export type FlatListController<E extends FlatEntry> = SwapController & {
  editor: UseEditorResult<E[], E>
  /** The name this list's page keys its selection by: the selected list's name, else its slug. */
  listName: Accessor<string>
  cardData: EntryCardData
  cardActions: EntryCardDataActions
  modalCardKey: Accessor<string | null>
  setModalCardKey: (value: string | null) => void
  /** The open context menu, or null. Closed whenever the list is replaced or renumbered. */
  contextMenu: Accessor<ContextMenuState | null>
  handleIncrement: (entry: E) => void
  handleDecrement: (entry: E) => void
  handleContextMenu: (info: CardContextInfo, rect: DOMRect) => void
  handleChangePrinting: () => void
  /**
   * Move a tile's copies into another list, through `transact` (bound when the
   * gesture that picked the destination opened). A name-only card moving
   * into a collection first asks for a printing.
   */
  handleMoveCardToList: (target: CardContextInfo, dest: ListRef, transact: Transact<E[], E>) => void
  closeModal: () => void
  closeContextMenu: () => void
  /**
   * A line's tags as the session holds them now — what the tags dialog is
   * seeded from when it opens. Every copy of a grouped tile shares them:
   * differently-tagged copies never share a tile (`duplicateGroupKey`).
   */
  liveTagsOf: (cardName: string, cardId: number | undefined) => readonly CardTag[] | undefined
  /** Bulk edit operations over a multi-select of flat-list cards. */
  bulkEdit: FlatBulkEdit
}

/** The display data of a flat list's cards, as its load hands them over. */
export type FlatLoadCards = { cards: EntryCardData }

/** What a flat list's load hands its editor: the model's load and the display data of its cards. */
export type FlatLoad<E extends FlatEntry> = ListLoad<E[]> & FlatLoadCards

/** What a flat list's host hands its controller: the shared params, and the list type's kind. */
type FlatListControllerParams<E extends FlatEntry> = EditorControllerParams<
  FlatLoad<E>,
  E[],
  EntryCardDataActions
> & { readonly kind: FlatEditorKind<E> }

/**
 * The copies a tile's tags or language edit targets: each copy by its `&N`.
 * A tile whose entry has none targets nothing: the editor does not edit a
 * line that has no id.
 */
export function copyTargets(target: CardContextInfo): TagTarget[] {
  return target.cardIds.map((cardId) => ({ cardName: target.cardName, cardId }))
}

export function useFlatListEditController<E extends FlatEntry>(
  params: FlatListControllerParams<E>,
): FlatListController<E> {
  const [cardData, cardActions] = useEntryCardData(() => params.source()?.cards)

  // The app's selection: a line an edit ended leaves it, under the name the
  // list's page keys its selection by (`listName`).
  const selectionStore = useContext(CardSelectionContext)

  const editor = useEditor<E[], E>(
    {
      ...params.host(cardActions),
      linesEnded: (lines) =>
        selectionStore.dropLines({ kind: params.kind.listType, name: listName() }, lines),
      linesRenamed: (ids) =>
        selectionStore.renameLines({ kind: params.kind.listType, name: listName() }, ids),
      // Spelled out, not spread: a spread would carry `printingOf` into the config unchecked.
      listType: params.kind.listType,
      model: params.kind.model,
      applyChangePrinting: params.kind.applyChangePrinting,
      applyChange: params.kind.applyChange,
      addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
      copyModel: 'per-entry',
      cardNamesById,
    },
    params.source,
    params.selection,
  )
  const listName = (): string => editor.selectedName() ?? editor.slug() ?? ''
  const [modalCardKey, setModalCardKey] = createSignal<string | null>(() => {
    editor.slug()
    return null
  })

  // Derived from the list's epoch: a reload closes the menu, so no item acts on
  // the new load with the old tile's ids.
  const [openedMenu, setContextMenu] = createSignal<ContextMenuState | null>(() => {
    editor.listEpoch()
    return null
  })

  // A save that lands while the menu is open gives the tile's new lines their `&N`.
  const contextMenu = createMemo((): ContextMenuState | null => {
    const menu = openedMenu()
    return menu && { ...menu, cardIds: editor.currentIds(menu.cardIds) }
  })

  const swap = createSwapController({
    editor,
    listType: params.kind.listType,
    kind: 'flat',
    targetsOf: (entries, listLabels) => flatSwapTargets(entries, cardData, listLabels),
    // One entry per copy: a flat line always holds exactly one, and an
    // arriving copy never merges onto a standing line.
    quantityOf: () => 1,
    mergeLine: () => null,
    pinConvertsInPlace: () => true,
  })

  /**
   * The printing a move of a tile's copies is decided from, read from the
   * entries when the move is made: the first live copy without a printing
   * when there is one (so a destination that needs a printing asks), else the
   * first live copy's; `snapshot`'s when every copy has left the list.
   */
  const livePrintingOf = (tile: FlatTileRef, snapshot: PrintingFields): PrintingTuple =>
    currentPrintingOf(
      editor.read((state) => {
        const live = tile.cardIds.flatMap((held) => {
          const cardId = currentLineId(state, held)
          const entry = flatEntryOf(state.data, { cardName: tile.name, cardId })
          return entry === undefined ? [] : [entry]
        })
        return live.find((entry) => !hasSpecificPrinting(entry)) ?? live[0]
      }) ?? snapshot,
    )

  // The tile's entry by its `&N`, or, for a grouped tile whose representative
  // has none, its first copy that has one; a tile none of whose copies has an
  // id is refused. Undefined when no list is on screen (the read did not run).
  const steppedRef = (entry: E): FlatEntryRef | undefined =>
    editor.read((state): FlatEntryRef => ({
      cardName: entry.name,
      cardId: steppedCopyId(state.data, entry),
    }))

  const handleIncrement = (entry: E) => {
    const ref = steppedRef(entry)
    if (ref === undefined) return
    void editor.transactCard(ref.cardId, (tx) => incrementFlatCard(tx, ref, params.kind.printingOf))
  }

  const handleDecrement = (entry: E) => {
    const ref = steppedRef(entry)
    if (ref === undefined) return
    void editor.transactCard(ref.cardId, (tx) => decrementFlatCard(tx, ref, params.kind.printingOf))
  }

  const closeContextMenu = () => setContextMenu(null)

  const handleContextMenu = (info: CardContextInfo, rect: DOMRect) => {
    setContextMenu({ ...info, anchorRect: rect })
  }

  const handleChangePrinting = () => {
    const menu = contextMenu()
    setContextMenu(null)
    if (menu && !editor.refusesLineWithoutId(menu.cardIds)) editor.startChangePrinting(menu)
  }

  const handleMoveCardToList = (
    target: CardContextInfo,
    dest: ListRef,
    transact: Transact<E[], E>,
  ) => {
    // Picked from the move prompt: no printing prompt over a list re-read or
    // replaced since it opened (the binding says so, and publishes nothing).
    if (transact(() => true).kind === 'not-run') return
    void printingForMove(
      editor.prompts,
      target.cardName,
      dest,
      livePrintingOf({ name: target.cardName, cardIds: target.cardIds }, target),
      // Through `read`: the store throws once a load it derives from has failed.
      editor.read(() => cardData.printings[target.cardName]) ?? [],
    ).then((printing) => {
      if (printing === null) return
      void transact((tx) =>
        moveFlatCopiesToList(tx, target.cardName, target.cardIds, dest, printing),
      )
    })
  }

  const closeModal = () => setModalCardKey(null)

  const liveTagsOf = (cardName: string, cardId: number | undefined) =>
    editor.read(
      (state) => findEntryByIdOrName(state.data, cardName, currentLineId(state, cardId))?.tags,
    )

  const bulkEdit: FlatBulkEdit = {
    addCopy: (cards) =>
      void editor.transact((tx) => addCopyOfEach(tx, cards, params.kind.printingOf)),
    removeCopy: (cards) =>
      void editor.transact((tx) => removeCopyOfEach(tx, cards, params.kind.printingOf)),
    removeAll: (cards) => {
      const run = editor.transact((tx) => removeAllOf(tx, cards, params.kind.printingOf))
      return removedCards(cards, run.kind === 'ran' ? run.result : undefined)
    },
    setFinish: (cards, finish) =>
      void editor.transact((tx) => {
        for (const c of cards) {
          if (!c.scryfallCard?.finishes?.includes(finish)) continue
          for (const id of c.cardIds) tx.setFinish(c.name, finish, id)
        }
      }),
    // Rendered (the selection menu's enabled state), so it reads the data.
    canSetFinish: (cards, finish) => {
      // Read unconditionally rather than inside the loop: `every`
      // short-circuits, so a first card that fails would leave the caller's
      // memo subscribed to the selection but not to the list data.
      const entries = editor.data() ?? []
      return (
        cards.length > 0 &&
        cards.every((c) => {
          if (!c.scryfallCard?.finishes?.includes(finish)) return false
          return c.cardIds.length === 0
            ? canSetFinish(c, finish)
            : c.cardIds.every((id) =>
                canSetFinish(entries.find((e) => e.cardId === id) ?? c, finish),
              )
        })
      )
    },
    setLanguage: (cards, language) =>
      void editor.transact((tx) => {
        for (const c of cards) {
          for (const id of c.cardIds) tx.setLanguage(c.name, language, id)
        }
      }),
    addTags: (cards, onApplied) => {
      const transact = editor.boundTransact()
      if (transact === null) return
      // One target per copy: each copy is its own entry with its own tags.
      const targets = cards.flatMap((c) =>
        copyTargets({ cardName: c.name, card: null, cardIds: c.cardIds, quantity: 1 }),
      )
      bulkAddTags(editor.prompts, {
        suggestions: editor.read((state) => tagSuggestions(state.data)) ?? [],
        apply: (added) => void transact((tx) => addTagsTo(tx, targets, added)),
        onApplied,
      })
    },
    ...sharedBulkEdit(editor),
    moveToList: (cards, dest) => {
      const transact = editor.boundTransact()
      if (transact === null) return Promise.resolve([])
      return bulkMoveToList(
        editor.prompts,
        cards,
        dest,
        (c) => livePrintingOf(c, c),
        (c, to, printing) =>
          moveStepOf(transact((tx) => moveFlatCopiesToList(tx, c.name, c.cardIds, to, printing))),
      )
    },
  }

  return {
    editor,
    listName,
    cardData,
    cardActions,
    modalCardKey,
    setModalCardKey,
    contextMenu,
    handleIncrement,
    handleDecrement,
    handleContextMenu,
    handleChangePrinting,
    handleMoveCardToList,
    closeModal,
    liveTagsOf,
    bulkEdit,
    closeContextMenu,
    ...swap,
  }
}

type FlatListContextMenuProps<E extends FlatEntry> = {
  ctrl: FlatListController<E>
  /** Open the "Swap Printings" wizard on the targeted card. Collection editors only. */
  onSwapPrinting?: (target: CardContextInfo) => void
  /** Open the label picker for the targeted card. Collection editors only. */
  onSetLabel?: (target: CardContextInfo) => void
  /** Open the custom-art dialog for the targeted card. Admin editors only. */
  onSetCustomArt?: (target: CardContextInfo) => void
}

/** What the section-move picker opens with: the tile's section and the list's sections. */
type SectionMoveAt = { current: string | undefined; order: readonly string[] }

/** The flat-list context menu (foil, change printing, section moves) — no commander. */
export function FlatListContextMenu<E extends FlatEntry>(
  props: FlatListContextMenuProps<E>,
): JSX.Element {
  const settings = useContext(EditorSettingsContext)
  return (
    <Show when={props.ctrl.contextMenu()}>
      {(menu) => {
        // The live entry behind the tile, resolved by its own `&N` — the menu's
        // captured snapshot goes stale the moment an edit lands while it is
        // open, and a name lookup answers for the wrong copy when the list
        // holds the same card twice.
        // Memoized, and falling back to the menu's own snapshot only when the
        // entry has left the list — see the deck controller's twin.
        const target = createMemo(
          () =>
            findEntryByIdOrName(
              props.ctrl.editor.data() ?? [],
              menu().cardName,
              menu().cardIds[0],
            ) ?? menu(),
        )
        // A tile without an id is not edited: an item that would open a
        // dialog or picker refuses at its click, and opens nothing.
        const refused = (): boolean => {
          if (!props.ctrl.editor.refusesLineWithoutId(menu().cardIds)) return false
          props.ctrl.closeContextMenu()
          return true
        }
        return (
          <CardContextMenu
            cardName={menu().cardName}
            card={menu().card}
            currentFinish={target().finish}
            onSetFoil={() => {
              props.ctrl.editor.handleToggleFoil(menu().cardName, menu().cardIds[0])
              props.ctrl.closeContextMenu()
            }}
            printingAction={{
              onSelect: props.ctrl.handleChangePrinting,
              get hasPrinting() {
                return hasSpecificPrinting(target())
              },
            }}
            onSwapPrinting={
              props.onSwapPrinting
                ? () => {
                    const apply = props.onSwapPrinting
                    if (!apply || refused()) return
                    // The menu's snapshot, captured before the close unmounts it
                    // (and its props); the wizard re-resolves the copies by `&N`.
                    const info = menu()
                    props.ctrl.closeContextMenu()
                    apply(info)
                  }
                : undefined
            }
            onSetLabel={
              props.onSetLabel
                ? () => {
                    const apply = props.onSetLabel
                    if (!apply || refused()) return
                    const target = menu()
                    props.ctrl.closeContextMenu()
                    apply(target)
                  }
                : undefined
            }
            // Offered for a card added this session too: its art is held with
            // the pending changes and written by the save that gives the line its
            // `&N` (see `pending-art.ts`). A tile whose entry has no `&N` (a
            // line added to the file by hand since ids were last assigned) has
            // nothing to key art by, and hides the item.
            onSetCustomArt={
              props.onSetCustomArt && menu().cardIds[0] !== undefined
                ? () => {
                    const apply = props.onSetCustomArt
                    if (!apply) return
                    const target = menu()
                    props.ctrl.closeContextMenu()
                    apply(target)
                  }
                : undefined
            }
            onEditTags={() => {
              if (refused()) return
              const target = menu()
              // The tile's live tags seed the field (see `liveTagsOf`).
              const current = props.ctrl.liveTagsOf(target.cardName, target.cardIds[0])
              const suggestions =
                props.ctrl.editor.read((state) => tagSuggestions(state.data)) ?? []
              const transact = props.ctrl.editor.boundTransact()
              props.ctrl.closeContextMenu()
              if (transact === null) return
              props.ctrl.editor.prompts.open(TAGS_PROMPT, {
                mode: 'edit',
                current,
                suggestions,
                // Each copy's own live tags are the baseline at save time, not
                // the snapshot the dialog was seeded from: the delta decides
                // which events exist.
                onSave: (tags) => void transact((tx) => setTagsOn(tx, copyTargets(target), tags)),
              })
            }}
            onEditCategories={() => {
              const target = menu()
              props.ctrl.closeContextMenu()
              openCategoriesPrompt(
                props.ctrl.editor.prompts,
                props.ctrl.editor,
                target.cardName,
                settings.defaultCategories(),
              )
            }}
            onSetLanguage={() => {
              if (refused()) return
              const target = menu()
              // The tile's current language, for marking in the picker. The exact
              // copy (by cardId) must win outright before any name fallback, or a
              // [ja] copy behind an English copy of the same card would mark
              // English as current.
              const current = props.ctrl.editor.read(
                (state) =>
                  findEntryByIdOrName(state.data, target.cardName, target.cardIds[0])?.language,
              )
              const transact = props.ctrl.editor.boundTransact()
              props.ctrl.closeContextMenu()
              if (transact === null) return
              promptCardLanguage(
                props.ctrl.editor.prompts,
                current,
                (language) =>
                  void transact((tx) => setLanguageOn(tx, copyTargets(target), language)),
              )
            }}
            onUnsetCommander={props.ctrl.closeContextMenu}
            anchorRect={menu().anchorRect}
            onClose={props.ctrl.closeContextMenu}
            hideCommander={true}
            onMoveToSection={() => {
              if (refused()) return
              const target = menu()
              const at = props.ctrl.editor.read((state, ops): SectionMoveAt => ({
                current: sectionOfTarget(state.data, target),
                order: sectionOrderOf(state, ops),
              }))
              if (at === undefined) return
              const transact = props.ctrl.editor.boundTransact()
              // Bound now: the prompt's callbacks answer after the menu closed.
              const promptNewSection = props.ctrl.editor.promptNewSectionForCards
              props.ctrl.closeContextMenu()
              if (transact === null) return
              promptSectionMove(
                props.ctrl.editor.prompts,
                at.order.filter((s) => s !== at.current),
                (section) => void transact((tx) => moveCardsToSection(tx, [target], section)),
                () => promptNewSection([target], transact),
              )
            }}
            moveTargets={props.ctrl.editor.moveTargets()}
            onMoveToList={() => {
              if (refused()) return
              const target = menu()
              const transact = props.ctrl.editor.boundTransact()
              // Bound now: the prompt's callback answers after the menu closed.
              const moveToList = props.ctrl.handleMoveCardToList
              props.ctrl.closeContextMenu()
              if (transact === null) return
              promptListMove(props.ctrl.editor.prompts, props.ctrl.editor.moveTargets(), (dest) =>
                moveToList(target, dest, transact),
              )
            }}
          />
        )
      }}
    </Show>
  )
}

export type FlatListEditorShellProps<E extends FlatEntry> = Pick<
  EditorShellProps<E[], E>,
  'overlays'
> & {
  ctrl: FlatListController<E>
  listType: ListType
  selectorId: string
  defaults: UseEditorDefaultsResult
  search: SearchProvider
  requirePrinting: boolean
  showSave?: boolean
  showDiscard?: boolean
  enableImport?: boolean
  importKind?: ListType
  /** Open the label picker for a context-menu card. Collection editors only. */
  onSetLabel?: (target: CardContextInfo) => void
  /** Open the custom-art dialog for a context-menu card. Admin editors only. */
  onSetCustomArt?: (target: CardContextInfo) => void
  /** Open the list-default label editor (admin collection editor only). */
  onEditLabels?: () => void
  /** Open the list's cover-image editor (admin editors only). */
  onEditImage?: () => void
  /** Offer the whole-list swap from the action bar (admin collection editor). */
  onSwapPrintings?: () => void
  /** Open the wizard on one context-menu card (collection editors only). */
  onSwapPrinting?: (target: CardContextInfo) => void
  /** The page, rendered with the loaded entries (see {@link EditorShell}'s `children`). */
  children: (entries: Accessor<E[]>) => JSX.Element
}

/** The {@link EditorShell} configured for a flat list, wrapping a caller-supplied page. */
export function FlatListEditorShell<E extends FlatEntry>(
  props: FlatListEditorShellProps<E>,
): JSX.Element {
  // Every prop this shell forwards unchanged already carries the editor shell's
  // own name, so the spread says it once; what is left is what this layer
  // *decides* — the editor, card data and swap wizard off the controller, the
  // add-time art flag, and the flat-list context menu.
  return (
    <EditorShell
      {...props}
      editor={props.ctrl.editor}
      cardData={props.ctrl.cardData}
      // Art is offered at add time exactly where a card's art can be written:
      // the same authed route behind the context menu's "Set Custom Art…".
      enableAddArt={props.onSetCustomArt !== undefined}
      swap={props.ctrl.swapWizard}
      contextMenu={
        <FlatListContextMenu
          ctrl={props.ctrl}
          onSwapPrinting={props.onSwapPrinting}
          onSetLabel={props.onSetLabel}
          onSetCustomArt={props.onSetCustomArt}
        />
      }
    >
      {props.children}
    </EditorShell>
  )
}
