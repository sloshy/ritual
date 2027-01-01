import { isListType, LIST_TYPES, type ListType } from '../../list/list-type'
import { listInfoOf, loadAllLists } from '../../list/list-info'
import { loadPhysicalCards } from '../../list/move-commit'
import { entryLabelOf, type ListInfo } from '../../list/list-identity'
import {
  matchesNameTerms,
  normalizeCardName,
  spellsOutName,
  splitNameTerms,
} from '../../card/term-match'
import { effectiveLabels, supportsAnyLabels } from '../../card/card-labels'
import { moveCardKey, type MovePhysicalCard } from '../../card/card-index-types'
import { isValidListSlug } from './target'
import { errorResponse, nestedRefusal } from '../../api/http'
import { apiMessage } from '../../api/result'
import { isSyncMessage, type SyncMessage } from '../../sync/message'
import { parseSetCode } from '../../card/set-codes'

/**
 * `GET /api/card-index` — every list plus every physical card across them, with
 * no Scryfall payload. `lists` is always the full roster (clients need it to
 * render move destinations); only `cards` is filtered.
 */
export type CardIndexResponse = {
  success: true
  lists: ListInfo[]
  cards: MovePhysicalCard[]
  /**
   * Read/parse problems hit while building the index — an unreadable list file,
   * a malformed card line. Always present (possibly empty) so a client can tell
   * "nothing went wrong" from "this server does not report warnings".
   */
  warnings: string[]
}

/**
 * The index's rows and its read warnings without the list roster: what
 * `ritual where --output json` prints, and the core of MCP `find_cards`.
 */
export type CardIndexRows = Pick<CardIndexResponse, 'cards' | 'warnings'>

/**
 * How the index matches a card name against the `name` query:
 * - `terms` (the default): every whitespace-separated term appears somewhere in
 *   the name, case-, diacritic- and punctuation-insensitively, as autocomplete
 *   matches;
 * - `exact`: the query spells out the whole name, or the front face of a
 *   double-faced `A // B` name, under the same normalization (`spellsOutName`).
 */
export const CARD_NAME_MATCHES = ['terms', 'exact'] as const
export type CardNameMatch = (typeof CARD_NAME_MATCHES)[number]

function isCardNameMatch(value: string): value is CardNameMatch {
  return (CARD_NAME_MATCHES as readonly string[]).includes(value)
}

/** Validated `GET /api/card-index` query filters; every field is optional. */
export type CardIndexFilters = {
  /** Whitespace-separated name terms, matched case/diacritic/punctuation-insensitively. */
  nameTerms?: string[]
  /** How {@link nameTerms} match a name; `terms` when absent. Inert without them. */
  match?: CardNameMatch
  listType?: ListType
  slug?: string
  /** Lowercase set code. */
  set?: string
}

/**
 * Parse the query string into {@link CardIndexFilters}, or return the error
 * message explaining why it is not usable. Blank values are treated as absent
 * rather than as "match nothing".
 */
export function parseCardIndexFilters(params: URLSearchParams): CardIndexFilters | SyncMessage {
  const filters: CardIndexFilters = {}

  const name = params.get('name')?.trim()
  if (name) {
    const terms = splitNameTerms(name)
    if (terms.length > 0) filters.nameTerms = terms
  }

  const match = params.get('match')?.trim()
  if (match) {
    // Case-insensitive like `listType`; accepted (and inert) without `name`.
    const normalized = match.toLowerCase()
    if (!isCardNameMatch(normalized)) {
      return apiMessage('admin.api.cardIndex.matchInvalid', {
        value: match,
        choices: CARD_NAME_MATCHES.join(', '),
      })
    }
    filters.match = normalized
  }

  const listType = params.get('listType')?.trim()
  if (listType) {
    // Case-insensitive, as every enum is on every surface (`?listType=Deck`):
    // the list types are lowercase, so lowering the value is the whole rule.
    // The refusal is this route's own sentence, naming the field in words.
    const normalized = listType.toLowerCase()
    if (!isListType(normalized)) {
      return apiMessage('admin.api.cardIndex.listTypeInvalid', {
        value: listType,
        choices: LIST_TYPES.join(', '),
      })
    }
    filters.listType = normalized
  }

  const slug = params.get('slug')?.trim()
  if (slug) {
    if (!isValidListSlug(slug)) return apiMessage('admin.api.cardIndex.slugInvalid', { slug })
    filters.slug = slug
  }

  const set = params.get('set')?.trim()
  // Set codes are lowercase internally; a caller may send either casing. Through
  // the canonical parser so a malformed code is refused rather than silently
  // matching nothing.
  if (set) {
    const parsed = parseSetCode(set)
    if (!parsed.ok) return parsed.error
    filters.set = parsed.code
  }

  return filters
}

/**
 * Build the unfiltered cross-list index: every list, and one entry per physical
 * card (deck entries with quantity > 1 expand to one entry per copy). The single
 * enumeration point behind `GET /api/card-index`.
 */
async function loadCardIndex(): Promise<CardIndexResponse> {
  const lists = await loadAllLists()
  const { cards: physical, warnings } = await loadPhysicalCards(lists)
  const listInfos = lists.map(listInfoOf)

  const cards: MovePhysicalCard[] = physical.map((pc) => {
    const list = entryLabelOf(listInfoOf(pc.listEntry))
    const type = list.listType
    return {
      key: moveCardKey(type, list.listSlug, pc.cardId, pc.name, pc.copyIndex),
      ...list,
      section: pc.section,
      name: pc.name,
      set: pc.set,
      collectorNumber: pc.collectorNumber,
      finish: pc.finish,
      condition: pc.condition,
      language: pc.language,
      labels: pc.labels,
      effectiveLabels: supportsAnyLabels(type)
        ? effectiveLabels(pc.labels, pc.listLabels)
        : undefined,
      tags: pc.tags,
      note: pc.note,
      cardId: pc.cardId,
      copyIndex: pc.copyIndex,
      ...(pc.unwrittenIn === undefined ? {} : { contentHash: pc.unwrittenIn }),
    }
  })

  return { success: true, lists: listInfos, cards, warnings }
}

/** Apply filters to an already-built index. Every filter given must match (they intersect). */
export function filterCardIndex(
  cards: readonly MovePhysicalCard[],
  filters: CardIndexFilters,
): MovePhysicalCard[] {
  const { match, listType, slug, set } = filters
  // No terms is no name filter, in either mode — never "match nothing".
  const nameTerms = filters.nameTerms?.length ? filters.nameTerms : undefined
  // The terms are already normalized words, so joining them is the normalized query.
  const exactQuery = match === 'exact' && nameTerms ? nameTerms.join(' ') : undefined
  return cards.filter((card) => {
    if (exactQuery !== undefined) {
      if (spellsOutName(card.name, exactQuery) === undefined) return false
    } else if (nameTerms && !matchesNameTerms(normalizeCardName(card.name), nameTerms)) {
      return false
    }
    if (listType && card.listType !== listType) return false
    if (slug && card.listSlug !== slug) return false
    if (set && card.set?.toLowerCase() !== set) return false
    return true
  })
}

/**
 * The cross-list physical-card index, filtered: every list, and every physical
 * card that passes {@link filterCardIndex}. The one query behind
 * `GET /api/card-index` (and so MCP `find_cards`) and `ritual where`, so the
 * CLI's JSON rows are the route's rows.
 */
export async function queryCardIndex(filters: CardIndexFilters): Promise<CardIndexResponse> {
  const index = await loadCardIndex()
  return { ...index, cards: filterCardIndex(index.cards, filters) }
}

/**
 * `GET /api/card-index` — the cross-list physical-card index, optionally
 * filtered by `name` (term matching, as autocomplete matches; with
 * `match=exact`, the whole name or a double-faced card's front face),
 * `listType`, `slug`, and `set` (matched lowercase). Backs the admin Move Cards
 * page, MCP `find_cards`, and any client that needs to find where a card
 * physically lives; `ritual where` runs the same {@link queryCardIndex}.
 */
export async function handleCardIndex(req: Request): Promise<Response> {
  try {
    const filters = parseCardIndexFilters(new URL(req.url).searchParams)
    if (isSyncMessage(filters)) return nestedRefusal(filters)

    const body: CardIndexResponse = await queryCardIndex(filters)
    return Response.json(body)
  } catch (error) {
    return errorResponse(error)
  }
}
