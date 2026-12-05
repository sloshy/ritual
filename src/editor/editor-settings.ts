/**
 * The deployment settings the shared editor code reads: the language stamped
 * on newly added cards, the add-card search delay and the configured category
 * suggestions. Each app creates one inside its boot gate over the config in
 * force (the public site's index, the admin's config as last read) and
 * provides it with {@link EditorSettingsContext}.
 */

import { createContext, type Accessor } from 'solid-js'
import type { CardCategory } from '../card/card-categories'
import type { CardLanguage } from '../card/card-language'
import type { RitualConfig } from '../config/ritual-config'
import { resolveSearchDebounceMs } from '../config/search-debounce'
import { resolveDefaultLanguage } from './default-language'

/** What a deployment's config says about the editor. `defaultCategories` is absent on a site built before categories existed. */
export type ConfiguredEditorSettings = Readonly<
  Pick<RitualConfig, 'defaultLanguage' | 'searchDebounceMs'>
> & {
  readonly defaultCategories?: readonly CardCategory[]
}

/** Deployment settings the shared editor code reads. Never pending: each answers its shipped default until a config is in force. */
export type EditorSettings = {
  /** The language stamped on newly added cards. */
  defaultLanguage: Accessor<CardLanguage>
  /** How long the add-card dialog waits after a keystroke before it asks for suggestions. */
  searchDebounceMs: Accessor<number>
  /** The configured category suggestions, offered after a list's own. */
  defaultCategories: Accessor<readonly CardCategory[]>
}

/**
 * Answered when the config has no categories (a site built before categories
 * existed): no configured suggestions, never the shipped default vocabulary.
 */
const NO_CATEGORIES: readonly CardCategory[] = Object.freeze([])

/**
 * The editor settings over `configured`, the config in force (`undefined`
 * before one is). Plain functions read at call time, so the test seams the
 * resolvers consult keep winning over any configured value.
 */
export function createEditorSettings(
  configured: Accessor<ConfiguredEditorSettings | undefined>,
): EditorSettings {
  return {
    defaultLanguage: () => resolveDefaultLanguage(configured()?.defaultLanguage),
    searchDebounceMs: () => resolveSearchDebounceMs(configured()?.searchDebounceMs),
    defaultCategories: () => configured()?.defaultCategories ?? NO_CATEGORIES,
  }
}

export const EditorSettingsContext = createContext<EditorSettings>()
