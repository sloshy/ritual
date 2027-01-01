/**
 * The flat lists' half of the editor model's list-type ops (collections and
 * wanted lists alike). Pure: no reactive imports.
 */

import { isSamePrinting, printingTupleOf } from '../changes/change-event'
import { sameLabelOverride } from '../card/card-labels'
import { sameCardTags } from '../card/card-tags'
import { findEntryByIdOrName } from '../changes/entry-targeting'
import { retargetLines } from './import-changes'
import type { ListModelOps } from './editor-config'
import type { FlatEntry } from './flat-entry'
import { sameFlatLines } from './same-lines'
import { countsBySection } from './section-helpers'

/**
 * What the model reads off a flat list beyond the reducer and the id map the
 * flat-list controller supplies. Every line reader resolves a line by id and
 * name, then by name (`findEntryByIdOrName`).
 */
export function flatModelOps<E extends FlatEntry>(): ListModelOps<E[]> {
  return {
    cardNames: (entries) => entries.map((entry) => entry.name),
    retargetLines,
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
    isLineAgain: (before, removedId, after, addedId) => {
      const removed = before.find((entry) => entry.cardId === removedId)
      const added = after.find((entry) => entry.cardId === addedId)
      return (
        removed !== undefined &&
        added !== undefined &&
        isSamePrinting(removed, added) &&
        sameLabelOverride(removed.labels, added.labels) &&
        sameCardTags(removed.tags, added.tags)
      )
    },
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
