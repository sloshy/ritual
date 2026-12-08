/**
 * Combining identical deck lines: the rule that a deck never holds two lines
 * one `add` would have merged (same name, printing, effective labels and tags,
 * in the same section — {@link mergesOntoCard}).
 *
 * Every path that writes a deck runs its result through
 * {@link combineIdenticalDeckLines} and records what it combined: the changelog
 * events ({@link deckCombineEvents}) and the id moves its custom art and cover
 * follow ({@link deckCombineRenumbers}). A pure module, so each writer decides
 * how it logs and reconciles.
 */

import type { Card } from '../card/card'
import { isSameCardArtRef, type CardArtRef } from '../list/card-art'
import type { DeckData, DeckSection } from '../list/deck'
import { noteOrUndefined } from '../card/note-helpers'
import { normalizeBoard } from '../list/deck-format'
import {
  createAddChange,
  createRemoveChange,
  createSetNoteChange,
  printingTupleOf,
  type AddRemoveOptions,
  type ChangeEvent,
} from './change-event'
import { mergesOntoCard, type DeckLandingOptions } from './deck-changes'

/** One line folded into an earlier identical line of its section. */
export type DeckLineCombine = {
  /** The section both lines sit in, as the deck names it. */
  section: string
  /** The `&N` of the line that stays: the first of the identical lines. */
  survivorId: number
  /** The `&N` of the line folded away, released by the combine. */
  foldedId: number
  /** The folded line as it was, before its copies joined the survivor. */
  folded: Card
  /** The note handed to a survivor that had none; absent when no note moved. */
  movedNote?: string
}

/** A deck with its identical lines combined, and what was combined. */
export type DeckCombineResult = {
  deck: DeckData
  /** In file order; empty when the deck held no identical lines. */
  combines: DeckLineCombine[]
}

/** What {@link combineIdenticalDeckLines} needs beyond the deck. */
export type DeckCombineOptions = DeckLandingOptions & {
  /**
   * The list's custom art by `&N`. Two lines whose art differs stay separate,
   * and a folded line's art moves to a survivor that had none.
   *
   * Required-but-nullable, like the deck's default labels: a writer that forgot
   * the art would combine lines whose art differs, and the folded line's art
   * would overwrite the survivor's. `undefined` only for a list known to have
   * no art sidecar.
   */
  art: ReadonlyMap<number, CardArtRef> | undefined
}

/** A deck line carrying its `&N`, the only kind a combine can record. */
type IdentifiedCard = Card & { cardId: number }

function hasId(card: Card): card is IdentifiedCard {
  return card.cardId !== undefined
}

/** Whether a line's note and art let it fold into `survivor` without losing either. */
function keepsNoteAndArt(
  survivor: Card,
  line: Card,
  artOf: (card: Card) => CardArtRef | undefined,
): boolean {
  const survivorNote = noteOrUndefined(survivor.note)
  const lineNote = noteOrUndefined(line.note)
  if (survivorNote !== undefined && lineNote !== undefined && survivorNote !== lineNote) {
    return false
  }
  const survivorArt = artOf(survivor)
  const lineArt = artOf(line)
  return (
    survivorArt === undefined || lineArt === undefined || isSameCardArtRef(survivorArt, lineArt)
  )
}

/**
 * Fold every deck line into the first earlier line of its section it is
 * identical to (the merge rule an `add` lands by), summing their quantities.
 * Lines whose notes or custom art differ stay separate, so no text or image is
 * lost; a note or art only one of them carries ends up on the survivor.
 *
 * Only lines carrying an `&N` combine: a combine is recorded under both ids, so
 * callers assign missing ids first. Returns the input deck itself when nothing
 * combines.
 */
export function combineIdenticalDeckLines(
  deck: DeckData,
  options: DeckCombineOptions,
): DeckCombineResult {
  const combines: DeckLineCombine[] = []
  // Art a survivor took over from a folded line, so a third identical line is
  // judged against the art the survivor now carries.
  const adoptedArt = new Map<number, CardArtRef>()
  const artOf = (card: Card): CardArtRef | undefined =>
    card.cardId === undefined
      ? undefined
      : (adoptedArt.get(card.cardId) ?? options.art?.get(card.cardId))

  const sections: DeckSection[] = deck.sections.map((section) => {
    const kept: Card[] = []
    for (const line of section.cards) {
      const index = hasId(line)
        ? kept.findIndex(
            (candidate) =>
              hasId(candidate) &&
              mergesOntoCard(candidate, line.name, line, options.listLabels) &&
              keepsNoteAndArt(candidate, line, artOf),
          )
        : -1
      const survivor = kept[index]
      if (!hasId(line) || survivor === undefined || !hasId(survivor)) {
        kept.push(line)
        continue
      }
      // Copied, so the input deck is never mutated.
      const merged: Card = { ...survivor, quantity: survivor.quantity + line.quantity }
      const lineNote = noteOrUndefined(line.note)
      const movedNote = noteOrUndefined(survivor.note) === undefined ? lineNote : undefined
      if (movedNote !== undefined) merged.note = movedNote
      const lineArt = artOf(line)
      if (lineArt !== undefined && artOf(survivor) === undefined) {
        adoptedArt.set(survivor.cardId, lineArt)
      }
      kept[index] = merged
      combines.push({
        section: section.name,
        survivorId: survivor.cardId,
        foldedId: line.cardId,
        folded: line,
        ...(movedNote !== undefined ? { movedNote } : {}),
      })
    }
    return kept.length === section.cards.length ? section : { ...section, cards: kept }
  })

  return combines.length === 0 ? { deck, combines } : { deck: { ...deck, sections }, combines }
}

/**
 * The changelog events that record `combines`: per folded line, one `remove`
 * per copy from its `&N`, one `add` per copy onto the survivor's, and the note
 * it handed over. Replaying them over the deck as it was gives the combined deck.
 */
export function deckCombineEvents(combines: readonly DeckLineCombine[]): ChangeEvent[] {
  return combines.flatMap(({ section, survivorId, foldedId, folded, movedNote }) => {
    const copy: AddRemoveOptions = {
      ...printingTupleOf(folded),
      labels: folded.labels,
      tags: folded.tags,
      board: normalizeBoard(section),
    }
    const events: ChangeEvent[] = []
    for (let i = 0; i < folded.quantity; i++) {
      events.push(createRemoveChange(folded.name, { ...copy, cardId: foldedId }))
    }
    for (let i = 0; i < folded.quantity; i++) {
      events.push(createAddChange(folded.name, { ...copy, cardId: survivorId, section }))
    }
    if (movedNote !== undefined) {
      events.push(createSetNoteChange(folded.name, { note: movedNote, cardId: survivorId }))
    }
    return events
  })
}

/**
 * Folded id → survivor id, for re-filing what a list keys by `&N`
 * (`reconcileListRefs`): a folded line's custom art and the list's cover follow
 * it onto the survivor. Two lines with different art never combine, so the move
 * never overwrites art the survivor kept.
 */
export function deckCombineRenumbers(
  combines: readonly DeckLineCombine[],
): ReadonlyMap<number, number> {
  return new Map(combines.map((combine) => [combine.foldedId, combine.survivorId]))
}
