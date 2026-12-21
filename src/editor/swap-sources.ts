/**
 * Shared mapping from list contents to the swap planner's source entries —
 * the half of a {@link SwapSourceProvider} that does not depend on where the
 * lists came from (the public site's baked JSON or the admin API).
 */

import type { SwapCopyPayload, SwapSourceEntry } from './swap-printings'
import type { CardLabel } from '../card/card-labels'
import { movedCopyFromLine, type MovedCopySource } from '../changes/change-event'

/**
 * A flat-list entry (collection or wanted) as a source, and the shape the
 * target builder reads too: one entry is one copy, so it is a source entry
 * minus the quantity. `finish` is passed through as the list reports it — the
 * resolved display finish on a baked collection entry, the line's own token on
 * an admin one — and the planner resolves the display finish either way.
 */
export type SwapFlatLine = Omit<SwapSourceEntry, 'quantity' | 'payload'> & MovedCopySource

/** A deck line as a source: a source entry whose section the caller supplies. */
export type SwapDeckLine = Omit<SwapSourceEntry, 'section' | 'payload'> & MovedCopySource

/** Whether the source list's line with this `&N` wears custom art. */
export type LineWearsArt = (cardId: number) => boolean

/** A deck section as a source: its name and lines. */
export type SwapDeckSection = { name: string; cards: readonly SwapDeckLine[] }

/** What a line's copies carry across the move ({@link SwapCopyPayload}). */
function copyPayloadOf(
  line: SwapFlatLine | SwapDeckLine,
  listDefault: readonly CardLabel[] | undefined,
  wearsArt: LineWearsArt,
): SwapCopyPayload {
  const payload = movedCopyFromLine(line, listDefault)
  return line.cardId !== undefined && wearsArt(line.cardId)
    ? { ...payload, wearsArt: true }
    : payload
}

/** Copy only the fields that are set, so an entry never carries `undefined` keys. */
function printingFields(line: SwapFlatLine | SwapDeckLine): SwapSourceEntry {
  const entry: SwapSourceEntry = { name: line.name, quantity: 1 }
  if (line.set !== undefined) entry.set = line.set.toLowerCase()
  if (line.collectorNumber !== undefined) entry.collectorNumber = line.collectorNumber
  if (line.finish !== undefined) entry.finish = line.finish
  if (line.condition !== undefined) entry.condition = line.condition
  if (line.language !== undefined) entry.language = line.language
  if (line.cardId !== undefined) entry.cardId = line.cardId
  return entry
}

/**
 * A deck's sections as source entries: one per line, carrying its quantity,
 * section, and move payload measured against the deck's `listDefault`.
 */
export function deckSectionsToSwapEntries(
  sections: readonly SwapDeckSection[],
  listDefault: readonly CardLabel[] | undefined,
  wearsArt: LineWearsArt,
): SwapSourceEntry[] {
  const entries: SwapSourceEntry[] = []
  for (const section of sections) {
    for (const card of section.cards) {
      entries.push({
        ...printingFields(card),
        quantity: card.quantity,
        section: section.name,
        payload: copyPayloadOf(card, listDefault, wearsArt),
      })
    }
  }
  return entries
}

/**
 * A flat list's entries as source entries: one per copy (`quantity: 1`),
 * keeping its section and move payload measured against the list's
 * `listDefault`.
 */
export function flatEntriesToSwapEntries(
  lines: readonly SwapFlatLine[],
  listDefault: readonly CardLabel[] | undefined,
  wearsArt: LineWearsArt,
): SwapSourceEntry[] {
  return lines.map((line) => {
    const entry: SwapSourceEntry = {
      ...printingFields(line),
      payload: copyPayloadOf(line, listDefault, wearsArt),
    }
    if (line.section !== undefined) entry.section = line.section
    return entry
  })
}
