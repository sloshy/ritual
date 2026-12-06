import { describe, it, expect, afterEach } from 'bun:test'
import type { ChangeEvent } from '../../src/changes/change-event'
import type { RememberedSession } from '../../src/editor/editor-model'
import type { DeckData } from '../../src/list/deck'
import type { ListType } from '../../src/list/list-type'
import type { CollectionCardEntry } from '../../src/list/site-data'
import { makeCollectionEntry } from '../fixtures/lists'
import {
  rememberEditSession,
  appendEditSession,
  hasAnyEditSession,
  listEditSessions,
  clearEditSessions,
  needsDiscardConfirm,
  rememberedMadeLines,
  sessionMemoryFor,
} from '../../src/site/editor/edit-session-memory'

const add = (id: string, cardId: number): ChangeEvent => ({
  id,
  timestamp: Number(id),
  action: 'add',
  cardName: 'Sol Ring',
  cardId,
})

const remove = (id: string, cardId: number): ChangeEvent => ({
  id,
  timestamp: Number(id),
  action: 'remove',
  cardName: 'Island',
  cardId,
})

/** A session as the editor remembers it, recorded against `baseline` (none by default). */
const session = <TData = never>(
  changes: readonly ChangeEvent[],
  baseline: TData | null = null,
  listLabels: RememberedSession<TData>['listLabels'] = undefined,
): RememberedSession<TData> => ({ changes, baseline, listLabels })

/** What an editor of `kind` would resume for `slug`. */
const recall = <K extends ListType>(kind: K, slug: string) =>
  sessionMemoryFor(kind, () => '').resume(slug)

/** The pending list remembered for a list, or undefined when none is. */
const changesOf = (kind: ListType, slug: string): readonly ChangeEvent[] | undefined =>
  recall(kind, slug)?.changes

/** A deck as the deck editor holds it: a baseline to remember. */
const DECK_BASELINE: DeckData = { name: 'My Deck', sections: [] }

describe('edit-session-memory', () => {
  // Module state is a process-wide singleton; reset between cases.
  afterEach(() => clearEditSessions())

  it('returns undefined for a list that has no remembered session', () => {
    expect(changesOf('deck', 'never-opened')).toBeUndefined()
  })

  it('remembers and recalls a list’s pending edits', () => {
    const changes = [add('1', 5)]
    rememberEditSession('deck', 'my-deck', 'My Deck', session(changes), changes)
    expect(changesOf('deck', 'my-deck')).toEqual(changes)
  })

  it('stores a copy so later mutation of the source does not leak in', () => {
    const changes = [add('1', 5)]
    rememberEditSession('deck', 'my-deck', 'My Deck', session(changes), changes)
    changes.push(add('2', 6))
    expect(changesOf('deck', 'my-deck')).toHaveLength(1)
  })

  it('keys sessions independently by kind and slug', () => {
    rememberEditSession('deck', 'a', 'A', session([add('1', 5)]), [add('1', 5)])
    expect(changesOf('deck', 'b')).toBeUndefined()
    expect(changesOf('collection', 'a')).toBeUndefined()
  })

  it('distinguishes an opened-but-empty session (empty array) from an unopened one (undefined)', () => {
    rememberEditSession('deck', 'opened', 'Opened', session([]), [])
    expect(changesOf('deck', 'opened')).toEqual([])
    expect(changesOf('deck', 'unopened')).toBeUndefined()
  })

  it('appends onto an existing session, creating one when absent', () => {
    appendEditSession('collection', 'cards', 'Cards', [remove('1', 7)])
    appendEditSession('collection', 'cards', 'Cards', [remove('2', 8)])
    expect(changesOf('collection', 'cards')).toEqual([remove('1', 7), remove('2', 8)])
  })

  it('treats an empty append as a no-op (no session created)', () => {
    appendEditSession('deck', 'my-deck', 'My Deck', [])
    expect(changesOf('deck', 'my-deck')).toBeUndefined()
  })

  it('reports whether any session holds at least one pending edit', () => {
    expect(hasAnyEditSession()).toBe(false)
    // An opened-but-empty list (empty array) does not count as pending.
    rememberEditSession('deck', 'my-deck', 'My Deck', session([]), [])
    expect(hasAnyEditSession()).toBe(false)
    rememberEditSession('deck', 'my-deck', 'My Deck', session([add('1', 5)]), [add('1', 5)])
    expect(hasAnyEditSession()).toBe(true)
  })

  it('lists every session with pending edits, skipping opened-but-empty ones', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', session([add('1', 5)]), [add('1', 5)])
    rememberEditSession('collection', 'binder', 'Binder', session([]), [])
    appendEditSession('wanted', 'wish', 'Wish List', [remove('2', 7)])

    expect(listEditSessions()).toEqual([
      { kind: 'deck', slug: 'my-deck', name: 'My Deck', changes: [add('1', 5)] },
      { kind: 'wanted', slug: 'wish', name: 'Wish List', changes: [remove('2', 7)] },
    ])
  })

  it('lists snapshots as copies so mutating them does not corrupt the session', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', session([add('1', 5)]), [add('1', 5)])
    const snapshot = listEditSessions()[0]!
    snapshot.changes.push(add('2', 6))
    expect(changesOf('deck', 'my-deck')).toHaveLength(1)
  })

  it('restores the whole pending list but exports and counts only the live changes', () => {
    // A dormant category event: its card has no line, so it is restored with
    // the session and never exported or counted as work to lose.
    const dormant: ChangeEvent = {
      id: '9',
      timestamp: 9,
      action: 'set-categories',
      cardName: 'Gone Card',
      categories: ['Ramp'],
    }
    rememberEditSession('deck', 'my-deck', 'My Deck', session([add('1', 5), dormant]), [
      add('1', 5),
    ])
    rememberEditSession('collection', 'binder', 'Binder', session([dormant]), [])

    expect(changesOf('deck', 'my-deck')).toEqual([add('1', 5), dormant])
    expect(changesOf('collection', 'binder')).toEqual([dormant])
    expect(listEditSessions()).toEqual([
      { kind: 'deck', slug: 'my-deck', name: 'My Deck', changes: [add('1', 5)] },
    ])
    rememberEditSession('deck', 'my-deck', 'My Deck', session([dormant]), [])
    expect(hasAnyEditSession()).toBe(false)
    expect(needsDiscardConfirm(0)).toBe(false)
  })

  it('appends a cross-list removal to both the restored and the live list', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', session([add('1', 5)]), [add('1', 5)])
    appendEditSession('deck', 'my-deck', 'My Deck', [remove('2', 7)])
    expect(changesOf('deck', 'my-deck')).toEqual([add('1', 5), remove('2', 7)])
    expect(listEditSessions()[0]?.changes).toEqual([add('1', 5), remove('2', 7)])
  })

  it('keeps an entry’s baseline and labels when changes are appended to it', () => {
    const baseline: CollectionCardEntry[] = []
    rememberEditSession(
      'collection',
      'binder',
      'Binder',
      session([add('1', 5)], baseline, ['sale']),
      [add('1', 5)],
    )
    appendEditSession('collection', 'binder', 'Binder', [remove('2', 7)])
    const recalled = recall('collection', 'binder')
    expect(recalled?.baseline).toBe(baseline)
    expect(recalled?.listLabels).toEqual(['sale'])
  })

  it('records no baseline for an entry an append creates', () => {
    appendEditSession('wanted', 'wish', 'Wish List', [remove('2', 7)])
    expect(recall('wanted', 'wish')).toEqual({
      changes: [remove('2', 7)],
      baseline: null,
      listLabels: undefined,
    })
  })

  it('preserves slugs containing the key separator character', () => {
    rememberEditSession('deck', 'a:b:c', 'Colons', session([add('1', 5)]), [add('1', 5)])
    const snapshot = listEditSessions()[0]!
    expect(snapshot.kind).toBe('deck')
    expect(snapshot.slug).toBe('a:b:c')
  })

  it('clears every remembered session', () => {
    rememberEditSession('deck', 'a', 'A', session([add('1', 5)]), [add('1', 5)])
    rememberEditSession('wanted', 'b', 'B', session([remove('2', 7)]), [remove('2', 7)])
    clearEditSessions()
    expect(changesOf('deck', 'a')).toBeUndefined()
    expect(changesOf('wanted', 'b')).toBeUndefined()
    expect(hasAnyEditSession()).toBe(false)
  })

  describe('needsDiscardConfirm', () => {
    it('does not ask when nothing is pending anywhere', () => {
      expect(needsDiscardConfirm(0)).toBe(false)
    })

    it('asks when the open list has pending edits', () => {
      expect(needsDiscardConfirm(2)).toBe(true)
    })

    // Edit mode is site-wide: leaving it drops every list's in-memory session,
    // so another list's pending edits have to be confirmed too.
    it('asks when another list has pending edits, even with none on this one', () => {
      rememberEditSession('collection', 'other', 'Other', session([add('1', 5)]), [add('1', 5)])
      expect(needsDiscardConfirm(0)).toBe(true)
    })

    it('does not ask when another list was opened but left unedited', () => {
      rememberEditSession('collection', 'other', 'Other', session([]), [])
      expect(needsDiscardConfirm(0)).toBe(false)
    })
  })

  describe('sessionMemoryFor', () => {
    it('remembers under its list type and the name as it reads when remembering', () => {
      let name = 'Before'
      const memory = sessionMemoryFor('wanted', () => name)
      name = 'After'
      memory.remember('w', session([add('1', 5), remove('2', 6)]), [add('1', 5)])

      expect(changesOf('wanted', 'w')).toEqual([add('1', 5), remove('2', 6)])
      expect(changesOf('deck', 'w')).toBeUndefined()
      expect(listEditSessions()).toEqual([
        { kind: 'wanted', slug: 'w', name: 'After', changes: [add('1', 5)] },
      ])
    })

    it('resumes what its list type remembered, and nothing for another', () => {
      rememberEditSession('deck', 'd', 'D', session([add('1', 5)]), [add('1', 5)])

      expect(sessionMemoryFor('deck', () => 'D').resume('d')?.changes).toEqual([add('1', 5)])
      expect(sessionMemoryFor('collection', () => 'D').resume('d')).toBeUndefined()
    })

    it('resumes the baseline and default labels the changes were recorded against', () => {
      const memory = sessionMemoryFor('deck', () => 'My Deck')
      memory.remember('my-deck', session([add('1', 5)], DECK_BASELINE, ['proxy']), [add('1', 5)])

      const resumed = memory.resume('my-deck')
      expect(resumed?.changes).toEqual([add('1', 5)])
      expect(resumed?.baseline).toBe(DECK_BASELINE)
      expect(resumed?.listLabels).toEqual(['proxy'])
    })
  })

  describe('rememberedMadeLines', () => {
    /** A deck holding Sol Ring under `&5`: the list a session was recorded against. */
    const RING_DECK: DeckData = {
      name: 'Ring Deck',
      sections: [{ name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 5 }] }],
    }
    const plusOne = add('1', 5)
    const added = (id: string, cardName: string, cardId: number): ChangeEvent => ({
      id,
      timestamp: Number(id),
      action: 'add',
      cardName,
      cardId,
    })

    it('answers a card added under an `&N` the baseline does not hold, and not a `+` on a held line', () => {
      const changes = [plusOne, added('2', 'Mana Vault', 6)]
      rememberEditSession('deck', 'ring', 'Ring Deck', session(changes, RING_DECK), changes)

      expect(rememberedMadeLines()).toEqual([
        { list: { kind: 'deck', name: 'Ring Deck' }, lines: [{ name: 'Mana Vault', cardId: 6 }] },
      ])
    })

    it('answers an `&N` the baseline holds under another card, read through the flat lookup', () => {
      const binder = [makeCollectionEntry({ name: 'Island', cardId: 5 })]
      const changes = [plusOne]
      rememberEditSession('collection', 'binder', 'Binder', session(changes, binder), changes)

      expect(rememberedMadeLines()).toEqual([
        { list: { kind: 'collection', name: 'Binder' }, lines: [{ name: 'Sol Ring', cardId: 5 }] },
      ])
    })

    it('answers nothing for a session without a baseline', () => {
      appendEditSession('deck', 'elsewhere', 'Elsewhere', [added('3', 'Mana Vault', 9)])

      expect(rememberedMadeLines()).toEqual([])
    })
  })
})
