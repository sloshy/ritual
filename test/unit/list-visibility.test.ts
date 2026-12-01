import { describe, expect, test } from 'bun:test'
import { setListHidden, withVisibility } from '../../src/admin/site/list-visibility'
import type { SiteConfig } from '../../src/config/ritual-config'

function site(): SiteConfig {
  return {
    includeDecks: ['*'],
    includeCollections: ['*'],
    includeWantedLists: ['*'],
    excludeDecks: ['Old Deck'],
    excludeCollections: ['Binder'],
    excludeWantedLists: [],
    distDir: './dist',
  }
}

describe('withVisibility', () => {
  test('hiding adds the name to the exclude list', () => {
    expect(withVisibility(site(), 'excludeDecks', 'New Deck', true).excludeDecks).toEqual([
      'Old Deck',
      'New Deck',
    ])
  })

  test('showing removes the name from the exclude list', () => {
    expect(withVisibility(site(), 'excludeDecks', 'Old Deck', false).excludeDecks).toEqual([])
  })

  test('leaves every other key as it was', () => {
    const before = site()
    const after = withVisibility(before, 'excludeDecks', 'New Deck', true)
    const { excludeDecks: _changed, ...rest } = after
    const { excludeDecks: _original, ...restBefore } = before
    expect(rest).toEqual(restBefore)
  })

  test('does not modify the input', () => {
    const before = site()
    withVisibility(before, 'excludeDecks', 'New Deck', true)
    withVisibility(before, 'excludeCollections', 'Binder', false)
    expect(before).toEqual(site())
  })

  test('hiding a hidden list or showing a public one changes nothing', () => {
    expect(withVisibility(site(), 'excludeCollections', 'Binder', true)).toEqual(site())
    expect(withVisibility(site(), 'excludeWantedLists', 'Wants', false)).toEqual(site())
  })

  test('the result never shares the edited exclude list with the input', () => {
    const before = site()
    const after = withVisibility(before, 'excludeCollections', 'Binder', true)
    expect(after.excludeCollections).not.toBe(before.excludeCollections)
  })
})

describe('setListHidden', () => {
  test('hiding appends the name once', () => {
    const names = ['A']
    setListHidden(names, 'B', true)
    setListHidden(names, 'B', true)
    expect(names).toEqual(['A', 'B'])
  })

  test('showing removes the name, and showing a public one changes nothing', () => {
    const names = ['A', 'B']
    setListHidden(names, 'A', false)
    setListHidden(names, 'C', false)
    expect(names).toEqual(['B'])
  })
})
