import { describe, test, expect } from 'bun:test'
import {
  diffDeckCards,
  diffCollectionEntries,
  diffWantedEntries,
} from '../../src/changes/diff-cards'
import type { DeckSection } from '../../src/list/deck'
import type { CollectionEntry } from '../../src/list/collection-file'
import type { WantedListEntry } from '../../src/list/wanted-file'

// ── Deck diffing ─────────────────────────────────────────────────────

describe('diffDeckCards', () => {
  test('a corrected spelling is no change of card', () => {
    const deck = (name: string): DeckSection[] => [
      { name: 'Main', cards: [{ quantity: 4, name, cardId: 1 }] },
    ]
    for (const [old, corrected] of [
      ['sol ring', 'Sol Ring'],
      ['Lim-Dul the Necromancer', 'Lim-Dûl the Necromancer'],
      ['Delver of Secrets', 'Delver of Secrets // Insectile Aberration'],
    ] as const) {
      expect(diffDeckCards(deck(old), deck(corrected))).toEqual([])
    }
  })

  test('a card that took over the id of a removed one is an add and a remove', () => {
    const deck = (name: string): DeckSection[] => [
      { name: 'Main', cards: [{ quantity: 1, name, cardId: 1 }] },
    ]
    const changes = diffDeckCards(deck('Sol Ring'), deck('Opt'))
    expect(changes.map(({ action, cardName }) => [action, cardName])).toEqual([
      ['remove', 'Sol Ring'],
      ['add', 'Opt'],
    ])
  })

  test('detects added cards', () => {
    const oldSections: DeckSection[] = []
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 1 }],
      },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.action).toBe('add')
    expect(changes[0]!.cardName).toBe('Sol Ring')
  })

  test('detects removed cards', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 2 },
        ],
      },
    ]
    const newSections: DeckSection[] = []

    const changes = diffDeckCards(oldSections, newSections)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.action).toBe('remove')
    expect(changes[0]!.cardName).toBe('Lightning Bolt')
  })

  test('detects quantity increases', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 2, name: 'Island', cardId: 1 }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 4, name: 'Island', cardId: 1 }] },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    const adds = changes.filter((c) => c.action === 'add')
    expect(adds).toHaveLength(2)
    expect(adds[0]!.cardName).toBe('Island')
  })

  test('detects quantity decreases', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 4, name: 'Mountain', cardId: 3 }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Mountain', cardId: 3 }] },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    const removes = changes.filter((c) => c.action === 'remove')
    expect(removes).toHaveLength(3)
  })

  test('detects commander promotion', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Atraxa', cardId: 5 }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa', cardId: 5 }] },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    const setCmd = changes.filter((c) => c.action === 'set-commander')
    expect(setCmd).toHaveLength(1)
    expect(setCmd[0]!.cardName).toBe('Atraxa')
  })

  test('detects commander demotion', () => {
    const oldSections: DeckSection[] = [
      { name: 'Commander', cards: [{ quantity: 1, name: 'Kenrith', cardId: 7 }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Kenrith', cardId: 7 }] },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    const unsetCmd = changes.filter((c) => c.action === 'unset-commander')
    expect(unsetCmd).toHaveLength(1)
    expect(unsetCmd[0]!.cardName).toBe('Kenrith')
  })

  test('detects finish changes', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', finish: 'nonfoil', cardId: 1 }],
      },
    ]
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', finish: 'foil', cardId: 1 }],
      },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    const finishChanges = changes.filter((c) => c.action === 'set-finish')
    expect(finishChanges).toHaveLength(1)
    expect(finishChanges[0]!.cardName).toBe('Sol Ring')
  })

  test('matches cards by cardId when available', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 1 }],
      },
    ]
    // Same cardId, different set — treated as same card
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', set: 'cmr', collectorNumber: '472', cardId: 1 }],
      },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    // No add/remove since cardId matches — only quantity is same
    const addRemove = changes.filter((c) => c.action === 'add' || c.action === 'remove')
    expect(addRemove).toHaveLength(0)
  })

  test('returns empty array for identical decks', () => {
    const sections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 4, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
          { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 2 },
        ],
      },
    ]

    const changes = diffDeckCards(sections, sections)
    expect(changes).toHaveLength(0)
  })

  test('new commander card generates both add and set-commander', () => {
    const oldSections: DeckSection[] = []
    const newSections: DeckSection[] = [
      {
        name: 'Commander',
        cards: [{ quantity: 1, name: 'Atraxa', cardId: 10 }],
      },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    expect(changes).toHaveLength(2)
    expect(changes[0]!.action).toBe('add')
    expect(changes[1]!.action).toBe('set-commander')
  })

  test('a "## Commanders" heading counts as the command zone', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Atraxa', cardId: 5 }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Commanders', cards: [{ quantity: 1, name: 'Atraxa', cardId: 5 }] },
    ]

    const changes = diffDeckCards(oldSections, newSections)
    expect(changes.map((c) => c.action)).toEqual(['set-commander'])
  })
})

// ── Collection diffing ───────────────────────────────────────────────

describe('diffCollectionEntries', () => {
  test('detects added entries', () => {
    const oldEntries: CollectionEntry[] = []
    const newEntries: CollectionEntry[] = [
      {
        name: 'Black Lotus',
        quantity: 1,
        set: 'lea',
        collectorNumber: '233',
        cardId: 1,
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.action).toBe('add')
    expect(changes[0]!.cardName).toBe('Black Lotus')
  })

  test('detects removed entries', () => {
    const oldEntries: CollectionEntry[] = [
      {
        name: 'Mox Pearl',
        quantity: 1,
        set: 'lea',
        collectorNumber: '263',
        cardId: 2,
        section: 'Main',
      },
    ]
    const newEntries: CollectionEntry[] = []

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.action).toBe('remove')
    expect(changes[0]!.cardName).toBe('Mox Pearl')
  })

  test('matches by cardId', () => {
    const oldEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '167',
        cardId: 5,
        section: 'Main',
      },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'cmr',
        collectorNumber: '472',
        cardId: 5,
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(0)
  })

  test('language joins the composite key: a hand-edited [ja] token is remove+add', () => {
    const oldEntries: CollectionEntry[] = [
      { name: 'Sol Ring', quantity: 1, set: 'c21', collectorNumber: '1', section: 'Main' },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '1',
        language: 'ja',
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes.map((c) => c.action).sort()).toEqual(['add', 'remove'])
    const add = changes.find((c) => c.action === 'add')!
    expect(add.action === 'add' && add.language).toBe('ja')
  })

  test('an explicit [en] token folds equal to a bare line (no change)', () => {
    const oldEntries: CollectionEntry[] = [
      { name: 'Sol Ring', quantity: 1, set: 'c21', collectorNumber: '1', section: 'Main' },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '1',
        language: 'en',
        section: 'Main',
      },
    ]

    expect(diffCollectionEntries(oldEntries, newEntries)).toHaveLength(0)
  })

  test('falls back to composite key without cardId', () => {
    const oldEntries: CollectionEntry[] = [
      { name: 'Sol Ring', quantity: 1, set: 'c21', collectorNumber: '167', section: 'Main' },
    ]
    const newEntries: CollectionEntry[] = [
      { name: 'Sol Ring', quantity: 1, set: 'c21', collectorNumber: '167', section: 'Main' },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(0)
  })

  test('treats different finishes as different entries', () => {
    const oldEntries: CollectionEntry[] = [
      {
        section: 'Main',
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '167',
        finish: 'nonfoil',
      },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '167',
        finish: 'foil',
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(2)
    const remove = changes.find((c) => c.action === 'remove')
    const add = changes.find((c) => c.action === 'add')
    expect(remove!.cardName).toBe('Sol Ring')
    expect(add!.cardName).toBe('Sol Ring')
  })

  test('detects finish changes by cardId', () => {
    const oldEntries: CollectionEntry[] = [
      {
        section: 'Main',
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '167',
        finish: 'nonfoil',
        cardId: 5,
      },
    ]
    const newEntries: CollectionEntry[] = [
      {
        section: 'Main',
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '167',
        finish: 'foil',
        cardId: 5,
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(1)
    expect(changes[0]!.action).toBe('set-finish')
    expect(changes[0]!.cardName).toBe('Sol Ring')
  })

  test('does not track quantity changes', () => {
    const oldEntries: CollectionEntry[] = [
      {
        name: 'Island',
        quantity: 2,
        set: 'lea',
        collectorNumber: '288',
        cardId: 6,
        section: 'Main',
      },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Island',
        quantity: 5,
        set: 'lea',
        collectorNumber: '288',
        cardId: 6,
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(0)
  })

  test('returns empty for identical collections', () => {
    const entries: CollectionEntry[] = [
      {
        name: 'Black Lotus',
        quantity: 1,
        set: 'lea',
        collectorNumber: '233',
        cardId: 1,
        section: 'Main',
      },
      {
        name: 'Mox Pearl',
        quantity: 1,
        set: 'lea',
        collectorNumber: '263',
        cardId: 2,
        section: 'Main',
      },
    ]

    const changes = diffCollectionEntries(entries, entries)
    expect(changes).toHaveLength(0)
  })
})

// ── Wanted list diffing ──────────────────────────────────────────────

describe('diffWantedEntries', () => {
  test('detects multiple adds and removes together', () => {
    const oldEntries: WantedListEntry[] = [
      { name: 'Force of Will', quantity: 1, cardId: 1, section: 'Main' },
      { name: 'Mana Drain', quantity: 1, cardId: 2, section: 'Main' },
    ]
    const newEntries: WantedListEntry[] = [
      { name: 'Force of Will', quantity: 1, cardId: 1, section: 'Main' },
      { name: 'Cyclonic Rift', quantity: 1, cardId: 3, section: 'Main' },
    ]

    const changes = diffWantedEntries(oldEntries, newEntries)
    expect(changes).toHaveLength(2)
    const remove = changes.find((c) => c.action === 'remove')
    const add = changes.find((c) => c.action === 'add')
    expect(remove!.cardName).toBe('Mana Drain')
    expect(add!.cardName).toBe('Cyclonic Rift')
  })

  test('detects quantity increases', () => {
    const oldEntries: WantedListEntry[] = [
      {
        name: 'Lightning Bolt',
        quantity: 1,
        set: 'lea',
        collectorNumber: '161',
        cardId: 5,
        section: 'Main',
      },
    ]
    const newEntries: WantedListEntry[] = [
      {
        name: 'Lightning Bolt',
        quantity: 3,
        set: 'lea',
        collectorNumber: '161',
        finish: 'foil',
        cardId: 5,
        section: 'Main',
      },
    ]

    const changes = diffWantedEntries(oldEntries, newEntries)
    const adds = changes.filter((c) => c.action === 'add')
    expect(adds).toHaveLength(2)
    expect(adds[0]!.cardName).toBe('Lightning Bolt')
    // Wanted diffing tracks finish as well as quantity, so the same edit that
    // added two copies also reports the printing turning foil — exactly once.
    const finishes = changes.filter((c) => c.action === 'set-finish')
    expect(finishes).toHaveLength(1)
    expect(finishes[0]).toMatchObject({ cardName: 'Lightning Bolt', finish: 'foil', cardId: 5 })
  })

  test('detects quantity decreases', () => {
    const oldEntries: WantedListEntry[] = [
      { name: 'Island', quantity: 4, cardId: 6, section: 'Main' },
    ]
    const newEntries: WantedListEntry[] = [
      { name: 'Island', quantity: 2, cardId: 6, section: 'Main' },
    ]

    const changes = diffWantedEntries(oldEntries, newEntries)
    const removes = changes.filter((c) => c.action === 'remove')
    expect(removes).toHaveLength(2)
    expect(removes[0]!.cardName).toBe('Island')
  })
})

describe('label changes are invisible to the diff (policy pin)', () => {
  test('entries differing only in labels produce zero changes', () => {
    // Labels stay out of the composite key and have no diff rule, exactly like
    // notes: a hand-edited [keep] token yields no changelog entry from
    // detect-changes. In-app edits record their own set-label events instead.
    const oldEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '263',
        cardId: 1,
        section: 'Main',
      },
    ]
    const newEntries: CollectionEntry[] = [
      {
        name: 'Sol Ring',
        quantity: 1,
        set: 'c21',
        collectorNumber: '263',
        labels: ['keep'],
        cardId: 1,
        section: 'Main',
      },
    ]
    expect(diffCollectionEntries(oldEntries, newEntries)).toHaveLength(0)
  })
})
