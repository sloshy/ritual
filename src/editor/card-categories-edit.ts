/**
 * The editors' shared, pure category-edit body — the `card-tags-edit.ts` sibling,
 * far smaller because a `set-categories` is one whole-list, latest-wins event
 * rather than a per-value delta.
 *
 * UI-layer, so its refusals are rendered strings (the `section-edits.ts`
 * precedent); it is not on the persistence fence.
 */

import { CATEGORIES_PROMPT } from './categories-prompt'
import type { PromptHost } from '../ui/prompt-host'
import { foldCardCategory, hasCardCategory, type CardCategory } from '../card/card-categories'
import {
  cardCategoriesOf,
  resolveCategoryOrder,
  type CardCategoriesRecord,
} from '../list/card-categories-record'

/**
 * The categories a list's own cards already use, in vocabulary order, followed
 * by the configured defaults it does not name — the dialog's one-click
 * additions. Deduped by fold, keeping the first spelling seen.
 */
export function categorySuggestions(
  record: CardCategoriesRecord,
  defaults: readonly CardCategory[],
): CardCategory[] {
  const suggestions: CardCategory[] = []
  const seen = new Set<string>()
  for (const name of resolveCategoryOrder(record)) {
    const key = foldCardCategory(name)
    if (seen.has(key)) continue
    seen.add(key)
    suggestions.push(name)
  }
  for (const name of defaults) {
    const key = foldCardCategory(name)
    if (seen.has(key)) continue
    seen.add(key)
    suggestions.push(name)
  }
  return suggestions
}

/** How many of the list's cards hold `category`. Drives the Manage modal's count column. */
export function categoryUsageCount(record: CardCategoriesRecord, category: CardCategory): number {
  let count = 0
  for (const entry of record.cards.values()) {
    if (hasCardCategory(entry.categories, category)) count++
  }
  return count
}

/** What {@link openCategoriesPrompt} needs of an editor session. */
export type CategoriesEditTarget = {
  categoriesRecord: () => CardCategoriesRecord
  handleSetCategoriesFor: (cardName: string, categories: CardCategory[]) => void
}

/**
 * Open the "Edit Categories…" dialog for one card. Identical in every editor
 * because categories are keyed by card name — unlike tags, whose per-copy
 * baseline differs between the deck and the flat controllers — so the handler
 * lives here once.
 *
 * Seeded from the **live** record (what the user sees now); the *baseline* an
 * edit is compared against is the loaded one, inside `handleSetCategoriesFor`,
 * which is what makes "restore the original ⇒ record nothing" work.
 * `defaultCategories` is the configured vocabulary, offered after the list's own.
 */
export function openCategoriesPrompt(
  prompts: PromptHost,
  editor: CategoriesEditTarget,
  cardName: string,
  defaultCategories: readonly CardCategory[],
): void {
  const record = editor.categoriesRecord()
  prompts.open(CATEGORIES_PROMPT, {
    current: cardCategoriesOf(record, cardName),
    suggestions: categorySuggestions(record, defaultCategories),
    onSave: (categories) => editor.handleSetCategoriesFor(cardName, categories),
  })
}
