import { describe, expect, test } from 'bun:test'
import {
  filterCardIndex,
  parseCardIndexFilters,
  type CardIndexFilters,
} from '../../../src/admin/api/card-index'
import { keyedRefusal } from '../../helpers/api-message'
import type { MovePhysicalCard } from '../../../src/card/card-index-types'
import { makeMovePhysicalCard } from '../../fixtures/lists'

/**
 * `GET /api/card-index`'s filter parsing and matching. Both halves are pure, so
 * the semantics (term matching for names, lowercase set codes, exact slugs) are
 * pinned here rather than through the handler.
 */

/** A copy in the `binder` collection, named Sol Ring unless the overrides say otherwise. */
function card(overrides: Partial<MovePhysicalCard>): MovePhysicalCard {
  return makeMovePhysicalCard({
    name: 'Sol Ring',
    listType: 'collection',
    listSlug: 'binder',
    listName: 'Binder',
    ...overrides,
  })
}

const INDEX: MovePhysicalCard[] = [
  card({ key: 'a', name: 'In the Trenches', set: 'lea' }),
  card({ key: 'b', name: 'Arctic Treeline', set: 'khm' }),
  card({ key: 'c', name: "Jace's Archivist", listType: 'deck', listSlug: 'my-deck', set: 'lea' }),
  card({ key: 'd', name: 'Sol Ring', listType: 'wanted', listSlug: 'needs' }),
]

function names(filters: CardIndexFilters): string[] {
  return filterCardIndex(INDEX, filters).map((c) => c.name)
}

describe('parseCardIndexFilters', () => {
  test('an empty query string filters nothing', () => {
    expect(parseCardIndexFilters(new URLSearchParams(''))).toEqual({})
  })

  test('blank values are treated as absent, not as "match nothing"', () => {
    expect(parseCardIndexFilters(new URLSearchParams('name=%20&set=%20&slug=%20'))).toEqual({})
  })

  test('a name becomes its search terms', () => {
    expect(parseCardIndexFilters(new URLSearchParams('name=in%20tre'))).toEqual({
      nameTerms: ['in', 'tre'],
    })
  })

  test('a set code is normalized to the internal lowercase representation', () => {
    expect(parseCardIndexFilters(new URLSearchParams('set=LEA'))).toEqual({ set: 'lea' })
  })

  test('a match mode is read case-insensitively', () => {
    expect(parseCardIndexFilters(new URLSearchParams('name=sol%20ring&match=Exact'))).toEqual({
      nameTerms: ['sol', 'ring'],
      match: 'exact',
    })
  })

  test('a match mode without a name is accepted', () => {
    expect(parseCardIndexFilters(new URLSearchParams('match=terms'))).toEqual({ match: 'terms' })
  })

  test('an unknown match mode is refused', () => {
    expect(keyedRefusal(parseCardIndexFilters(new URLSearchParams('match=fuzzy')))).toBe(
      "Invalid name match 'fuzzy'. Use one of: terms, exact.",
    )
  })

  test('an unknown list type is refused', () => {
    expect(keyedRefusal(parseCardIndexFilters(new URLSearchParams('listType=binder')))).toBe(
      "Invalid list type 'binder'. Use one of: deck, collection, wanted.",
    )
  })

  test('a slug carrying a path separator is refused', () => {
    expect(keyedRefusal(parseCardIndexFilters(new URLSearchParams('slug=..%2Fetc')))).toBe(
      "Invalid list slug '../etc'.",
    )
  })
})

describe('filterCardIndex', () => {
  test('no filters returns the whole index', () => {
    expect(filterCardIndex(INDEX, {})).toHaveLength(4)
  })

  test('name terms match the way autocomplete matches, not by raw substring', () => {
    // No name contains "in tre" contiguously; both of these match term-by-term.
    expect(names({ nameTerms: ['in', 'tre'] })).toEqual(['In the Trenches', 'Arctic Treeline'])
  })

  test('name matching ignores punctuation', () => {
    expect(names({ nameTerms: ['jaces'] })).toEqual(["Jace's Archivist"])
  })

  test('a set filter compares lowercase on both sides', () => {
    expect(names({ set: 'lea' })).toEqual(['In the Trenches', "Jace's Archivist"])
  })

  test('a slug filter is an exact match', () => {
    expect(names({ slug: 'my-deck' })).toEqual(["Jace's Archivist"])
  })

  test('filters intersect rather than union', () => {
    expect(names({ set: 'lea', listType: 'deck' })).toEqual(["Jace's Archivist"])
  })
})

describe('filterCardIndex name match modes', () => {
  const AJANIS: MovePhysicalCard[] = [
    card({ key: 'g', name: 'Ajani Goldmane' }),
    card({ key: 'n', name: 'Ajani, Nacatl Pariah // Ajani, Nacatl Avenger', listType: 'deck' }),
    card({ key: 'v', name: "Ajani's Pridemate", listType: 'wanted' }),
  ]

  function matched(filters: CardIndexFilters): string[] {
    return filterCardIndex(AJANIS, filters).map((c) => c.key)
  }

  test('terms (the default) match every name sharing the prefix', () => {
    expect(matched({ nameTerms: ['ajani'] })).toEqual(['g', 'n', 'v'])
    expect(matched({ nameTerms: ['ajani'], match: 'terms' })).toEqual(['g', 'n', 'v'])
  })

  test('exact matches only the name the query spells out', () => {
    expect(matched({ nameTerms: ['ajani'], match: 'exact' })).toEqual([])
    expect(matched({ nameTerms: ['ajani', 'goldmane'], match: 'exact' })).toEqual(['g'])
  })

  test("exact matches a double-faced card's front face", () => {
    expect(matched({ nameTerms: ['ajani', 'nacatl', 'pariah'], match: 'exact' })).toEqual(['n'])
  })

  test('exact still intersects with the list type', () => {
    expect(matched({ nameTerms: ['ajani', 'goldmane'], match: 'exact', listType: 'deck' })).toEqual(
      [],
    )
    expect(
      matched({ nameTerms: ['ajani', 'nacatl', 'pariah'], match: 'exact', listType: 'deck' }),
    ).toEqual(['n'])
  })

  test('empty name terms are no name filter, in either mode', () => {
    expect(matched({ nameTerms: [] })).toEqual(['g', 'n', 'v'])
    expect(matched({ nameTerms: [], match: 'exact' })).toEqual(['g', 'n', 'v'])
  })

  test('a match mode without name terms filters nothing', () => {
    expect(matched({ match: 'exact' })).toEqual(['g', 'n', 'v'])
  })
})
