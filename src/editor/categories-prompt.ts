/**
 * The "Edit Categories…" dialog's request and key, the `tags-prompt.ts`
 * sibling: the card context menus that open it are unmounted the moment they
 * act, so the request lives in the app's prompt host (`ui/prompt-host.ts`), and
 * one `CategoriesEditDialog` mounted in the editor shell renders it.
 */

import { promptKey } from '../ui/prompt-host'
import type { CardCategory } from '../card/card-categories'

/** A pending "edit this card's categories" request. */
export interface CategoriesPrompt {
  /** The card's categories right now (undefined = none); seeds the field. */
  current: readonly CardCategory[] | undefined
  /**
   * Categories used elsewhere in the list, then the configured defaults,
   * offered as one-click additions.
   */
  suggestions: readonly CardCategory[]
  /** Apply the edited, ordered list (`[]` clears). The dialog closes itself first. */
  onSave: (categories: CardCategory[]) => void
}

/** The categories dialog's key. Both apps offer it. */
export const CATEGORIES_PROMPT = promptKey<CategoriesPrompt>('categories')
