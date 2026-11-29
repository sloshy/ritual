import { describe, expect, test } from 'bun:test'
import { resolveKnownListSlug } from '../../src/site/editor/list-slug-resolver'
import type { NamedListRef } from '../../src/list-view/combined-list'

describe('resolveKnownListSlug', () => {
  test('an exact name wins over a folded match; a folded name still resolves', () => {
    const lists: NamedListRef[] = [
      { type: 'deck', slug: 'cafe', name: 'Cafe' },
      { type: 'deck', slug: 'cafe-2', name: 'Café' },
      { type: 'collection', slug: 'binder', name: 'Binder' },
    ]
    expect(resolveKnownListSlug(lists, { type: 'deck', name: 'Café' })).toBe('cafe-2')
    expect(resolveKnownListSlug(lists, { type: 'deck', name: 'CAFE' })).toBe('cafe')
    expect(resolveKnownListSlug(lists, { type: 'collection', name: 'binder' })).toBe('binder')
    expect(resolveKnownListSlug(lists, { type: 'deck', name: 'Binder' })).toBeUndefined()
  })
})
