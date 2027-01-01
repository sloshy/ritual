import type { JSX } from '@solidjs/web'
import { type Accessor, Show, createMemo, createSignal, useContext } from 'solid-js'
import type { CardKingdomCards } from '../../list/site-data'
import type { DeckData } from '../../list/deck'
import type { Card } from '../../card/card'
import { DeckPage } from '../DeckPage'
import type { ListRef, PrintingTuple } from '../../changes/change-event'
import type { CardContextInfo, ContextMenuState } from '../../list-view/card-context'
import { contextInfoFromSelected } from '../../list-view/selected-to-context'
import { CardSelectionContext, deckLineCopies } from '../../list-view/useCardSelection'
import { removedCards, type DeckBulkEditBundle } from '../../list-view/selection-edit-actions'
import { bulkMoveToList, printingForMove } from '../../list-view/printing-prompt'
import { printingOf, type PrintingFields } from '../../list-view/printing-of'
import { promptListMove, promptSectionMove } from '../../list-view/move-prompt'
import { promptCardLabels } from '../../list-view/label-prompt'
import { promptCardLanguage } from '../../list-view/language-prompt'
import { TAGS_PROMPT } from '../../editor/tags-prompt'
import { EditorSettingsContext } from '../../editor/editor-settings'
import { openCategoriesPrompt } from '../../editor/card-categories-edit'
import { addTagsTo, bulkAddTags, setTagsOn, tagSuggestions } from '../../editor/card-tags-edit'
import type { CardTag } from '../../card/card-tags'
import { useEditor } from '../../editor/useEditor'
import { sharedBulkEdit } from '../../editor/shared-bulk-edit'
import type { EditorControllerParams, Transact, UseEditorResult } from '../../editor/editor-config'
import {
  useDeckCardData,
  type DeckCardData,
  type DeckCardDataActions,
} from '../../editor/useDeckCardData'
import { applyChangeToDeck } from '../../changes/deck-changes'
import { deckMergeLine } from '../../changes/replay-ids'
import {
  DECK_EDITOR_KIND,
  findDeckCard,
  findDeckCardLanguage,
  findDeckCardSection,
} from '../../editor/deck-config'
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
import { currentLineId, sectionOrderOf, type ListLoad } from '../../editor/editor-model'
import { CardContextMenu } from '../../editor/components/CardContextMenu'
import { canSetFinish, hasSpecificPrinting } from '../../card/card-printing'
import { EditorShell } from '../../editor/components/EditorShell'
import type { EditorBodyCommonProps } from './editor-body-props'
import { createSwapController, type SwapController } from '../../editor/swap-controller'
import { DECK_SWAP_OP_DEPS, deckSwapTargets } from '../../editor/swap-targets'
import { withDeckArt } from '../../editor/card-art-view'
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
type DeckEditControllerParams = EditorControllerParams<DeckLoad, DeckData, DeckCardDataActions>

/** Create a {@link DeckEditController}. */
export function useDeckEditController(params: DeckEditControllerParams): DeckEditController {
  const [cardData, cardActions] = useDeckCardData(() => params.source()?.cards)

  // The app's selection: a line an edit ended leaves it, under the name the
  // deck page keys its selection by (the deck's own).
  const selectionStore = useContext(CardSelectionContext)

  const editor = useEditor<DeckData, Card>(
    {
      ...params.host(cardActions),
      ...DECK_EDITOR_KIND,
      linesEnded: (lines, deck) =>
        selectionStore.dropLines({ kind: DECK_EDITOR_KIND.listType, name: deck.name }, lines),
      linesRenamed: (ids, deck) =>
        selectionStore.renameLines({ kind: DECK_EDITOR_KIND.listType, name: deck.name }, ids),
      addCardData: (cardName, card, printings) => cardActions.addCard(cardName, card, printings),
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

  // Derived from the list's epoch: a reload closes the menu, so no item acts on
  // the new load with the old tile's id.
  const [openedMenu, setDeckContextMenu] = createSignal<DeckContextMenuState | null>(() => {
    editor.listEpoch()
    return null
  })

  // A save that lands while the menu is open gives a new line its `&N`.
  const deckContextMenu = createMemo((): DeckContextMenuState | null => {
    const menu = openedMenu()
    return menu && { ...menu, cardIds: editor.currentIds(menu.cardIds) }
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
    printingOf(
      editor.read((state) => deckLineOf(state.data, cardName, currentLineId(state, cardId))) ??
        snapshot,
    )

  const handleMoveCardToList = (
    target: CardContextInfo,
    dest: ListRef,
    transact: Transact<DeckData, Card>,
  ) => {
    // Picked from the move prompt: no printing prompt over a list re-read or
    // replaced since it opened (the binding says so, and publishes nothing).
    if (transact(() => true).kind === 'not-run') return
    void printingForMove(
      editor.prompts,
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
    ...DECK_SWAP_OP_DEPS,
    listType: DECK_EDITOR_KIND.listType,
    targetsOf: (deck, listLabels) => deckSwapTargets(deck, cardData, listLabels),
  })

  const liveTagsOf = (cardName: string, cardId: number | undefined) =>
    editor.read((state) => findDeckCard(state.data, cardName, currentLineId(state, cardId))?.tags)

  const bulkEdit: DeckBulkEditBundle = {
    addCopy: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) incrementDeckCard(tx, c.name, c.cardIds[0])
      }),
    removeCopy: (cards) =>
      void editor.transact((tx) => {
        for (const c of cards) decrementDeckCard(tx, c.name, c.cardIds[0])
      }),
    // A row that held its whole line takes the line as it is now; a partial
    // row its own count, at most what the line holds now (`deckLineCopies`).
    removeAll: (cards) => {
      const run = editor.transact((tx) =>
        cards.map((c) => removeDeckLine(tx, c.name, c.cardIds[0], deckLineCopies(c))),
      )
      return removedCards(cards, run.kind === 'ran' ? run.result : undefined)
    },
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
      bulkAddTags(editor.prompts, {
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
        editor.prompts,
        cards,
        dest,
        (c) => livePrintingOf(c.name, c.cardIds[0], c),
        (c, to, printing) =>
          moveStepOf(
            transact((tx) =>
              moveDeckLineToList(tx, c.name, c.cardIds[0], to, printing, deckLineCopies(c)),
            ),
          ),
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

type DeckEditorBodyProps = EditorBodyCommonProps & {
  ctrl: DeckEditController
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
  const settings = useContext(EditorSettingsContext)
  return (
    <EditorShell
      listType="deck"
      selectorId="deck-select"
      editor={props.ctrl.editor}
      cardData={props.ctrl.cardData}
      search={props.search}
      defaults={props.defaults}
      showSave={props.showSave}
      showDiscard={props.showDiscard}
      enableImport={props.enableImport}
      importKind="deck"
      onEditLabels={props.onEditLabels}
      onEditImage={props.onEditImage}
      enableAddArt={props.onSetCustomArt !== undefined}
      swap={props.ctrl.swapWizard}
      onSwapPrintings={props.onSwapPrintings}
      overlays={props.overlays}
      contextMenu={
        <Show when={props.ctrl.deckContextMenu()}>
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
              const deck = props.ctrl.editor.data()
              const live = deck ? findDeckCard(deck, menu().cardName, menu().cardIds[0]) : undefined
              return live ?? menu()
            })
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
                onSwapPrinting={() => {
                  if (refused()) return
                  // The menu's snapshot, captured before the close unmounts it
                  // (and its props); the wizard re-resolves the line by its `&N`.
                  const info = menu()
                  props.ctrl.closeContextMenu()
                  props.ctrl.openSwapPrintings([info])
                }}
                onSetLabel={() => {
                  if (refused()) return
                  const target = menu()
                  const transact = props.ctrl.editor.boundTransact()
                  props.ctrl.closeContextMenu()
                  if (transact === null) return
                  // Deck-only choices: `proxy`, "Not a proxy" and "use list default".
                  const labels = props.ctrl.editor.read((state) => state.listLabels)
                  promptCardLabels(
                    props.ctrl.editor.prompts,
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
                  const current = props.ctrl.liveTagsOf(target.cardName, target.cardIds[0])
                  const suggestions =
                    props.ctrl.editor.read((state) =>
                      tagSuggestions(state.data.sections.flatMap((s) => s.cards)),
                    ) ?? []
                  const transact = props.ctrl.editor.boundTransact()
                  props.ctrl.closeContextMenu()
                  if (transact === null) return
                  props.ctrl.editor.prompts.open(TAGS_PROMPT, {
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
                  const current = props.ctrl.editor.read((state) =>
                    findDeckCardLanguage(state.data, target.cardName, target.cardIds[0]),
                  )
                  const transact = props.ctrl.editor.boundTransact()
                  props.ctrl.closeContextMenu()
                  if (transact === null) return
                  promptCardLanguage(
                    props.ctrl.editor.prompts,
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
                        props.ctrl.closeContextMenu()
                        apply(target)
                      }
                    : undefined
                }
                onSetCommander={props.ctrl.handleSetCommander}
                onUnsetCommander={props.ctrl.handleUnsetCommander}
                isCommander={menu().isInCommanderSection}
                anchorRect={menu().anchorRect}
                onClose={props.ctrl.closeContextMenu}
                onMoveToSection={() => {
                  if (refused()) return
                  const target = menu()
                  const at = props.ctrl.editor.read((state, ops): SectionMoveAt => ({
                    current: findDeckCardSection(state.data, target),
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
                  promptListMove(
                    props.ctrl.editor.prompts,
                    props.ctrl.editor.moveTargets(),
                    (dest) => moveToList(target, dest, transact),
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
        const deckWithArt = createMemo(() => withDeckArt(deck(), props.ctrl.editor.customArt()))
        return (
          <DeckPage
            deck={deckWithArt()}
            listLabels={props.ctrl.editor.listLabels()}
            cards={props.ctrl.cardData.cards}
            printings={props.ctrl.cardData.printings}
            categories={props.ctrl.editor.categoriesJson()}
            lowestPriceCards={props.ctrl.cardData.lowestPriceCards}
            lowestPriceCardsEur={props.ctrl.cardData.lowestPriceCardsEur}
            lowestPriceCardsTix={props.ctrl.cardData.lowestPriceCardsTix}
            cardsCardKingdom={props.cardsCardKingdom}
            symbolMap={props.ctrl.cardData.symbolMap}
            useScryfallImgUrls={props.useScryfallImgUrls}
            modalCardName={props.ctrl.modalCardName()}
            onOpenModal={props.ctrl.setModalCardName}
            onCloseModal={props.ctrl.closeModal}
            currency={props.ctrl.editor.currency()}
            slug={props.ctrl.editor.slug() ?? ''}
            unnumbered={props.ctrl.editor.unnumbered()}
            editMode={true}
            fullWidth={props.fullWidth}
            enablePriceRefresh={props.enablePriceRefresh}
            enableTrade={props.enableTrade}
            enableSellMode={props.enableSellMode}
            bakedBuylist={props.bakedBuylist}
            onCardIncrement={props.ctrl.handleIncrement}
            onCardDecrement={props.ctrl.handleDecrement}
            onCardContextMenu={props.ctrl.handleContextMenu}
            bulkEdit={props.ctrl.bulkEdit}
            unsavedChangeCount={props.ctrl.editor.changeCount()}
            addedCardNames={props.ctrl.editor.addedCardNames()}
            shareLists={props.shareLists}
          />
        )
      }}
    </EditorShell>
  )
}
