/**
 * Multi-step gestures that are the same for every list type, each run over an
 * edit transaction (`edit-transaction.ts`): adding copies from search,
 * toggling a foil, the section and category managers. Pure: every decision is
 * made from the transaction's own state and the outcomes its operations
 * return, never from a reactive read.
 */

import type { CardArtRef } from '../list/card-art'
import { orderedCategoryEntries, removeCategoryFromRecord } from '../list/card-categories-record'
import { hasCardCategory, withoutCardCategory, type CardCategory } from '../card/card-categories'
import type { LabelOverride } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { MissReason } from '../changes/apply-batch'
import type { CardPrintingOptions, ChangeEvent } from '../changes/change-event'
import type { CardContextInfo } from '../list-view/card-context'
import { categoryManagerOrder, categoryRenameError } from './category-edits'
import type { EditTransaction } from './edit-transaction'
import { NO_LINE, type EventOutcome, type LatestOutcome } from './editor-model'
import { addCardArtPlan, type AddedCopyOutcome } from './pending-art'
import {
  canonicalSection,
  sectionInfoFrom,
  sectionNameError,
  typedSectionHeading,
  type SectionNameError,
} from './section-edits'

export type AddCopiesInput = {
  cardName: string
  /** Set code already lowercased by the caller. */
  printing: CardPrintingOptions
  labels?: LabelOverride
  /** The tags every copy lands with (another copy of a tagged entry is tagged alike). */
  tags?: CardTag[]
  art: CardArtRef | null
  copies: number
}

export type AddCopiesOutcome = { copies: AddedCopyOutcome[] }

/**
 * The `&N` of the line a cancelled add left in place: the cancelled removal's.
 * Only a `remove` is ever the opposite of an `add` (`areOppositeChanges`).
 */
function survivorOf(cancelled: ChangeEvent): number | undefined {
  return cancelled.action === 'remove' ? cancelled.cardId : undefined
}

/**
 * Add `input.copies` copies of a card, one `add` event per copy (the change
 * format has no quantity field), and stage the add's custom art.
 *
 * A deck folds the copies into one line, so they share one id: the line's own
 * when the copies merge onto a line the deck already has (no id is drawn for a
 * line that never exists), a fresh one otherwise. A flat list holds one entry
 * per copy, each with its own id. The merge target is read before the first
 * copy lands; afterwards every further copy merges into the new line. A deck
 * copy that cancels a pending removal brings that line back, and the copies
 * after it carry the restored line's id. A refused copy ends the run.
 *
 * The art plan covers every copy at once: a copy that cancelled a removal
 * brings its line back, and on a deck the copies after it join that line,
 * while on a flat list each is an entry of its own. Each copy's art edits are
 * filed on the undo entry of its own change, found by the change's id.
 */
export function addCopies<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  input: AddCopiesInput,
): AddCopiesOutcome {
  const { cardName, printing, labels, tags } = input
  const mergeTarget =
    tx.ops.mergeLine?.(
      tx.data,
      { action: 'add', cardName, ...printing, labels, tags },
      {
        listLabels: tx.listLabels,
        art: { onLine: (id) => tx.artOnLine(id), onArrival: () => input.art ?? undefined },
      },
    ) ?? null
  const shares = tx.ops.copyModel === 'quantity'
  let sharedId = !shares ? undefined : mergeTarget ? mergeTarget.cardId : tx.allocateId()
  const copies: AddedCopyOutcome[] = []
  const changeIds: string[] = []
  for (let i = 0; i < input.copies; i++) {
    const cardId = shares ? sharedId : tx.allocateId()
    const copy = { ...printing, cardId, labels, tags }
    const outcome = tx.addCard(cardName, copy, { bringsArt: input.art !== null })
    if (outcome.kind === 'refused') break
    if (outcome.kind === 'cancelled') {
      const survivorId = survivorOf(outcome.cancelled)
      copies.push({ kind: 'cancelled', cardId, survivorId })
      changeIds.push(outcome.cancelled.id)
      // The copy brought its line back: the rest join that line, under its id
      // (none, for a line without one) — the drawn id was given back.
      if (shares) sharedId = survivorId
    } else {
      copies.push({ kind: 'recorded', cardId })
      changeIds.push(outcome.change.id)
    }
  }
  const plan = addCardArtPlan({ mergeTarget, art: input.art, copies, copyModel: tx.ops.copyModel })
  for (const [index, actions] of plan.entries()) tx.applyArtPlan(actions, changeIds[index])
  return { copies }
}

/** A line as {@link lineOfTile} reads it: its card name and its `&N`, when it has one. */
export type TileLine = { readonly name: string; readonly cardId?: number }

/**
 * The line a tile names: the one carrying the tile's `&N` under its card
 * name. The editor does not edit a line that has no id (every event for it
 * would be addressed by name, and by name an edit can reach another line of
 * the same card, on screen and in the server's replay), so a tile without an
 * id names none, and every gesture refuses on that.
 */
export function lineOfTile<L extends TileLine>(
  lines: readonly L[],
  cardName: string,
  cardId: number | undefined,
): L | undefined {
  if (cardId === undefined) return undefined
  return lines.find((line) => line.cardId === cardId && line.name === cardName)
}

/** One line a per-line edit targets: its card name and its `&N` (none for a line without one). */
export type LineTarget = { cardName: string; cardId: number | undefined }

/**
 * Set each targeted line's language. A target without an id is refused (the
 * editor does not edit such a line). Returns how many targets were refused.
 */
export function setLanguageOn<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  targets: readonly LineTarget[],
  language: CardLanguage,
): number {
  let refused = 0
  for (const { cardName, cardId } of targets) {
    if (cardId === undefined || tx.setLanguage(cardName, language, cardId).kind === 'refused') {
      refused++
    }
  }
  return refused
}

/**
 * Toggle a card's foil: foil or etched becomes nonfoil, anything else becomes
 * foil. Refused (`NO_LINE`) for a tile without an id.
 */
export function toggleFoil<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  cardName: string,
  cardId: number | undefined,
): LatestOutcome {
  if (cardId === undefined) return NO_LINE
  const current = tx.ops.findFinish(tx.data, cardName, tx.currentId(cardId))
  return tx.setFinish(
    cardName,
    current === 'foil' || current === 'etched' ? 'nonfoil' : 'foil',
    cardId,
  )
}

/** Why a gesture made no change: what the user typed, the list's state, or the engine. */
export type GestureRefusal =
  | SectionNameError
  | { kind: 'not-empty' }
  | { kind: 'no-such-section' }
  | { kind: 'unchanged' }
  | { kind: 'engine'; reason: MissReason }
  /** A category name the shared rule refuses, worded for the dialog. */
  | { kind: 'invalid-category'; message: string }

/** A gesture that made no change, and why. */
export type GestureRefused = { kind: 'refused'; error: GestureRefusal }

export type SectionEditOutcome = { kind: 'done'; section: string } | GestureRefused

export type MoveToSectionOutcome =
  /** `refusedMoves`: lines the engine would not move, plus one per tile without an id. */
  { kind: 'done'; section: string; refusedMoves: number } | GestureRefused

export type CategoryEditOutcome =
  /** `refusedEdits` card edits the engine would not take. */
  { kind: 'done'; refusedEdits: number } | GestureRefused

/** A one-event gesture's outcome from the event's own. */
function sectionOutcome(outcome: EventOutcome, section: string): SectionEditOutcome {
  return outcome.kind === 'refused'
    ? { kind: 'refused', error: { kind: 'engine', reason: outcome.reason } }
    : { kind: 'done', section }
}

/** Create a new, empty section, named as typed (a known board's localized name writes its token). */
export function addSection<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  name: string,
): SectionEditOutcome {
  const order = tx.sectionOrder()
  const error = sectionNameError(order, name)
  if (error !== null) return { kind: 'refused', error }
  const section = typedSectionHeading(order, name)
  return sectionOutcome(tx.addChange({ action: 'add-section', section }), section)
}

/** Rename a section, moving its cards with it. A rename to the same heading is refused. */
export function renameSection<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  oldName: string,
  newName: string,
): SectionEditOutcome {
  const order = tx.sectionOrder()
  const error = sectionNameError(order, newName, oldName)
  if (error !== null) return { kind: 'refused', error }
  const section = typedSectionHeading(order, newName)
  if (section === oldName) return { kind: 'refused', error: { kind: 'unchanged' } }
  return sectionOutcome(
    tx.addChange({ action: 'rename-section', section: oldName, newSection: section }),
    section,
  )
}

/**
 * Delete a section. Only an empty one: the count comes from the transaction's
 * own data, so a section emptied earlier in the same gesture counts as empty.
 */
export function removeSection<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  name: string,
): SectionEditOutcome {
  const counts = tx.ops.cardCountsBySection?.(tx.data) ?? {}
  const info = sectionInfoFrom(tx.sectionOrder(), counts).find((section) => section.name === name)
  if (info === undefined) return { kind: 'refused', error: { kind: 'no-such-section' } }
  if (info.count > 0) return { kind: 'refused', error: { kind: 'not-empty' } }
  return sectionOutcome(tx.addChange({ action: 'remove-section', section: name }), name)
}

/**
 * Move each tile's first `quantity` copies (all it stands for, or as many as a
 * selection holds) into a section, creating it first when no section matches
 * the typed name (so it persists even if no card lands there). A move of tiles
 * none of which has an id is refused before anything is created. Each move consolidates against the card's original section (see
 * `EditTransaction.setSection`), so moving a card back cancels its pending
 * move.
 */
export function moveCardsToSection<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  targets: readonly CardContextInfo[],
  section: string,
): MoveToSectionOutcome {
  const raw = section.trim()
  if (raw === '') return { kind: 'refused', error: { kind: 'required' } }
  if (targets.length === 0) return { kind: 'refused', error: { kind: 'unchanged' } }
  // A tile without an id is not edited; with no line to move, nothing is created either.
  if (!targets.some((target) => target.cardIds.length > 0)) {
    return { kind: 'refused', error: { kind: 'engine', reason: NO_LINE.reason } }
  }
  const order = tx.sectionOrder()
  let destination = canonicalSection(order, raw)
  if (destination === undefined) {
    const created = addSection(tx, typedSectionHeading(order, raw))
    if (created.kind === 'refused') return created
    destination = created.section
  }
  let refusedMoves = 0
  for (const target of targets) {
    if (target.cardIds.length === 0) {
      refusedMoves++
      continue
    }
    // The tile's first `quantity` copies: what the tile or the selection holds.
    for (const cardId of target.cardIds.slice(0, target.quantity)) {
      if (tx.setSection(target.cardName, destination, cardId).kind === 'refused') refusedMoves++
    }
  }
  return { kind: 'done', section: destination, refusedMoves }
}

/**
 * Rename a category across the whole list (`rename-category`). Validated
 * against the resolved order of the replayed record (`replayedCategories`:
 * the Manage modal's vocabulary plus what a gone card's pending or stored
 * entry holds), so a rename onto a category any card uses, even one whose
 * line is gone and may come back, is refused rather than silently merging two.
 */
export function renameCategory<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  from: CardCategory,
  to: CardCategory,
): CategoryEditOutcome {
  const message = categoryRenameError(categoryManagerOrder(tx.replayedCategories()), to, from)
  if (message !== null) return { kind: 'refused', error: { kind: 'invalid-category', message } }
  const outcome = tx.addChange({ action: 'rename-category', category: from, newCategory: to })
  return outcome.kind === 'refused'
    ? { kind: 'refused', error: { kind: 'engine', reason: outcome.reason } }
    : { kind: 'done', refusedEdits: 0 }
}

/**
 * Remove a category: one `set-categories` per card the replayed record says
 * held it, then a `set-category-order` without it, built from the record the
 * server would write. A card whose lines are all gone still gets its event,
 * dormant: a re-add before the save would otherwise bring the category back
 * with it. Both records are read once, before the first edit.
 */
export function removeCategory<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  category: CardCategory,
): CategoryEditOutcome {
  const live = tx.liveCategories()
  const replayed = tx.replayedCategories()
  let refusedEdits = 0
  for (const entry of orderedCategoryEntries(replayed)) {
    if (!hasCardCategory(entry.categories, category)) continue
    const edited = tx.setCategories(entry.name, withoutCardCategory(entry.categories, category))
    if (edited.kind === 'refused') refusedEdits++
  }
  const ordered = tx.addChange({
    action: 'set-category-order',
    order: removeCategoryFromRecord(live, category).order,
  })
  if (ordered.kind === 'refused') {
    return { kind: 'refused', error: { kind: 'engine', reason: ordered.reason } }
  }
  return { kind: 'done', refusedEdits }
}
