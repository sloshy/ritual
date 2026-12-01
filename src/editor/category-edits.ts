/**
 * The editor's category rules, pure over a categories record: the vocabulary
 * order every guard validates against, why a rename is refused, and the record
 * a save's pruning leaves. A leaf module, so the editor model can use it
 * without reaching the prompts.
 *
 * UI-layer, so its refusals are rendered strings (the `section-edits.ts`
 * precedent); it is not on the persistence fence.
 */

import { t } from '../i18n/t'
import { renderSyncMessage } from '../sync/message'
import {
  foldCardCategory,
  foldCategoryCardName,
  parseCardCategory,
  type CardCategory,
} from '../card/card-categories'
import { sameFields, sameItems, type FieldEquals } from '../ui/equals'
import {
  pruneCardCategories,
  resolveCategoryOrder,
  type CardCategoriesRecord,
  type CardCategoryEntry,
} from '../list/card-categories-record'

/**
 * Why a rename is refused, or null. Mirrors `sectionNameError`: empty,
 * malformed (the shared shape rule), or already used by another category
 * case-insensitively. `currentName` is the category being renamed, so a pure
 * case change of the same name is allowed.
 */
export function categoryRenameError(
  order: readonly CardCategory[],
  name: string,
  currentName?: string,
): string | null {
  const parsed = parseCardCategory(name)
  if (!parsed.ok) {
    return t('ui.editor.categoryInvalid', { reason: renderSyncMessage(parsed.error) })
  }
  const key = foldCardCategory(parsed.category)
  const currentKey = currentName === undefined ? undefined : foldCardCategory(currentName)
  const clash = order.find((existing) => foldCardCategory(existing) === key)
  if (clash !== undefined && key !== currentKey) {
    return t('ui.editor.categoryExists', { name: clash })
  }
  return null
}

/**
 * The list's categories in display order — the vocabulary the Manage modal lists
 * **and the one every editor guard validates against**, so a rename can never
 * land on a category the cards use but `order` does not name. The editors' one
 * name for that list; the sidecar's `resolveCategoryOrder` is the rule.
 */
export function categoryManagerOrder(record: CardCategoriesRecord): CardCategory[] {
  return resolveCategoryOrder(record)
}

/**
 * The record with the given card names' entries dropped — what a save reports in
 * `prunedCategories` after its removals took the list's last line of a name.
 * Pure; `order` is untouched, exactly as {@link pruneCardCategories} leaves it.
 */
export function recordWithoutCardNames(
  record: CardCategoriesRecord,
  names: readonly string[],
): CardCategoriesRecord {
  if (names.length === 0) return record
  const gone = new Set(names.map(foldCategoryCardName))
  const kept = new Set([...record.cards.keys()].filter((key) => !gone.has(key)))
  return pruneCardCategories(record, kept).categories
}

/** Whether two card entries hold the same stored name and categories, in order. */
const sameCategoryEntry = sameFields<CardCategoryEntry>({
  name: Object.is,
  categories: (a, b) => sameItems(a, b),
})

/** Whether two records' card maps hold the same keys with the same entries. */
function sameCategoryEntries(
  a: CardCategoriesRecord['cards'],
  b: CardCategoriesRecord['cards'],
): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [key, entry] of a) {
    const other = b.get(key)
    if (other === undefined || !sameCategoryEntry(entry, other)) return false
  }
  return true
}

/** The record's fields, each with its comparison. */
const RECORD_FIELDS = {
  order: (a, b) => sameItems(a, b),
  cards: sameCategoryEntries,
} satisfies FieldEquals<CardCategoriesRecord>

/**
 * Whether two records hold the same vocabulary order and, for every card, the
 * same stored name and the same categories in the same order. Exact strings:
 * the JSON the pages read is built from them. The order the card entries were
 * filed in is not compared: every serializer sorts them
 * (`orderedCategoryEntries`).
 */
export const sameCategoriesRecord: (a: CardCategoriesRecord, b: CardCategoriesRecord) => boolean =
  sameFields<CardCategoriesRecord>(RECORD_FIELDS)
