import type { ScryfallCard } from '../scryfall/types'
import { type Finish, finishRequiresPrinting, printingFinishes } from './finish-condition'
import {
  displayLanguage,
  scryfallCardLanguage,
  sortLanguages,
  type CardLanguage,
} from './card-language'
import { cardPrintingKey, lookupExactPrintingCard, type PrintingRef } from './printing-key'

/** One printing at one of the finishes it is published in. */
export type PrintingFinish = {
  card: ScryfallCard
  finish: Finish
}

/**
 * Every printing in a list, at every finish it publishes — the enumeration a
 * buyer's quotes are gathered over.
 *
 * One function because the two halves of that gathering must agree exactly: a
 * static build bakes this set into each list detail, and a live backend quotes
 * whatever the build did not carry. If one side ever enumerated fewer pairs than
 * the other, a static site would render "no price" precisely where a served one
 * renders a figure, and nothing would fail loudly.
 */
export function printingFinishPairs(cards: readonly ScryfallCard[]): PrintingFinish[] {
  return cards.flatMap((card) => printingFinishes(card).map((finish) => ({ card, finish })))
}

/** The two fields that together pin a printing; either may be absent. */
export type PrintingFields = { set?: string; collectorNumber?: string }
export type SpecificPrinting = { set: string; collectorNumber: string }

/**
 * Resolves a card name to every cached printing of it. Satisfied in production
 * by `getCardPrintings` or its cache-only `getCachedCardPrintings`; tests pass a map-backed stub. Declared here rather than
 * beside either consumer so the collection sync and the export engine share one
 * seam instead of two structurally identical ones.
 */
export type CardPrintingsLookup = (name: string) => Promise<ScryfallCard[]>

/**
 * How much a printings list can be trusted to be the whole story — the
 * difference between "these are all the printings that exist" and "this is what
 * happened to be at hand".
 *
 * - `complete`: the list came from a bulk-downloaded card cache, so it holds
 *   every printing of the card. Only this source may be read as exhaustive
 *   (e.g. "length === 1 means a single-printing card").
 * - `partial`: one or more printings, with no guarantee there aren't others —
 *   a single-card `/cards/named` fallback fetch, or a cache entry in a
 *   workspace whose cache has never been bulk-downloaded (where every entry was
 *   written by exactly such a fetch).
 * - `none`: nothing was found — an unknown name, a cache-only lookup that
 *   missed, or a failed fetch.
 */
export type PrintingsSource = 'complete' | 'partial' | 'none'

/** A printings lookup result carrying {@link PrintingsSource} provenance. */
export type CardPrintingsResult = {
  printings: ScryfallCard[]
  source: PrintingsSource
}

/**
 * Whether a printings list may be read as the card's complete printing set.
 * A `partial` list may hold a single arbitrary printing, so treating it as
 * exhaustive assigns printings the user never chose and rejects pins that
 * really exist.
 */
export function printingsAreComplete(result: CardPrintingsResult): boolean {
  return result.source === 'complete'
}

/**
 * Returns true when an entry is pinned to a specific printing — i.e. it has both
 * a set code and a collector number. A set or collector number alone does not
 * identify a printing. Doubles as a type guard narrowing both fields to `string`.
 */
export function hasSpecificPrinting<T extends PrintingFields>(
  entry: T,
): entry is T & SpecificPrinting {
  return Boolean(entry.set && entry.collectorNumber)
}

/**
 * Whether `finish` may be written onto `entry` as it currently stands: a foil
 * or etched token is a claim about a specific printing, so only a pinned entry
 * can carry one. Checked against the entry's *live* state, so a batch that
 * pins a printing and then sets foil passes on the second change even though
 * the same change would have been refused before the first.
 *
 * The one predicate behind the rule — see {@link finishRequiresPrinting}.
 */
export function canSetFinish(entry: PrintingFields, finish: Finish): boolean {
  return !finishRequiresPrinting(finish) || hasSpecificPrinting(entry)
}

/** A printing reference that also states (or omits) the finish it is in. */
export type FinishedPrintingFields = PrintingFields & { finish?: Finish }

/**
 * Whether an entry (or the change that would produce one) is self-consistent
 * about its finish: a foil or etched token needs the printing beside it. An
 * absent finish is no claim at all, and so always consistent.
 *
 * The `set-printing` counterpart to {@link canSetFinish} — that action writes a
 * finish *and* the printing it describes in one step, so it is the resulting
 * pair that has to hold together. Without this the rule would have a one-field
 * back door: a `set-printing` carrying `finish: "foil"` and no set/collector
 * number produces exactly the line a `set-finish` of foil is refused for.
 */
export function finishMatchesPrinting(entry: FinishedPrintingFields): boolean {
  return entry.finish === undefined || canSetFinish(entry, entry.finish)
}

/**
 * Find the printing in `printings` matching the given set and collector number,
 * both compared case-insensitively. Returns undefined when the list is missing,
 * the set/collector number is absent, or no printing matches.
 *
 * Collector numbers are stored exactly as the line (or the cache) spelled them,
 * but they identify a printing rather than being display text — so `507A` and
 * `507a` are the same printing, which is also how the collection sync's own join
 * key compares them. A stricter comparison here would drop such a line out of a
 * CSV upload and report it as missing from a cache that in fact holds it.
 *
 * Centralizes the `printings.find(p => p.set === … && p.collector_number === …)`
 * pattern used wherever a specific printing must be resolved from a card's full
 * printing list (deck/collection/wanted rendering, static-site generation, and
 * pricing).
 *
 * Language-aware: when `language` is given (or defaulted — a missing value
 * means `en`, and a card object with no `lang` is likewise treated as `en`),
 * the card object in that language wins. When the cache holds no object in the
 * requested language, the English object for the same `set:cn` is the
 * fallback — it is the printing's default object, carrying prices and images —
 * and failing that, whatever object the cache does hold for that `set:cn`.
 */
export function findPrinting(
  printings: ScryfallCard[] | undefined,
  set: string | undefined,
  collectorNumber: string | undefined,
  language?: CardLanguage,
): ScryfallCard | undefined {
  if (!printings || !set || !collectorNumber) return undefined
  const lowerSet = set.toLowerCase()
  const lowerNumber = collectorNumber.toLowerCase()
  const candidates = printings.filter(
    (p) => p.set.toLowerCase() === lowerSet && p.collector_number.toLowerCase() === lowerNumber,
  )
  const wanted = displayLanguage(language)
  return (
    candidates.find((p) => scryfallCardLanguage(p) === wanted) ??
    candidates.find((p) => scryfallCardLanguage(p) === 'en') ??
    candidates[0]
  )
}

/**
 * Wrap a printings lookup so each distinct name (case-insensitively) is looked
 * up once per wrapper: a report or export repeats names often — several copies,
 * printings, lists — and each lookup is a cache read. The promise itself is
 * memoized, so concurrent callers share one read.
 */
export function memoizePrintingsLookup(lookup: CardPrintingsLookup): CardPrintingsLookup {
  const printingsByName = new Map<string, Promise<ScryfallCard[]>>()
  return (name) => {
    const key = name.toLowerCase()
    let printings = printingsByName.get(key)
    if (!printings) {
      printings = lookup(name)
      printingsByName.set(key, printings)
    }
    return printings
  }
}

/**
 * The rank the card cache stores for a card EDHREC has not ranked: Scryfall
 * omits the field, and the cache fills the gap with this sentinel so an
 * unranked card sorts after every ranked one.
 */
export const UNRANKED_EDHREC = 999999

/**
 * A card's EDHREC rank (lower is more popular), or `undefined` when EDHREC
 * has not ranked it or the cache holds no printing of it. The rank belongs to
 * the card, not the printing, so the first ranked printing answers — which
 * also skips an unranked object folded into the group (a reversible printing).
 */
export function edhrecRankOf(printings: readonly ScryfallCard[]): number | undefined {
  for (const card of printings) {
    const rank = card.edhrec_rank
    if (rank !== undefined && rank > 0 && rank < UNRANKED_EDHREC) return rank
  }
  return undefined
}

/**
 * Resolve a pinned line's card object from the two places a list's card data
 * holds it: the per-name printings first ({@link findPrinting},
 * language-aware), then the printing-keyed `cards` map — exactly, never the
 * by-name representative ({@link lookupExactPrintingCard}). `null` when the
 * printing is in neither: the line is then unpriced and unpictured rather than
 * shown as another printing. The one lookup the swap wizard's target builder
 * and candidate collector share.
 */
export function resolvePrintingCard(
  printings: ScryfallCard[] | undefined,
  cards: Record<string, ScryfallCard | null>,
  ref: PrintingRef,
): ScryfallCard | null {
  return (
    findPrinting(printings, ref.set, ref.collectorNumber, ref.language) ??
    lookupExactPrintingCard(cards, ref)
  )
}

/**
 * Every language the cache holds a card object in for one `set:cn` printing,
 * in {@link CARD_LANGUAGES} canonical order (deduped; an object with no `lang`
 * counts as `en`). Empty when the printing is not in the list at all. Callers
 * should mind {@link PrintingsSource}: only a `complete` list — and then only
 * one built from the `all_cards` bulk — can be read as "these are all the
 * languages this printing exists in".
 */
export function printingLanguages(
  printings: ScryfallCard[] | undefined,
  set: string | undefined,
  collectorNumber: string | undefined,
): CardLanguage[] {
  if (!printings || !set || !collectorNumber) return []
  const lowerSet = set.toLowerCase()
  const lowerNumber = collectorNumber.toLowerCase()
  const found = new Set<CardLanguage>()
  for (const p of printings) {
    if (p.set.toLowerCase() !== lowerSet || p.collector_number.toLowerCase() !== lowerNumber) {
      continue
    }
    found.add(scryfallCardLanguage(p))
  }
  // Every member is a CardLanguage, so the canonical sort cannot reorder an
  // unknown code into the list — the cast just restores the element type.
  return sortLanguages(found) as CardLanguage[]
}

/**
 * Collapse a printings list to one card object per `set:cn` printing — under an
 * `all_cards` cache a printing appears once per language, and pickers must
 * offer printings, not language objects. The English (default) object wins each
 * printing's slot whatever order the list arrived in; a printing available in
 * no other language keeps its sole foreign object. Order is the input's
 * first-appearance order (Map insertion order), so upstream sorting (release
 * date, `comparePrintings`) shows through.
 */
export function dedupePrintingsByKey(printings: ScryfallCard[]): ScryfallCard[] {
  const byKey = new Map<string, ScryfallCard>()
  for (const p of printings) {
    const key = cardPrintingKey(p)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, p)
    } else if (scryfallCardLanguage(existing) !== 'en' && scryfallCardLanguage(p) === 'en') {
      byKey.set(key, p)
    }
  }
  return [...byKey.values()]
}
