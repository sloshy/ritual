import { describe, it, expect, afterEach } from 'bun:test'
import type { ChangeEvent } from '../../src/changes/change-event'
import {
  rememberEditSession,
  recallEditSession,
  appendEditSession,
  hasAnyEditSession,
  listEditSessions,
  clearEditSessions,
  needsDiscardConfirm,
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

describe('edit-session-memory', () => {
  // Module state is a process-wide singleton; reset between cases.
  afterEach(() => clearEditSessions())

  it('returns undefined for a list that has no remembered session', () => {
    expect(recallEditSession('deck', 'never-opened')).toBeUndefined()
  })

  it('remembers and recalls a list’s pending edits', () => {
    const changes = [add('1', 5)]
    rememberEditSession('deck', 'my-deck', 'My Deck', changes, changes)
    expect(recallEditSession('deck', 'my-deck')).toEqual(changes)
  })

  it('stores a copy so later mutation of the source does not leak in', () => {
    const changes = [add('1', 5)]
    rememberEditSession('deck', 'my-deck', 'My Deck', changes, changes)
    changes.push(add('2', 6))
    expect(recallEditSession('deck', 'my-deck')).toHaveLength(1)
  })

  it('keys sessions independently by kind and slug', () => {
    rememberEditSession('deck', 'a', 'A', [add('1', 5)], [add('1', 5)])
    expect(recallEditSession('deck', 'b')).toBeUndefined()
    expect(recallEditSession('collection', 'a')).toBeUndefined()
  })

  it('distinguishes an opened-but-empty session (empty array) from an unopened one (undefined)', () => {
    rememberEditSession('deck', 'opened', 'Opened', [], [])
    expect(recallEditSession('deck', 'opened')).toEqual([])
    expect(recallEditSession('deck', 'unopened')).toBeUndefined()
  })

  it('appends onto an existing session, creating one when absent', () => {
    appendEditSession('collection', 'cards', 'Cards', [remove('1', 7)])
    appendEditSession('collection', 'cards', 'Cards', [remove('2', 8)])
    expect(recallEditSession('collection', 'cards')).toEqual([remove('1', 7), remove('2', 8)])
  })

  it('treats an empty append as a no-op (no session created)', () => {
    appendEditSession('deck', 'my-deck', 'My Deck', [])
    expect(recallEditSession('deck', 'my-deck')).toBeUndefined()
  })

  it('reports whether any session holds at least one pending edit', () => {
    expect(hasAnyEditSession()).toBe(false)
    // An opened-but-empty list (empty array) does not count as pending.
    rememberEditSession('deck', 'my-deck', 'My Deck', [], [])
    expect(hasAnyEditSession()).toBe(false)
    rememberEditSession('deck', 'my-deck', 'My Deck', [add('1', 5)], [add('1', 5)])
    expect(hasAnyEditSession()).toBe(true)
  })

  it('lists every session with pending edits, skipping opened-but-empty ones', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', [add('1', 5)], [add('1', 5)])
    rememberEditSession('collection', 'binder', 'Binder', [], [])
    appendEditSession('wanted', 'wish', 'Wish List', [remove('2', 7)])

    expect(listEditSessions()).toEqual([
      { kind: 'deck', slug: 'my-deck', name: 'My Deck', changes: [add('1', 5)] },
      { kind: 'wanted', slug: 'wish', name: 'Wish List', changes: [remove('2', 7)] },
    ])
  })

  it('lists snapshots as copies so mutating them does not corrupt the session', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', [add('1', 5)], [add('1', 5)])
    const snapshot = listEditSessions()[0]!
    snapshot.changes.push(add('2', 6))
    expect(recallEditSession('deck', 'my-deck')).toHaveLength(1)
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
    rememberEditSession('deck', 'my-deck', 'My Deck', [add('1', 5), dormant], [add('1', 5)])
    rememberEditSession('collection', 'binder', 'Binder', [dormant], [])

    expect(recallEditSession('deck', 'my-deck')).toEqual([add('1', 5), dormant])
    expect(recallEditSession('collection', 'binder')).toEqual([dormant])
    expect(listEditSessions()).toEqual([
      { kind: 'deck', slug: 'my-deck', name: 'My Deck', changes: [add('1', 5)] },
    ])
    rememberEditSession('deck', 'my-deck', 'My Deck', [dormant], [])
    expect(hasAnyEditSession()).toBe(false)
    expect(needsDiscardConfirm(0)).toBe(false)
  })

  it('appends a cross-list removal to both the restored and the live list', () => {
    rememberEditSession('deck', 'my-deck', 'My Deck', [add('1', 5)], [add('1', 5)])
    appendEditSession('deck', 'my-deck', 'My Deck', [remove('2', 7)])
    expect(recallEditSession('deck', 'my-deck')).toEqual([add('1', 5), remove('2', 7)])
    expect(listEditSessions()[0]?.changes).toEqual([add('1', 5), remove('2', 7)])
  })

  it('preserves slugs containing the key separator character', () => {
    rememberEditSession('deck', 'a:b:c', 'Colons', [add('1', 5)], [add('1', 5)])
    const snapshot = listEditSessions()[0]!
    expect(snapshot.kind).toBe('deck')
    expect(snapshot.slug).toBe('a:b:c')
  })

  it('clears every remembered session', () => {
    rememberEditSession('deck', 'a', 'A', [add('1', 5)], [add('1', 5)])
    rememberEditSession('wanted', 'b', 'B', [remove('2', 7)], [remove('2', 7)])
    clearEditSessions()
    expect(recallEditSession('deck', 'a')).toBeUndefined()
    expect(recallEditSession('wanted', 'b')).toBeUndefined()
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
      rememberEditSession('collection', 'other', 'Other', [add('1', 5)], [add('1', 5)])
      expect(needsDiscardConfirm(0)).toBe(true)
    })

    it('does not ask when another list was opened but left unedited', () => {
      rememberEditSession('collection', 'other', 'Other', [], [])
      expect(needsDiscardConfirm(0)).toBe(false)
    })
  })

  describe('sessionMemoryFor', () => {
    it('remembers under its list type and the name as it reads when remembering', () => {
      let name = 'Before'
      const memory = sessionMemoryFor('wanted', () => name)
      name = 'After'
      memory.remember('w', [add('1', 5), remove('2', 6)], [add('1', 5)])

      expect(recallEditSession('wanted', 'w')).toEqual([add('1', 5), remove('2', 6)])
      expect(recallEditSession('deck', 'w')).toBeUndefined()
      expect(listEditSessions()).toEqual([
        { kind: 'wanted', slug: 'w', name: 'After', changes: [add('1', 5)] },
      ])
    })

    it('resumes what its list type remembered, and nothing for another', () => {
      rememberEditSession('deck', 'd', 'D', [add('1', 5)], [add('1', 5)])

      expect(sessionMemoryFor('deck', () => 'D').resume('d')).toEqual([add('1', 5)])
      expect(sessionMemoryFor('collection', () => 'D').resume('d')).toBeUndefined()
    })
  })
})
