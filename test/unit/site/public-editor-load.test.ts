import { describe, expect, it } from 'bun:test'
import type { CardCategoriesJson } from '../../../src/list/card-categories-sidecar'
import { publicLoadShared } from '../../../src/site/editor/public-editor-load'

describe('publicLoadShared', () => {
  it('gives a public load no hash, no sidecar warnings and no custom art', () => {
    expect(publicLoadShared('binder', {})).toStrictEqual({
      slug: 'binder',
      contentHash: '',
      categories: null,
      categoryWarnings: [],
      customArt: undefined,
    })
  })

  it("passes the baked detail's categories through as they are", () => {
    const categories: CardCategoriesJson = { order: ['Ramp'], cards: { 'Sol Ring': ['Ramp'] } }

    expect(publicLoadShared('my-deck', { categories }).categories).toBe(categories)
  })
})
