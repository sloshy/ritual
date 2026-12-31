import type { WornArt } from '../../src/changes/deck-changes'
import { describe, test, expect } from 'bun:test'
import {
  applyAddToStaged,
  applyRemoveFromStaged,
  applyRemoveIncomingFromStaged,
  arrivingCopyOf,
  movingLabels,
  loadStagedOrThrow,
  type StagedFile,
} from '../../src/list/move-staging'
import type { ArrivingCopy, PhysicalCard } from '../../src/list/move-staging'
import type { DeckData } from '../../src/list/deck'
import type { Card } from '../../src/card/card'
import { scratchListPath } from '../test-utils'
import path from 'node:path'
import { commitStagedCategoryPrunes, stagedCardNames } from '../../src/list/move-staging'
import {
  categoriesHashPath,
  categoriesSidecarPath,
  loadCardCategories,
  saveCardCategories,
  type CardCategoriesRecord,
} from '../../src/list/card-categories-sidecar'
import { categoriesOf, categoriesRecord } from '../helpers/card-categories'
import { bindWorkspace } from '../helpers/workspace'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

function deckStaged(deck: DeckData, art: readonly [number, WornArt][] = []): StagedFile {
  return { kind: 'deck', data: { deck, frontMatter: {} }, art: new Map(art) }
}

function physicalCard(name: string, extra?: Partial<PhysicalCard>): PhysicalCard {
  return {
    key: name,
    name,
    section: 'Main',
    listEntry: { ref: { type: 'deck', name: 'Test' }, filePath: 'Test.md' },
    ...extra,
  }
}

/** The copy a physical card makes arriving in a staged list (its effective labels carried). */
function arriving(name: string, extra?: Partial<PhysicalCard>, art?: WornArt): ArrivingCopy {
  return arrivingCopyOf(physicalCard(name, extra), art)
}

describe('applyRemoveFromStaged (text) line matching', () => {
  test('a card ID is authoritative: an ID miss never falls back to the name match', () => {
    // Two lines share name/set/collector and differ only in finish. Removing
    // the foil copy (&2) must not touch the nonfoil line (&1).
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# finishes\n\n## Main\n- Sol Ring (C19:221) &1\n- Sol Ring (C19:221) [foil] &2\n',
    }
    const removed = applyRemoveFromStaged(
      staged,
      physicalCard('Sol Ring', {
        set: 'c19',
        collectorNumber: '221',
        finish: 'foil',
        cardId: 2,
      }),
    )
    expect(removed).toBe(true)
    expect(staged).toEqual({
      kind: 'text',
      type: 'collection',
      content: '# finishes\n\n## Main\n- Sol Ring (C19:221) &1\n',
    })
  })

  test('an ID that went to another card since the pick removes nothing', () => {
    const text: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Mana Crypt (2XM:270) &1\n- Sol Ring (LEA:270) &2\n',
    }
    const before = text.content
    const picked = { set: 'c19', collectorNumber: '221' }
    expect(applyRemoveFromStaged(text, physicalCard('Sol Ring', { ...picked, cardId: 1 }))).toBe(
      false,
    )
    // The same name in another printing is another card too.
    expect(applyRemoveFromStaged(text, physicalCard('Sol Ring', { ...picked, cardId: 2 }))).toBe(
      false,
    )
    expect(text.content).toBe(before)
  })

  test('a card ID present in the source but missing from the file removes nothing', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (C19:221) &1\n',
    }
    const removed = applyRemoveFromStaged(
      staged,
      physicalCard('Sol Ring', { set: 'c19', collectorNumber: '221', cardId: 9 }),
    )
    expect(removed).toBe(false)
    expect(staged.kind === 'text' && staged.content).toContain('- Sol Ring (C19:221) &1')
  })

  test('without an ID, the name match narrows by set and collector number', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (C19:221)\n- Sol Ring (LEA:270)\n',
    }
    const removed = applyRemoveFromStaged(
      staged,
      physicalCard('Sol Ring', { set: 'lea', collectorNumber: '270' }),
    )
    expect(removed).toBe(true)
    expect(staged.kind === 'text' && staged.content).toContain('- Sol Ring (C19:221)')
    expect(staged.kind === 'text' && staged.content).not.toContain('- Sol Ring (LEA:270)')
  })
})

describe('applyAddToStaged label handling', () => {
  test('a deck destination keeps only the labels a deck line can express', () => {
    const deck: DeckData = { name: 'Test', sections: [{ name: 'Main', cards: [] }] }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Sol Ring', { labels: ['proxy'] }), 'deck')
    applyAddToStaged(staged, arriving('Mana Crypt', { labels: ['sale', 'trade'] }), 'deck')

    const cards = deck.sections[0]!.cards
    expect(cards.find((c) => c.name === 'Sol Ring')!.labels).toEqual(['proxy'])
    expect(cards.find((c) => c.name === 'Mana Crypt')!.labels).toBeUndefined()
  })

  test('a moved proxy never merges onto the deck line holding the real copies', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 2, name: 'Sol Ring', set: 'lea', collectorNumber: '270', cardId: 1 }],
        },
      ],
    }
    const staged = deckStaged(deck)
    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'lea', collectorNumber: '270', labels: ['proxy'] }),
      'deck',
    )
    expect(result.merged).toBe(false)
    expect(deck.sections[0]!.cards).toHaveLength(2)
    expect(deck.sections[0]!.cards[1]).toMatchObject({ quantity: 1, labels: ['proxy'] })
  })

  test('a moved copy whose override the deck drops merges onto the plain line', () => {
    // `sale` cannot be written on a deck line, so the moved copy arrives
    // unlabeled — and unlabeled is exactly what the existing line is.
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', set: 'lea', collectorNumber: '270', cardId: 1 }],
        },
      ],
    }
    const staged = deckStaged(deck)
    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'lea', collectorNumber: '270', labels: ['sale'] }),
      'deck',
    )
    expect(result).toMatchObject({ merged: true, cardId: 1 })
    expect(deck.sections[0]!.cards).toHaveLength(1)
    expect(deck.sections[0]!.cards[0]!.quantity).toBe(2)
  })

  test('a collection destination keeps the whole override', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# Binder\n\n- Mox Pearl (LEA:265) &1\n',
    }
    applyAddToStaged(
      staged,
      arriving('Sol Ring', {
        set: 'c19',
        collectorNumber: '221',
        labels: ['sale', 'trade'],
      }),
      'collection',
    )
    expect(staged.kind === 'text' && staged.content).toContain(
      '- Sol Ring (C19:221) [sale,trade] &2',
    )
  })
})

describe('applyAddToStaged with inherited labels and destination defaults', () => {
  test('a copy carries its effective labels: the line’s override, else its list’s default', () => {
    expect(movingLabels(physicalCard('Sol Ring', { listLabels: ['proxy'] }))).toEqual(['proxy'])
    expect(
      movingLabels(physicalCard('Sol Ring', { labels: ['keep'], listLabels: ['sale'] })),
    ).toEqual(['keep'])
  })

  test('a card that only inherited `proxy` stays a proxy in a collection without that default', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# Binder\n\n- Mox Pearl (LEA:265) &1\n',
    }
    applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'c19', collectorNumber: '221', listLabels: ['proxy'] }),
      'collection',
    )
    expect(staged.kind === 'text' && staged.content).toContain('- Sol Ring (C19:221) [proxy] &2')
  })

  test('labels equal to the destination’s own default are inherited, not restated', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '---\nlabels: [sale]\n---\n# Binder\n\n- Mox Pearl (LEA:265) &1\n',
    }
    applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'c19', collectorNumber: '221', labels: ['sale'] }),
      'collection',
    )
    applyAddToStaged(
      staged,
      arriving('Black Lotus', { set: 'lea', collectorNumber: '232', labels: ['trade'] }),
      'collection',
    )
    const content = staged.kind === 'text' ? staged.content : ''
    expect(content).toContain('- Sol Ring (C19:221) &2')
    expect(content).toContain('- Black Lotus (LEA:232) [trade] &3')
  })

  test('a proxy arriving in a proxy-default deck merges onto its override-less line', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', set: 'lea', collectorNumber: '270', cardId: 1 }],
        },
      ],
    }
    const staged: StagedFile = {
      kind: 'deck',
      art: new Map(),
      data: { deck, frontMatter: { labels: ['proxy'] } },
    }
    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'lea', collectorNumber: '270', labels: ['proxy'] }),
      'deck',
    )
    expect(result).toMatchObject({ merged: true, cardId: 1 })
    expect(deck.sections[0]!.cards[0]!.labels).toBeUndefined()
  })

  test('a wanted destination keeps the note but no labels', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'wanted',
      content: '# Wishlist\n\n- Brainstorm &1\n',
    }
    applyAddToStaged(
      staged,
      arriving('Lightning Bolt', {
        set: 'lea',
        collectorNumber: '161',
        labels: ['sale', 'trade'],
        note: 'mint',
      }),
      'wanted',
    )
    // (The wanted grammar has no label token, so only the note can show.)
    expect(staged.kind === 'text' && staged.content).toContain(
      '- Lightning Bolt (LEA:161) {mint} &2',
    )
  })

  test('a copy naming a section merges within that section only; naming none, in any', () => {
    const deck = (): DeckData => ({
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', set: 'lea', collectorNumber: '270', cardId: 1 }],
        },
        { name: 'Sideboard', cards: [] },
      ],
    })
    const ring = arriving('Sol Ring', { set: 'lea', collectorNumber: '270' })
    const scoped = deckStaged(deck())
    expect(applyAddToStaged(scoped, ring, 'deck', 'Sideboard')).toMatchObject({ merged: false })
    const unscoped = deckStaged(deck())
    expect(applyAddToStaged(unscoped, ring, 'deck')).toMatchObject({ merged: true, cardId: 1 })
  })

  test('a line with a redundant `[proxy]` in a proxy-default deck absorbs an arriving proxy', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [
            {
              quantity: 1,
              name: 'Sol Ring',
              set: 'lea',
              collectorNumber: '270',
              labels: ['proxy'],
              cardId: 1,
            },
          ],
        },
      ],
    }
    const staged: StagedFile = {
      kind: 'deck',
      art: new Map(),
      data: { deck, frontMatter: { labels: ['proxy'] } },
    }
    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { set: 'lea', collectorNumber: '270', labels: ['proxy'] }),
      'deck',
    )
    expect(result).toMatchObject({ merged: true, cardId: 1 })
  })
})

describe('applyAddToStaged (deck) ID allocation', () => {
  test('reuses the smallest released ID gap instead of taking the next-highest', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Sol Ring', cardId: 1 },
            { quantity: 1, name: 'Mana Crypt', cardId: 3 }, // gap at 2
          ],
        },
      ],
    }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck')
    expect(deck.sections[0]!.cards.find((c) => c.name === 'Lightning Bolt')!.cardId).toBe(2)

    // The deck now holds [1, 2, 3]; the next add falls through to 4.
    applyAddToStaged(staged, arriving('Counterspell'), 'deck')
    expect(deck.sections[0]!.cards.find((c) => c.name === 'Counterspell')!.cardId).toBe(4)
  })

  test('merges into an identical existing line without allocating a new ID', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 1 }],
        },
      ],
    }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Sol Ring', { set: 'c21', collectorNumber: '167' }), 'deck')

    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(1)
    expect(main[0]!.quantity).toBe(2)
    expect(main[0]!.cardId).toBe(1)
  })
})

describe('applyAddToStaged (deck) finish and condition identity', () => {
  const printing: Pick<PhysicalCard, 'set' | 'collectorNumber'> = {
    set: 'c21',
    collectorNumber: '167',
  }

  function solRingDeck(line?: Partial<Card>): DeckData {
    return {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', ...printing, cardId: 1, ...line }],
        },
      ],
    }
  }

  test('a foil copy never merges onto the nonfoil line of the same printing', () => {
    const deck = solRingDeck()
    const staged = deckStaged(deck)

    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { ...printing, finish: 'foil' }),
      'deck',
    )

    expect(result.merged).toBe(false)
    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(2)
    expect(main[0]!.quantity).toBe(1)
    // bun's toEqual ignores undefined-valued keys — assert the bare line
    // explicitly stayed bare.
    expect(main[0]!.finish).toBeUndefined()
    expect(main[1]).toMatchObject({ quantity: 1, finish: 'foil', cardId: 2 })
  })

  test('an LP copy never merges onto the NM line of the same printing', () => {
    const deck = solRingDeck()
    const staged = deckStaged(deck)

    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { ...printing, condition: 'LP' }),
      'deck',
    )

    expect(result.merged).toBe(false)
    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(2)
    expect(main[0]!.quantity).toBe(1)
    expect(main[0]!.condition).toBeUndefined()
    expect(main[1]).toMatchObject({ quantity: 1, condition: 'LP', cardId: 2 })
  })

  test('the same finish and condition still merge', () => {
    const deck = solRingDeck({ finish: 'foil', condition: 'LP' })
    const staged = deckStaged(deck)

    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { ...printing, finish: 'foil', condition: 'LP' }),
      'deck',
    )

    expect(result).toMatchObject({ merged: true, cardId: 1 })
    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(1)
    expect(main[0]!.quantity).toBe(2)
  })

  test('a copy stating the bare-line defaults still merges onto the bare line', () => {
    // The site path: `printingForMove` carries the baked, `displayFinish`-resolved
    // finish, so an ordinary copy arrives as an explicit `nonfoil`/`NM`/`en` and
    // must land ON the bare line, not beside it.
    const deck = solRingDeck()
    const staged = deckStaged(deck)

    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { ...printing, finish: 'nonfoil', condition: 'NM', language: 'en' }),
      'deck',
    )

    expect(result).toMatchObject({ merged: true, cardId: 1 })
    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(1)
    expect(main[0]!.quantity).toBe(2)
    expect(main[0]!.finish).toBeUndefined()
    expect(main[0]!.condition).toBeUndefined()
    expect(main[0]!.language).toBeUndefined()
  })

  test('a [ja] copy never merges onto the English line of the same printing', () => {
    const deck = solRingDeck()
    const staged = deckStaged(deck)

    const result = applyAddToStaged(
      staged,
      arriving('Sol Ring', { ...printing, language: 'ja' }),
      'deck',
    )

    expect(result.merged).toBe(false)
    const main = deck.sections[0]!.cards
    expect(main).toHaveLength(2)
    expect(main[0]!.quantity).toBe(1)
    expect(main[0]!.language).toBeUndefined()
    expect(main[1]).toMatchObject({ quantity: 1, language: 'ja', cardId: 2 })
  })
})

describe('applyRemoveFromStaged (deck) emptied sections', () => {
  // Like any other removal (deck-changes `remove`): the section stays, and the
  // serializer decides which empty sections reach the file.
  test('removing the last card leaves its section, empty, beside a bare kept header', () => {
    const deck: DeckData = {
      name: 'Burn',
      sections: [
        { name: 'Main', cards: [{ name: 'Sol Ring', quantity: 1, cardId: 1 }] },
        { name: 'Sideboard', cards: [] },
      ],
    }
    const staged = deckStaged(deck)
    expect(applyRemoveFromStaged(staged, physicalCard('Sol Ring', { cardId: 1 }))).toBe(true)
    expect(deck.sections.map((s) => [s.name, s.cards.length])).toEqual([
      ['Main', 0],
      ['Sideboard', 0],
    ])
  })
})

describe('applyAddToStaged (deck) section targeting', () => {
  function twoSectionDeck(): DeckData {
    return {
      name: 'Test',
      sections: [
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
        { name: 'Sideboard', cards: [{ quantity: 1, name: 'Duress', cardId: 2 }] },
      ],
    }
  }

  test('adds to the exactly-named section when it exists', () => {
    const deck = twoSectionDeck()
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck', 'Sideboard')

    const sideboard = deck.sections.find((s) => s.name === 'Sideboard')!
    expect(sideboard.cards.map((c) => c.name)).toContain('Lightning Bolt')
    expect(deck.sections.find((s) => s.name === 'Main')!.cards).toHaveLength(1)
  })

  test('a case-different section name lands in the deck’s own section', () => {
    const deck = twoSectionDeck()
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck', 'sideboard')

    expect(deck.sections.map((s) => s.name)).toEqual(['Main', 'Sideboard'])
    expect(deck.sections.find((s) => s.name === 'Sideboard')!.cards.map((c) => c.name)).toContain(
      'Lightning Bolt',
    )
  })

  test('creates the section when missing', () => {
    const deck = twoSectionDeck()
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck', 'Maybeboard')

    const created = deck.sections.find((s) => s.name === 'Maybeboard')
    expect(created).toBeDefined()
    expect(created!.cards.map((c) => c.name)).toEqual(['Lightning Bolt'])
  })

  test('merges quantity within the targeted section only', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
        { name: 'Sideboard', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }] },
      ],
    }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Sol Ring'), 'deck', 'Sideboard')

    expect(deck.sections.find((s) => s.name === 'Main')!.cards[0]!.quantity).toBe(1)
    expect(deck.sections.find((s) => s.name === 'Sideboard')!.cards[0]!.quantity).toBe(2)
  })

  test('without a section, the default behavior is unchanged', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa, Praetors’ Voice', cardId: 1 }] },
        { name: 'Spells', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }] },
      ],
    }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck')

    // First non-commander/sideboard section receives the card.
    expect(deck.sections.find((s) => s.name === 'Spells')!.cards.map((c) => c.name)).toContain(
      'Lightning Bolt',
    )
  })

  test('without a section and no eligible section, Main is created', () => {
    const deck: DeckData = { name: 'Test', sections: [] }
    const staged = deckStaged(deck)

    applyAddToStaged(staged, arriving('Lightning Bolt'), 'deck')

    expect(deck.sections.map((s) => s.name)).toEqual(['Main'])
  })
})

describe('applyAddToStaged (deck) note and art identity', () => {
  const deckWithLine = (note?: string): DeckData => ({
    name: 'Test',
    sections: [{ name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', note, cardId: 1 }] }],
  })
  const lines = (staged: StagedFile): [number | undefined, number, string | undefined][] =>
    staged.kind === 'deck'
      ? staged.data.deck.sections[0]!.cards.map((c) => [c.cardId, c.quantity, c.note])
      : []

  test('a copy with another note takes a line of its own, note and all', () => {
    const staged = deckStaged(deckWithLine('keep me'))
    expect(
      applyAddToStaged(staged, arriving('Sol Ring', { note: 'incoming note' }), 'deck'),
    ).toEqual({ cardId: 2, merged: false })
    expect(lines(staged)).toEqual([
      [1, 1, 'keep me'],
      [2, 1, 'incoming note'],
    ])
  })

  test('a copy with the same note merges', () => {
    const staged = deckStaged(deckWithLine('same'))
    applyAddToStaged(staged, arriving('Sol Ring', { note: 'same' }), 'deck')
    expect(lines(staged)).toEqual([[1, 2, 'same']])
  })

  test('copies wearing one image share a line, apart from the plain one', () => {
    const staged = deckStaged(deckWithLine())
    const ref = { file: 'ring.png' }
    applyAddToStaged(staged, arriving('Sol Ring', {}, ref), 'deck')
    applyAddToStaged(staged, arriving('Sol Ring', {}, ref), 'deck')
    applyAddToStaged(staged, arriving('Sol Ring'), 'deck')
    expect(lines(staged)).toEqual([
      [1, 2, undefined],
      [2, 2, undefined],
    ])
  })

  test('a freed id leaves its art behind, so the next line on it is judged plain', () => {
    const staged = deckStaged(deckWithLine(), [[1, { file: 'ring.png' }]])
    applyRemoveFromStaged(staged, physicalCard('Sol Ring', { cardId: 1 }))
    applyAddToStaged(staged, arriving('Sol Ring'), 'deck')
    expect(applyAddToStaged(staged, arriving('Sol Ring'), 'deck')).toMatchObject({ merged: true })
  })
})

describe('applyRemoveIncomingFromStaged line matching', () => {
  // A wanted list: it is the flat type that holds a printing-less bullet
  // (`- Brainstorm &1`), which tier 3 of the incoming matcher exists for.
  const text = (): Extract<StagedFile, { kind: 'text' }> => ({
    kind: 'text',
    type: 'wanted',
    content:
      '# binder\n\n## Main\n- Brainstorm &1\n- Sol Ring (C21:263) &2\n- Sol Ring (C19:221) [foil] &3\n- Sol Ring (C19:221) [foil] &4\n- Bruce Banner (MUL:1) &5\n',
  })
  const foilCopy = { name: 'Sol Ring', set: 'c19', collectorNumber: '221', finish: 'foil' } as const

  test('without an id hint, a copy’s tags pick the line that carries them', () => {
    const file = text()
    file.content = file.content.replace('[foil] &4', '[foil] #Ramp &4')
    expect(applyRemoveIncomingFromStaged(file, { ...foilCopy, tags: ['Ramp'] })).toMatchObject({
      cardId: 4,
    })
    expect(file.content).toContain('[foil] &3')
    expect(file.content).not.toContain('#Ramp')
  })

  test('without an id hint, a copy’s labels prefer the line whose effective labels match', () => {
    // Whichever line comes first in the file, a `[proxy]` copy takes the proxy
    // line and a plain copy the real one.
    const content =
      '# binder\n\n## Main\n- Sol Ring (C19:221) &1\n- Sol Ring (C19:221) [proxy] &2\n'
    const copy = { name: 'Sol Ring', set: 'c19', collectorNumber: '221' } as const
    const proxyFile: StagedFile = { kind: 'text', type: 'collection', content }
    expect(applyRemoveIncomingFromStaged(proxyFile, { ...copy, labels: ['proxy'] })).toMatchObject({
      cardId: 2,
    })
    const plainFile: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (C19:221) [proxy] &2\n- Sol Ring (C19:221) &1\n',
    }
    expect(applyRemoveIncomingFromStaged(plainFile, copy)).toMatchObject({ cardId: 1 })
  })

  test('printing confidence outranks labels: an exact-printing proxy line beats a plain name-only one', () => {
    // A swap's move-to carries no labels and here a stale id; the plain line
    // matches its (empty) labels but pins no printing, so the exact printing
    // wins — the label preference only orders lines within a level.
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [
            {
              quantity: 1,
              name: 'Lightning Bolt',
              set: 'lea',
              collectorNumber: '161',
              labels: ['proxy'],
              cardId: 1,
            },
            { quantity: 1, name: 'Lightning Bolt', cardId: 2 },
          ],
        },
      ],
    }
    expect(
      applyRemoveIncomingFromStaged(deckStaged(deck), {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        cardId: 9,
      }),
    ).toMatchObject({ cardId: 1 })
  })

  test('a bare proxy line beats a `[foil]` real one for a proxy copy: finish tiers share a level', () => {
    const file: StagedFile = {
      kind: 'text',
      type: 'collection',
      content:
        '# binder\n\n## Main\n- Sol Ring (C19:221) [foil] &1\n- Sol Ring (C19:221) [proxy] &2\n',
    }
    expect(
      applyRemoveIncomingFromStaged(file, {
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
        finish: 'foil',
        labels: ['proxy'],
      }),
    ).toMatchObject({ cardId: 2 })
  })

  test('the preference reads effective labels: a bare line inherits the source’s default', () => {
    const file: StagedFile = {
      kind: 'text',
      type: 'collection',
      content:
        '---\nlabels: [proxy]\n---\n# binder\n\n## Main\n- Sol Ring (C19:221) [sale] &1\n- Sol Ring (C19:221) &2\n',
    }
    expect(
      applyRemoveIncomingFromStaged(file, {
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
        labels: ['proxy'],
      }),
    ).toMatchObject({ cardId: 2 })
  })

  test('labels are a preference, not a filter: a copy whose labels match no line still finds one', () => {
    const file: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (C19:221) [sale] &1\n',
    }
    expect(
      applyRemoveIncomingFromStaged(file, {
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
        labels: ['proxy'],
      }),
    ).toMatchObject({ cardId: 1 })
  })

  test('the removed line reports its label override and note, for the source-side move-from', () => {
    const file: Extract<StagedFile, { kind: 'text' }> = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (C19:221) [sale,trade] {mint} &2\n',
    }
    expect(
      applyRemoveIncomingFromStaged(file, { name: 'Sol Ring', set: 'c19', collectorNumber: '221' }),
    ).toMatchObject({ cardId: 2, labels: ['sale', 'trade'], note: 'mint' })

    const deck = deckStaged({
      name: 'Deck',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', labels: ['proxy'], note: 'home', cardId: 4 }],
        },
      ],
    })
    expect(applyRemoveIncomingFromStaged(deck, { name: 'Sol Ring', cardId: 4 })).toMatchObject({
      labels: ['proxy'],
      note: 'home',
    })
  })

  test('the source id hint picks among identical sibling lines; without it the first tuple match goes', () => {
    const hinted = text()
    expect(applyRemoveIncomingFromStaged(hinted, { ...foilCopy, cardId: 4 })).toMatchObject({
      cardId: 4,
    })
    expect(hinted.content).toContain('[foil] &3')
    expect(hinted.content).not.toContain('&4')

    const unhinted = text()
    expect(applyRemoveIncomingFromStaged(unhinted, foilCopy)).toMatchObject({ cardId: 3 })
    expect(unhinted.content).toContain('[foil] &4')
  })

  test('a bare line is the printing’s default finish: it matches a resolved foil event, tokened lines do not', () => {
    // A bare line pinning a foil-only printing arrives as `finish: 'foil'`
    // (the planner resolves the display finish); the id tier ignores finish
    // and the tuple tier treats a token-less line as any finish — after the
    // line whose token states the finish exactly.
    const bare =
      '# binder\n\n## Main\n- Jeweled Lotus (CMR:725) &1\n- Jeweled Lotus (CMR:725) [foil] &2\n'
    const hinted: Extract<StagedFile, { kind: 'text' }> = {
      kind: 'text',
      type: 'collection',
      content: bare,
    }
    expect(
      applyRemoveIncomingFromStaged(hinted, {
        name: 'Jeweled Lotus',
        set: 'cmr',
        collectorNumber: '725',
        finish: 'foil',
        cardId: 1,
      }),
    ).toMatchObject({ cardId: 1, finish: undefined })
    expect(hinted.content).toContain('[foil] &2')

    // Unhinted, the `[foil]` line is the exact copy and goes first; the bare
    // line is taken once no tokened line is left.
    const unhinted: Extract<StagedFile, { kind: 'text' }> = {
      kind: 'text',
      type: 'collection',
      content: bare,
    }
    const lotusFoil = {
      name: 'Jeweled Lotus',
      set: 'cmr',
      collectorNumber: '725',
      finish: 'foil',
    } as const
    expect(applyRemoveIncomingFromStaged(unhinted, lotusFoil)).toMatchObject({ cardId: 2 })
    expect(applyRemoveIncomingFromStaged(unhinted, lotusFoil)).toMatchObject({ cardId: 1 })

    // A tokened `[foil]` line is never taken for a nonfoil copy.
    const tokened: Extract<StagedFile, { kind: 'text' }> = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Jeweled Lotus (CMR:725) [foil] &2\n',
    }
    expect(
      applyRemoveIncomingFromStaged(tokened, {
        name: 'Jeweled Lotus',
        set: 'cmr',
        collectorNumber: '725',
        finish: 'nonfoil',
      }),
    ).toBeNull()
  })

  test('a tokened line with the exact finish outranks a bare line of the printing, whatever the file order', () => {
    const staged: Extract<StagedFile, { kind: 'text' }> = {
      kind: 'text',
      type: 'collection',
      content: '# binder\n\n## Main\n- Sol Ring (LEA:1) &3\n- Sol Ring (LEA:1) [foil] &4\n',
    }
    expect(
      applyRemoveIncomingFromStaged(staged, {
        name: 'Sol Ring',
        set: 'lea',
        collectorNumber: '1',
        finish: 'foil',
      }),
    ).toMatchObject({ cardId: 4, finish: 'foil' })
    expect(staged.content).toContain('(LEA:1) &3')
    expect(staged.content).not.toContain('&4')
  })

  test('a stale id never overrides the printing: the exact tuple is matched instead', () => {
    const staged = text()
    // &2 pins another printing now (C21:263); the copy is found by its tuple
    // and the stale line is left alone.
    expect(applyRemoveIncomingFromStaged(staged, { ...foilCopy, cardId: 2 })).toMatchObject({
      cardId: 3,
    })
    expect(staged.content).toContain('(C21:263) &2')
  })

  test('a printing the list does not hold is refused rather than swapped for a sibling', () => {
    const staged = text()
    expect(
      applyRemoveIncomingFromStaged(staged, { name: 'Sol Ring', set: 'lea', collectorNumber: '1' }),
    ).toBeNull()
    expect(staged.content).toBe(text().content)
  })

  test('a printing-less line is taken by an event that carries the printing chosen on the way in', () => {
    const staged = text()
    expect(
      applyRemoveIncomingFromStaged(staged, {
        name: 'Brainstorm',
        set: 'ice',
        collectorNumber: '64',
      }),
    ).toMatchObject({ cardId: 1, set: undefined })
    expect(staged.content).not.toContain('Brainstorm')
  })

  test('names match by front face, folded, and the removed line reports its own spelling', () => {
    const staged = text()
    expect(
      applyRemoveIncomingFromStaged(staged, {
        name: 'Bruce Banner // The Incredible Hulk',
        set: 'mul',
        collectorNumber: '1',
      }),
    ).toEqual({
      name: 'Bruce Banner',
      cardId: 5,
      set: 'mul',
      collectorNumber: '1',
      finish: undefined,
      condition: undefined,
      language: undefined,
    })
  })

  test('deck lines: the same tiers, and a copy leaves without releasing the line’s id', () => {
    const staged = deckStaged({
      name: 'Test',
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Sol Ring', cardId: 1 },
            { quantity: 2, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 4 },
          ],
        },
      ],
    })
    const cards = (): { quantity: number; cardId?: number }[] =>
      staged.kind === 'deck' ? staged.data.deck.sections[0]!.cards : []
    // Exact printing (tier 2) decrements the pinned line and keeps &4.
    expect(
      applyRemoveIncomingFromStaged(staged, {
        name: 'Sol Ring',
        set: 'c19',
        collectorNumber: '221',
      }),
    ).toMatchObject({ cardId: 4 })
    expect(cards()).toMatchObject([{ cardId: 1 }, { quantity: 1, cardId: 4 }])
    // A printing the deck does not hold falls to the printing-less line (tier 3), never to &4.
    expect(
      applyRemoveIncomingFromStaged(staged, { name: 'Sol Ring', set: 'lea', collectorNumber: '1' }),
    ).toMatchObject({ cardId: 1 })
    expect(cards()).toMatchObject([{ quantity: 1, cardId: 4 }])
    // No printing on the event at all: any line of that name (tier 4), then nothing left.
    expect(applyRemoveIncomingFromStaged(staged, { name: 'Sol Ring' })).toMatchObject({ cardId: 4 })
    expect(applyRemoveIncomingFromStaged(staged, { name: 'Sol Ring' })).toBeNull()
  })
})

describe('loadStagedOrThrow', () => {
  test('a missing list throws with the caller’s missing-file wording, naming the file', async () => {
    const filePath = scratchListPath('absent-binder.md')
    await expect(
      loadStagedOrThrow(
        diskFiles,
        { ref: { type: 'collection', name: 'Binder' }, filePath },
        {
          missingKey: 'domain.list.move.abortDestinationMissing',
          abortKey: 'domain.list.move.abortMove',
        },
      ),
    ).rejects.toThrow(`Destination file not found, aborting move: ${filePath}`)
  })

  test('the remove pair words a missing deck as a removal abort', async () => {
    const filePath = scratchListPath('absent-deck.md')
    await expect(
      loadStagedOrThrow(
        diskFiles,
        { ref: { type: 'deck', name: 'Deck' }, filePath },
        {
          missingKey: 'domain.list.move.abortRemoveSourceUnreadable',
          abortKey: 'domain.list.move.abortRemove',
        },
      ),
    ).rejects.toThrow(`Source file not readable, aborting remove: ${filePath}`)
  })
})

describe('stagedCardNames', () => {
  test('a staged deck reports every section, folded, and is always complete', () => {
    const staged = deckStaged({
      name: 'Test',
      sections: [
        { name: 'Commander', cards: [{ name: 'Winota, Joiner of Forces', quantity: 1 }] },
        {
          name: 'Main',
          cards: [
            { name: 'Sol Ring', quantity: 2 },
            { name: 'Rhystic Study', quantity: 1 },
          ],
        },
      ],
    })
    expect(stagedCardNames(staged)).toEqual({
      names: new Set(['winota, joiner of forces', 'sol ring', 'rhystic study']),
      complete: true,
    })
  })

  test('a flat list reads its bullets and ignores front matter and fenced blocks', () => {
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: [
        '---',
        'labels:',
        '  - keep',
        '---',
        '',
        '# Binder',
        '',
        '## Main',
        '- Sol Ring (C19:221) &1',
        '',
        '```',
        '- Black Lotus (LEA:233) &99',
        '```',
        '',
        '- Rhystic Study (C18:59) &2',
        '',
      ].join('\n'),
    }
    expect(stagedCardNames(staged)).toEqual({
      names: new Set(['sol ring', 'rhystic study']),
      complete: true,
    })
  })

  test('an unreadable bullet reports complete: false, with the names it could read', () => {
    // The asymmetry that makes the gate necessary: the move only has to FIND one
    // line, but pruning needs EVERY name — a bullet the grammar cannot read
    // holds a card the list still has.
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# Binder\n\n## Main\n- Sol Ring (C19:221) &1\n- ((not a card line))\n',
    }
    expect(stagedCardNames(staged)).toEqual({ names: new Set(['sol ring']), complete: false })
  })

  test('a tab-bulleted line is a card line, not an unreadable one', async () => {
    // The candidate rule is the grammar's own (`CARD_LINE_BULLET_RE`, `-\s+`).
    // A scanner that demanded `"- "` would call this line prose, leave its name
    // out of `names`, and — worse — still report `complete: true`, so the prune
    // would drop a card the list still holds.
    const staged: StagedFile = {
      kind: 'text',
      type: 'collection',
      content: '# Binder\n\n## Main\n-\tSol Ring (C19:221) &1\n',
    }
    expect(stagedCardNames(staged)).toEqual({ names: new Set(['sol ring']), complete: true })

    const ws = await bindWorkspace()
    try {
      const listFilePath = path.join(ws.dir, 'collections', 'Binder.md')
      await saveCardCategories(
        directFiles,
        listFilePath,
        categoriesRecord(['Ramp'], { 'Sol Ring': ['Ramp'] }),
      )
      const result = await commitStagedCategoryPrunes(directFiles, [
        [listFilePath, staged] as const,
      ])
      expect(result.pruned).toEqual([])
      const loaded = await loadCardCategories(diskFiles, listFilePath)
      expect(loaded.ok && categoriesOf(loaded.categories)).toEqual({ 'Sol Ring': ['Ramp'] })
    } finally {
      await ws.dispose()
    }
  })
})

describe('commitStagedCategoryPrunes', () => {
  const listFile = (dir: string): string => path.join(dir, 'collections', 'Binder.md')

  async function seedSidecar(dir: string, record: CardCategoriesRecord): Promise<void> {
    await saveCardCategories(directFiles, listFile(dir), record)
  }

  test('a name the staged file no longer holds loses its entry', async () => {
    const ws = await bindWorkspace()
    try {
      await seedSidecar(
        ws.dir,
        categoriesRecord(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'], 'Rhystic Study': ['Draw'] }),
      )
      const staged: StagedFile = {
        kind: 'text',
        type: 'collection',
        content: '# Binder\n\n## Main\n- Sol Ring (C19:221) &1\n',
      }
      const result = await commitStagedCategoryPrunes(directFiles, [
        [listFile(ws.dir), staged] as const,
      ])
      expect(result.writtenFiles).toEqual([
        categoriesSidecarPath(listFile(ws.dir)),
        categoriesHashPath(listFile(ws.dir)),
      ])
      // The dropped assignment is reported, not swallowed: `ritual move` warns
      // it and the move/remove routes carry it as `prunedCategories`.
      expect(result.pruned).toEqual(['Rhystic Study'])
      const loaded = await loadCardCategories(diskFiles, listFile(ws.dir))
      expect(loaded.ok && categoriesOf(loaded.categories)).toEqual({ 'Sol Ring': ['Ramp'] })
    } finally {
      await ws.dispose()
    }
  })

  test('a file with an unreadable bullet is skipped entirely — nothing pruned, nothing written', async () => {
    const ws = await bindWorkspace()
    try {
      const record = categoriesRecord(['Ramp', 'Draw'], {
        'Sol Ring': ['Ramp'],
        'Rhystic Study': ['Draw'],
      })
      await seedSidecar(ws.dir, record)
      const staged: StagedFile = {
        kind: 'text',
        type: 'collection',
        content: '# Binder\n\n## Main\n- Sol Ring (C19:221) &1\n- ((not a card line))\n',
      }
      const result = await commitStagedCategoryPrunes(directFiles, [
        [listFile(ws.dir), staged] as const,
      ])
      expect(result).toEqual({ writtenFiles: [], pruned: [] })
      const loaded = await loadCardCategories(diskFiles, listFile(ws.dir))
      // Rhystic Study's assignment survives: the unreadable bullet may well be it.
      expect(loaded.ok && categoriesOf(loaded.categories)).toEqual(categoriesOf(record))
    } finally {
      await ws.dispose()
    }
  })
})
