import type { JSX } from '@solidjs/web'
import { type Accessor, Show, createMemo, createSignal, useContext } from 'solid-js'
import type { SellModeProps } from '../../list-view/sell-mode'
import type { CardKingdomCards } from '../../list/site-data'
import type { DeckData } from '../../list/deck'
import type { Card } from '../../card/card'
import { overrideForChoice, type CardLabel, type CardLabelTarget } from '../../card/card-labels'
import { DeckPage } from '../DeckPage'
import type { PriceCurrency } from '../../pricing/price-currency'
import {
  movedCopyFromLine,
  type ChangeInput,
  type ListRef,
  type MovedCopyPayload,
  type PrintingTuple,
} from '../../changes/change-event'
import type { NamedListRef } from '../../list-view/combined-list'
import type { CardContextInfo, ContextMenuState } from '../../list-view/card-context'
import { contextInfoFromSelected } from '../../list-view/selected-to-context'
import type { DeckBulkEditBundle } from '../../list-view/selection-edit-actions'
import { bulkMoveToList, printingForMove, printingOf } from '../../list-view/printing-prompt'
import { promptListMove, promptSectionMove } from '../../list-view/move-prompt'
import { promptCardLabels } from '../../list-view/label-prompt'
import { promptCardLanguage } from '../../list-view/language-prompt'
import { TAGS_PROMPT } from '../../editor/tags-prompt'
import { PromptHostContext } from '../../ui/prompt-host'
import { defaultCategories } from '../../config/default-categories'
import { openCategoriesPrompt } from '../../editor/card-categories-edit'
import { holdsCardName } from '../../card/card-categories'
import { bulkAddTags, tagSuggestions } from '../../editor/card-tags-edit'
import type { CardTag } from '../../card/card-tags'
import { useEditor } from '../../editor/useEditor'
import { sharedBulkEdit } from '../../editor/shared-bulk-edit'
import type { ListPageConfig, UseEditorResult } from '../../editor/editor-config'
import type { ApplyChange } from '../../changes/apply-batch'
import type { UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { SearchProvider } from '../../editor/search-provider'
import {
  useDeckCardData,
  type DeckCardData,
  type DeckCardDataActions,
} from '../../editor/useDeckCardData'
import { applyChangeToDeck } from '../../changes/deck-changes'
import { deckMergeLine } from '../../changes/replay-ids'
import {
  findDeckCard,
  findDeckCardId,
  findDeckCardIdInSection,
  findDeckCardLabels,
  findDeckCardTags,
  findDeckCardLanguage,
  findDeckCardSection,
} from '../../editor/deck-config'
import { CardContextMenu } from '../../editor/components/CardContextMenu'
import { canSetFinish, hasSpecificPrinting } from '../../card/card-printing'
import { EditorShell } from '../../editor/components/EditorShell'
import type { SwapPrintingsWizardProps } from '../../editor/components/SwapPrintingsWizard'
import { createSwapController, type SwapController } from '../../editor/swap-controller'
import {
  deckSwapMergeLine,
  deckSwapPinConvertsInPlace,
  deckSwapTargets,
} from '../../editor/swap-targets'
import { withDeckArt, type CardArtRefs } from '../../editor/card-art-view'
import { deckCardNamesById } from '../../card/card-id'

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
  /** The deck's live default labels (the `listLabels` accessor this controller was built with). */
  listLabels: Accessor<CardLabel[] | undefined>
  editor: UseEditorResult<DeckData, Card>
  cardData: DeckCardData
  cardActions: DeckCardDataActions
  modalCardName: Accessor<string | null>
  setModalCardName: (value: string | null) => void
  deckContextMenu: Accessor<DeckContextMenuState | null>
  handleIncrement: (cardName: string) => void
  handleDecrement: (cardName: string) => void
  handleContextMenu: (info: CardContextInfo, rect: DOMRect) => void
  handleChangePrinting: () => void
  /**
   * Put one card in a picked label state (`'default'` clears its override) —
   * the body behind the context menu's "Set Label…" and the multi-select bulk
   * action.
   */
  handleSetLabelFor: (cardName: string, target: CardLabelTarget, cardId?: number) => void
  handleSetCommander: () => void
  handleUnsetCommander: () => void
  /** Move the context-menu's card (every copy of the entry) into another list. */
  handleMoveCardToList: (target: CardContextInfo, dest: ListRef) => void
  closeModal: () => void
  closeContextMenu: () => void
  /**
   * A line's tags as the live data holds them now — what every tag edit seeds
   * from and consolidates against (see `card-tags-edit.ts`). A deck entry
   * holds every copy under one `cardId`, so one lookup covers the tile.
   */
  liveTagsOf: (cardName: string, cardId?: number) => readonly CardTag[] | undefined
  /**
   * Bulk edit operations over a multi-select of deck cards. Each maps the
   * selection onto the controller's existing single-card primitives (quantity
   * steppers, foil/section/commander, change printing), iterating copies where
   * needed. Decks operate by card name; copies are applied as repeated
   * single-step changes.
   */
  bulkEdit: DeckBulkEditBundle
}

/**
 * Create a {@link DeckEditController}. `buildConfig` receives the freshly created
 * card-data actions so each caller can wire its own load/commit/search/price
 * strategies while sharing the store and interaction logic.
 */
export function useDeckEditController(
  buildConfig: (cardActions: DeckCardDataActions) => ListPageConfig<DeckData>,
  initialSlug: string | null | undefined,
  /**
   * The deck's front-matter default labels (`proxy`), read live: what a line
   * without an override inherits, what a move out of the deck carries for it,
   * and what every apply here — the replay a save adopts as its baseline
   * included — lands a copy against, exactly as the save route replays it.
   */
  listLabels: Accessor<CardLabel[] | undefined>,
): DeckEditController {
  const prompts = useContext(PromptHostContext)
  const [cardData, cardActions] = useDeckCardData()
  /** The deck reducer with the deck's live default labels: every apply in this editor goes through it. */
  const applyDeck: ApplyChange<DeckData, ChangeInput> = (data, change, options) =>
    applyChangeToDeck(data, change, { ...options, listLabels: listLabels() })
  const [modalCardName, setModalCardName] = createSignal<string | null>(null)
  const [deckContextMenu, setDeckContextMenu] = createSignal<DeckContextMenuState | null>(null)

  const editor = useEditor<DeckData, Card>(
    {
      // Deck entries carry their language directly, so the controller supplies the
      // set-language original resolver; a page config may still override it.
      findOriginalLanguage: findDeckCardLanguage,
      ...buildConfig(cardActions),
      applyChange: applyDeck,
      copyModel: 'quantity',
      getOriginalCardNames: deckCardNamesById,
      // Follows from the data shape, like the copy model: a deck folds a repeat
      // of the same printing into the existing entry, so per-line metadata an
      // add carries has to be aimed at that entry's `&N`.
      mergeLine: (data, change) => deckMergeLine(data, change, listLabels()),
    },
    initialSlug,
  )

  const handleIncrement = (cardName: string) => {
    const d = editor.data()
    const cardId = d ? findDeckCardId(d, cardName) : undefined
    // The copy joins a line that already has an override and tags, so the
    // event carries them: both are part of a card's identity, and an add that
    // claimed none would no longer be the opposite of the matching decrement.
    const labels = findDeckCardLabels(d, cardName, cardId)
    const tags = findDeckCardTags(d, cardName, cardId)
    // One update: the change list and the deck repaint together.
    editor.changes.addCard(cardName, { cardId, labels, tags })
    editor.setData((prev) =>
      prev ? applyDeck(prev, { action: 'add', cardName, labels, tags, cardId }) : prev,
    )
  }

  /** Does the deck still hold any line of `cardName`? (The shared fold rule.) */
  const deckHoldsCardName = (cardName: string): boolean =>
    holdsCardName(
      (editor.data()?.sections ?? []).flatMap((section) => section.cards.map((card) => card.name)),
      cardName,
    )

  const handleDecrement = (cardName: string) => {
    const d = editor.data()
    const cardId = d ? findDeckCardId(d, cardName) : undefined

    let removedCardData: Card | undefined
    if (d) {
      for (const section of d.sections) {
        const card = section.cards.find((c) => c.name === cardName)
        if (card && card.quantity <= 1 && card.cardId !== undefined) {
          removedCardData = { ...card }
          editor.pool.release(card.cardId)
          break
        }
      }
    }

    editor.changes.decrementCard(
      cardName,
      cardId,
      removedCardData,
      findDeckCardLabels(d, cardName, cardId),
      findDeckCardTags(d, cardName, cardId),
    )
    editor.setData((prev) =>
      prev ? applyDeck(prev, { action: 'remove', cardName, cardId }) : prev,
    )
    // The removal took the deck's last line of this name, so its pending
    // `set-categories` events no longer have a card — fold them onto the undo
    // entry the removal just pushed (the web half of `FoldOptions.goneCardName`).
    if (!deckHoldsCardName(cardName)) editor.changes.foldGoneCardCategories(cardName)
  }

  const closeContextMenu = () => {
    setDeckContextMenu(null)
    editor.setContextMenuCard(null)
  }

  const handleContextMenu = (info: CardContextInfo, rect: DOMRect) => {
    const isInCommanderSection =
      editor
        .data()
        ?.sections.some(
          (s) =>
            s.name.toLowerCase().includes('commander') &&
            s.cards.some((c) => c.name === info.cardName),
        ) ?? false
    setDeckContextMenu({ ...info, isInCommanderSection, anchorRect: rect })
    editor.setContextMenuCard({ ...info, anchorRect: rect })
  }

  const handleChangePrinting = () => {
    const menu = deckContextMenu()
    closeContextMenu()
    if (menu) editor.startChangePrinting(menu)
  }

  /**
   * Give a deck line the picked label state: the minimal override for it under
   * the deck's live default, or the clear for "Use list default". A deck entry
   * holds every copy under one `cardId`, so one event covers the whole tile. The
   * change consolidates against the on-disk override, so restoring a card's
   * original label cancels the pending change outright.
   */
  const handleSetLabelFor = (cardName: string, target: CardLabelTarget, cardId?: number) => {
    const labels = overrideForChoice(target, listLabels())
    const originalLabels = findDeckCardLabels(editor.getOriginal(), cardName, cardId)
    editor.changes.setLabel(cardName, labels, originalLabels, cardId)
    editor.setData((prev) =>
      prev ? applyDeck(prev, { action: 'set-label', cardName, labels, cardId }) : prev,
    )
  }

  const setCommanderFor = (cardName: string) => {
    const d = editor.data()
    if (!d) return
    const cardId = findDeckCardIdInSection(d, cardName, false)
    editor.changes.addChange({ action: 'set-commander', cardName, cardId })
    editor.setData((prev) =>
      prev ? applyDeck(prev, { action: 'set-commander', cardName, cardId }) : prev,
    )
  }

  const handleSetCommander = () => {
    const menu = deckContextMenu()
    if (!menu) return
    setCommanderFor(menu.cardName)
    closeContextMenu()
  }

  const handleUnsetCommander = () => {
    const menu = deckContextMenu()
    const d = editor.data()
    if (!menu || !d) return
    const cardId = findDeckCardIdInSection(d, menu.cardName, true)
    editor.changes.addChange({ action: 'unset-commander', cardName: menu.cardName, cardId })
    editor.setData((prev) =>
      prev ? applyDeck(prev, { action: 'unset-commander', cardName: menu.cardName, cardId }) : prev,
    )
    closeContextMenu()
  }

  // Emit one move-from per copy. A deck entry holds all its copies under a single
  // cardId, so every event shares that id and it is freed to the pool once. The
  // moved copies keep the entry's language, tags, carried labels (its override
  // applied to the deck's default, `carriedLabels`) and note, resolved before
  // the first move-from collapses the entry (the destination lands them with
  // `arrivalLabels`); a name-only card whose printing came from the picker has no entry
  // language, so the tuple's own stamp (a ja-only pick) wins as the fallback.
  const emitMove = (
    cardName: string,
    dest: ListRef,
    printing: PrintingTuple,
    cardId: number | undefined,
    copies: number,
  ) => {
    const d = editor.data()
    const line = d ? findDeckCard(d, cardName, cardId) : undefined
    const language = line?.language ?? printing.language
    const copy: MovedCopyPayload = movedCopyFromLine(line, listLabels())
    for (let i = 0; i < copies; i++) {
      editor.changes.moveCardToList(cardName, dest, { ...printing, language, ...copy, cardId })
      editor.setData((prev) =>
        prev
          ? applyDeck(prev, {
              action: 'move-from',
              cardName,
              ...printing,
              language,
              ...copy,
              cardId,
              to: dest,
            })
          : prev,
      )
    }
    if (cardId !== undefined) editor.pool.release(cardId)
    if (!deckHoldsCardName(cardName)) editor.changes.foldGoneCardCategories(cardName)
  }

  const moveCardToList = (target: CardContextInfo, dest: ListRef) => {
    void printingForMove(
      prompts,
      target.cardName,
      dest,
      printingOf(target),
      cardData.printings[target.cardName] ?? [],
    ).then((printing) => {
      if (printing) emitMove(target.cardName, dest, printing, target.cardIds[0], target.quantity)
    })
  }

  const handleMoveCardToList = (target: CardContextInfo, dest: ListRef) => {
    closeContextMenu()
    moveCardToList(target, dest)
  }

  const closeModal = () => setModalCardName(null)

  const swap = createSwapController({
    editor,
    listType: 'deck',
    kind: 'deck',
    targetsOf: (deck) => deckSwapTargets(deck, cardData, listLabels()),
    applyChange: applyDeck,
    quantityOf: (deck, cardId) =>
      deck.sections.flatMap((s) => s.cards).find((c) => c.cardId === cardId)?.quantity ?? 0,
    mergeLine: (deck, move, copyIndex) =>
      deckSwapMergeLine(deck, move, { listLabels: listLabels() }, copyIndex),
    pinConvertsInPlace: (deck, move, copyIndex, lineId) =>
      deckSwapPinConvertsInPlace(deck, move, { listLabels: listLabels() }, copyIndex, lineId),
  })

  const liveTagsOf = (cardName: string, cardId?: number): readonly CardTag[] | undefined => {
    const d = editor.data()
    return d ? findDeckCard(d, cardName, cardId)?.tags : undefined
  }

  const bulkEdit: DeckBulkEditBundle = {
    addCopy: (cards) => {
      for (const c of cards) handleIncrement(c.name)
    },
    removeCopy: (cards) => {
      for (const c of cards) handleDecrement(c.name)
    },
    removeAll: (cards) => {
      // groupSize is the tile's full copy count; decrement that many times so a
      // partial selection still removes the whole card. handleDecrement re-reads
      // the data each call and collapses the line at 0 — self-terminating.
      for (const c of cards) for (let i = 0; i < c.groupSize; i++) handleDecrement(c.name)
    },
    setFinish: (cards, finish) => {
      for (const c of cards) {
        if (!c.scryfallCard?.finishes?.includes(finish)) continue
        editor.handleSetFinishFor(c.name, finish, c.cardIds[0])
      }
    },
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
    setLanguage: (cards, language) => {
      for (const c of cards) editor.handleSetLanguageFor(c.name, language, c.cardIds[0])
    },
    setLabel: (cards, target) => {
      for (const c of cards) handleSetLabelFor(c.name, target, c.cardIds[0])
    },
    labelDefault: () => listLabels(),
    addTags: (cards, onApplied) =>
      bulkAddTags(prompts, {
        suggestions: tagSuggestions(editor.data()?.sections.flatMap((s) => s.cards) ?? []),
        targets: cards.map((c) => ({ cardName: c.name, cardId: c.cardIds[0] })),
        liveTagsOf,
        setTags: editor.handleSetTagsFor,
        onApplied,
      }),
    ...sharedBulkEdit(editor),
    swapPrintings: (cards) => swap.openSwapPrintings(cards.map(contextInfoFromSelected)),
    setCommander: (cards) => {
      for (const c of cards) setCommanderFor(c.name)
    },
    moveToList: (cards, dest) =>
      bulkMoveToList(prompts, cards, dest, (c, to, printing) =>
        emitMove(c.name, to, printing, c.cardIds[0], c.groupSize),
      ),
  }

  return {
    listLabels,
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
    handleSetLabelFor,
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

type DeckEditorBodyProps = SellModeProps & {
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
  /** The deck's default card labels (`proxy`), shown as badges on cards without an override. */
  listLabels?: CardLabel[]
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
      listLabels={ctrl.listLabels()}
      onEditLabels={props.onEditLabels}
      onEditImage={props.onEditImage}
      enableAddArt={props.onSetCustomArt !== undefined}
      swap={props.swap}
      onSwapPrintings={props.onSwapPrintings}
      contextMenu={
        <Show when={ctrl.deckContextMenu()}>
          {(menu) => {
            // The live deck card behind the tile, resolved by its own `&N`.
            // The menu's captured snapshot goes stale as soon as an edit lands
            // while it is open (this menu does not close on every action), and
            // a name lookup answers for the wrong copy when the deck holds the
            // same card twice — one pinned, one name-only.
            // Memoized: three props read it, and `data()` is a whole-value
            // signal, so every list edit invalidates. Falls back to the menu's
            // own snapshot only when the card has left the list entirely, so
            // the finish and the printing always describe the same source.
            const target = createMemo(() => {
              const deck = editor.data()
              const live = deck ? findDeckCard(deck, menu().cardName, menu().cardIds[0]) : undefined
              return live ?? menu()
            })
            return (
              <CardContextMenu
                cardName={menu().cardName}
                card={menu().card}
                currentFinish={target().finish}
                // Closed through the controller: `handleSetFoil` clears the
                // editor's own menu signal, but the deck editor renders from its
                // second one, which would otherwise leave the row on screen
                // relabelled and backed by a handler that no longer has a target.
                onSetFoil={() => {
                  editor.handleSetFoil()
                  ctrl.closeContextMenu()
                }}
                printingAction={{
                  onSelect: ctrl.handleChangePrinting,
                  get hasPrinting() {
                    return hasSpecificPrinting(target())
                  },
                }}
                onSwapPrinting={() => {
                  // The menu's snapshot, captured before the close unmounts it
                  // (and its props); the wizard re-resolves the line by its `&N`.
                  const info = menu()
                  ctrl.closeContextMenu()
                  ctrl.openSwapPrintings([info])
                }}
                onSetLabel={() => {
                  const target = menu()
                  ctrl.closeContextMenu()
                  // Deck-only choices: `proxy`, "Not a proxy" and "use list default".
                  promptCardLabels(prompts, 'deck', ctrl.listLabels(), (state) =>
                    ctrl.handleSetLabelFor(target.cardName, state, target.cardIds[0]),
                  )
                }}
                onEditTags={() => {
                  const target = menu()
                  // The line's live tags seed the field (see `liveTagsOf`).
                  const current = ctrl.liveTagsOf(target.cardName, target.cardIds[0])
                  const suggestions = tagSuggestions(
                    editor.data()?.sections.flatMap((s) => s.cards) ?? [],
                  )
                  ctrl.closeContextMenu()
                  prompts.open(TAGS_PROMPT, {
                    mode: 'edit',
                    current,
                    suggestions,
                    // The baseline is re-read at save time, not the snapshot the
                    // dialog was seeded from: the delta decides which events exist.
                    onSave: (tags) => {
                      const live = ctrl.liveTagsOf(target.cardName, target.cardIds[0])
                      editor.handleSetTagsFor(target.cardName, tags, live, target.cardIds[0])
                    },
                  })
                }}
                onEditCategories={() => {
                  const target = menu()
                  ctrl.closeContextMenu()
                  openCategoriesPrompt(prompts, editor, target.cardName, defaultCategories())
                }}
                onSetLanguage={() => {
                  const target = menu()
                  const d = editor.data()
                  const current = d
                    ? findDeckCardLanguage(d, target.cardName, target.cardIds[0])
                    : undefined
                  ctrl.closeContextMenu()
                  promptCardLanguage(prompts, current, (language) =>
                    editor.handleSetLanguageFor(target.cardName, language, target.cardIds[0]),
                  )
                }}
                // Offered for a card added this session too: its art is held
                // with the pending changes and written by the save that gives the
                // line its `&N` (see `pending-art.ts`). Only a tile with no id at
                // all — nothing to key art by — hides the item.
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
                  const target = menu()
                  const d = editor.data()
                  const current = d ? findDeckCardSection(d, target) : undefined
                  ctrl.closeContextMenu()
                  promptSectionMove(
                    prompts,
                    editor.sectionOrder().filter((s) => s !== current),
                    (section) => editor.handleMoveCardToSection(target, section),
                    () => editor.promptNewSectionForCard(target),
                  )
                }}
                moveTargets={editor.moveTargets()}
                onMoveToList={() => {
                  const target = menu()
                  ctrl.closeContextMenu()
                  promptListMove(prompts, editor.moveTargets(), (dest) =>
                    ctrl.handleMoveCardToList(target, dest),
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
            listLabels={props.listLabels}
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
            unsavedChangeCount={editor.changes.changeCount()}
            addedCardNames={editor.addedCardNames()}
            shareLists={props.shareLists}
          />
        )
      }}
    </EditorShell>
  )
}
