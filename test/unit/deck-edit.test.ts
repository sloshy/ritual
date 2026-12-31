import { describe, expect, spyOn, test } from 'bun:test'
import { diskFiles } from '../../src/save/files'
import prompts, { type Choice, type PromptObject } from 'prompts'
import {
  applyDeckChange,
  applyDeckFieldEdit,
  discardDeckSessionAdd,
  discardDeckSessionChange,
  editDeckCard,
  editDeckCardLanguage,
  editDeckSessionChange,
  lastDeckEditLabel,
  listDeckEntries,
  listDeckSessionChanges,
  performDeckCopyRemoval,
  performDeckLineMove,
  performDeckLineRemoval,
  renderDeckCardLine,
  undoDeckEdit,
  undoDeckEditAt,
  planDeckSessionCombine,
  type DeckEditDeps,
  landDeckCopy,
  type DeckSessionState,
} from '../../src/commands/session/deck-edit'
import type { MoveDestination } from '../../src/commands/session/edit-move'
import { NO_LANDING_ART } from '../../src/changes/deck-changes'
import { findCardById } from '../../src/list/deck-io'
import type { CardSessionContext } from '../../src/commands/session/strategy'
import type { Card } from '../../src/card/card'
import type { DeckData } from '../../src/list/deck'
import {
  consolidateSetPrinting,
  createAddChange,
  createSetPrintingChange,
  type ChangeEvent,
  type PrintingTuple,
} from '../../src/changes/change-event'
import { createSessionArtChanges, pendingSessionArt } from '../../src/commands/session/art'
import { createSessionCategories } from '../../src/commands/session/categories'
import { scratchListPath, stubTty } from '../test-utils'
import { promptNewSectionName } from '../../src/commands/session/deck-prompts'
import { serializeDeckToMarkdown } from '../../src/list/deck-file'
import { pseudoCatalog, pseudoString, withSyntheticLocaleAsync } from '../helpers/sync-text'

// The Set Custom Art prompts go through `ask`, which refuses to open without a
// terminal; these tests answer them with prompts.inject instead.
stubTty({ stdin: true })

function deckOf(cards: Card[]): DeckData {
  return { name: 'Test', sections: [{ name: 'Main', cards }] }
}

function stateOf(deck: DeckData): DeckSessionState {
  return {
    filePath: scratchListPath('deck-edit-test.md'),
    deck,
    sessionAdds: [],
    sessionLineIds: [],
    pendingMoveIds: [],
    editUndo: [],
    originals: new Map(),
    departedOriginals: new WeakMap(),
    dirty: false,
    listLabels: () => undefined,
    art: createSessionArtChanges(),
    categories: createSessionCategories(),
  }
}

function contextOf(): CardSessionContext {
  return {
    sessionChanges: [],
    lastChangeIndex: null,
    lastAdded: null,
    lastAddedCount: 0,
    hasSavedChangelog: false,
  }
}

const LTC: PrintingTuple = { set: 'ltc', collectorNumber: '284', finish: 'foil' }

/** A set-printing field edit built the same way the deck edit flow builds it. */
function printingEdit(
  state: DeckSessionState,
  ctx: CardSessionContext,
  cardId: number,
  to: PrintingTuple,
): void {
  const located = findCardById(state.deck, cardId)!
  const { card } = located
  const before: PrintingTuple = {
    set: card.set,
    collectorNumber: card.collectorNumber,
    finish: card.finish,
    condition: card.condition,
  }
  applyDeckFieldEdit(state, ctx, located, cardId, {
    label: `printing on ${card.name}`,
    change: createSetPrintingChange(card.name, { ...to, cardId }),
    inverse: createSetPrintingChange(card.name, { ...before, cardId }),
    consolidate: (changes, original) =>
      consolidateSetPrinting(changes, card.name, to, original.printing, cardId),
  })
}

/**
 * A session add of a new line, tracked the way the deck strategy's add flow
 * does. Returns the id the deck assigned it.
 */
function trackDeckAdd(
  state: DeckSessionState,
  ctx: CardSessionContext,
  name: string,
  printing: PrintingTuple,
  section = 'Main',
): number {
  applyDeckChange(state, createAddChange(name, { ...printing, section }))
  const cardId = state.deck.sections
    .flatMap((s) => s.cards)
    .find((c) => c.name === name && c.set === printing.set && c.quantity === 1)!.cardId!
  ctx.sessionChanges.push(createAddChange(name, { ...printing, section, cardId }))
  state.sessionAdds.push({ cardId, name, printing, section })
  state.sessionLineIds.push(cardId)
  return cardId
}

describe('landDeckCopy', () => {
  const main = (...cards: Card[]): DeckData => ({ name: 'D', sections: [{ name: 'Main', cards }] })
  const ring = (over: Partial<Card>): Card => ({ quantity: 1, name: 'Sol Ring', ...LTC, ...over })
  const plain = createAddChange('Sol Ring', { ...LTC, section: 'Main' })

  test('names the line the copy joined, not an earlier line of the same printing (#64)', () => {
    const state = stateOf(main(ring({ labels: ['proxy'], cardId: 1 }), ring({ cardId: 2 })))
    expect(landDeckCopy(state, plain, NO_LANDING_ART)).toBe(2)
    expect(findCardById(state.deck, 2)?.card.quantity).toBe(2)
  })

  test('names the line it started beside one with a note or custom art', () => {
    const noted = stateOf(main(ring({ note: 'signed', cardId: 1 })))
    expect(landDeckCopy(noted, plain, NO_LANDING_ART)).toBe(2)
    expect(noted.deck.sections[0]?.cards.map((c) => [c.cardId, c.quantity, c.note])).toEqual([
      [1, 1, 'signed'],
      [2, 1, undefined],
    ])
    const art = { file: 'ring.png' }
    const worn = stateOf(main(ring({ cardId: 1 })))
    expect(landDeckCopy(worn, plain, { ...NO_LANDING_ART, onLine: () => art })).toBe(2)
  })
})

describe('deck edit-mode field edits', () => {
  test('set-printing applies, consolidates, and undoes', () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()

    printingEdit(state, ctx, 1, LTC)
    expect(findCardById(state.deck, 1)!.card.set).toBe('ltc')
    expect(ctx.sessionChanges).toMatchObject([{ action: 'set-printing', set: 'ltc' }])
    expect(state.dirty).toBe(true)
    expect(lastDeckEditLabel(state)).toBe('printing on Sol Ring')

    // Editing back to the session-start printing empties the changelog.
    printingEdit(state, ctx, 1, { set: 'c19', collectorNumber: '221' })
    expect(ctx.sessionChanges).toHaveLength(0)

    // Undo unwinds in order: back to LTC, then back to the original.
    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 1)!.card.set).toBe('ltc')
    expect(ctx.sessionChanges).toMatchObject([{ action: 'set-printing', set: 'ltc' }])
    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 1)!.card.set).toBe('c19')
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(lastDeckEditLabel(state)).toBeNull()
  })
})

describe('a reused card id starts from its new line, not the freed one (#47)', () => {
  const C19: PrintingTuple = { set: 'c19', collectorNumber: '221' }
  const M10: PrintingTuple = { set: 'm10', collectorNumber: '146' }

  /** The fields edit consolidation judges, per line, in card-id order. */
  function lines(deck: DeckData): Partial<Card & { section: string }>[] {
    return deck.sections
      .flatMap((section) =>
        section.cards.map(({ name, cardId, quantity, set, collectorNumber, finish, note }) => ({
          name,
          cardId,
          quantity,
          set,
          collectorNumber,
          finish,
          note,
          section: section.name,
        })),
      )
      .sort((a, b) => (a.cardId ?? 0) - (b.cardId ?? 0))
  }

  /** The session's changelog, replayed over the deck on disk, rebuilds the deck it holds. */
  function expectSessionIsReplay(
    onDisk: () => DeckData,
    state: DeckSessionState,
    ctx: CardSessionContext,
  ): void {
    const replayed = stateOf(onDisk())
    for (const change of ctx.sessionChanges) applyDeckChange(replayed, change)
    expect(lines(replayed.deck)).toEqual(lines(state.deck))
  }

  test('a removed line’s snapshot does not judge the line that takes its id', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(1)
    printingEdit(state, ctx, 1, C19)

    expectSessionIsReplay(onDisk, state, ctx)
  })

  // Undoing a removal also restores the line's pending edits, so the line has
  // to get its session-start snapshot back.
  test('an undone removal keeps judging the line against its session-start state', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)
    undoDeckEdit(state, ctx)
    printingEdit(state, ctx, 1, C19)
    printingEdit(state, ctx, 1, LTC)

    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('removing a line added this session leaves the cards added after it', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }]))
    const ctx = contextOf()
    expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(2)
    expect(trackDeckAdd(state, ctx, 'Island', M10)).toBe(3)
    // Island is re-packed onto &2, the id the removal was asked for.
    performDeckLineRemoval(state, ctx, 2)

    expect(state.deck.sections.flatMap((s) => s.cards.map((c) => c.name))).toEqual([
      'Sol Ring',
      'Island',
    ])
    expect(ctx.sessionChanges).toMatchObject([{ action: 'add', cardName: 'Island', cardId: 2 }])
  })

  test('a re-pack moves the survivors’ snapshots and frees the old ids of theirs', () => {
    const state = stateOf(deckOf([]))
    const ctx = contextOf()
    trackDeckAdd(state, ctx, 'Brainstorm', M10)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(2)
    printingEdit(state, ctx, 2, C19)
    // Discarding the first add re-packs Sol Ring from &2 to &1 and frees &2.
    expect(discardDeckSessionAdd(state, ctx, 0)).toBe(true)
    expect(findCardById(state.deck, 1)!.card.name).toBe('Sol Ring')
    // The survivor is still judged against its own start (LTC) under &1…
    printingEdit(state, ctx, 1, M10)
    printingEdit(state, ctx, 1, C19)
    // …and the line that takes &2 against its own state, not the survivor's.
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(2)
    printingEdit(state, ctx, 2, M10)

    expectSessionIsReplay(() => deckOf([]), state, ctx)
  })

  // #59: a restore lands under its own id as its own line, never merged onto an
  // identical one, so the events, note and snapshot it brings back stay with it.
  test('a removal undone after its id was reused restores its own line, not a merge', () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, note: 'signed', cardId: 1 }]),
    )
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(1)
    undoDeckEdit(state, ctx)

    // The line from disk is &1 again; the one added this session moved to &2.
    expect(findCardById(state.deck, 1)!.card).toMatchObject({
      quantity: 1,
      note: 'signed',
      set: 'ltc',
    })
    expect(findCardById(state.deck, 2)!.card).toMatchObject({ quantity: 1, note: undefined })
    const printingEdits = (): ChangeEvent[] =>
      ctx.sessionChanges.filter((c) => c.action === 'set-printing')
    expect(printingEdits()).toMatchObject([{ cardName: 'Sol Ring', cardId: 1, ...LTC }])

    // The restored line is still judged against its session-start printing
    // (#47): editing back to it is no change.
    printingEdit(state, ctx, 1, C19)
    expect(printingEdits()).toEqual([])
  })

  test('a removal undone after its id was reused leaves a changelog that replays (#63)', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(1)
    undoDeckEdit(state, ctx)
    expectSessionIsReplay(onDisk, state, ctx)

    // The session add is still discardable, under the id it moved to.
    expect(discardDeckSessionAdd(state, ctx, 0)).toBe(true)
    expect(state.deck.sections[0]!.cards).toMatchObject([{ cardId: 1, set: 'ltc' }])
    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('the newer line never moves onto the id of a card removed this session', () => {
    const onDisk = (): DeckData =>
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 },
        { quantity: 1, name: 'Island', cardId: 2 },
      ])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(1)
    performDeckLineRemoval(state, ctx, 2)
    undoDeckEditAt(state, ctx, 0)

    // &2 is free, but the changelog still removes Island under it.
    expect(findCardById(state.deck, 3)!.card.name).toBe('Brainstorm')
    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('a discard after the undo never renumbers the restored line', () => {
    const state = stateOf(
      deckOf([
        { quantity: 1, name: 'Sol Ring', cardId: 1 },
        { quantity: 1, name: 'Island', cardId: 2 },
        { quantity: 1, name: 'Forest', cardId: 3 },
      ]),
    )
    const ctx = contextOf()
    performDeckLineRemoval(state, ctx, 2)
    expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(2)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Counterspell', M10)).toBe(1)
    undoDeckEditAt(state, ctx, 0)
    discardDeckSessionAdd(state, ctx, 1)

    expect(findCardById(state.deck, 2)?.card.name).toBe('Island')
  })

  describe('an earlier line’s removal stays in the changelog when its id is reused', () => {
    const onDisk = (): DeckData =>
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 },
        { quantity: 1, name: 'Island', cardId: 2 },
      ])
    const dest: MoveDestination = {
      target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
      printing: null,
    }

    test('the reusing line is discarded', () => {
      const state = stateOf(onDisk())
      const ctx = contextOf()
      performDeckLineRemoval(state, ctx, 1)
      expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(1)
      discardDeckSessionAdd(state, ctx, 0)
      expect(ctx.sessionChanges).toMatchObject([{ action: 'remove', cardName: 'Sol Ring' }])
      expectSessionIsReplay(onDisk, state, ctx)
    })

    test('the reusing line is moved out, and the move undone', () => {
      const state = stateOf(onDisk())
      const ctx = contextOf()
      performDeckLineRemoval(state, ctx, 1)
      expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(1)
      performDeckLineMove(state, ctx, 1, dest)
      expectSessionIsReplay(onDisk, state, ctx)
      undoDeckEdit(state, ctx)
      expectSessionIsReplay(onDisk, state, ctx)
    })

    test('a discard moves no line added before the removal onto the freed id', () => {
      const state = stateOf(onDisk())
      const ctx = contextOf()
      expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(3)
      performDeckLineRemoval(state, ctx, 2)
      expect(trackDeckAdd(state, ctx, 'Counterspell', M10)).toBe(2)
      discardDeckSessionAdd(state, ctx, 1)
      expect(findCardById(state.deck, 3)?.card.name).toBe('Brainstorm')
      expectSessionIsReplay(onDisk, state, ctx)
    })
  })

  test('a copy removed before the rest of its line stays in the changelog', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 2, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    performDeckCopyRemoval(state, ctx, 1)
    performDeckLineRemoval(state, ctx, 1)
    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('an edit made before a copy’s removal does not reach the next line on the id', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 2, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckCopyRemoval(state, ctx, 1)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', C19)).toBe(1)
    printingEdit(state, ctx, 1, M10)
    undoDeckEdit(state, ctx)
    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('a copy’s removal keeps its id when the line takes the id back from a newer one', () => {
    const onDisk = (): DeckData => deckOf([{ quantity: 2, name: 'Sol Ring', ...C19, cardId: 1 }])
    const state = stateOf(onDisk())
    const ctx = contextOf()
    performDeckCopyRemoval(state, ctx, 1)
    performDeckLineRemoval(state, ctx, 1)
    expect(trackDeckAdd(state, ctx, 'Brainstorm', M10)).toBe(1)
    undoDeckEdit(state, ctx)
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'remove', cardId: 1 },
      { action: 'add', cardId: 2 },
    ])
    expectSessionIsReplay(onDisk, state, ctx)
  })

  test('undoing a move puts the line’s adds back in add order', () => {
    const state = stateOf(deckOf([]))
    const ctx = contextOf()
    for (const name of ['Brainstorm', 'Counterspell', 'Island']) trackDeckAdd(state, ctx, name, M10)
    const dest: MoveDestination = {
      target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
      printing: null,
    }
    performDeckLineMove(state, ctx, 2, dest)
    performDeckLineMove(state, ctx, 1, dest)
    undoDeckEditAt(state, ctx, 0)
    undoDeckEditAt(state, ctx, 0)
    expect(state.sessionAdds.map((record) => record.name)).toEqual([
      'Brainstorm',
      'Counterspell',
      'Island',
    ])
    expect(state.sessionLineIds).toEqual([1, 2, 3])
  })

  test('a session line whose move was undone is still a session add', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }]))
    const ctx = contextOf()
    trackDeckAdd(state, ctx, 'Brainstorm', M10)
    performDeckLineMove(state, ctx, 2, {
      target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
      printing: null,
    })
    undoDeckEdit(state, ctx)
    expect(state.sessionLineIds).toEqual([2])
    // Removing it cancels the add rather than recording a removal of a card never on disk.
    performDeckLineRemoval(state, ctx, 2)
    expect(ctx.sessionChanges).toEqual([])
  })

  test('the last add stays the one Edit Last and Add Exact Copy reach', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }]))
    const ctx = contextOf()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)
    trackDeckAdd(state, ctx, 'Brainstorm', M10)
    ctx.lastChangeIndex = ctx.sessionChanges.length - 1
    ctx.lastAdded = { name: 'Brainstorm', hasNote: false, cardId: 1 }
    undoDeckEdit(state, ctx)

    expect(ctx.lastAdded).toMatchObject({ name: 'Brainstorm', cardId: 2 })
    expect(ctx.sessionChanges[ctx.lastChangeIndex]).toMatchObject({
      action: 'add',
      cardName: 'Brainstorm',
      cardId: 2,
    })
  })

  test('a removal undone onto a free id restores its own line, note and art', () => {
    const state = stateOf(
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...C19, cardId: 2 },
      ]),
    )
    const ctx = contextOf()
    performDeckLineRemoval(state, ctx, 1)
    expect([...state.art.removed]).toEqual([1])
    // The other line becomes identical to the one that left.
    printingEdit(state, ctx, 2, LTC)
    undoDeckEditAt(state, ctx, 0)

    expect(findCardById(state.deck, 1)!.card).toMatchObject({
      quantity: 1,
      note: 'signed',
      set: 'ltc',
    })
    expect(findCardById(state.deck, 2)!.card).toMatchObject({ quantity: 1, set: 'ltc' })
    expect(findCardById(state.deck, 2)!.card.note).toBeUndefined()
    expect([...state.art.removed]).toEqual([])
  })

  test('a newer line that gives its id back skips ids a pending move reserves', () => {
    const state = stateOf(
      deckOf([
        { quantity: 1, name: 'Brainstorm', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', cardId: 2 },
        { quantity: 1, name: 'Counterspell', cardId: 3 },
      ]),
    )
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 3, {
      target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
      printing: null,
    })
    performDeckLineRemoval(state, ctx, 2)
    expect(trackDeckAdd(state, ctx, 'Lightning Bolt', M10)).toBe(2)

    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 2)!.card.name).toBe('Sol Ring')
    expect(findCardById(state.deck, 4)!.card.name).toBe('Lightning Bolt')
  })
})

describe('planDeckSessionCombine (#61)', () => {
  const C19: PrintingTuple = { set: 'c19', collectorNumber: '221' }
  const onDisk = (): DeckData => deckOf([{ quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 }])

  /** The session's changelog replayed over the file as it was: what a history rebuild sees. */
  function replay(changes: readonly ChangeEvent[]): DeckData {
    const replayed = stateOf(onDisk())
    for (const change of changes) applyDeckChange(replayed, change)
    return replayed.deck
  }

  test('a session line folded onto a line on disk is recorded so the log replays to the file', async () => {
    const state = stateOf(onDisk())
    const ctx = contextOf()
    // Added in another printing, then edited into the one already on disk.
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(2)
    printingEdit(state, ctx, 2, C19)

    const plan = (await planDeckSessionCombine(diskFiles, state, ctx.sessionChanges)).combine!

    expect(plan.deck.sections[0]!.cards).toMatchObject([{ cardId: 1, quantity: 2 }])
    expect(replay(plan.sessionChanges)).toEqual(plan.deck)
    expect(plan.renumbered).toEqual(new Map([[2, 1]]))
    // Planning changes nothing: the session adopts the plan only after the write.
    expect(state.deck.sections[0]!.cards).toHaveLength(2)
  })

  test('the removal of a card whose number the folded line reused stays that card’s', async () => {
    const before = deckOf([
      { quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 },
      { quantity: 1, name: 'Island', cardId: 2 },
    ])
    const state = stateOf(before)
    const ctx = contextOf()
    performDeckLineRemoval(state, ctx, 2)
    expect(trackDeckAdd(state, ctx, 'Sol Ring', LTC)).toBe(2)
    printingEdit(state, ctx, 2, C19)

    const plan = (await planDeckSessionCombine(diskFiles, state, ctx.sessionChanges)).combine!

    expect(plan.sessionChanges[0]).toMatchObject({
      action: 'remove',
      cardName: 'Island',
      cardId: 2,
    })
    const replayed = stateOf(before)
    for (const change of plan.sessionChanges) applyDeckChange(replayed, change)
    expect(replayed.deck).toEqual(plan.deck)
  })

  test('a line from disk folded onto another is recorded as a remove/add pair', async () => {
    const state = stateOf(
      deckOf([
        { quantity: 1, name: 'Sol Ring', ...C19, cardId: 1 },
        { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 2 },
      ]),
    )
    const ctx = contextOf()
    printingEdit(state, ctx, 2, C19)

    const plan = (await planDeckSessionCombine(diskFiles, state, ctx.sessionChanges)).combine!

    expect(plan.sessionChanges.map((c) => [c.action, 'cardId' in c ? c.cardId : null])).toEqual([
      ['set-printing', 2],
      ['remove', 2],
      ['add', 1],
    ])
  })
})

describe('performDeckLineRemoval', () => {
  test('removes every pre-existing copy and restores them (note, labels, tags) on undo', () => {
    const state = stateOf(
      deckOf([
        {
          quantity: 3,
          name: 'Sol Ring',
          set: 'c19',
          collectorNumber: '221',
          note: 'alt art',
          labels: ['proxy'],
          tags: ['ramp', 'staple'],
          cardId: 5,
        },
      ]),
    )
    const ctx = contextOf()

    performDeckLineRemoval(state, ctx, 5)
    expect(findCardById(state.deck, 5)).toBeNull()
    // One remove event per copy, mirroring the admin editor's records.
    expect(ctx.sessionChanges).toHaveLength(3)
    expect(ctx.sessionChanges.every((c) => c.action === 'remove')).toBe(true)

    undoDeckEdit(state, ctx)
    const restored = findCardById(state.deck, 5)!.card
    // The restoring add carries the label override and tags, so the line that
    // comes back is the line that left.
    expect(restored).toMatchObject({
      quantity: 3,
      note: 'alt art',
      labels: ['proxy'],
      tags: ['ramp', 'staple'],
    })
    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('cancels session-added copies first, recording removes only for pre-existing ones', () => {
    const state = stateOf(deckOf([{ quantity: 2, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()
    // One of the two copies was added this session (the line pre-existed).
    const addEvent = createAddChange('Sol Ring', { section: 'Main', cardId: 1 })
    ctx.sessionChanges.push(addEvent)
    state.sessionAdds.push({ cardId: 1, name: 'Sol Ring', printing: {}, section: 'Main' })

    performDeckLineRemoval(state, ctx, 1)
    expect(findCardById(state.deck, 1)).toBeNull()
    // The session copy's add event cancelled out; only the pre-existing copy records a remove.
    expect(ctx.sessionChanges).toMatchObject([{ action: 'remove', cardName: 'Sol Ring' }])
  })

  test('a removal undone after its id was reused takes the id back', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    performDeckLineRemoval(state, ctx, 1)
    // A later add takes the freed id 1.
    applyDeckChange(state, createAddChange('Brainstorm', { section: 'Main' }))
    expect(findCardById(state.deck, 1)!.card.name).toBe('Brainstorm')

    undoDeckEdit(state, ctx)
    const cards = state.deck.sections[0]!.cards
    expect(cards.map((c) => c.name).sort()).toEqual(['Brainstorm', 'Sol Ring'])
    expect(cards.find((c) => c.name === 'Brainstorm')!.cardId).toBe(2)
    expect(cards.find((c) => c.name === 'Sol Ring')!.cardId).toBe(1)
  })
})

describe('deck custom-art bookkeeping', () => {
  const dest: MoveDestination = {
    target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
    printing: null,
  }

  // The sidecar is keyed by `&N` and the deck hands a freed id to the next line
  // it creates, so what the save re-files against is recorded as it happens.
  test('a full line removal records the freed id; undoing it under the same id takes it back', () => {
    const state = stateOf(deckOf([{ quantity: 2, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    performDeckLineRemoval(state, ctx, 1)
    expect([...state.art.removed]).toEqual([1])

    undoDeckEdit(state, ctx)
    expect([...state.art.removed]).toEqual([])
  })

  test('a removal undone after its id was reused keeps the art on file', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    performDeckLineRemoval(state, ctx, 1)
    applyDeckChange(state, createAddChange('Brainstorm', { section: 'Main' }))
    expect(findCardById(state.deck, 1)!.card.name).toBe('Brainstorm')

    undoDeckEdit(state, ctx)
    expect([...state.art.removed]).toEqual([])
  })

  test('removing one copy of a multi-copy line records nothing: the line keeps its id', () => {
    const state = stateOf(deckOf([{ quantity: 2, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    performDeckCopyRemoval(state, ctx, 1)
    expect(findCardById(state.deck, 1)!.card.quantity).toBe(1)
    expect([...state.art.removed]).toEqual([])
  })

  test('a move out records the freed id, and undoing the move takes it back', () => {
    const state = stateOf(deckOf([{ quantity: 2, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    performDeckLineMove(state, ctx, 1, dest)
    expect([...state.art.removed]).toEqual([1])

    undoDeckEdit(state, ctx)
    expect([...state.art.removed]).toEqual([])
  })
})

describe('performDeckCopyRemoval', () => {
  test('decrements a pre-existing line, keeps its id, and restores the copy on undo', () => {
    const state = stateOf(
      deckOf([{ quantity: 3, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 4 }]),
    )
    const ctx = contextOf()

    performDeckCopyRemoval(state, ctx, 4)
    const card = findCardById(state.deck, 4)!.card
    expect(card.quantity).toBe(2)
    expect(card.cardId).toBe(4)
    expect(ctx.sessionChanges).toMatchObject([{ action: 'remove', cardName: 'Sol Ring' }])
    expect(lastDeckEditLabel(state)).toBe('removing a copy of Sol Ring')

    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 4)!.card.quantity).toBe(3)
    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('cancels a session-added copy instead of recording a remove', () => {
    const state = stateOf(deckOf([{ quantity: 2, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()
    // The second copy was added this session onto a pre-existing line.
    ctx.sessionChanges.push(createAddChange('Sol Ring', { section: 'Main', cardId: 1 }))
    state.sessionAdds.push({ cardId: 1, name: 'Sol Ring', printing: {}, section: 'Main' })

    performDeckCopyRemoval(state, ctx, 1)
    expect(findCardById(state.deck, 1)!.card.quantity).toBe(1)
    // The add event vanished and no remove was recorded.
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(state.sessionAdds).toHaveLength(0)
  })
})

describe('discardDeckSessionAdd', () => {
  test('drops the edit-undo history alongside the discarded copy', () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()
    // A session add of a second card, then an edit of the first.
    applyDeckChange(state, createAddChange('Brainstorm', { section: 'Main', cardId: 2 }))
    ctx.sessionChanges.push(createAddChange('Brainstorm', { section: 'Main', cardId: 2 }))
    state.sessionAdds.push({ cardId: 2, name: 'Brainstorm', printing: {}, section: 'Main' })
    state.sessionLineIds.push(2)
    printingEdit(state, ctx, 1, LTC)
    expect(state.editUndo).toHaveLength(1)

    expect(discardDeckSessionAdd(state, ctx, 0)).toBe(true)
    expect(findCardById(state.deck, 2)).toBeNull()
    expect(state.editUndo).toHaveLength(0)
    // The edit's changelog event survives the discard — only its undo entry is dropped.
    expect(ctx.sessionChanges).toMatchObject([{ action: 'set-printing', set: 'ltc' }])
  })
})

describe('listDeckSessionChanges', () => {
  /** A state with a pre-existing Sol Ring line and a session-added Brainstorm copy. */
  function withSessionAdd(): { state: DeckSessionState; ctx: CardSessionContext } {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()
    applyDeckChange(state, createAddChange('Brainstorm', { section: 'Main', cardId: 2 }))
    ctx.sessionChanges.push(createAddChange('Brainstorm', { section: 'Main', cardId: 2 }))
    state.sessionAdds.push({ cardId: 2, name: 'Brainstorm', printing: {}, section: 'Main' })
    state.sessionLineIds.push(2)
    return { state, ctx }
  }

  test('lists copy adds and edits in order', () => {
    const { state, ctx } = withSessionAdd()
    printingEdit(state, ctx, 1, LTC)

    const items = listDeckSessionChanges(state)
    expect(items).toHaveLength(2)
    expect(items[0]!.label).toContain('Added Brainstorm → Main')
    expect(items[1]!.label).toContain('printing on Sol Ring')
    expect(items.every((i) => i.blocked === undefined)).toBe(true)
  })

  test('an edit shadowed by a newer same-card removal is blocked until the removal goes', () => {
    const { state, ctx } = withSessionAdd()
    printingEdit(state, ctx, 1, LTC)
    performDeckLineRemoval(state, ctx, 1)

    let items = listDeckSessionChanges(state)
    expect(items[1]!.blocked).toBe('discard the newer "removal of Sol Ring" first')
    expect(items[2]!.blocked).toBeUndefined()

    // A blocked discard is refused outright.
    expect(discardDeckSessionChange(state, ctx, 1)).toBe(false)
    expect(state.editUndo).toHaveLength(2)

    // Discarding the removal unblocks the edit; discarding that too restores the card.
    discardDeckSessionChange(state, ctx, 2)
    items = listDeckSessionChanges(state)
    expect(items[1]!.blocked).toBeUndefined()
    discardDeckSessionChange(state, ctx, 1)
    expect(findCardById(state.deck, 1)!.card.set).toBe('c19')
    // Only the session add's event remains in the changelog.
    expect(ctx.sessionChanges).toMatchObject([{ action: 'add', cardName: 'Brainstorm' }])
  })

  test('marks editable exactly the rows whose deck line is still there', () => {
    const { state, ctx } = withSessionAdd()
    printingEdit(state, ctx, 1, LTC)
    expect(listDeckSessionChanges(state).map((item) => item.editable)).toEqual([true, true])

    // The removal row is never editable — its line is gone, and a deck frees the
    // `&N` for the next add, so the id alone would name whichever card took it.
    performDeckLineRemoval(state, ctx, 1)
    expect(listDeckSessionChanges(state).map((item) => item.editable)).toEqual([true, false, false])
  })

  test('an edit action reaches the deck line the picked row names', async () => {
    const { state, ctx } = withSessionAdd()
    const deps: DeckEditDeps = { sessionConfig: {}, excludeDigitalOnly: true }

    // Row 0 is the Brainstorm add; the language picker must land on &2.
    prompts.inject(['ja'])
    await editDeckSessionChange(state, ctx, 0, 'language', deps)
    expect(findCardById(state.deck, 2)!.card.language).toBe('ja')
    expect(findCardById(state.deck, 1)!.card.language).toBeUndefined()
  })

  test('an edit action on a row whose line is gone does nothing', async () => {
    const { state, ctx } = withSessionAdd()
    const deps: DeckEditDeps = { sessionConfig: {}, excludeDigitalOnly: true }
    performDeckLineRemoval(state, ctx, 1)

    // No prompt is injected: the removal row must not open the picker at all.
    await editDeckSessionChange(state, ctx, 2, 'language', deps)
    expect(state.editUndo).toHaveLength(1)
  })

  test('discarding an add routes through the session-add machinery and reports it', () => {
    const { state, ctx } = withSessionAdd()
    printingEdit(state, ctx, 1, LTC)

    expect(discardDeckSessionChange(state, ctx, 0)).toBe(true)
    expect(findCardById(state.deck, 2)).toBeNull()
    expect(state.sessionAdds).toHaveLength(0)
    // The add discard conservatively drops the edit-undo history.
    expect(listDeckSessionChanges(state)).toHaveLength(0)
  })
})

describe('listDeckEntries', () => {
  test('renders quantity, printing, section, and id', () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        {
          name: 'Commander',
          cards: [{ quantity: 1, name: 'Atraxa', set: 'c16', collectorNumber: '28', cardId: 1 }],
        },
        { name: 'Main', cards: [{ quantity: 2, name: 'Sol Ring', finish: 'foil', cardId: 2 }] },
      ],
    }
    const items = listDeckEntries(stateOf(deck))
    expect(items.map((i) => i.cardId)).toEqual([1, 2])
    expect(items[0]!.label).toBe('1 Atraxa (C16:28) — Commander &1')
    expect(items[1]!.label).toBe('2 Sol Ring [foil] — Main &2')
    expect(renderDeckCardLine(deck.sections[1]!.cards[0]!, 'Main')).toBe(
      '2 Sol Ring [foil] — Main &2',
    )
  })
})

describe('deck edit-mode — Change Language', () => {
  test('the edit menu applies a set-language change, undoable back to the original', async () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()

    prompts.inject(['language', 'ja'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })

    const edited = findCardById(state.deck, 1)!.card
    expect(edited.language).toBe('ja')
    expect(ctx.sessionChanges).toHaveLength(1)
    expect(ctx.sessionChanges[0]).toMatchObject({
      action: 'set-language',
      language: 'ja',
      cardId: 1,
    })
    expect(lastDeckEditLabel(state)).toBe('language on Sol Ring')
    expect(renderDeckCardLine(edited, 'Main')).toBe('1 Sol Ring (C19:221) [ja] — Main &1')

    undoDeckEdit(state, ctx)
    // The deck engine clears an explicit en back off the card (written-value shape).
    expect(findCardById(state.deck, 1)!.card.language).toBeUndefined()
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(lastDeckEditLabel(state)).toBeNull()
  })

  test('re-picking the current language is a no-op', async () => {
    const state = stateOf(
      deckOf([
        {
          quantity: 1,
          name: 'Sol Ring',
          set: 'c19',
          collectorNumber: '221',
          language: 'ja',
          cardId: 1,
        },
      ]),
    )
    const ctx = contextOf()

    prompts.inject(['language', 'ja'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })

    expect(findCardById(state.deck, 1)!.card.language).toBe('ja')
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(lastDeckEditLabel(state)).toBeNull()
  })
})

describe('editDeckCardLanguage', () => {
  test('opens the language picker for one line, skipping the action menu', async () => {
    const state = stateOf(
      deckOf([{ quantity: 2, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()

    // One answer, not two: the per-entry action menu is bypassed.
    prompts.inject(['ja'])
    await editDeckCardLanguage(state, ctx, 1)

    expect(findCardById(state.deck, 1)!.card.language).toBe('ja')
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'set-language', language: 'ja', cardId: 1 },
    ])
  })

  test('a card id no line carries is a no-op', async () => {
    const state = stateOf(deckOf([]))
    const ctx = contextOf()
    // No prompt is injected: a stale id must not open the picker.
    await editDeckCardLanguage(state, ctx, 9)
    expect(ctx.sessionChanges).toEqual([])
  })
})

describe('deck session applies against the deck default', () => {
  /** A `proxy`-default deck holding a real Sol Ring and an inheriting (proxy) one. */
  function proxyDeckState(): DeckSessionState {
    const state = stateOf(
      deckOf([
        {
          quantity: 1,
          name: 'Sol Ring',
          set: 'c21',
          collectorNumber: '263',
          labels: ['no-proxy'],
          cardId: 1,
        },
        { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 2 },
      ]),
    )
    state.listLabels = () => ['proxy']
    return state
  }

  test('an add of an inheriting copy merges onto the proxy line, never the [no-proxy] one', () => {
    const state = proxyDeckState()
    applyDeckChange(
      state,
      createAddChange('Sol Ring', { set: 'c21', collectorNumber: '263', section: 'Main' }),
    )
    expect(state.deck.sections[0]!.cards.map((c) => [c.cardId, c.quantity, c.labels])).toEqual([
      [1, 1, ['no-proxy']],
      [2, 2, undefined],
    ])
  })

  test('undoing a whole-line removal restores the real line rather than bumping the proxy one', () => {
    const state = proxyDeckState()
    const ctx = contextOf()
    performDeckLineRemoval(state, ctx, 1)
    undoDeckEdit(state, ctx)
    const cards = state.deck.sections[0]!.cards
    expect(cards.find((c) => c.labels?.includes('no-proxy'))).toMatchObject({ quantity: 1 })
    expect(cards.find((c) => c.labels === undefined)).toMatchObject({ cardId: 2, quantity: 1 })
  })
})

describe('deck edit-mode — Change Label', () => {
  test('the edit menu applies a set-label change, undoable back to the original', async () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()

    // The deck picker offers Proxy and "Use list default" only; picking Proxy
    // is the serialized `proxy` value.
    prompts.inject(['label', 'proxy'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })

    expect(findCardById(state.deck, 1)!.card.labels).toEqual(['proxy'])
    expect(ctx.sessionChanges).toHaveLength(1)
    expect(ctx.sessionChanges[0]).toMatchObject({
      action: 'set-label',
      labels: ['proxy'],
      cardId: 1,
    })
    expect(lastDeckEditLabel(state)).toBe('labels on Sol Ring')

    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 1)!.card.labels).toBeUndefined()
    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('re-picking the current label is a no-op', async () => {
    const state = stateOf(
      deckOf([
        {
          quantity: 1,
          name: 'Sol Ring',
          set: 'c19',
          collectorNumber: '221',
          labels: ['proxy'],
          cardId: 1,
        },
      ]),
    )
    const ctx = contextOf()

    prompts.inject(['label', 'proxy'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })

    expect(findCardById(state.deck, 1)!.card.labels).toEqual(['proxy'])
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(lastDeckEditLabel(state)).toBeNull()
  })
})

describe('deck edit-mode — Edit Tags', () => {
  const deps: DeckEditDeps = { sessionConfig: {}, excludeDigitalOnly: true }

  test('the edit menu records one add-tag per tag, undoable back to none', async () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()

    prompts.inject(['tags', 'ramp, staple'])
    await editDeckCard(state, ctx, 1, deps)

    expect(findCardById(state.deck, 1)!.card.tags).toEqual(['ramp', 'staple'])
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'add-tag', tag: 'ramp', cardId: 1 },
      { action: 'add-tag', tag: 'staple', cardId: 1 },
    ])
    expect(state.editUndo).toHaveLength(1)
    expect(lastDeckEditLabel(state)).toBe('tags on Sol Ring')

    undoDeckEdit(state, ctx)
    expect(findCardById(state.deck, 1)!.card.tags).toBeUndefined()
    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('re-adding a tag removed this session leaves no pending event', async () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', tags: ['ramp'], cardId: 1 }]))
    const ctx = contextOf()

    prompts.inject(['tags', ''])
    await editDeckCard(state, ctx, 1, deps)
    expect(findCardById(state.deck, 1)!.card.tags).toBeUndefined()
    expect(ctx.sessionChanges.map((c) => c.action)).toEqual(['remove-tag'])

    prompts.inject(['tags', 'ramp'])
    await editDeckCard(state, ctx, 1, deps)
    expect(findCardById(state.deck, 1)!.card.tags).toEqual(['ramp'])
    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('cancelling the prompt changes nothing', async () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', tags: ['ramp'], cardId: 1 }]))
    const ctx = contextOf()

    prompts.inject(['tags', new Error('cancelled')])
    await editDeckCard(state, ctx, 1, deps)

    expect(findCardById(state.deck, 1)!.card.tags).toEqual(['ramp'])
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(state.editUndo).toHaveLength(0)
  })
})

describe('performDeckLineMove', () => {
  const dest: MoveDestination = {
    target: { type: 'collection', name: 'Binder', file: '/collections/binder.md' },
    printing: null,
  }

  test('removes the whole line and records one move-from per copy', () => {
    const state = stateOf(
      deckOf([
        { quantity: 3, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 },
        { quantity: 1, name: 'Mana Crypt', set: '2xm', collectorNumber: '270', cardId: 2 },
      ]),
    )
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 1, dest)

    expect(findCardById(state.deck, 1)).toBeNull()
    // The sibling line is untouched.
    expect(findCardById(state.deck, 2)!.card).toMatchObject({ name: 'Mana Crypt', quantity: 1 })
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'move-from', cardName: 'Sol Ring', to: { type: 'collection', name: 'Binder' } },
      { action: 'move-from', cardName: 'Sol Ring' },
      { action: 'move-from', cardName: 'Sol Ring' },
    ])
    expect(lastDeckEditLabel(state)).toBe('move of Sol Ring to 📦 Binder')
  })

  test('every move-from carries the line’s tags, note and effective labels', () => {
    const state = stateOf(
      deckOf([
        {
          quantity: 2,
          name: 'Sol Ring',
          set: 'c19',
          collectorNumber: '221',
          tags: ['Ramp'],
          note: 'home print',
          cardId: 1,
        },
      ]),
    )
    // The line has no override; the deck's `proxy` default is what it carries.
    state.listLabels = () => ['proxy']
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 1, dest)
    const carried = { tags: ['Ramp'], labels: ['proxy'], note: 'home print' }
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'move-from', ...carried },
      { action: 'move-from', ...carried },
    ])
  })

  test('copies added this session keep their add events but leave the discard menus', () => {
    const state = stateOf(
      deckOf([
        { quantity: 2, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 },
        { quantity: 1, name: 'Brainstorm', set: 'ice', collectorNumber: '61', cardId: 2 },
      ]),
    )
    const ctx = contextOf()
    // One Sol Ring copy and the Brainstorm line were added this session.
    ctx.sessionChanges.push(createAddChange('Sol Ring', { set: 'c19', cardId: 1 }))
    state.sessionAdds.push({
      cardId: 1,
      name: 'Sol Ring',
      printing: { set: 'c19', collectorNumber: '221' },
      section: 'Main',
    })
    state.sessionAdds.push({
      cardId: 2,
      name: 'Brainstorm',
      printing: { set: 'ice', collectorNumber: '61' },
      section: 'Main',
    })
    state.sessionLineIds.push(1, 2)

    performDeckLineMove(state, ctx, 1, dest)
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'add' },
      { action: 'move-from' },
      { action: 'move-from' },
    ])
    // Only the moved line's tracking leaves; the other session add survives.
    expect(state.sessionAdds.map((record) => record.cardId)).toEqual([2])
    expect(state.sessionLineIds).toEqual([2])
    // The moved line's id is reserved while the move is pending.
    expect(state.pendingMoveIds).toEqual([1])
  })

  test('a printing resolved for the destination rides the events of a name-only line', () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 1, {
      ...dest,
      printing: { set: '2xm', collectorNumber: '270' },
    })

    expect(findCardById(state.deck, 1)).toBeNull()
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'move-from', set: '2xm', collectorNumber: '270' },
    ])
  })

  test('undo restores the line with all copies and its note, into its own section', () => {
    const state = stateOf({
      name: 'Test',
      sections: [
        { name: 'Main', cards: [] },
        {
          name: 'Sideboard',
          cards: [
            {
              quantity: 2,
              name: 'Sol Ring',
              set: 'c19',
              collectorNumber: '221',
              note: 'borrowed',
              cardId: 1,
            },
          ],
        },
      ],
    })
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 1, dest)
    expect(findCardById(state.deck, 1)).toBeNull()

    undoDeckEdit(state, ctx)
    const restored = findCardById(state.deck, 1)!
    expect(restored.card).toMatchObject({ quantity: 2, name: 'Sol Ring', note: 'borrowed' })
    expect(restored.section.name).toBe('Sideboard')
    expect(ctx.sessionChanges).toHaveLength(0)
    // Undoing the move lifts the id reservation.
    expect(state.pendingMoveIds).toEqual([])
  })

  test('a line added after a move cannot reuse the reserved id', () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()
    performDeckLineMove(state, ctx, 1, dest)

    applyDeckChange(state, createAddChange('Brainstorm', { set: 'ice', section: 'Main' }))
    const added = state.deck.sections[0]!.cards.find((card) => card.name === 'Brainstorm')!
    expect(added.cardId).not.toBe(1)
  })
})

describe('deck edit-mode — Set Custom Art', () => {
  /** A one-line deck whose `.art.json` does not exist (so the sidecar reads empty). */
  function stateWithLine(): DeckSessionState {
    return stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
  }

  test('the edit menu stages art for the save and undoes to the previous reference', async () => {
    const state = stateWithLine()
    const ctx = contextOf()

    prompts.inject(['art', 'url', 'https://example.com/first.png'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })
    prompts.inject(['art', 'url', 'https://example.com/second.png'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })

    expect(state.art.edited.get(1)).toEqual({ url: 'https://example.com/second.png' })
    // The line itself never changes, so nothing joins the changelog.
    expect(ctx.sessionChanges).toHaveLength(0)
    expect(state.dirty).toBeTrue()
    expect(lastDeckEditLabel(state)).toBe('custom art on Sol Ring')

    undoDeckEdit(state, ctx)
    expect(state.art.edited.get(1)).toEqual({ url: 'https://example.com/first.png' })
    undoDeckEdit(state, ctx)
    expect(state.art.edited.get(1)).toBeNull()
    expect(lastDeckEditLabel(state)).toBeNull()
  })

  test('removing the line afterwards drops the staged art with it', async () => {
    const state = stateWithLine()
    const ctx = contextOf()

    prompts.inject(['art', 'url', 'https://example.com/first.png'])
    await editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true })
    performDeckLineRemoval(state, ctx, 1)

    expect(pendingSessionArt(state.art)).toEqual({
      removed: new Set([1]),
      cleared: new Set(),
      added: new Map(),
    })
  })
})

describe('deck edit-mode — Edit Categories', () => {
  const deps: DeckEditDeps = { sessionConfig: {}, excludeDigitalOnly: true }

  test('records the event in the changelog, leaving the deck untouched', async () => {
    const state = stateOf(
      deckOf([{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }]),
    )
    const ctx = contextOf()
    // A deep clone, not the reference: `applyDeckChange` mutates `state.deck` in
    // place, so object identity survives whatever the apply engines do to it.
    const deckBefore = structuredClone(state.deck)

    prompts.inject(['categories', 'Ramp, Artifacts'])
    await editDeckCard(state, ctx, 1, deps)

    // Categories are not on the line: the apply engines ignore the action, so
    // the in-memory deck is unchanged, card for card.
    expect(state.deck).toEqual(deckBefore)
    expect(state.dirty).toBe(true)
    expect(ctx.sessionChanges).toMatchObject([
      { action: 'set-categories', cardName: 'Sol Ring', categories: ['Ramp', 'Artifacts'] },
    ])
    expect(lastDeckEditLabel(state)).toBe('categories on Sol Ring')
  })

  test('undo drops the changelog event', async () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    prompts.inject(['categories', 'Ramp'])
    await editDeckCard(state, ctx, 1, deps)
    undoDeckEdit(state, ctx)

    expect(ctx.sessionChanges).toHaveLength(0)
  })

  test('setting the session-start value back records nothing (latest wins)', async () => {
    const state = stateOf(deckOf([{ quantity: 1, name: 'Sol Ring', cardId: 1 }]))
    const ctx = contextOf()

    prompts.inject(['categories', 'Ramp'])
    await editDeckCard(state, ctx, 1, deps)
    expect(ctx.sessionChanges).toHaveLength(1)

    prompts.inject(['categories', ''])
    await editDeckCard(state, ctx, 1, deps)
    expect(ctx.sessionChanges).toHaveLength(0)
  })
})

/** One select prompt as the user saw it: every row's title and value. */
type CapturedSelect = { title: string; value: string }[]

type SelectElement = (question: PromptObject) => unknown

/**
 * Run `action` answering its select prompts in order from `answers`, recording
 * each prompt's rows. `prompts.inject` cannot observe a menu — an injected
 * answer skips the element entirely — so the select element itself is swapped.
 */
async function answerSelects(
  answers: readonly string[],
  action: () => Promise<void>,
): Promise<CapturedSelect[]> {
  const queue = prompts as unknown as { _injected?: unknown[] }
  const injected = queue._injected
  // Even a drained injection queue bypasses the element.
  queue._injected = undefined
  const elements = prompts.prompts as unknown as Record<string, SelectElement>
  const original = elements.select
  if (!original) throw new Error('prompts has no select element')
  const captured: CapturedSelect[] = []
  elements.select = (question) => {
    const choices = (question.choices ?? []) as Choice[]
    captured.push(choices.map((c) => ({ title: c.title, value: String(c.value) })))
    return answers[captured.length - 1]
  }
  try {
    await action()
  } finally {
    elements.select = original
    queue._injected = injected
  }
  return captured
}

describe('deck edit-mode — Move to Section in another UI language', () => {
  test('the board reads in the UI language while the saved deck keeps its English heading', async () => {
    const state = stateOf({
      name: 'Test',
      sections: [
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
        { name: 'Sideboard', cards: [] },
      ],
    })
    const ctx = contextOf()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await withSyntheticLocaleAsync('en-XA', pseudoCatalog(), async () => {
        const board = pseudoString('domain.board.sideboard')
        const menus = await answerSelects(['move', 'Sideboard'], () =>
          editDeckCard(state, ctx, 1, { sessionConfig: {}, excludeDigitalOnly: true }),
        )
        // The section picker titles the board in the UI language; its value is
        // the deck's own heading.
        expect(menus).toHaveLength(2)
        expect(menus[1]).toContainEqual({ title: board, value: 'Sideboard' })
        const printed = log.mock.calls.map((call) => String(call[0])).join('\n')
        expect(printed).toContain(`— ${board} &1`)

        // Saved while the pseudo-locale is still in force: the bytes are English.
        expect(ctx.sessionChanges).toMatchObject([{ action: 'set-section', section: 'Sideboard' }])
        const saved = serializeDeckToMarkdown(state.deck, {})
        expect(saved).toBe('\n# Test\n\n## Main\n\n## Sideboard\n- 1 Sol Ring &1\n')
        expect(saved).not.toContain(board)
      })
    } finally {
      log.mockRestore()
    }
  })
})

describe('promptNewSectionName under German', () => {
  test('typing "Sideboard" beside a custom `## Seitenboard` names the Sideboard', async () => {
    const deck: DeckData = {
      name: 'Test',
      sections: [
        { name: 'Main', cards: [] },
        { name: 'Seitenboard', cards: [] },
      ],
    }
    await withSyntheticLocaleAsync('de', { 'domain.board.sideboard': 'Seitenboard' }, async () => {
      prompts.inject(['Sideboard'])
      expect(await promptNewSectionName(deck)).toBe('Sideboard')
      prompts.inject(['seitenboard'])
      expect(await promptNewSectionName(deck)).toBe('Seitenboard')
    })
  })
})
