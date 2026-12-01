/**
 * A list's public visibility, as the site config stores it: a list is public
 * unless its display name is on its type's exclude list. Changing visibility
 * edits only that exclude list, never the include lists.
 */

import type { SiteConfig } from '../../config/ritual-config'
import type { SiteSelectionConfig } from '../../config/list-selection'

/** The `site` selection keys that hold an exclude list, never the include lists. */
export type ExcludeKey = Extract<keyof SiteSelectionConfig, `exclude${string}`>

/**
 * The one visibility rule, as an in-place edit of an exclude list: hiding adds
 * `name` unless it is already there, showing removes it. Used on a store draft's
 * leaf and, through {@link withVisibility}, on a copy.
 */
export function setListHidden(names: string[], name: string, hidden: boolean): void {
  const at = names.indexOf(name)
  if (hidden && at < 0) names.push(name)
  if (!hidden && at >= 0) names.splice(at, 1)
}

/**
 * `site` with `name` added to (`hidden`) or removed from (shown) its `key`
 * exclude list. Returns a new object and leaves `site` untouched. The copy is
 * shallow: only the `key` array is new, every other key's value is shared with
 * the input. Hiding a hidden list or showing a public one returns an equal copy.
 */
export function withVisibility(
  site: Readonly<SiteConfig>,
  key: ExcludeKey,
  name: string,
  hidden: boolean,
): SiteConfig {
  const names = [...site[key]]
  setListHidden(names, name, hidden)
  return { ...site, [key]: names }
}
