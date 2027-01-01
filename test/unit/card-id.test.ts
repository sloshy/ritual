import { describe, test, expect } from 'bun:test'
import {
  cardNamesById,
  deckCardNamesById,
  assignDeckCardIds,
  assignEntryIds,
  assignMissingEntryIds,
  createIdPool,
  allocateId,
  releaseId,
  claimId,
  clonePool,
  initializePoolFromEntries,
  parseCardIdsFromContent,
  allocateNextIdFromContent,
  assignMissingDeckCardIds,
  repackSessionIds,
} from '../../src/card/card-id'
import type { DeckData } from '../../src/list/deck'

describe('createIdPool', () => {
  test('empty input creates pool starting at 1', () => {
    const pool = createIdPool([])
    expect(pool.nextSequential).toBe(1)
    expect(pool.availablePool).toHaveLength(0)
    expect(pool.usedIds.size).toBe(0)
  })

  test('sequential IDs create pool with no gaps', () => {
    const pool = createIdPool([1, 2, 3])
    expect(pool.nextSequential).toBe(4)
    expect(pool.availablePool).toHaveLength(0)
    expect(pool.usedIds.size).toBe(3)
  })

  test('IDs with gaps populate available pool', () => {
    const pool = createIdPool([1, 3, 5])
    expect(pool.nextSequential).toBe(6)
    expect(pool.availablePool).toEqual([2, 4])
    expect(pool.usedIds.size).toBe(3)
  })

  test('single high ID creates many available slots', () => {
    const pool = createIdPool([10])
    expect(pool.nextSequential).toBe(11)
    expect(pool.availablePool).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(pool.usedIds.size).toBe(1)
  })

  test('unordered input is handled correctly', () => {
    const pool = createIdPool([5, 2, 8, 1])
    expect(pool.nextSequential).toBe(9)
    expect(pool.availablePool).toEqual([3, 4, 6, 7])
    expect(pool.usedIds.size).toBe(4)
  })
})

describe('allocateId', () => {
  test('allocates from available pool first (smallest)', () => {
    const pool = createIdPool([1, 3, 5])
    // Pool has [2, 4] available
    expect(allocateId(pool)).toBe(2)
    expect(allocateId(pool)).toBe(4)
  })

  test('falls back to sequential when pool is empty', () => {
    // Covers both the empty-from-construction case (createIdPool([])) and the
    // empty-after-construction case (createIdPool([1,2,3]) leaves availablePool
    // empty with nextSequential=4) via the same code path.
    const fromEmpty = createIdPool([])
    expect(allocateId(fromEmpty)).toBe(1)
    expect(allocateId(fromEmpty)).toBe(2)
    expect(allocateId(fromEmpty)).toBe(3)

    const fromUsed = createIdPool([1, 2, 3])
    expect(allocateId(fromUsed)).toBe(4)
    expect(allocateId(fromUsed)).toBe(5)
  })

  test('tracks allocated IDs in usedIds', () => {
    const pool = createIdPool([])
    const id = allocateId(pool)
    expect(id).toBe(1)
    expect(pool.usedIds.has(id)).toBe(true)
  })

  test('mixed pool and sequential allocation', () => {
    const pool = createIdPool([1, 3])
    // Pool has [2] available, nextSequential = 4
    expect(allocateId(pool)).toBe(2) // from pool
    expect(allocateId(pool)).toBe(4) // sequential
    expect(allocateId(pool)).toBe(5) // sequential
  })
})

describe('releaseId', () => {
  test('released ID goes into available pool', () => {
    const pool = createIdPool([1, 2, 3])
    releaseId(pool, 2)
    expect(pool.availablePool).toEqual([2])
    expect(pool.usedIds.has(2)).toBe(false)
  })

  test('released IDs maintain sorted order', () => {
    const pool = createIdPool([1, 2, 3, 4, 5])
    releaseId(pool, 4)
    releaseId(pool, 2)
    releaseId(pool, 5)
    // Insertion order was 4, 2, 5 but availablePool is kept sorted ascending so
    // allocateId can always pop the smallest reusable ID first. The expected
    // [2, 4, 5] is the sorted result, not the insertion sequence.
    expect(pool.availablePool).toEqual([2, 4, 5])
  })

  test('release then allocate preserves pool ordering', () => {
    const pool = createIdPool([1, 2, 3, 4, 5])
    releaseId(pool, 5)
    releaseId(pool, 1)
    releaseId(pool, 3)
    // Pool should be [1, 3, 5]
    expect(allocateId(pool)).toBe(1)
    expect(allocateId(pool)).toBe(3)
    expect(allocateId(pool)).toBe(5)
    // Now pool is empty, should go sequential
    expect(allocateId(pool)).toBe(6)
  })

  test('releasing the same ID twice does not duplicate it in the pool', () => {
    const pool = createIdPool([1, 2, 3])
    releaseId(pool, 2)
    releaseId(pool, 2)
    expect(pool.availablePool).toEqual([2])
    // The guard prevents the same ID from being handed out to two cards.
    expect(allocateId(pool)).toBe(2)
    expect(allocateId(pool)).toBe(4)
  })

  test('releasing an ID that was never allocated is a no-op', () => {
    // Releasing an unknown ID must not put it into availablePool — otherwise
    // allocateId would later hand out an ID no card ever had.
    const pool = createIdPool([1, 2, 3])
    releaseId(pool, 99)
    expect(pool.availablePool).toEqual([])
    expect(pool.usedIds.has(99)).toBe(false)
    expect(allocateId(pool)).toBe(4)
  })
})

describe('claimId', () => {
  test('claims ID from available pool', () => {
    const pool = createIdPool([1, 3])
    // Pool has [2] available
    claimId(pool, 2)
    expect(pool.usedIds.has(2)).toBe(true)
    expect(pool.availablePool).toEqual([])
  })

  test('claims ID not in pool (adds to usedIds)', () => {
    const pool = createIdPool([1, 2, 3])
    // No available pool, nextSequential = 4
    claimId(pool, 4)
    expect(pool.usedIds.has(4)).toBe(true)
    expect(pool.nextSequential).toBe(5)
  })

  test('claiming ID >= nextSequential bumps nextSequential', () => {
    const pool = createIdPool([1, 2])
    // nextSequential = 3
    claimId(pool, 10)
    expect(pool.nextSequential).toBe(11)
  })

  test('claiming ID < nextSequential does not change nextSequential', () => {
    const pool = createIdPool([1, 3])
    // nextSequential = 4, pool has [2]
    claimId(pool, 2)
    expect(pool.nextSequential).toBe(4)
  })

  test('claim from middle of available pool', () => {
    const pool = createIdPool([1, 5])
    // Pool has [2, 3, 4]
    claimId(pool, 3)
    expect(pool.availablePool).toEqual([2, 4])
    expect(pool.usedIds.has(3)).toBe(true)
  })

  test('claiming an already-used ID is idempotent', () => {
    // The undo workflow can reach a state where the ID being reclaimed is
    // already present in usedIds (e.g. a redundant claim after a no-op edit).
    // claimId must leave the pool in the same state in that case so undo never
    // corrupts the allocator.
    const pool = createIdPool([1, 2, 3])
    // Pre-state: usedIds={1,2,3}, availablePool=[], nextSequential=4
    claimId(pool, 2)
    expect(pool.usedIds.has(2)).toBe(true)
    expect(pool.usedIds.size).toBe(3)
    expect(pool.availablePool).toEqual([])
    expect(pool.nextSequential).toBe(4)
  })
})

describe('clonePool', () => {
  test('creates independent copy', () => {
    const pool = createIdPool([1, 3, 5])
    const clone = clonePool(pool)

    // Modify original
    allocateId(pool)

    // Clone should be unchanged. Asserting specific membership (not just .size)
    // would catch a shallow-copy bug where the clone reuses the original Set
    // reference: pool.usedIds.add(2) would silently appear in clone.usedIds.
    expect(clone.availablePool).toEqual([2, 4])
    expect(clone.nextSequential).toBe(6)
    expect(clone.usedIds.has(1)).toBe(true)
    expect(clone.usedIds.has(3)).toBe(true)
    expect(clone.usedIds.has(5)).toBe(true)
    expect(clone.usedIds.has(2)).toBe(false)
  })

  test('clone usedIds is independent', () => {
    const pool = createIdPool([1, 2])
    const clone = clonePool(pool)

    pool.usedIds.add(99)
    expect(clone.usedIds.has(99)).toBe(false)
  })
})

describe('initializePoolFromEntries', () => {
  test('all entries have IDs — no new assignments', () => {
    const { pool, assignedIds } = initializePoolFromEntries(3, [1, 2, 3])
    expect(assignedIds).toEqual([1, 2, 3])
    expect(pool.nextSequential).toBe(4)
    expect(pool.availablePool).toHaveLength(0)
  })

  test('no entries have IDs — sequential assignment', () => {
    const { pool, assignedIds } = initializePoolFromEntries(3, [undefined, undefined, undefined])
    expect(assignedIds).toEqual([1, 2, 3])
    expect(pool.nextSequential).toBe(4)
  })

  test('mixed entries — fills gaps for missing IDs', () => {
    const { pool, assignedIds } = initializePoolFromEntries(4, [1, undefined, 3, undefined])
    expect(assignedIds).toEqual([1, 2, 3, 4])
    expect(pool.nextSequential).toBe(5)
    expect(pool.availablePool).toHaveLength(0)
  })

  test('entries with gaps — new entries fill gaps first', () => {
    const { pool, assignedIds } = initializePoolFromEntries(3, [1, 5, undefined])
    // Existing: 1, 5. Gaps: 2, 3, 4. Third entry gets 2.
    expect(assignedIds).toEqual([1, 5, 2])
    expect(pool.usedIds.has(2)).toBe(true)
    // Remaining gaps: 3, 4
    expect(pool.availablePool).toEqual([3, 4])
  })

  test('empty entries list', () => {
    const { pool, assignedIds } = initializePoolFromEntries(0, [])
    expect(assignedIds).toEqual([])
    expect(pool.nextSequential).toBe(1)
  })

  test('idempotent on fully-IDed entries (load-save-load roundtrip)', () => {
    // When every entry already has an ID, initializePoolFromEntries should be
    // a pure function of its inputs: calling it again on the same inputs must
    // produce the same assignedIds and pool shape. This is the invariant the
    // serialize→parse→re-initialize roundtrip depends on.
    const ids = [1, 3, 7]
    const first = initializePoolFromEntries(3, ids)
    const second = initializePoolFromEntries(3, ids)
    expect(second.assignedIds).toEqual(first.assignedIds)
    expect(second.pool.nextSequential).toBe(first.pool.nextSequential)
    expect(second.pool.availablePool).toEqual(first.pool.availablePool)
    expect([...second.pool.usedIds].sort()).toEqual([...first.pool.usedIds].sort())
  })
})

describe('parseCardIdsFromContent', () => {
  test('empty string returns empty array', () => {
    expect(parseCardIdsFromContent('')).toEqual([])
  })

  test('content with no IDs returns empty array', () => {
    const content = '1 Lightning Bolt\n2 Counterspell\n'
    expect(parseCardIdsFromContent(content)).toEqual([])
  })

  test('content with mixed lines — some with IDs, some without', () => {
    const content = [
      '1 Lightning Bolt (LEA:123) &1',
      '## Sideboard',
      '2 Counterspell &3',
      'some random line',
      '1 Dark Ritual &12',
    ].join('\n')
    expect(parseCardIdsFromContent(content)).toEqual([1, 3, 12])
  })

  test('handles trailing whitespace after ID', () => {
    const content = '1 Card A &3   \n1 Card B &7\n'
    expect(parseCardIdsFromContent(content)).toEqual([3, 7])
  })

  test('an &N inside a fenced code block is prose, not an id in use', () => {
    expect(parseCardIdsFromContent('- A &1\n```\n- Example &7\n```\n')).toEqual([1])
  })

  test('a ``` inside deck front matter does not hide the body ids', () => {
    // Front matter is skipped before the fence scan; otherwise the whole body
    // would read as fenced and the next allocation would duplicate `&1`.
    const content = [
      '---',
      'name: FM',
      'description: |',
      '  Card lines are fenced like:',
      '  ```',
      '---',
      '',
      '## Main',
      '1 Sol Ring &1',
      '1 Pyroblast &2',
      '',
    ].join('\n')
    expect(parseCardIdsFromContent(content)).toEqual([1, 2])
    expect(allocateNextIdFromContent(content).nextId).toBe(3)
  })
})

describe('allocateNextIdFromContent', () => {
  test('basic allocation from empty content', () => {
    const result = allocateNextIdFromContent('')
    expect(result.nextId).toBe(1)
  })

  test('allocates next sequential ID', () => {
    const content = '1 Card A &1\n1 Card B &2\n1 Card C &3\n'
    const result = allocateNextIdFromContent(content)
    expect(result.nextId).toBe(4)
  })

  test('reuses smallest gap first', () => {
    // IDs 1 and 5 exist, gaps at 2, 3, 4
    const content = '1 Card A &1\n1 Card B &5\n'
    const result = allocateNextIdFromContent(content)
    expect(result.nextId).toBe(2)
  })

  test('returns pool that can be used for further allocations', () => {
    const content = '1 Card A &1\n1 Card B &3\n'
    const result = allocateNextIdFromContent(content)
    expect(result.nextId).toBe(2)
    // After the first allocation consumed the 2 from availablePool, the pool
    // is empty, so the next allocation falls through to nextSequential (=4).
    // 4 was never a previously-used ID — it's just the next sequential value.
    const nextFromPool = allocateId(result.pool)
    expect(nextFromPool).toBe(4)
  })
})

describe('assignMissingDeckCardIds', () => {
  type SectionSpec = [name: string, cards: DeckData['sections'][number]['cards']]
  const makeDeck = (name: string, sections: SectionSpec[]): DeckData => ({
    name,
    sections: sections.map(([sectionName, cards]) => ({ name: sectionName, cards })),
  })

  test('assigns IDs only to cards that lack one, preserving existing IDs', () => {
    const deck = makeDeck('Test', [
      [
        'Main',
        [
          { quantity: 1, name: 'Sol Ring', cardId: 1 },
          { quantity: 1, name: 'Lightning Bolt' }, // no ID
          { quantity: 1, name: 'Mana Crypt', cardId: 3 },
        ],
      ],
    ])
    const result = assignMissingDeckCardIds(deck)
    const cards = result.sections[0]!.cards
    expect(cards[0]!.cardId).toBe(1)
    // Gap at 2 (1 and 3 used) — smallest available is reused
    expect(cards[1]!.cardId).toBe(2)
    expect(cards[2]!.cardId).toBe(3)
  })

  test('allocates sequential IDs across multiple sections', () => {
    const deck = makeDeck('Test', [
      ['Commander', [{ quantity: 1, name: 'Atraxa', cardId: 1 }]],
      [
        'Main',
        [
          { quantity: 1, name: 'Sol Ring' }, // no ID
          { quantity: 1, name: 'Counterspell' }, // no ID
        ],
      ],
    ])
    const result = assignMissingDeckCardIds(deck)
    expect(result.sections[1]!.cards[0]!.cardId).toBe(2)
    expect(result.sections[1]!.cards[1]!.cardId).toBe(3)
  })

  test('every card has an ID after assignment when the deck started with none', () => {
    const deck = makeDeck('Fresh', [
      [
        'Main',
        [
          { quantity: 1, name: 'Island' },
          { quantity: 1, name: 'Forest' },
        ],
      ],
    ])
    const result = assignMissingDeckCardIds(deck)
    const ids = result.sections[0]!.cards.map((c) => c.cardId)
    expect(ids).toEqual([1, 2])
  })

  test('does not mutate the input deck', () => {
    const deck = makeDeck('Test', [['Main', [{ quantity: 1, name: 'Sol Ring' }]]])
    assignMissingDeckCardIds(deck)
    expect(deck.sections[0]!.cards[0]!.cardId).toBeUndefined()
  })

  test('reuses existing card objects that already have an ID', () => {
    const ided = { quantity: 1, name: 'Sol Ring', cardId: 1 }
    const deck = makeDeck('Test', [['Main', [ided, { quantity: 1, name: 'Bolt' }]]])
    const result = assignMissingDeckCardIds(deck)
    expect(result.sections[0]!.cards[0]).toBe(ided)
  })

  test('handles a deck with no sections', () => {
    const deck = makeDeck('Empty', [])
    const result = assignMissingDeckCardIds(deck)
    expect(result.sections).toEqual([])
  })
})

describe('assignMissingEntryIds', () => {
  type FlatEntry = { name: string; cardId?: number }

  test('gives every id-less entry a distinct id, so two copies stay addressable', () => {
    // The move/remove key scheme falls back to the card *name* when there is no
    // id, so two id-less copies of one card collapse to the same key and only
    // one of them can ever be moved or removed.
    const result = assignMissingEntryIds<FlatEntry>([{ name: 'Sol Ring' }, { name: 'Sol Ring' }])
    expect(result.map((entry) => entry.cardId)).toEqual([1, 2])
  })

  test('preserves ids that are already there, filling the gaps', () => {
    const result = assignMissingEntryIds<FlatEntry>([
      { name: 'Sol Ring', cardId: 1 },
      { name: 'Bolt' },
      { name: 'Mana Crypt', cardId: 3 },
    ])
    expect(result.map((entry) => entry.cardId)).toEqual([1, 2, 3])
  })

  test('a repeated id is reallocated — first claimant keeps it', () => {
    // How a `move-to` carrying its source list's id, or a replayed change
    // bundle, would otherwise write two `&5` lines. The second entry draws from
    // the pool like any id-less one, so it takes the smallest free number.
    const result = assignMissingEntryIds<FlatEntry>([
      { name: 'Sol Ring', cardId: 5 },
      { name: 'Arcane Signet', cardId: 5 },
    ])
    expect(result.map((entry) => entry.cardId)).toEqual([5, 1])
  })

  test('does not mutate the input, and reuses entries whose id was usable', () => {
    const kept: FlatEntry = { name: 'Sol Ring', cardId: 1 }
    const bare: FlatEntry = { name: 'Bolt' }
    const result = assignMissingEntryIds([kept, bare])
    expect(result[0]).toBe(kept)
    expect(bare.cardId).toBeUndefined()
  })
})

describe('assignDeckCardIds / assignEntryIds report their assignments', () => {
  test('a deck assignment names the section, the index, and the id each line got', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa', cardId: 4 }] },
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
      ],
    }
    const { deck: assigned, assignments } = assignDeckCardIds(deck)
    expect(assigned.sections[1]!.cards[0]!.cardId).toBe(1)
    expect(assignments).toEqual([
      { sectionIndex: 0, cardIndex: 0, cardId: 4 },
      { sectionIndex: 1, cardIndex: 0, cardId: 1 },
    ])
  })

  test('a reallocated deck id reports the id the line arrived with', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Sol Ring', cardId: 5 },
            { quantity: 1, name: 'Arcane Signet', cardId: 5 },
          ],
        },
      ],
    }
    const { assignments } = assignDeckCardIds(deck)
    expect(assignments[1]).toEqual({
      sectionIndex: 0,
      cardIndex: 1,
      cardId: 1,
      previousCardId: 5,
    })
  })

  test('a flat assignment names the index and the id each entry got', () => {
    type FlatEntry = { name: string; cardId?: number }
    const { entries, assignments } = assignEntryIds<FlatEntry>([
      { name: 'Sol Ring', cardId: 5 },
      { name: 'Arcane Signet', cardId: 5 },
      { name: 'Bolt' },
    ])
    expect(entries.map((entry) => entry.cardId)).toEqual([5, 1, 2])
    expect(assignments).toEqual([
      { index: 0, cardId: 5 },
      { index: 1, cardId: 1, previousCardId: 5 },
      { index: 2, cardId: 2 },
    ])
  })
})

describe('repackSessionIds', () => {
  test('discarding the 35th of a contiguous 1..40 slides survivors down and frees 40', () => {
    const sessionIds = Array.from({ length: 40 }, (_, i) => i + 1)
    // Survivors in add order: 1..34 then 36..40 (the 35th was discarded).
    const survivors = [...sessionIds.slice(0, 34), ...sessionIds.slice(35)]
    const { remap, releasedId } = repackSessionIds(sessionIds, survivors)

    expect(releasedId).toBe(40)
    // 1..34 are unchanged (not in the remap); 36→35, 37→36, ..., 40→39.
    expect(remap.has(34)).toBe(false)
    expect(remap.get(36)).toBe(35)
    expect(remap.get(37)).toBe(36)
    expect(remap.get(40)).toBe(39)
    // The survivors, after remapping, occupy a dense 1..39.
    const finalIds = survivors.map((id) => remap.get(id) ?? id).sort((a, b) => a - b)
    expect(finalIds).toEqual(Array.from({ length: 39 }, (_, i) => i + 1))
  })

  test('discarding the highest add leaves survivors untouched and frees the top id', () => {
    const sessionIds = [11, 12, 13, 14]
    const survivors = [11, 12, 13] // the 14 was discarded
    const { remap, releasedId } = repackSessionIds(sessionIds, survivors)
    expect(releasedId).toBe(14)
    expect(remap.size).toBe(0)
  })

  test('operates only over the session ids, even when one reused a low gap id', () => {
    // A session that reused freed id 5, then allocated 41,42,43 in add order.
    const sessionIds = [5, 41, 42, 43]
    const survivors = [5, 42, 43] // discarded the add holding 41
    const { remap, releasedId } = repackSessionIds(sessionIds, survivors)
    expect(releasedId).toBe(43)
    expect(remap.get(42)).toBe(41)
    expect(remap.get(43)).toBe(42)
    expect(remap.has(5)).toBe(false)
  })

  test('a single-add session releases its only id with an empty remap', () => {
    const { remap, releasedId } = repackSessionIds([7], [])
    expect(releasedId).toBe(7)
    expect(remap.size).toBe(0)
  })

  test('no session ids releases nothing', () => {
    const { remap, releasedId } = repackSessionIds([], [])
    expect(releasedId).toBe(-1)
    expect(remap.size).toBe(0)
  })
})

describe('cardNamesById', () => {
  test('maps each id to its line name, skipping lines without one, first line winning', () => {
    const names = cardNamesById([
      { name: 'Sol Ring', cardId: 5 },
      { name: 'Island' },
      { name: 'Counterspell', cardId: 5 },
      { name: 'Brainstorm', cardId: 2 },
    ])
    expect([...names]).toEqual([
      [5, 'Sol Ring'],
      [2, 'Brainstorm'],
    ])
  })

  test('walks every deck section in order', () => {
    const deck = {
      sections: [
        { cards: [{ name: 'Sol Ring', cardId: 1 }] },
        { cards: [{ name: 'Island', cardId: 3 }] },
      ],
    }
    expect([...deckCardNamesById(deck)]).toEqual([
      [1, 'Sol Ring'],
      [3, 'Island'],
    ])
  })
})

describe('parseCardIdsFromContent: an id before a misplaced token', () => {
  test.each([
    ['- Forest (LEA:294) &7 [sale,keep]', [7]],
    ['- Forest (LEA:294) &7 {signed &12}', [7]],
    ['- Forest (LEA:294) {lot &12}', []],
  ])('%s', (line, ids) => {
    expect(parseCardIdsFromContent(`# B\n\n${line}\n`)).toEqual(ids)
  })
})
