import type { Finish } from '../card/finish-condition'
import type { CardLabel, CardLabelTarget } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { ListRef } from '../changes/change-event'
import type { CardSelectionControl, SelectedCard } from './useCardSelection'

/**
 * The subset of a controller's bulk-edit bundle the selection menu drives. Both
 * `DeckBulkEditBundle` below and the flat-list `FlatBulkEdit` (in
 * `editor/flat-list-controller`) are derived from it; `setCommander` is present
 * only for decks.
 *
 * Both controllers run each operation as one transaction over the lines the
 * selection's `cardIds` name, read live: a deck tile is one line under one
 * `cardId` (its copies are the line's quantity), while a flat list holds one
 * entry per copy, each with its own `cardId`. A tile with no `cardId` names no
 * line, and every operation refuses it.
 *
 * An operation acts on what the selection holds: one recorded per copy (remove,
 * move to a list, change printing) takes the selected copies; one recorded on a
 * line (finish, language, labels, tags, section, commander) takes the selected
 * lines, so on a deck it changes the whole line however many copies are selected.
 */
export type BulkEditBundle = {
  /** Add one more copy of each selected card. */
  addCopy: (cards: SelectedCard[]) => void
  /** Remove one copy of each selected card. */
  removeCopy: (cards: SelectedCard[]) => void
  /**
   * Remove the selected copies of each selected card. Returns the cards of
   * which at least one copy was removed.
   */
  removeAll: (cards: readonly SelectedCard[]) => readonly SelectedCard[]
  /** Set the finish on each selected card that supports it; others are skipped. */
  setFinish: (cards: SelectedCard[], finish: Finish) => void
  /**
   * Whether {@link setFinish} would apply the finish to *every* selected card
   * as the list stands now — both halves of the question it asks: the card's
   * printing publishes that finish, and (for foil/etched) the line pins a
   * printing at all. A {@link SelectedCard} is a snapshot taken when the tile
   * was ticked, so its printing can be stale in both directions — pinned since,
   * or unpinned again by an undo — and the answer comes from live data.
   *
   * All-or-nothing on purpose: `setFinish` skips what it cannot apply, so a
   * partially-applicable selection would look like it worked while quietly
   * leaving cards behind. The menu greys the action out instead.
   */
  canSetFinish: (cards: SelectedCard[], finish: Finish) => boolean
  /**
   * Set the language on every selected card — the whole line for a deck (a
   * per-line action), the selected copies for a flat list (`en` clears the
   * token).
   */
  setLanguage: (cards: SelectedCard[], language: CardLanguage) => void
  /** Run the change-printing flow over the selection one card at a time. */
  changePrinting: (cards: SelectedCard[]) => void
  /**
   * Open the "Swap Printings" wizard pre-checked on the selection. Present for
   * deck and collection editors — supplied by the collection layer for flat
   * lists, absent elsewhere, since a wanted list holds no physical cards to swap.
   */
  swapPrintings?: (cards: SelectedCard[]) => void
  /** Mark each selected card as a commander. Decks only. */
  setCommander?: (cards: SelectedCard[]) => void
  /**
   * Give every selected card the picked label state (a label set, or
   * `'default'` to clear its override); the editor writes the minimal override
   * for it against its own live default. Present where the list type carries
   * labels and its editor wires them — collections take the whole vocabulary
   * (supplied by the collection layer; absent for wanted lists), decks carry
   * `proxy` alone. The menu picks the offered choices from the selection's list
   * type and {@link labelDefault}.
   */
  setLabel?: (cards: SelectedCard[], target: CardLabelTarget) => void
  /**
   * The list's live default labels, which decide whether the label picker
   * offers its "No labels" / "Not a proxy" row. Present wherever `setLabel` is.
   */
  labelDefault?: () => readonly CardLabel[] | undefined
  /**
   * Open the tags dialog empty, with the list's distinct tags as suggestions,
   * and union the typed tags onto every selected card's *live* tag set — one
   * `add-tag` per tag a card lacked, never a replacement. Every list type
   * carries tags, so this is required on every bundle. `onApplied` runs once
   * the union is applied — the selection is cleared there, not when the
   * dialog opens, so cancelling keeps it (as **Set Label…** does).
   */
  addTags: (cards: SelectedCard[], onApplied: () => void) => void
  /** Move every selected card into an existing section. */
  moveToSection: (cards: SelectedCard[], section: string) => void
  /** Prompt for a new section name and move every selected card into it. */
  promptNewSection: (cards: SelectedCard[]) => void
  /** Current section names, for the move submenu. */
  sections: () => string[]
  /**
   * Move the selected copies of each selected card out of this list into
   * another list. Resolves
   * with the cards of which at least one copy moved: a card whose printing
   * prompt was skipped, or for which the editor moved nothing, is not in it.
   */
  moveToList: (cards: readonly SelectedCard[], dest: ListRef) => Promise<readonly SelectedCard[]>
  /** The other lists cards can be moved to, for the move-to-list submenu. */
  moveTargets: () => ListRef[]
}

/**
 * The cards a Remove all removed: those whose count of removed copies
 * (`counts`, in the cards' order) is above zero. `undefined` counts (the
 * transaction did not run) remove none.
 */
export function removedCards(
  cards: readonly SelectedCard[],
  counts: readonly number[] | undefined,
): readonly SelectedCard[] {
  if (counts === undefined) return []
  return cards.filter((_, i) => (counts[i] ?? 0) > 0)
}

/**
 * Bulk edit operations exposed by the selection menu when a list is open in edit
 * mode. Mirrors the per-card `⋯` context menu: quantity steppers, full removal,
 * foil toggling, change printing, commander (decks only), labels, tags (added,
 * never replaced), and section moves. The owning page wires each to its
 * editor's bulk-edit bundle over the live selection.
 */
export interface SelectionEditActions {
  addCopy: () => void
  /**
   * Decrement one copy from each selected group. The menu only shows the "Remove a
   * copy" item when the selection actually contains a multi-copy group (some tile
   * with `groupSize > 1`); for single-copy tiles it would be identical to "Remove
   * from list", so it is hidden. This is selection-driven, not list-type-driven —
   * a deck holding one of a card (a common commander-deck case) does not qualify.
   */
  removeCopy: () => void
  removeAll: () => void
  setFoil: () => void
  /** {@link BulkEditBundle.canSetFinish} for `foil`, over the live selection. */
  canSetFoil: () => boolean
  setNonfoil: () => void
  /** Absent until the owning editor exposes a handler — the item hides itself then. */
  setLanguage?: (language: CardLanguage) => void
  changePrinting: () => void
  /** Open the swap wizard on the selection. Present for deck and collection editors only. */
  swapPrintings?: () => void
  /** Present for decks only. */
  setCommander?: () => void
  /** {@link BulkEditBundle.setLabel} over the selection; absent where unwired. */
  setLabel?: (target: CardLabelTarget) => void
  /** {@link BulkEditBundle.labelDefault}. */
  labelDefault?: () => readonly CardLabel[] | undefined
  /** {@link BulkEditBundle.addTags} over the selection: opens the dialog; the selection clears on save. */
  addTags: () => void
  moveToSection: (section: string) => void
  promptNewSection: () => void
  sections: () => string[]
  moveToList: (dest: ListRef) => void
  moveTargets: () => ListRef[]
}

/** A deck's bundle: the shared set plus the actions every deck line supports. */
export type DeckBulkEditBundle = BulkEditBundle &
  Required<Pick<BulkEditBundle, 'setCommander' | 'setLabel' | 'labelDefault' | 'swapPrintings'>>

/**
 * A wanted list holds no physical cards: no commander, no labels, no swap.
 *
 * The three are re-declared as `never` rather than merely omitted. `Omit` alone
 * leaves them *unconstrained*, so a flat-list bundle that carries them (the
 * collection layer's) assigns straight through and the actions reappear on a
 * wanted list's selection menu. Declared absent, dropping them is a decision the
 * caller has to write down.
 */
export type WantedBulkEditBundle = Omit<
  BulkEditBundle,
  'setCommander' | 'setLabel' | 'labelDefault' | 'swapPrintings'
> & { setCommander?: never; setLabel?: never; labelDefault?: never; swapPrintings?: never }

/**
 * Adapt a controller's bulk-edit bundle into the {@link SelectionEditActions} the
 * selection menu renders. Each action snapshots the live selection before applying
 * (so an async flow like change-printing keeps its targets) and then clears it.
 * Every action is always built; the menu itself decides which to show.
 */
export function buildSelectionEditActions(
  bulk: BulkEditBundle,
  selection: CardSelectionControl,
): SelectionEditActions {
  const apply = (fn: (cards: SelectedCard[]) => void) => () => {
    fn(selection.selected())
    selection.clear()
  }
  const setLabel = bulk.setLabel
  return {
    addCopy: apply(bulk.addCopy),
    removeCopy: apply(bulk.removeCopy),
    removeAll: apply(bulk.removeAll),
    setFoil: apply((cards) => bulk.setFinish(cards, 'foil')),
    canSetFoil: () => bulk.canSetFinish(selection.selected(), 'foil'),
    setNonfoil: apply((cards) => bulk.setFinish(cards, 'nonfoil')),
    setLanguage: (language) => {
      bulk.setLanguage(selection.selected(), language)
      selection.clear()
    },
    changePrinting: apply(bulk.changePrinting),
    swapPrintings: bulk.swapPrintings ? apply(bulk.swapPrintings) : undefined,
    setCommander: bulk.setCommander ? apply(bulk.setCommander) : undefined,
    setLabel: setLabel
      ? (target) => {
          setLabel(selection.selected(), target)
          selection.clear()
        }
      : undefined,
    labelDefault: bulk.labelDefault,
    addTags: () => bulk.addTags(selection.selected(), () => selection.clear()),
    moveToSection: (section) => {
      bulk.moveToSection(selection.selected(), section)
      selection.clear()
    },
    promptNewSection: apply(bulk.promptNewSection),
    sections: bulk.sections,
    moveToList: (dest) => {
      // The editor's menu clears after every action, whatever the move applied.
      void bulk.moveToList(selection.selected(), dest)
      selection.clear()
    },
    moveTargets: bulk.moveTargets,
  }
}
