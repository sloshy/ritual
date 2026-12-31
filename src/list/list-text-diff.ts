/**
 * What changed between two versions of a list file, as changelog events.
 */

import type { ChangeEvent } from '../changes/change-event'
import { diffCollectionEntries, diffDeckCards, diffWantedEntries } from '../changes/diff-cards'
import { parseDeckText } from '../importers/text-file'
import type { SyncMessage } from '../sync/message'
import { assertNever } from '../util/assert-never'
import { parseCollectionFile } from './collection-file'
import type { DeckSection } from './deck'
import type { ListType } from './list-type'
import { rewriteBlockingMessages } from './unreadable-content'
import { parseWantedListFile } from './wanted-file'

type WithCardId = { cardId?: number }

/**
 * The two sides of a diff, keyed consistently.
 *
 * `diff-cards` keys a card by its `&N` when it has one and by its composite
 * (name/set/number/finish/condition) otherwise, so a card that is ID'd on one
 * side and not the other never pairs — it reports as removed *and* added. A
 * revision committed before Ritual assigned IDs, or committed while only some
 * lines had them (normal now that the backfill is opt-in), is exactly that
 * case. Whenever the old side is not *fully* ID'd, drop IDs from both sides so
 * every card pairs by composite key. The change events for such a file then
 * carry no `&N`: the IDs the backfill assigned have no old-side counterpart to
 * be matched against, so inventing pairings would be worse.
 */
type AlignedEntries<T> = { old: T[]; current: T[] }

function withoutIds<T extends WithCardId>(entries: readonly T[]): T[] {
  return entries.map((entry) => ({ ...entry, cardId: undefined }))
}

function alignEntryIds<T extends WithCardId>(
  oldEntries: readonly T[],
  newEntries: readonly T[],
): AlignedEntries<T> {
  if (oldEntries.every((entry) => entry.cardId !== undefined)) {
    return { old: [...oldEntries], current: [...newEntries] }
  }
  return { old: withoutIds(oldEntries), current: withoutIds(newEntries) }
}

/** {@link alignEntryIds} over deck sections, whose cards are one level down. */
function alignSectionIds(
  oldSections: readonly DeckSection[],
  newSections: readonly DeckSection[],
): AlignedEntries<DeckSection> {
  const flatten = (sections: readonly DeckSection[]): WithCardId[] =>
    sections.flatMap((section) => section.cards)
  if (flatten(oldSections).every((card) => card.cardId !== undefined)) {
    return { old: [...oldSections], current: [...newSections] }
  }
  const strip = (sections: readonly DeckSection[]): DeckSection[] =>
    sections.map((section) => ({ ...section, cards: withoutIds(section.cards) }))
  return { old: strip(oldSections), current: strip(newSections) }
}

/** The two versions of a list file; `null` is no file. */
export type ListVersions = { old: string | null; current: string | null }

/** Collects what a parser could not read, and in which version. */
export type ReportUnreadable = (version: keyof ListVersions, message: SyncMessage) => void

function deckSections(
  versions: ListVersions,
  version: keyof ListVersions,
  report: ReportUnreadable,
): DeckSection[] {
  const text = versions[version]
  if (!text) return []
  const parsed = parseDeckText(text, '')
  for (const message of rewriteBlockingMessages(parsed)) report(version, message)
  return parsed.deck.sections
}

/** The events that turn the cards of `versions.old` into those of `versions.current`. */
export function diffListText(
  type: ListType,
  versions: ListVersions,
  report: ReportUnreadable = () => undefined,
): ChangeEvent[] {
  switch (type) {
    case 'deck': {
      const current = deckSections(versions, 'current', report)
      const aligned = alignSectionIds(deckSections(versions, 'old', report), current)
      return diffDeckCards(aligned.old, aligned.current)
    }
    case 'collection': {
      const parse = (version: keyof ListVersions) => {
        const parsed = parseCollectionFile(versions[version] ?? '')
        for (const message of rewriteBlockingMessages(parsed)) report(version, message)
        return parsed.entries
      }
      const current = parse('current')
      const aligned = alignEntryIds(parse('old'), current)
      return diffCollectionEntries(aligned.old, aligned.current)
    }
    case 'wanted': {
      const parse = (version: keyof ListVersions) => {
        const parsed = parseWantedListFile(versions[version] ?? '')
        for (const message of rewriteBlockingMessages(parsed)) report(version, message)
        return parsed.entries
      }
      const current = parse('current')
      const aligned = alignEntryIds(parse('old'), current)
      return diffWantedEntries(aligned.old, aligned.current)
    }
    default:
      return assertNever(type)
  }
}

/**
 * The `&N` of `current`'s lines that name another card than they do in `old`, or
 * are not in it: what is filed under them belongs to cards `old` does not have.
 */
export function foreignCardIds(type: ListType, { old, current }: ListVersions): number[] {
  const known = cardNamesById(type, old)
  return [...cardNamesById(type, current)].flatMap(([id, name]) =>
    known.get(id) === name ? [] : [id],
  )
}

function cardNamesById(type: ListType, text: string | null): Map<number, string> {
  const cards =
    type === 'deck'
      ? parseDeckText(text ?? '', '').deck.sections.flatMap((section) => section.cards)
      : (type === 'collection' ? parseCollectionFile : parseWantedListFile)(text ?? '').entries
  return new Map(
    cards.flatMap(({ cardId, name }): [number, string][] =>
      cardId === undefined ? [] : [[cardId, name]],
    ),
  )
}
