/**
 * What the three public edit views' loaders spell identically. Plain; nothing
 * reactive.
 */

import type { ListLoad } from '../../editor/editor-model'
import type { CardCategoriesJson } from '../../list/card-categories-sidecar'

/** The fields every public editor load takes the same way. */
export type PublicLoadShared = Pick<
  ListLoad<unknown>,
  'slug' | 'contentHash' | 'categories' | 'categoryWarnings' | 'customArt'
>

/** The part of a baked list detail {@link publicLoadShared} reads. */
export type PublicLoadDetail = { categories?: CardCategoriesJson }

/**
 * A public load's shared fields. A public load has no file behind it, so no
 * content hash, no sidecar warnings and no custom art; an absent categories
 * record is null.
 */
export function publicLoadShared(slug: string, detail: PublicLoadDetail): PublicLoadShared {
  return {
    slug,
    contentHash: '',
    categories: detail.categories ?? null,
    categoryWarnings: [],
    customArt: undefined,
  }
}
