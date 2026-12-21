import type { CopyGrowth } from '../../src/deck-sync/diff'
import { NO_LANDING_ART } from '../../src/changes/deck-changes'
import type { DeckLandingOptions } from '../../src/changes/deck-changes'
import { describe, test, expect } from 'bun:test'
import {
  diffDeckCards,
  diffToChangeEvents,
  buildCardIdResolver,
  applyDownloadDiff,
  filterDeckDiff,
  syncDeckFormat,
  type DeckDiff,
  type CardIdResolver,
  type CardSummary,
  type QuantityChange,
} from '../../src/deck-sync/diff'
import { normalizeBoard } from '../../src/list/deck-format'
import { assignMissingDeckCardIds } from '../../src/card/card-id'
import { serializeDeckToMarkdown } from '../../src/list/deck-file'
import type { AddChange, RemoveChange } from '../../src/changes/change-event'
import type { Card } from '../../src/card/card'
import type { DeckData, DeckSection } from '../../src/list/deck'

/** No deck-level default labels. */
const NO_LABELS: DeckLandingOptions = { listLabels: undefined, art: NO_LANDING_ART }

/**
 * A name-keyed diff (the shape a sync without `--sync-printings` produces),
 * carrying only the entries a test cares about. The printing-keyed half is
 * covered in `deck-sync-printings.test.ts`.
 */
function deckDiff(partial: Partial<DeckDiff> = {}): DeckDiff {
  return {
    byPrinting: false,
    added: [],
    removed: [],
    quantityChanged: [],
    printingUpdates: [],
    boardMoves: [],
    unaligned: [],
    ...partial,
  }
}

// ── normalizeBoard ────────────────────────────────────────────────────

describe('normalizeBoard', () => {
  test('maps known section headers to canonical boards', () => {
    expect(normalizeBoard('Commander')).toBe('Commander')
    expect(normalizeBoard('Main')).toBe('Main')
    expect(normalizeBoard('Sideboard')).toBe('Sideboard')
    expect(normalizeBoard('Maybeboard')).toBe('Maybeboard')
  })

  test('is case-insensitive and exact — a name that only mentions a board is Main', () => {
    expect(normalizeBoard('maybeboard')).toBe('Maybeboard')
    expect(normalizeBoard('Custom Maybeboard Pile')).toBe('Main')
  })

  test('folds token/extra sections into Maybeboard', () => {
    // Reuses deck-format's isExtraSection, which groups tokens with the maybeboard.
    expect(normalizeBoard('Tokens')).toBe('Maybeboard')
    expect(normalizeBoard('Token')).toBe('Maybeboard')
    expect(normalizeBoard('Token Generators')).toBe('Main')
  })

  test('treats unknown / custom headers as the main board', () => {
    expect(normalizeBoard('Ramp')).toBe('Main')
    expect(normalizeBoard('Removal')).toBe('Main')
  })
})

// ── diffDeckCards ───────────────────────────────────────────────────

describe('diffDeckCards', () => {
  test('detects added cards', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    ]
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Sol Ring' },
          { quantity: 1, name: 'Lightning Bolt' },
        ],
      },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.added).toHaveLength(1)
    expect(diff.added[0]!.name).toBe('Lightning Bolt')
    expect(diff.added[0]!.board).toBe('Main')
    expect(diff.removed).toHaveLength(0)
    expect(diff.quantityChanged).toHaveLength(0)
  })

  test('detects removed cards', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Sol Ring' },
          { quantity: 1, name: 'Lightning Bolt' },
        ],
      },
    ]
    const newSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.removed).toHaveLength(1)
    expect(diff.removed[0]!.name).toBe('Lightning Bolt')
    expect(diff.added).toHaveLength(0)
  })

  test('detects quantity changes', () => {
    const oldSections: DeckSection[] = [{ name: 'Main', cards: [{ quantity: 2, name: 'Island' }] }]
    const newSections: DeckSection[] = [{ name: 'Main', cards: [{ quantity: 4, name: 'Island' }] }]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.quantityChanged).toHaveLength(1)
    expect(diff.quantityChanged[0]!.oldQty).toBe(2)
    expect(diff.quantityChanged[0]!.newQty).toBe(4)
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
  })

  test('no changes when decks are identical', () => {
    const sections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
      { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa' }] },
    ]
    const diff = diffDeckCards(sections, sections)
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
    expect(diff.quantityChanged).toHaveLength(0)
  })

  test('matches cards case-insensitively', () => {
    const oldSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'sol ring' }] },
    ]
    const newSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
    expect(diff.quantityChanged).toHaveLength(0)
  })

  test('handles mixed adds, removes, and quantity changes', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 3, name: 'Island' },
          { quantity: 1, name: 'Mountain' },
        ],
      },
    ]
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Island' },
          { quantity: 1, name: 'Forest' },
        ],
      },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.added).toHaveLength(1)
    expect(diff.added[0]!.name).toBe('Forest')
    expect(diff.removed).toHaveLength(1)
    expect(diff.removed[0]!.name).toBe('Mountain')
    expect(diff.quantityChanged).toHaveLength(1)
    expect(diff.quantityChanged[0]!.name).toBe('Island')
    expect(diff.quantityChanged[0]!.oldQty).toBe(3)
    expect(diff.quantityChanged[0]!.newQty).toBe(1)
  })

  test('leaves a card whose printings differ alone, reporting the mismatch instead', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167' }],
      },
    ]
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 1, name: 'Sol Ring', set: 'mrd', collectorNumber: '217' }],
      },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.added).toHaveLength(0)
    expect(diff.removed).toHaveLength(0)
    expect(diff.quantityChanged).toHaveLength(0)
    // One holding each side: re-pinning is `--sync-printings`' business, and
    // nothing has to be added or removed, so this is not a mismatch either.
    expect(diff.unaligned).toEqual([])
  })

  test('reports a card the two sides hold at printings that cannot be squared up', () => {
    const oldSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [{ quantity: 2, name: 'Sol Ring', set: 'c21', collectorNumber: '167' }],
      },
    ]
    const newSections: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167' },
          { quantity: 1, name: 'Sol Ring', set: 'mrd', collectorNumber: '217' },
        ],
      },
    ]
    const diff = diffDeckCards(oldSections, newSections)
    expect(diff.unaligned).toEqual([{ name: 'Sol Ring', board: 'Main' }])
    // Reported, not acted on: reconciling it would mean adding a copy.
    expect(diff.added).toHaveLength(0)
    expect(diff.quantityChanged).toHaveLength(0)
  })

  test('treats the same card in different boards as distinct', () => {
    // Card sits in the Maybeboard remotely but nowhere locally.
    const localSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    ]
    const remoteSections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
      { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Cavern-Hoard Dragon' }] },
    ]
    const diff = diffDeckCards(localSections, remoteSections)
    expect(diff.added).toHaveLength(1)
    expect(diff.added[0]!.name).toBe('Cavern-Hoard Dragon')
    expect(diff.added[0]!.board).toBe('Maybeboard')
    expect(diff.removed).toHaveLength(0)
  })
})

// ── diffToChangeEvents ───────────────────────────────────────────────

describe('diffToChangeEvents', () => {
  test('creates add events for added cards', () => {
    const diff = deckDiff({
      added: [{ name: 'Sol Ring', totalQuantity: 2, board: 'Main' }],
    })
    const events = diffToChangeEvents(diff)
    expect(events).toHaveLength(2)
    expect(events[0]!.action).toBe('add')
    expect(events[0]!.cardName).toBe('Sol Ring')
    expect(events[1]!.action).toBe('add')
  })

  test('creates remove events for removed cards', () => {
    const diff = deckDiff({
      removed: [{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Main' }],
    })
    const events = diffToChangeEvents(diff)
    expect(events).toHaveLength(1)
    expect(events[0]!.action).toBe('remove')
    expect(events[0]!.cardName).toBe('Lightning Bolt')
  })

  test('creates add events for quantity increases', () => {
    const diff = deckDiff({
      quantityChanged: [{ name: 'Island', oldQty: 2, newQty: 4, board: 'Main' }],
    })
    const events = diffToChangeEvents(diff)
    expect(events).toHaveLength(2)
    expect(events.every((e) => e.action === 'add')).toBe(true)
  })

  test('creates remove events for quantity decreases', () => {
    const diff = deckDiff({
      quantityChanged: [{ name: 'Island', oldQty: 4, newQty: 2, board: 'Main' }],
    })
    const events = diffToChangeEvents(diff)
    expect(events).toHaveLength(2)
    expect(events.every((e) => e.action === 'remove')).toBe(true)
  })

  test('propagates the board onto change events', () => {
    const diff = deckDiff({
      added: [{ name: 'Cavern-Hoard Dragon', totalQuantity: 1, board: 'Maybeboard' }],
      removed: [{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Sideboard' }],
    })
    const events = diffToChangeEvents(diff)
    const add = events.find((e): e is AddChange => e.action === 'add')!
    const remove = events.find((e): e is RemoveChange => e.action === 'remove')!
    expect(add.board).toBe('Maybeboard')
    expect(remove.board).toBe('Sideboard')
  })

  test('propagates the board onto quantity-change events', () => {
    const diff = deckDiff({
      quantityChanged: [
        { name: 'Island', oldQty: 1, newQty: 2, board: 'Sideboard' },
        { name: 'Forest', oldQty: 3, newQty: 1, board: 'Maybeboard' },
      ],
    })
    // quantityChanged entries always emit add or remove events, both of which carry `board`.
    const events = diffToChangeEvents(diff) as Array<AddChange | RemoveChange>
    const islandEvent = events.find((e) => e.cardName === 'Island')!
    const forestEvents = events.filter((e) => e.cardName === 'Forest')
    expect(islandEvent.board).toBe('Sideboard')
    expect(forestEvents).toHaveLength(2)
    expect(forestEvents.every((e) => e.board === 'Maybeboard')).toBe(true)
  })

  test('returns empty for no changes', () => {
    const events = diffToChangeEvents(deckDiff())
    expect(events).toHaveLength(0)
  })

  test('leaves cardId undefined when no resolver is supplied', () => {
    const diff = deckDiff({
      added: [{ name: 'Sol Ring', totalQuantity: 1, board: 'Main' }],
    })
    expect(diffToChangeEvents(diff)[0]!.cardId).toBeUndefined()
  })

  test('stamps each event with the resolved card ID', () => {
    const diff = deckDiff({
      added: [{ name: 'Sol Ring', totalQuantity: 1, board: 'Main' }],
      removed: [{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Sideboard' }],
      quantityChanged: [{ name: 'Island', oldQty: 1, newQty: 2, board: 'Main' }],
    })
    const ids: Record<string, number> = {
      'Main sol ring': 5,
      'Sideboard lightning bolt': 6,
      'Main island': 7,
    }
    const resolve: CardIdResolver = (board, name) => ids[`${board} ${name.toLowerCase()}`]
    const events = diffToChangeEvents(diff, resolve)
    expect(events.find((e) => e.cardName === 'Sol Ring')!.cardId).toBe(5)
    expect(events.find((e) => e.cardName === 'Lightning Bolt')!.cardId).toBe(6)
    expect(events.find((e) => e.cardName === 'Island')!.cardId).toBe(7)
  })
})

// ── buildCardIdResolver ──────────────────────────────────────────────

describe('buildCardIdResolver', () => {
  test('resolves by board + name, case-insensitively', () => {
    const sections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 7 }] },
    ]
    const resolve = buildCardIdResolver(sections)
    expect(resolve('Main', 'sol ring')).toBe(7)
    expect(resolve('Main', 'Sol Ring')).toBe(7)
  })

  test('earlier section sets take precedence over later ones', () => {
    const post: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }] },
    ]
    const pre: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 9 }] },
    ]
    expect(buildCardIdResolver(post, pre)('Main', 'Sol Ring')).toBe(2)
  })

  test('skips cards without an id and returns undefined for unknown cards', () => {
    const sections: DeckSection[] = [{ name: 'Main', cards: [{ quantity: 1, name: 'No Id' }] }]
    const resolve = buildCardIdResolver(sections)
    expect(resolve('Main', 'No Id')).toBeUndefined()
    expect(resolve('Main', 'Missing')).toBeUndefined()
  })

  test('distinguishes the same card name across boards', () => {
    const sections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
      { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 2 }] },
    ]
    const resolve = buildCardIdResolver(sections)
    expect(resolve('Main', 'Sol Ring')).toBe(1)
    expect(resolve('Maybeboard', 'Sol Ring')).toBe(2)
  })

  test('resolves cards under custom section names by their normalized board', () => {
    // 'Ramp' is a custom header that normalizes to Main; the resolver should index
    // its cards under 'Main' so changelog stamping finds them by canonical board.
    const sections: DeckSection[] = [
      { name: 'Ramp', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 4 }] },
      { name: 'Tokens', cards: [{ quantity: 1, name: 'Treasure', cardId: 7 }] },
    ]
    const resolve = buildCardIdResolver(sections)
    expect(resolve('Main', 'Sol Ring')).toBe(4)
    expect(resolve('Maybeboard', 'Treasure')).toBe(7)
  })
})

// ── download sync ID assignment (regression) ─────────────────────────

describe('download sync assigns IDs to new cards', () => {
  test('new cards get an &N in the serialized deck and a cardId in the changelog', () => {
    // Mirrors the composition in downloadChanges without hitting the network.
    const local: DeckData = {
      name: 'Sync Deck',
      sections: [{ name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] }],
    }
    const remote: DeckSection[] = [
      {
        name: 'Main',
        cards: [
          { quantity: 1, name: 'Sol Ring' },
          { quantity: 1, name: 'Lightning Bolt' },
        ],
      },
    ]

    const diff = diffDeckCards(local.sections, remote)
    const updatedSections = applyDownloadDiff(local.sections, diff, NO_LABELS).sections
    const updatedDeck = assignMissingDeckCardIds({ ...local, sections: updatedSections })

    // Every card line in the written deck carries an &N.
    const markdown = serializeDeckToMarkdown(updatedDeck, { name: local.name })
    expect(markdown).toContain('1 Sol Ring &1')
    expect(markdown).toContain('1 Lightning Bolt &2')

    // The changelog records the newly added card's ID.
    const resolve = buildCardIdResolver(updatedDeck.sections, local.sections)
    const added = diffToChangeEvents(diff, resolve).find((c) => c.cardName === 'Lightning Bolt')!
    expect(added.action).toBe('add')
    expect(added.cardId).toBe(2)
  })
})

// ── applyDownloadDiff ────────────────────────────────────────────────

describe('applyDownloadDiff', () => {
  // Most applyDownloadDiff tests build a DeckDiff with a single populated field;
  // these factories isolate that field so each test reads as just its inputs.
  const addDiff = (items: CardSummary[]): DeckDiff => deckDiff({ added: items })
  const removeDiff = (items: CardSummary[]): DeckDiff => deckDiff({ removed: items })
  const qtyDiff = (items: QuantityChange[]): DeckDiff => deckDiff({ quantityChanged: items })
  const mainSections = (cards: Card[]): DeckSection[] => [{ name: 'Main', cards }]

  test('removes cards from their board', () => {
    const sections = mainSections([
      { quantity: 1, name: 'Sol Ring' },
      { quantity: 1, name: 'Lightning Bolt' },
    ])
    const diff = removeDiff([{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    expect(result[0]!.cards).toHaveLength(1)
    expect(result[0]!.cards[0]!.name).toBe('Sol Ring')
  })

  test('only removes from the matching board', () => {
    const sections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
      { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    ]
    const diff = removeDiff([{ name: 'Sol Ring', totalQuantity: 1, board: 'Maybeboard' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    // The emptied Maybeboard goes with its last card.
    expect(result).toEqual([{ name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] }])
  })

  test('removes a card from every section in its board when it spans multiple', () => {
    // Both custom headers normalize to Main; a full removal should clear all of
    // them, not just the first matching line.
    const sections: DeckSection[] = [
      { name: 'Lands', cards: [{ quantity: 1, name: 'Island' }] },
      { name: 'Ramp', cards: [{ quantity: 1, name: 'Island' }] },
    ]
    const diff = removeDiff([{ name: 'Island', totalQuantity: 2, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    // Both custom sections the removal emptied are dropped.
    expect(result).toEqual([])
  })

  test('keeps an emptied Main or Sideboard header, drops an emptied Commander', () => {
    const sections: DeckSection[] = [
      { name: 'Commander', cards: [{ quantity: 1, name: 'Kenrith' }] },
      { name: 'Main', cards: [{ quantity: 1, name: 'Island' }] },
      { name: 'Sideboard', cards: [{ quantity: 1, name: 'Duress' }] },
    ]
    const diff = removeDiff([
      { name: 'Kenrith', totalQuantity: 1, board: 'Commander' },
      { name: 'Island', totalQuantity: 1, board: 'Main' },
      { name: 'Duress', totalQuantity: 1, board: 'Sideboard' },
    ])
    expect(applyDownloadDiff(sections, diff, NO_LABELS).sections).toEqual([
      { name: 'Main', cards: [] },
      { name: 'Sideboard', cards: [] },
    ])
  })

  test('adjusts quantities', () => {
    const sections = mainSections([{ quantity: 2, name: 'Island' }])
    const diff = qtyDiff([{ name: 'Island', oldQty: 2, newQty: 4, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    expect(result[0]!.cards[0]!.quantity).toBe(4)
  })

  describe('new copies of a card whose lines are not just that card', () => {
    const NOTED: Card = { quantity: 1, name: 'Bolt', note: 'signed', tags: ['Burn'], cardId: 1 }
    const grow = qtyDiff([{ name: 'Bolt', oldQty: 1, newQty: 4, board: 'Main' }])
    const main = (...cards: Card[]): DeckSection[] => [{ name: 'Main', cards }]
    const lines = (sections: readonly DeckSection[]): [number | undefined, number, string?][] =>
      sections[0]!.cards.map((c) =>
        c.note ? [c.cardId, c.quantity, c.note] : [c.cardId, c.quantity],
      )

    test('start a line of their own, with nothing the other line says', () => {
      const { sections, growths } = applyDownloadDiff(main(NOTED), grow, NO_LABELS)
      expect(lines(sections)).toEqual([
        [1, 1, 'signed'],
        [undefined, 3],
      ])
      expect(sections[0]!.cards[1]).toEqual({ name: 'Bolt', quantity: 3 })
      expect(growths).toMatchObject([{ copies: 3, position: { sectionIndex: 0, cardIndex: 1 } }])
    })

    test.each<[string, Partial<Card>]>([
      ['a proxy label', { labels: ['proxy'] }],
      ['tags', { tags: ['Burn'] }],
      ['a condition', { condition: 'LP' }],
      ['a language', { language: 'ja' }],
      ['a note', { note: 'signed' }],
    ])('do not join a line with %s', (_, extra) => {
      const line: Card = { quantity: 1, name: 'Bolt', cardId: 1, ...extra }
      expect(applyDownloadDiff(main(line), grow, NO_LABELS).sections[0]!.cards).toEqual([
        line,
        { name: 'Bolt', quantity: 3 },
      ])
    })

    test('join a line whose label only repeats the deck’s default', () => {
      const line: Card = { quantity: 1, name: 'Bolt', labels: ['proxy'], cardId: 1 }
      const proxies: DeckLandingOptions = { ...NO_LABELS, listLabels: ['proxy'] }
      expect(lines(applyDownloadDiff(main(line), grow, proxies).sections)).toEqual([[1, 4]])
    })

    test('join a line of any printing when printings are not synced', () => {
      const line: Card = {
        quantity: 1,
        name: 'Bolt',
        set: 'lea',
        collectorNumber: '161',
        cardId: 1,
      }
      expect(lines(applyDownloadDiff(main(line), grow, NO_LABELS).sections)).toEqual([[1, 4]])
    })

    test('start one beside a line wearing custom art too', () => {
      const worn: DeckLandingOptions = {
        ...NO_LABELS,
        art: { ...NO_LABELS.art, onLine: () => ({ file: 'bolt.png' }) },
      }
      const plain: Card = { quantity: 1, name: 'Bolt', cardId: 1 }
      expect(lines(applyDownloadDiff(main(plain), grow, worn).sections)).toEqual([
        [1, 1],
        [undefined, 3],
      ])
    })

    test('are not set apart by art nothing could read', () => {
      const unreadable: DeckLandingOptions = {
        ...NO_LABELS,
        art: { ...NO_LABELS.art, onLine: () => 'unknown' },
      }
      const plain: Card = { quantity: 1, name: 'Bolt', cardId: 1 }
      expect(lines(applyDownloadDiff(main(plain), grow, unreadable).sections)).toEqual([[1, 4]])
    })

    test('go to the card’s plain line when it has one, without asking', () => {
      const plain: Card = { quantity: 1, name: 'Bolt', cardId: 2 }
      const two = qtyDiff([{ name: 'Bolt', oldQty: 2, newQty: 4, board: 'Main' }])
      const { sections } = applyDownloadDiff(main(NOTED, plain), two, NO_LABELS, () => {
        throw new Error('nothing to ask')
      })
      expect(lines(sections)).toEqual([
        [1, 1, 'signed'],
        [2, 3],
      ])
    })

    test('go to the line chosen', () => {
      const asked: CopyGrowth[] = []
      const { sections } = applyDownloadDiff(main(NOTED), grow, NO_LABELS, (growth) => {
        asked.push(growth)
        return 0
      })
      expect(lines(sections)).toEqual([[1, 4, 'signed']])
      expect(asked).toMatchObject([
        { name: 'Bolt', board: 'Main', copies: 3, lines: [{ card: NOTED, wearsArt: false }] },
      ])
    })
  })

  test('adds new cards to Main section', () => {
    const sections = mainSections([{ quantity: 1, name: 'Sol Ring' }])
    const diff = addDiff([{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    const mainCards = result.find((s) => s.name === 'Main')!.cards
    expect(mainCards).toHaveLength(2)
    expect(mainCards[1]!.name).toBe('Lightning Bolt')
  })

  test('adds maybeboard cards to the existing Maybeboard section', () => {
    const sections: DeckSection[] = [
      { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
      { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Forgotten Ancient' }] },
    ]
    const diff = addDiff([{ name: 'Cavern-Hoard Dragon', totalQuantity: 1, board: 'Maybeboard' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    expect(result.find((s) => s.name === 'Main')!.cards).toHaveLength(1)
    const maybe = result.find((s) => s.name === 'Maybeboard')!.cards
    expect(maybe).toHaveLength(2)
    expect(maybe[1]!.name).toBe('Cavern-Hoard Dragon')
  })

  test('creates a Maybeboard section when adding to a board that does not exist', () => {
    const sections = mainSections([{ quantity: 1, name: 'Sol Ring' }])
    const diff = addDiff([{ name: 'Cavern-Hoard Dragon', totalQuantity: 1, board: 'Maybeboard' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    expect(result.find((s) => s.name === 'Main')!.cards).toHaveLength(1)
    const maybe = result.find((s) => s.name === 'Maybeboard')
    expect(maybe).toBeDefined()
    expect(maybe!.cards[0]!.name).toBe('Cavern-Hoard Dragon')
  })

  // Section-ordering cases share the same shape: take some starting sections,
  // add cards to one or more boards, and assert the resulting section order.
  const mainAndMaybe: DeckSection[] = [
    { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
    { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Forgotten Ancient' }] },
  ]
  const commanderAndMain: DeckSection[] = [
    { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa' }] },
    { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
  ]
  const customMainSections: DeckSection[] = [
    { name: 'Lands', cards: [{ quantity: 1, name: 'Island' }] },
    { name: 'Ramp', cards: [{ quantity: 1, name: 'Sol Ring' }] },
  ]

  type OrderingCase = {
    label: string
    starting: DeckSection[]
    added: CardSummary[]
    expected: string[]
  }
  const orderingCases: OrderingCase[] = [
    {
      label: 'inserts a created Commander section before lower-ranked boards',
      starting: mainAndMaybe,
      added: [{ name: 'Atraxa', totalQuantity: 1, board: 'Commander' }],
      expected: ['Commander', 'Main', 'Maybeboard'],
    },
    {
      label: 'inserts a created Sideboard section between Main and Maybeboard',
      starting: mainAndMaybe,
      added: [{ name: 'Pyroblast', totalQuantity: 1, board: 'Sideboard' }],
      expected: ['Main', 'Sideboard', 'Maybeboard'],
    },
    {
      label: 'appends a created Maybeboard section after existing boards',
      starting: commanderAndMain,
      added: [{ name: 'Cavern-Hoard Dragon', totalQuantity: 1, board: 'Maybeboard' }],
      expected: ['Commander', 'Main', 'Maybeboard'],
    },
    {
      label: 'places multiple created boards in canonical order regardless of diff order',
      starting: mainSections([{ quantity: 1, name: 'Sol Ring' }]),
      // Listed Maybeboard-first, Commander-last: the result must still be canonical.
      added: [
        { name: 'Cavern-Hoard Dragon', totalQuantity: 1, board: 'Maybeboard' },
        { name: 'Pyroblast', totalQuantity: 1, board: 'Sideboard' },
        { name: 'Atraxa', totalQuantity: 1, board: 'Commander' },
      ],
      expected: ['Commander', 'Main', 'Sideboard', 'Maybeboard'],
    },
    {
      // Both custom headers normalize to Main; a newly created Commander section must
      // land first without reordering the user's custom Main sections.
      label: 'preserves the existing order of custom same-board sections',
      starting: customMainSections,
      added: [{ name: 'Atraxa', totalQuantity: 1, board: 'Commander' }],
      expected: ['Commander', 'Lands', 'Ramp'],
    },
  ]
  test.each(orderingCases)('$label', ({ starting, added, expected }) => {
    const result = applyDownloadDiff(starting, addDiff(added), NO_LABELS).sections
    expect(result.map((s) => s.name)).toEqual(expected)
  })

  test('does not mutate original sections', () => {
    const sections = mainSections([{ quantity: 2, name: 'Island' }])
    const diff = qtyDiff([{ name: 'Island', oldQty: 2, newQty: 4, board: 'Main' }])
    applyDownloadDiff(sections, diff, NO_LABELS)
    expect(sections[0]!.cards[0]!.quantity).toBe(2)
  })

  test('a quantity change down to zero empties the line rather than clamping it', () => {
    // Not reachable from a real diff — a card the source no longer holds is a
    // removal, not a quantity change — but the applier must not leave a line
    // claiming a copy the source says is gone.
    const sections = mainSections([{ quantity: 3, name: 'Island' }])
    const diff = qtyDiff([{ name: 'Island', oldQty: 3, newQty: 0, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    expect(result[0]!.cards).toEqual([])
  })

  test('sets the board total to the remote quantity when a card spans multiple sections', () => {
    // Both custom headers normalize to Main, so the diff sees a single board total
    // of 3. The remote wants 1, a decrease that exceeds the first line's quantity.
    const sections: DeckSection[] = [
      { name: 'Lands', cards: [{ quantity: 2, name: 'Island' }] },
      { name: 'Ramp', cards: [{ quantity: 1, name: 'Island' }] },
    ]
    const diff = qtyDiff([{ name: 'Island', oldQty: 3, newQty: 1, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    // First matching line is set to the remote total; the duplicate line is dropped.
    const total = result.flatMap((s) => s.cards).reduce((sum, c) => sum + c.quantity, 0)
    expect(total).toBe(1)
    expect(result).toEqual([{ name: 'Lands', cards: [{ quantity: 1, name: 'Island' }] }])
  })

  test('keeps the board total correct for a multi-section increase', () => {
    const sections: DeckSection[] = [
      { name: 'Lands', cards: [{ quantity: 2, name: 'Island' }] },
      { name: 'Ramp', cards: [{ quantity: 1, name: 'Island' }] },
    ]
    const diff = qtyDiff([{ name: 'Island', oldQty: 3, newQty: 5, board: 'Main' }])
    const result = applyDownloadDiff(sections, diff, NO_LABELS).sections
    const total = result.flatMap((s) => s.cards).reduce((sum, c) => sum + c.quantity, 0)
    expect(total).toBe(5)
  })
})

// ── syncDeckFormat ────────────────────────────────────────────────────

describe('syncDeckFormat', () => {
  const commanderSections: DeckSection[] = [
    { name: 'Commander', cards: [{ quantity: 1, name: 'Atraxa' }] },
    { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring' }] },
  ]

  function deck(partial: Partial<DeckData> = {}): DeckData {
    return { name: 'Test Deck', sections: [], ...partial }
  }

  test('adopts the remote format when it differs from the local one', () => {
    const result = syncDeckFormat(
      deck({ format: 'commander' }),
      'commander',
      deck({ format: 'modern' }),
    )
    expect(result).toEqual({ format: 'modern', localFormat: 'commander', changed: true })
  })

  test('reports no change when the remote format matches', () => {
    const result = syncDeckFormat(deck({ format: 'modern' }), 'modern', deck({ format: 'modern' }))
    expect(result.changed).toBe(false)
    expect(result.format).toBe('modern')
  })

  test('is a change when the local deck only ever inferred a different format', () => {
    // No `format:` locally — the sections imply Commander, and Archidekt says
    // Duel Commander. The deck must be re-saved to record the remote's answer.
    const local = deck({ sections: commanderSections })
    const result = syncDeckFormat(local, undefined, deck({ format: 'duel-commander' }))
    expect(result).toEqual({
      format: 'duel-commander',
      localFormat: 'commander',
      changed: true,
    })
  })

  test('is not a change when the inferred local format already matches the remote', () => {
    const local = deck({ sections: commanderSections })
    const result = syncDeckFormat(local, undefined, deck({ format: 'commander' }))
    expect(result.changed).toBe(false)
  })

  test('keeps the local format when the remote reports one Ritual does not model', () => {
    // Archidekt's Custom/Frontier/Future Standard arrive with no format at all.
    const local = deck({ format: 'legacy' })
    const result = syncDeckFormat(local, 'legacy', deck())
    expect(result).toEqual({ format: 'legacy', localFormat: 'legacy', changed: false })
  })

  test('leaves the format unset when neither side has one', () => {
    const local = deck({ sections: [{ name: 'Main', cards: [{ quantity: 4, name: 'Bolt' }] }] })
    const result = syncDeckFormat(local, undefined, deck())
    expect(result).toEqual({ format: null, localFormat: null, changed: false })
  })
})

// ── filterDeckDiff ────────────────────────────────────────────────────

/** A diff with one of each change kind, so a filter's every branch is exercised. */
function filterableDiff(): DeckDiff {
  return deckDiff({
    printingUpdates: [
      {
        name: 'Sol Ring',
        board: 'Main',
        from: { set: 'c21', collectorNumber: '240' },
        to: { set: 'ltc', collectorNumber: '284' },
      },
    ],
    added: [{ name: 'Sol Ring', totalQuantity: 1, board: 'Main' }],
    removed: [{ name: 'Lightning Bolt', totalQuantity: 2, board: 'Sideboard' }],
    quantityChanged: [
      { name: 'Brainstorm', oldQty: 1, newQty: 3, board: 'Main' },
      { name: 'Ponder', oldQty: 4, newQty: 2, board: 'Main' },
    ],
  })
}

describe('filterDeckDiff', () => {
  test('passes the diff through untouched when no filter is given', () => {
    const original = filterableDiff()
    const filtered = filterDeckDiff(original, undefined)
    expect(filtered.diff).toBe(original)
    expect(filtered.skipped).toBe(0)
  })

  test('additions keeps added cards and quantity increases', () => {
    const { diff: kept, skipped } = filterDeckDiff(filterableDiff(), 'additions')
    expect(kept.added.map((card) => card.name)).toEqual(['Sol Ring'])
    expect(kept.removed).toEqual([])
    expect(kept.quantityChanged.map((entry) => entry.name)).toEqual(['Brainstorm'])
    // Printing updates neither add nor remove copies, so the filter has nothing
    // to say about them: they pass through and are not counted as skipped.
    expect(kept.printingUpdates).toHaveLength(1)
    // One removal plus one decrease were left out.
    expect(skipped).toBe(2)
  })

  test('removals keeps removed cards and quantity decreases', () => {
    const { diff: kept, skipped } = filterDeckDiff(filterableDiff(), 'removals')
    expect(kept.added).toEqual([])
    expect(kept.removed.map((card) => card.name)).toEqual(['Lightning Bolt'])
    expect(kept.quantityChanged.map((entry) => entry.name)).toEqual(['Ponder'])
    expect(kept.printingUpdates).toHaveLength(1)
    expect(skipped).toBe(2)
  })

  test('leaves the input diff alone', () => {
    const original = filterableDiff()
    filterDeckDiff(original, 'additions')
    expect(original.removed).toHaveLength(1)
    expect(original.quantityChanged).toHaveLength(2)
  })

  test('reports nothing skipped when the whole diff is on the kept side', () => {
    const additionsOnly = deckDiff({
      added: [{ name: 'Sol Ring', totalQuantity: 1, board: 'Main' }],
      quantityChanged: [{ name: 'Brainstorm', oldQty: 1, newQty: 2, board: 'Main' }],
    })
    const { diff: kept, skipped } = filterDeckDiff(additionsOnly, 'additions')
    expect(kept).toEqual(additionsOnly)
    expect(skipped).toBe(0)
  })

  test('can empty the diff entirely, which the engine reads as "no changes"', () => {
    const { diff: kept, skipped } = filterDeckDiff(
      deckDiff({ removed: [{ name: 'Lightning Bolt', totalQuantity: 1, board: 'Main' }] }),
      'additions',
    )
    expect(kept).toEqual(deckDiff())
    expect(skipped).toBe(1)
  })
})
