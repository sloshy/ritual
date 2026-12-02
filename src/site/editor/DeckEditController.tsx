import type { JSX } from '@solidjs/web'
import { type Accessor, Show, createMemo, createSignal, useContext } from 'solid-js'
import type { SellModeProps } from '../../list-view/sell-mode'
import type { CardKingdomCards } from '../../list/site-data'
import type { DeckData } from '../../list/deck'
import type { Card } from '../../card/card'
import { DeckPage } from '../DeckPage'
import type { PriceCurrency } from '../../pricing/price-currency'
import type { ListRef, PrintingTuple } from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { CardContextInfo, ContextMenuState } from '../../list-view/card-context'
import { contextInfoFromSelected } from '../../list-view/selected-to-context'
import type { DeckBulkEditBundle } from '../../list-view/selection-edit-actions'
import { bulkMoveToList, printingForMove } from '../../list-view/printing-prompt'
import { printingOf, type PrintingFields } from '../../list-view/printing-of'
import { promptListMove, promptSectionMove } from '../../list-view/move-prompt'
import { promptCardLabels } from '../../list-view/label-prompt'
import { promptCardLanguage } from '../../list-view/language-prompt'
import { TAGS_PROMPT } from '../../editor/tags-prompt'
import { PromptHostContext } from '../../ui/prompt-host'
import { defaultCategories } from '../../config/default-categories'
import { openCategoriesPrompt } from '../../editor/card-categories-edit'
import { addTagsTo, bulkAddTags, setTagsOn, tagSuggestions } from '../../editor/card-tags-edit'
import type { CardTag } from '../../card/card-tags'
import { useEditor } from '../../editor/useEditor'
import { sharedBulkEdit } from '../../editor/shared-bulk-edit'
import type {
  EditorSelection,
  ListPageConfig,
  Transact,
  UseEditorResult,
} from '../../editor/editor-config'
import type { ListSource } from '../../editor/list-source'
import type { UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { SearchProvider } from '../../editor/search-provider'
import {
  useDeckCardData,
  type DeckCardData,
  type DeckCardDataActions,
} from '../../editor/useDeckCardData'
import { applyChangeToDeck } from '../../changes/deck-changes'
import { deckMergeLine } from '../../changes/replay-ids'
import { findDeckCard, findDeckCardLanguage, findDeckCardSection } from '../../editor/deck-config'
import {
  deckLineOf,
  decrementDeckCard,
  incrementDeckCard,
  isInCommanderSection,
  moveDeckLineToList,
  removeDeckLine,
  setDeckCommander,
  setDeckLabel,
} from '../../editor/deck-gestures'
import { moveStepOf } from '../../editor/move-printing'
import { moveCardsToSection, setLanguageOn } from '../../editor/edit-gestures'
import { sectionOrderOf, type ListLoad } from '../../editor/editor-model'
import { CardContextMenu } from '../../editor/components/CardContextMenu'
import { canSetFinish, hasSpecificPrinting } from '../../card/card-printing'
import { EditorShell, type EditorShellProps } from '../../editor/components/EditorShell'
import type { SwapPrintingsWizardProps } from '../../editor/components/SwapPrintingsWizard'
import { createSwapController, type SwapController } from '../../editor/swap-controller'
import {
  deckSwapMergeLine,
  deckSwapPinConvertsInPlace,
  deckSwapTargets,
} from '../../editor/swap-targets'
import { withDeckArt, type CardArtRefs } from '../../editor/card-art-view'
import { deckCardNamesById } from '../../card/card-id'

/** What the section-move picker opens with: the tile's section and the deck's sections. */
type SectionMoveAt = { current: string | undefined; order: readonly string[] }

/** Deck context-menu state plus whether the targeted card is currently a commander. */
export type DeckContextMenuState = ContextMenuState & { isInCommanderSection: boolean }

/**
 * Shared controller for the deck editor: owns the card-data store, the
 * {@link useEditor} instance, and every deck interaction handler (quantity steppers,
 * context menu, change-printing, commander toggles). Both the admin deck editor and
 * the public deck editor build a config and drive their UI from this, so the two
 * stay behaviorally identical.
 */
export type DeckEditController = SwapController & {
  editor: UseEditorResult<DeckData, Card>
  cardData: DeckCardData
  cardActions: DeckCardDataActions
  modalCardName: Accessor<string | null>
  setModalCardName: (value: string | null) => void
  /** The open context menu, or null. Closed whenever the list is replaced or renumbered. */
  deckContextMenu: Accessor<DeckContextMenuState | null>
  /** Add one copy to the tile's line (`cardId` is the tile's own `&N`, when it has one). */
  handleIncrement: (cardName: string, cardId: number | undefined) => void
  /** Take one copy off the tile's line (`cardId` is the tile's own `&N`, when it has one). */
  handleDecrement: (cardName: string, cardId: number | undefined) => void
  handleContextMenu: (info: CardContextInfo, rect: DOMRect) => void
  handleChangePrinting: () => void
  handleSetCommander: () => void
  handleUnsetCommander: () => void
  /**
   * Move a tile's line (every copy it holds) into another list, through
   * `transact` (bound when the gesture that picked the destination opened).
   * A name-only card moving into a collection first asks for a printing.
   */
  handleMoveCardToList: (
    target: CardContextInfo,
    dest: ListRef,
    transact: Transact<DeckData, Card>,
  ) => void
  closeModal: () => void
  closeContextMenu: () => void
  /**
   * A line's tags as the session holds them now — what the tags dialog is
   * seeded from when it opens. A deck entry holds every copy under one
   * `cardId`, so one lookup covers the tile.
   */
  liveTagsOf: (cardName: string, cardId: number | undefined) => readonly CardTag[] | undefined
  /**
   * Bulk edit operations over a multi-select of deck cards. Each runs the
   * deck's per-line gestures over the selection in one transaction, every
   * line named by its tile's `&N`.
   */
  bulkEdit: DeckBulkEditBundle
}

/** The display data of a deck's cards, as its load hands them over. */
export type DeckLoadCards = { cards: DeckCardData }

/** What a deck's load hands the deck editor: the model's load and the display data of its cards. */
export type DeckLoad = ListLoad<DeckData> & DeckLoadCards

/** What a deck editor's host hands its controller. */
export type DeckEditControllerParams = {
  /** The selected deck's load, created by the host. */
  source: ListSource<DeckLoad>
  selection: EditorSelection
  /**
   * The host's half of the editor config. It receives the card-data actions
   * so each host can wire its own commit/search/price strategies while
   * sharing the store and interaction logic.
   */
  page: (cardActions: DeckCardDataActions) => ListPageConfig<DeckData>
}

/** Create a {@link DeckEditController}. */
export function useDeckEditController(params: DeckEditControllerParams): DeckEditController {
  const prompts = useContext(PromptHostContext)
  const [cardData, cardActions] = useDeckCardData(() => params.source()?.cards)

  const editor = useEditor<DeckData, Card>(
    {
      ...params.page(cardActions),
      // The deck reducer takes its landing options as required; the model
      // passes the deck's default labels on every apply, and they win.
      applyChange: (deck, change, options) =>
        applyChangeToDeck(deck, change, { listLabels: undefined, ...options }),
      copyModel: 'quantity',
      cardNamesById: deckCardNamesById,
      // Follows from the data shape, like the copy model: a deck folds a repeat
      // of the same printing into the existing entry, so per-line metadata an
      // add carries has to be aimed at that entry's `&N`.
      mergeLine: deckMergeLine,
    },
    params.source,
    params.selection,
  )
  const [modalCardName, setModalCardName] = createSignal<string | null>(() => {
    editor.slug()
    return null
  })

  // Derived from the list's epoch: a reload or a renumbering save closes the
  // menu, so no item acts on the new load with the old tile's id.
  const [deckContextMenu, setDeckContextMenu] = createSignal<DeckContextMenuState | null>(() => {
    editor.listEpoch()
    return null
  })

  const handleIncrement = (cardName: string, cardId: number | undefined) => {
    void editor.transactCard(cardId, (tx) => incrementDeckCard(tx, cardName, cardId))
  }

  const handleDecrement = (cardName: string, cardId: number | undefined) => {
    void editor.transactCard(cardId, (tx) => decrementDeckCard(tx, cardName, cardId))
  }

  const closeContextMenu = () => setDeckContextMenu(null)

  const handleContextMenu = (info: CardContextInfo, rect: DOMRect) => {
    const commander =
      editor.read((state, ops) =>
        isInCommanderSection(state.data, ops, state.listLabels, info.cardName, info.cardIds[0]),
      ) ?? false
    setDeckContextMenu({ ...info, isInCommanderSection: commander, anchorRect: rect })
  }

  const handleChangePrinting = () => {
    const menu = deckContextMenu()
    closeContextMenu()
    if (menu && !editor.refusesLineWithoutId(menu.cardIds)) editor.startChangePrinting(menu)
  }

  const handleSetCommander = () => {
    const menu = deckContextMenu()
    if (!menu) return
    void editor.transactCard(menu.cardIds[0], (tx) =>
      setDeckCommander(tx, menu.cardName, menu.cardIds[0], true),
    )
    closeContextMenu()
  }

  const handleUnsetCommander = () => {
    const menu = deckContextMenu()
    if (!menu) return
    void editor.transactCard(menu.cardIds[0], (tx) =>
      setDeckCommander(tx, menu.cardName, menu.cardIds[0], false),
    )
    closeContextMenu()
  }

  /**
   * The printing of the line a tile names now, read when a move is made;
   * `snapshot`'s when that line has left the deck.
   */
  const livePrintingOf = (
    cardName: string,
    cardId: number | undefined,
    snapshot: PrintingFields,
  ): PrintingTuple =>
    printingOf(editor.read((state) => deckLineOf(state.data, cardName, cardId)) ?? snapshot)

  const handleMoveCardToList = (
    target: CardContextInfo,
    dest: ListRef,
    transact: Transact<DeckData, Card>,
  ) => {
    // Picked from the move prompt: no printing prompt over a list re-read or
    // replaced since it opened (the binding says so, and publishes nothing).
    if (transact(() => true).kind === 'not-run') return
    void printingForMove(
      prompts,
      target.cardName,
      dest,
      livePrintingOf(target.cardName, target.cardIds[0], target),
      // Through `read`: the store throws once a load it derives from has failed.
      editor.read(() => cardData.printings[target.cardName]) ?? [],
    ).then((printing) => {
      if (printing === null) return
      void transact((tx) =>
        moveDeckLineToList(tx, target.cardName, target.cardIds[0], dest, printing),
      )
    })
  }

  const closeModal = () => setModalCardName(null)

  const swap = createSwapController({
    editor,
    listType: 'deck',
    kind: 'deck',
    targetsOf: (deck, listLabels) => deckSwapTargets(deck, cardData, listLabels),
    quantityOf: (tx, cardId) =>
      tx.data.sections.flatMap((s) => s.cards).find((c) => c.cardId === cardId)?.quantity ?? 0,
    mergeLine: (tx, move, copyIndex) =>
      deckSwapMergeLine(tx.data, move, { listLabels: tx.listLabels }, copyIndex),
    pinConvertsInPlace: (tx, move, copyIndex, lineId) =>
      deckSwapPinConvertsInPlace(tx.data, move, { listLabels: tx.listLabels }, copyIndex, lineId),
  })

  const liveTagsOf = (cardName: string, cardId: number | undefined) =>
    editor.read((state) => findDeckCard(state.data, cardName, cardId)?.tags)

  const bulkEdit: DeckBulkEditBundle = {
    addCopy: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) incrementDeckCard(tx, c.name, c.cardIds[0])
      }),
    removeCopy: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) decrementDeckCard(tx, c.name, c.cardIds[0])
      }),
    // The whole line, as many copies as it holds now: a partial selection
    // still removes the whole card.
    removeAll: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) removeDeckLine(tx, c.name, c.cardIds[0])
      }),
    setFinish: (cards, finish) =>
      void editor.transact((tx) => {
        for (const c of cards) {
          // A card without an id is skipped: the editor does not edit such a line.
          const [cardId] = c.cardIds
          if (cardId !== undefined && c.scryfallCard?.finishes?.includes(finish)) {
            tx.setFinish(c.name, finish, cardId)
          }
        }
      }),
    // Rendered (the selection menu's enabled state), so it reads the data.
    canSetFinish: (cards, finish) => {
      const deck = editor.data()
      return (
        cards.length > 0 &&
        cards.every((c) => {
          if (!c.scryfallCard?.finishes?.includes(finish)) return false
          const live = deck ? findDeckCard(deck, c.name, c.cardIds[0]) : undefined
          return canSetFinish(live ?? c, finish)
        })
      )
    },
    setLanguage: (cards, language) =>
      void editor.transact((tx) => {
        setLanguageOn(
          tx,
          cards.map((c) => ({ cardName: c.name, cardId: c.cardIds[0] })),
          language,
        )
      }),
    setLabel: (cards, target) =>
      void editor.transact((tx) => {
        for (const c of cards) setDeckLabel(tx, c.name, c.cardIds[0], target)
      }),
    labelDefault: () => editor.listLabels(),
    addTags: (cards, onApplied) => {
      const transact = editor.boundTransact()
      if (transact === null) return
      const targets = cards.map((c) => ({ cardName: c.name, cardId: c.cardIds[0] }))
      bulkAddTags(prompts, {
        suggestions:
          editor.read((state) => tagSuggestions(state.data.sections.flatMap((s) => s.cards))) ?? [],
        apply: (added) => void transact((tx) => addTagsTo(tx, targets, added)),
        onApplied,
      })
    },
    ...sharedBulkEdit(editor),
    swapPrintings: (cards) => swap.openSwapPrintings(cards.map(contextInfoFromSelected)),
    setCommander: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) setDeckCommander(tx, c.name, c.cardIds[0], true)
      }),
    moveToList: (cards, dest) => {
      const transact = editor.boundTransact()
      if (transact === null) return Promise.resolve([])
      return bulkMoveToList(
        prompts,
        cards,
        dest,
        (c) => livePrintingOf(c.name, c.cardIds[0], c),
        (c, to, printing) =>
          moveStepOf(transact((tx) => moveDeckLineToList(tx, c.name, c.cardIds[0], to, printing))),
      )
    },
  }

  return {
    editor,
    cardData,
    cardActions,
    modalCardName,
    setModalCardName,
    deckContextMenu,
    handleIncrement,
    handleDecrement,
    handleContextMenu,
    handleChangePrinting,
    handleSetCommander,
    handleUnsetCommander,
    handleMoveCardToList,
    closeModal,
    closeContextMenu,
    liveTagsOf,
    bulkEdit,
    ...swap,
  }
}

type DeckEditorBodyProps = SellModeProps &
  Pick<EditorShellProps<DeckData, Card>, 'overlays'> & {
    ctrl: DeckEditController
    defaults: UseEditorDefaultsResult
    search: SearchProvider
    currency: PriceCurrency
    useScryfallImgUrls: boolean
    /** Hide the action bar's Save button (public editor exports via its banner). */
    showSave?: boolean
    /** Hide the action bar's Discard button (public editor discards via its banner). */
    showDiscard?: boolean
    /** Enable the admin-only import-changes button + dialog. */
    enableImport?: boolean
    /** Forwarded to the page: the public editor keeps the centered container width. */
    fullWidth?: boolean
    /** Forwarded to the page: show the public "Update Prices" toolbar button + staleness. */
    enablePriceRefresh?: boolean
    /** Forwarded to the page: offer "Add to Trade" in the multi-select menu (public site only). */
    enableTrade?: boolean
    /**
     * Card Kingdom's baked printing picks for this list, forwarded to the page so
     * the editing view swaps printings on a source switch exactly as the read
     * view does. Static for the session — a card added while editing simply has
     * no CK pick and falls back to its Scryfall one.
     *
     * Only the *representative* map is threaded. The page's "Lowest Price" toggle
     * is disabled while editing (editing acts on the printing each entry actually
     * names), so its map — CK's or Scryfall's — has no reader on this path; the
     * read views get theirs from the detail payload directly.
     */
    cardsCardKingdom?: CardKingdomCards
    /** Open the list-default label editor (admin editor only — needs the authed metadata route). */
    onEditLabels?: () => void
    /** Open the cover-image editor (admin editor only — needs the authed metadata route). */
    onEditImage?: () => void
    /** The deck's custom art, resolved onto the card lines the page renders. */
    customArt?: CardArtRefs
    /** Open the custom-art dialog for a card (admin editor only — needs the authed art route). */
    onSetCustomArt?: (target: CardContextInfo) => void
    /** Every list, for the toolbar's share filters (the page drops itself). */
    shareLists?: readonly NamedListRef[]
    /** The "Swap Printings" wizard's props (see `DeckEditController.swapWizardProps`). */
    swap?: SwapPrintingsWizardProps
    /** Offer the whole-list swap from the action bar (admin editor; the public one uses its edit row). */
    onSwapPrintings?: () => void
  }

/**
 * The editor chrome shared by both deck editors: the {@link EditorShell} (selector,
 * search modal, dialogs, action bar) wrapping a {@link DeckPage} in edit mode, plus
 * the deck context menu. Callers add their own surrounding chrome (admin: nothing;
 * public: the edit banner + export panel + original/edited toggle).
 */
export function DeckEditorBody(props: DeckEditorBodyProps): JSX.Element {
  const ctrl = props.ctrl
  const editor = ctrl.editor
  const prompts = useContext(PromptHostContext)
  return (
    <EditorShell
      listType="deck"
      selectorId="deck-select"
      editor={editor}
      cardData={ctrl.cardData}
      search={props.search}
      defaults={props.defaults}
      showSave={props.showSave}
      showDiscard={props.showDiscard}
      enableImport={props.enableImport}
      importKind="deck"
      listLabels={editor.listLabels()}
      onEditLabels={props.onEditLabels}
      onEditImage={props.onEditImage}
      enableAddArt={props.onSetCustomArt !== undefined}
      swap={props.swap}
      onSwapPrintings={props.onSwapPrintings}
      overlays={props.overlays}
      contextMenu={
        <Show when={ctrl.deckContextMenu()}>
          {(menu) => {
            // The live deck card behind the tile, resolved by its own `&N`.
            // The menu's captured snapshot goes stale when an edit lands while
            // it is open (an undo from the keyboard, say), and a name lookup
            // answers for the wrong copy when the deck holds the same card
            // twice — one pinned, one name-only.
            // Memoized: three props read it, and `data()` is a whole-value
            // signal, so every list edit invalidates. Falls back to the menu's
            // own snapshot only when the card has left the list entirely, so
            // the finish and the printing always describe the same source.
            const target = createMemo(() => {
              const deck = editor.data()
              const live = deck ? findDeckCard(deck, menu().cardName, menu().cardIds[0]) : undefined
              return live ?? menu()
            })
            // A tile without an id is not edited: an item that would open a
            // dialog or picker refuses at its click, and opens nothing.
            const refused = (): boolean => {
              if (!editor.refusesLineWithoutId(menu().cardIds)) return false
              ctrl.closeContextMenu()
              return true
            }
            return (
              <CardContextMenu
                cardName={menu().cardName}
                card={menu().card}
                currentFinish={target().finish}
                onSetFoil={() => {
                  editor.handleToggleFoil(menu().cardName, menu().cardIds[0])
                  ctrl.closeContextMenu()
                }}
                printingAction={{
                  onSelect: ctrl.handleChangePrinting,
                  get hasPrinting() {
                    return hasSpecificPrinting(target())
                  },
                }}
                onSwapPrinting={() => {
                  if (refused()) return
                  // The menu's snapshot, captured before the close unmounts it
                  // (and its props); the wizard re-resolves the line by its `&N`.
                  const info = menu()
                  ctrl.closeContextMenu()
                  ctrl.openSwapPrintings([info])
                }}
                onSetLabel={() => {
                  if (refused()) return
                  const target = menu()
                  const transact = editor.boundTransact()
                  ctrl.closeContextMenu()
                  if (transact === null) return
                  // Deck-only choices: `proxy`, "Not a proxy" and "use list default".
                  const labels = editor.read((state) => state.listLabels)
                  promptCardLabels(
                    prompts,
                    'deck',
                    labels,
                    (state) =>
                      void transact((tx) =>
                        setDeckLabel(tx, target.cardName, target.cardIds[0], state),
                      ),
                  )
                }}
                onEditTags={() => {
                  if (refused()) return
                  const target = menu()
                  // The line's live tags seed the field (see `liveTagsOf`).
                  const current = ctrl.liveTagsOf(target.cardName, target.cardIds[0])
                  const suggestions =
                    editor.read((state) =>
                      tagSuggestions(state.data.sections.flatMap((s) => s.cards)),
                    ) ?? []
                  const transact = editor.boundTransact()
                  ctrl.closeContextMenu()
                  if (transact === null) return
                  prompts.open(TAGS_PROMPT, {
                    mode: 'edit',
                    current,
                    suggestions,
                    // The line's live tags are the baseline at save time, not the
                    // snapshot the dialog was seeded from: the delta decides which
                    // events exist.
                    onSave: (tags) =>
                      void transact((tx) =>
                        setTagsOn(
                          tx,
                          [{ cardName: target.cardName, cardId: target.cardIds[0] }],
                          tags,
                        ),
                      ),
                  })
                }}
                onEditCategories={() => {
                  const target = menu()
                  ctrl.closeContextMenu()
                  openCategoriesPrompt(prompts, editor, target.cardName, defaultCategories())
                }}
                onSetLanguage={() => {
                  if (refused()) return
                  const target = menu()
                  const current = editor.read((state) =>
                    findDeckCardLanguage(state.data, target.cardName, target.cardIds[0]),
                  )
                  const transact = editor.boundTransact()
                  ctrl.closeContextMenu()
                  if (transact === null) return
                  promptCardLanguage(
                    prompts,
                    current,
                    (language) =>
                      void transact((tx) =>
                        setLanguageOn(
                          tx,
                          [{ cardName: target.cardName, cardId: target.cardIds[0] }],
                          language,
                        ),
                      ),
                  )
                }}
                // Offered for a card added this session too: its art is held
                // with the pending changes and written by the save that gives the
                // line its `&N` (see `pending-art.ts`). A tile whose line has no
                // `&N` (added to the file by hand since ids were last assigned)
                // has nothing to key art by, and hides the item.
                onSetCustomArt={
                  props.onSetCustomArt && menu().cardIds[0] !== undefined
                    ? () => {
                        const apply = props.onSetCustomArt
                        if (!apply) return
                        const target = menu()
                        ctrl.closeContextMenu()
                        apply(target)
                      }
                    : undefined
                }
                onSetCommander={ctrl.handleSetCommander}
                onUnsetCommander={ctrl.handleUnsetCommander}
                isCommander={menu().isInCommanderSection}
                anchorRect={menu().anchorRect}
                onClose={ctrl.closeContextMenu}
                onMoveToSection={() => {
                  if (refused()) return
                  const target = menu()
                  const at = editor.read((state, ops): SectionMoveAt => ({
                    current: findDeckCardSection(state.data, target),
                    order: sectionOrderOf(state, ops),
                  }))
                  if (at === undefined) return
                  const transact = editor.boundTransact()
                  ctrl.closeContextMenu()
                  if (transact === null) return
                  promptSectionMove(
                    prompts,
                    at.order.filter((s) => s !== at.current),
                    (section) => void transact((tx) => moveCardsToSection(tx, [target], section)),
                    () => editor.promptNewSectionForCards([target], transact),
                  )
                }}
                moveTargets={editor.moveTargets()}
                onMoveToList={() => {
                  if (refused()) return
                  const target = menu()
                  const transact = editor.boundTransact()
                  ctrl.closeContextMenu()
                  if (transact === null) return
                  promptListMove(prompts, editor.moveTargets(), (dest) =>
                    ctrl.handleMoveCardToList(target, dest, transact),
                  )
                }}
              />
            )
          }}
        </Show>
      }
    >
      {(deck) => {
        // Memoized: the projection clones every section on a list that has
        // art, and the page prop is read on each of the editor's frequent
        // re-renders.
        const deckWithArt = createMemo(() => withDeckArt(deck(), props.customArt))
        return (
          <DeckPage
            deck={deckWithArt()}
            listLabels={editor.listLabels()}
            cards={ctrl.cardData.cards}
            printings={ctrl.cardData.printings}
            categories={ctrl.editor.categoriesJson()}
            lowestPriceCards={ctrl.cardData.lowestPriceCards}
            lowestPriceCardsEur={ctrl.cardData.lowestPriceCardsEur}
            lowestPriceCardsTix={ctrl.cardData.lowestPriceCardsTix}
            cardsCardKingdom={props.cardsCardKingdom}
            symbolMap={ctrl.cardData.symbolMap}
            useScryfallImgUrls={props.useScryfallImgUrls}
            modalCardName={ctrl.modalCardName()}
            onOpenModal={ctrl.setModalCardName}
            onCloseModal={ctrl.closeModal}
            currency={props.currency}
            slug={editor.slug() ?? ''}
            editMode={true}
            fullWidth={props.fullWidth}
            enablePriceRefresh={props.enablePriceRefresh}
            enableTrade={props.enableTrade}
            enableSellMode={props.enableSellMode}
            bakedBuylist={props.bakedBuylist}
            onCardIncrement={ctrl.handleIncrement}
            onCardDecrement={ctrl.handleDecrement}
            onCardContextMenu={ctrl.handleContextMenu}
            bulkEdit={ctrl.bulkEdit}
            unsavedChangeCount={editor.changeCount()}
            addedCardNames={editor.addedCardNames()}
            shareLists={props.shareLists}
          />
        )
      }}
    </EditorShell>
  )
}
