import { describe, it, expect } from 'bun:test'
import { type ChangeBundleList, parseChangeBundle } from '../../src/changes/change-bundle'
import type { ChangeEvent, MoveFromChange } from '../../src/changes/change-event'
import {
  saveEditSession,
  loadEditSession,
  hasEditSession,
  clearEditSession,
  editSessionKey,
} from '../../src/site/editor/edit-session-storage'
import { stubLocalStorage } from '../test-utils'

const CHANGES: ChangeEvent[] = [
  { id: '1', timestamp: 1, action: 'add', cardName: 'Sol Ring', cardId: 5 },
]

const EXPORTED_AT = '2026-06-04T00:00:00.000Z'

/** No other list is known: a move's far end carries no slug hint. */
const noSlug = (): undefined => undefined

function deckList(slug = 'my-deck'): ChangeBundleList {
  return { kind: 'deck', slug, name: 'My Deck', changes: CHANGES }
}

/** The deck session stored under `slug`, which this version wrote. */
function restored(slug: string): ChangeBundleList | null {
  const saved = loadEditSession('deck', slug)
  if (saved === 'too-old') throw new Error('expected a session this version wrote')
  return saved
}

describe('edit-session-storage', () => {
  stubLocalStorage()

  it('round-trips a saved session through load', () => {
    expect(hasEditSession('deck', 'my-deck')).toBe(false)
    saveEditSession(deckList(), EXPORTED_AT, noSlug)
    expect(hasEditSession('deck', 'my-deck')).toBe(true)

    const loaded = restored('my-deck')
    expect(loaded).not.toBeNull()
    expect(loaded!.changes).toEqual(CHANGES)
    expect(loaded!.name).toBe('My Deck')
  })

  it('round-trips a move: normalized into the bundle, denormalized back on load', () => {
    const moveOut: MoveFromChange = {
      id: 'm1',
      timestamp: 2,
      action: 'move-from',
      cardName: 'Sol Ring',
      cardId: 5,
      to: { type: 'collection', name: 'Binder' },
    }
    saveEditSession({ ...deckList(), changes: [...CHANGES, moveOut] }, EXPORTED_AT, noSlug)
    expect(restored('my-deck')?.changes).toEqual([...CHANGES, moveOut])
  })

  it('stamps the slug the resolver names onto the far end of a move', () => {
    const moveOut: MoveFromChange = {
      id: 'm1',
      timestamp: 2,
      action: 'move-from',
      cardName: 'Sol Ring',
      cardId: 5,
      to: { type: 'collection', name: 'Binder' },
    }
    saveEditSession({ ...deckList(), changes: [moveOut] }, EXPORTED_AT, (ref) =>
      ref.type === 'collection' && ref.name === 'Binder' ? 'binder-1' : undefined,
    )
    const stored = parseChangeBundle(
      globalThis.localStorage.getItem(editSessionKey('deck', 'my-deck')) ?? '',
    )
    expect(stored.ok && stored.value.moves?.map((m) => m.to)).toEqual([
      { kind: 'collection', slug: 'binder-1', name: 'Binder' },
    ])
  })

  it('keys sessions by kind and slug independently', () => {
    saveEditSession(deckList('deck-a'), EXPORTED_AT, noSlug)
    expect(loadEditSession('deck', 'deck-b')).toBeNull()
    expect(loadEditSession('collection', 'deck-a')).toBeNull()
  })

  it('clears a saved session', () => {
    saveEditSession(deckList(), EXPORTED_AT, noSlug)
    clearEditSession('deck', 'my-deck')
    expect(hasEditSession('deck', 'my-deck')).toBe(false)
    expect(loadEditSession('deck', 'my-deck')).toBeNull()
  })

  it('returns null for a corrupt stored value', () => {
    globalThis.localStorage.setItem(editSessionKey('deck', 'my-deck'), '{ not json')
    expect(loadEditSession('deck', 'my-deck')).toBeNull()
  })

  it('tells a session an older Ritual wrote from a corrupt one', () => {
    saveEditSession(deckList(), EXPORTED_AT, noSlug)
    const key = editSessionKey('deck', 'my-deck')
    const stored = globalThis.localStorage.getItem(key) ?? ''
    globalThis.localStorage.setItem(key, stored.replace('"version": 2', '"version": 1'))
    expect(loadEditSession('deck', 'my-deck')).toBe('too-old')
  })

  it('returns null for valid JSON that is not a change bundle', () => {
    globalThis.localStorage.setItem(editSessionKey('deck', 'my-deck'), '{"hello":"world"}')
    expect(loadEditSession('deck', 'my-deck')).toBeNull()
  })

  it('clears safely when storage is unavailable', () => {
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true })
    expect(() => clearEditSession('deck', 'my-deck')).not.toThrow()
  })

  it('returns null when localStorage is unavailable', () => {
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true })
    expect(() => saveEditSession(deckList(), EXPORTED_AT, noSlug)).not.toThrow()
    expect(hasEditSession('deck', 'my-deck')).toBe(false)
    expect(loadEditSession('deck', 'my-deck')).toBeNull()
  })
})
