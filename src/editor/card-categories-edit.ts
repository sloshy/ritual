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
import type { UseEditorResult } from './editor-config'
import { liveCategoriesOf } from './editor-model'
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
export type CategoriesEditTarget<TData, TCardEntry> = Pick<
  UseEditorResult<TData, TCardEntry>,
  'read' | 'boundTransact'
>

/**
 * Open the "Edit Categories…" dialog for one card. Identical in every editor
 * because categories are keyed by card name — unlike tags, whose per-copy
 * baseline differs between the deck and the flat controllers — so the handler
 * lives here once.
 *
 * Seeded from the **live** record (what the user sees now); the save is one
 * `setCategories` through a transaction bound to the list the dialog opened
 * on, and it consolidates against the loaded record, which is what makes
 * "restore the original ⇒ record nothing" work. `defaultCategories` is the
 * configured vocabulary, offered after the list's own.
 */
export function openCategoriesPrompt<TData, TCardEntry>(
  prompts: PromptHost,
  editor: CategoriesEditTarget<TData, TCardEntry>,
  cardName: string,
  defaultCategories: readonly CardCategory[],
): void {
  const record = editor.read((state, ops) => liveCategoriesOf(state, ops))
  if (record === undefined) return
  const transact = editor.boundTransact()
  if (transact === null) return
  prompts.open(CATEGORIES_PROMPT, {
    current: cardCategoriesOf(record, cardName),
    suggestions: categorySuggestions(record, defaultCategories),
    onSave: (categories) => void transact((tx) => tx.setCategories(cardName, categories)),
  })
}
