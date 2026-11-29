/**
 * The flat lists' half of the editor model's list-type ops (collections and
 * wanted lists alike), and the printing reader every list type shares. Pure:
 * no reactive imports.
 */

import type { PrintingTuple } from '../changes/change-event'
import { findEntryByIdOrName } from '../changes/entry-targeting'
import type { ListModelOps } from './editor-config'
import type { FlatEntry } from './flat-list-controller'
import { sameFlatLines } from './same-lines'
import { countsBySection } from './section-helpers'

/** The printing fields of a line, as a set-printing compares them; undefined for no line. */
export function printingTupleOf(line: PrintingTuple | undefined): PrintingTuple | undefined {
  if (line === undefined) return undefined
  const { set, collectorNumber, finish, condition, language } = line
  return { set, collectorNumber, finish, condition, language }
}

/**
 * What the model reads off a flat list beyond the reducer and the id map the
 * flat-list controller supplies. Every line reader resolves a line by id and
 * name, then by name (`findEntryByIdOrName`).
 */
export function flatModelOps<E extends FlatEntry>(): ListModelOps<E[]> {
  return {
    cardNames: (entries) => entries.map((entry) => entry.name),
    namesWithId: (entries, cardId) =>
      entries.filter((entry) => entry.cardId === cardId).map((entry) => entry.name),
    sameLines: sameFlatLines,
    findCardId: (entries, cardName) => entries.find((entry) => entry.name === cardName)?.cardId,
    findFinish: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.finish ?? 'nonfoil',
    findLanguage: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.language,
    findPrinting: (entries, cardName, cardId) =>
      printingTupleOf(findEntryByIdOrName(entries, cardName, cardId)),
    findSection: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.section,
    findLabels: (entries, cardName, cardId) =>
      findEntryByIdOrName(entries, cardName, cardId)?.labels,
    findTags: (entries, cardName, cardId) => findEntryByIdOrName(entries, cardName, cardId)?.tags,
    cardCountsBySection: countsBySection,
    renumberLine: (entries, from, to, cardName) => {
      // The last entry carrying `from` under `cardName`: the later claimant of
      // a duplicated number is the one the save renumbered.
      const index = entries.findLastIndex(
        (entry) => entry.cardId === from && entry.name === cardName,
      )
      const entry = entries[index]
      return entry === undefined ? entries : entries.with(index, { ...entry, cardId: to })
    },
  }
}
