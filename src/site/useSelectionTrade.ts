import type { ScryfallCard } from '../scryfall/types'
import type { Finish } from '../card/finish-condition'
import type { SelectedCard, SelectionSourceKind } from '../list-view/useCardSelection'
import type { TradeSearchEntry } from './trade-entries'
import { normalizeCardName } from '../card/term-match'
import { t } from '../i18n/t'
import type { TradeBoard, TradeSide, TradeSideName } from './trade-store'
import { resolveCardThumbnailUrl } from '../card/image-sources'
import { pickedPrintingLanguage, promptForPrinting } from '../list-view/printing-prompt'
import { confirmKeepAdd } from './keep-trade-prompt'
import type { PromptHost } from '../ui/prompt-host'

/**
 * Bulk "Add to Trade" for a card selection, shared by the per-list toolbar menu
 * and the cross-list navbar menu. Cards pinned to a specific printing are added
 * straight away; name-only cards (deck/wanted entries that accept any printing)
 * are prompted one at a time via the shared {@link promptForPrinting} picker, just
 * like the single-card flow.
 */

/**
 * Which side of the board each source kind lands on: a wanted card is being
 * *received*, everything else is being offered. A table rather than a
 * `=== 'wanted'` ternary so the add path and the availability check cannot
 * disagree, and so a fourth source kind is a compile error here instead of
 * silently defaulting to the offering column.
 */
const TRADE_SIDES = {
  collection: 'left',
  deck: 'left',
  wanted: 'right',
} as const satisfies Record<SelectionSourceKind, TradeSideName>

/** The side of `board` a source kind trades on. */
function sideFor(board: TradeBoard, kind: SelectionSourceKind): TradeSide {
  return board[TRADE_SIDES[kind]]
}

const cardHasPrinting = (card: SelectedCard): boolean => Boolean(card.set && card.collectorNumber)

/**
 * The trade row a selected tile becomes. Exported so a caller holding a
 * {@link SelectedCard} — the combined/search views' per-tile "+" button — can ask
 * whether another copy still fits before offering the action.
 */
export function tradeEntryFor(card: SelectedCard): TradeSearchEntry {
  return {
    name: card.name,
    nameKey: normalizeCardName(card.name),
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish,
    condition: card.condition,
    language: card.language,
    labels: card.labels,
    // The board shows the real printing either way — it is the card being handed
    // over — but a proxy and a custom-art copy carry no price, and the rule has
    // to travel with them or the row is valued at the printing's retail.
    customArt: card.customArt,
    hasCustomArt: card.hasCustomArt,
    note: card.note,
    price: card.price,
    scryfallCard: card.scryfallCard,
    sourceName: card.sourceName,
    sourceKind: card.sourceKind,
    maxQty: card.maxQty,
    // A card no save has written yet has only a placeholder, which no trade link
    // may carry: it goes in by its printing alone.
    cardIds: card.cardIds.filter((cardId) => cardId > 0),
  }
}

/**
 * Toast the row that just landed on the board. Every add path ends here, so the
 * thumbnail always comes from the row's own printing rather than whichever card
 * object the call site happened to have in hand.
 */
export function toastTradeAdd(
  board: TradeBoard,
  entry: TradeSearchEntry,
  useScryfallImgUrls: boolean,
): void {
  board.showToast(entry.name, resolveCardThumbnailUrl(entry.scryfallCard, useScryfallImgUrls))
}

/**
 * Add one copy of `entry` to its trade side and toast it when it fits. The side
 * comes from {@link TRADE_SIDES}, so a page cannot add a wanted row to the
 * offering column by reaching for the wrong side. Collection adds go through
 * the keep-guarded add and call {@link toastTradeAdd} directly.
 */
export function addAndToast(
  board: TradeBoard,
  entry: TradeSearchEntry,
  useScryfallImgUrls: boolean,
): boolean {
  const added = sideFor(board, entry.sourceKind).add(entry)
  if (added) toastTradeAdd(board, entry, useScryfallImgUrls)
  return added
}

/** The source line a printing picker was opened for, minus the printing itself. */
export type PickedPrintingTradeSource = {
  sourceName: string
  sourceKind: SelectionSourceKind
  /** Copies the source line makes available for this exact variant. */
  maxQty: number
  cardIds: number[]
  useScryfallImgUrls: boolean
}

/**
 * The trade row a picked printing becomes, for a name-only source line. Exported
 * for the unit test pinning the language stamp: an alternate-language printing
 * must carry its token, or the row prices and de-duplicates as the English card.
 */
export function pickedPrintingTradeEntry(
  printing: ScryfallCard,
  finish: Finish,
  source: PickedPrintingTradeSource,
): TradeSearchEntry {
  return {
    name: printing.name,
    nameKey: normalizeCardName(printing.name),
    set: printing.set.toLowerCase(),
    collectorNumber: printing.collector_number,
    finish,
    // A picked alternate-language object stamps its language on the row.
    language: pickedPrintingLanguage(printing),
    scryfallCard: printing,
    sourceName: source.sourceName,
    sourceKind: source.sourceKind,
    maxQty: source.maxQty,
    cardIds: source.cardIds,
  }
}

/**
 * Add the printing a user picked for a name-only card to the trade, and toast it.
 * Shared by the deck and wanted pages so their picker handlers cannot drift from
 * each other, or from `addSelectionToTrade`'s bulk path.
 */
export function addPickedPrintingToTrade(
  board: TradeBoard,
  printing: ScryfallCard,
  finish: Finish,
  source: PickedPrintingTradeSource,
): boolean {
  return addAndToast(
    board,
    pickedPrintingTradeEntry(printing, finish, source),
    source.useScryfallImgUrls,
  )
}

/** Add up to `qty` copies of `entry` to its trade side, stopping when capped. Returns the count added. */
function addCopies(board: TradeBoard, entry: TradeSearchEntry, qty: number): number {
  const side = sideFor(board, entry.sourceKind)
  let added = 0
  for (let i = 0; i < qty; i++) {
    if (!side.add(entry)) break
    added += 1
  }
  return added
}

/** Everything an add needs beyond the cards themselves. */
export type TradeAddOptions = {
  useScryfallImgUrls: boolean
  /** Toast this name instead of the copy count — the single-card add. */
  toastName?: string
}

/**
 * Add a selection to the active trade, prompting for a printing on each name-only
 * card in sequence. Returns the number of copies actually added. Shows a single
 * summary toast — or, when `toastName` is given (the single-card add), that name
 * instead of the count.
 */
export async function addSelectionToTrade(
  board: TradeBoard,
  prompts: PromptHost,
  cards: SelectedCard[],
  { useScryfallImgUrls, toastName }: TradeAddOptions,
): Promise<number> {
  let added = 0
  let firstAddedCard: ScryfallCard | null = null

  const noteAdd = (count: number, card: ScryfallCard | null) => {
    if (count > 0 && firstAddedCard === null) firstAddedCard = card
    added += count
  }

  for (const card of cards) {
    // Keep-labeled cards confirm before their first-ever trade add. The prompt
    // serializes with the printing prompts below, and the first confirmation in
    // a batch acknowledges the dialog for the rest (the decided semantics).
    // Wanted cards go to the *receiving* side and never carry labels.
    if (card.sourceKind !== 'wanted' && !(await confirmKeepAdd(prompts, card.name, card.labels)))
      continue
    if (cardHasPrinting(card)) {
      noteAdd(addCopies(board, tradeEntryFor(card), card.quantity), card.scryfallCard)
      continue
    }
    const picked = await promptForPrinting(prompts, card.name, card.printings ?? [], card.finish)
    if (!picked) continue
    const entry: TradeSearchEntry = {
      ...tradeEntryFor(card),
      set: picked.printing.set.toLowerCase(),
      collectorNumber: picked.printing.collector_number,
      finish: picked.finish,
      // A picked alternate-language object stamps its language on the row.
      language: pickedPrintingLanguage(picked.printing),
      scryfallCard: picked.printing,
    }
    noteAdd(addCopies(board, entry, card.quantity), picked.printing)
  }

  if (added > 0) {
    board.showToast(
      toastName ?? t('site.trade.added', { count: added }),
      resolveCardThumbnailUrl(firstAddedCard, useScryfallImgUrls),
    )
  }
  return added
}

/**
 * Whether another copy of a selected tile still fits on its trade side. Asks
 * about the very entry {@link addSelectedCardToTrade} would add, through the
 * same {@link TRADE_SIDES} row, so the disabled state and the add outcome
 * cannot disagree.
 */
export function canAddSelectedCardToTrade(board: TradeBoard, card: SelectedCard): boolean {
  const entry = tradeEntryFor(card)
  return sideFor(board, entry.sourceKind).canAddMore(entry)
}

/**
 * Add a single copy of one selected tile to the trade — the per-tile "+" button
 * on the combined and search-results views, where the tile is a
 * {@link SelectedCard} rather than a list-specific entry. Reuses the selection
 * path so the keep-guard and the name-only printing prompt behave identically,
 * and toasts the card name like the single-list pages do.
 */
export function addSelectedCardToTrade(
  board: TradeBoard,
  prompts: PromptHost,
  card: SelectedCard,
  options: Omit<TradeAddOptions, 'toastName'>,
): Promise<number> {
  return addSelectionToTrade(board, prompts, [{ ...card, quantity: 1 }], {
    ...options,
    toastName: card.name,
  })
}
