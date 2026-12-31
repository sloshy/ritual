/**
 * A CLI edit session's category edits, and the two list-level category menu rows
 * they back.
 *
 * Categories live in the `<list>.categories.json` sidecar keyed by card *name*,
 * and — unlike labels, tags and notes — a category event changes nothing in the
 * list model: the three apply engines treat the three category actions as
 * no-ops. The session's changelog is the one record of the edits: what the
 * session shows and what {@link commitSessionCategories} writes are both the
 * sidecar with the logged events replayed, so the two files cannot disagree.
 *
 * A `set-categories` whose card has left the list is dormant, as in the web
 * editors: it keeps its place in the changelog, so it counts again if a line of
 * that name returns, and a save leaves it out ({@link liveSessionChanges}).
 */

import {
  applyCategoryChangesToRecord,
  commitCategoryChanges,
  emptyCardCategoriesRecord,
  loadCardCategories,
  resolveCategoryOrder,
  type CardCategoriesRecord,
  type CommitCategoryChangesResult,
} from '../../list/card-categories-sidecar'
import {
  foldCardCategory,
  foldCategoryCardName,
  formatCardCategories,
  sameCardCategories,
  type CardCategory,
} from '../../card/card-categories'
import { loadDefaultCategories } from '../../config/ritual-config'
import {
  createRenameCategoryChange,
  createSetCategoriesChange,
  createSetCategoryOrderChange,
  isSetCategoriesFor,
  type ChangeEvent,
} from '../../changes/change-event'
import { isCategoryChange } from '../../list/card-categories-record'
import { replaceSessionChanges } from './edit-undo'
import { menuRow, type MenuChoice, type MenuSentinel } from './menu'
import type { CardSessionContext } from './strategy'
import { promptCategoryOrder, promptCategoryRename } from './prompts'
import { t } from '../../i18n/t'
import { formatUnitList } from '../../i18n/format'
import { currentLocale } from '../../i18n/runtime'
import { renderSyncMessage } from '../../sync/message'
import { directFiles, diskFiles } from '../../save/files'

/** What a CLI edit session remembers about its list's categories; the edits are in its changelog. */
export type SessionCategories = {
  /**
   * The sidecar as it is on disk, read at most once per save cycle and dropped
   * again when the session writes. Null before the first read — a session that
   * never touches categories never reads it.
   */
  baseline: CardCategoriesRecord | null
}

/** The categories an undo puts back, wrapped so "none" and "not a category edit" stay different. */
export type CategoryEdit = {
  categories: CardCategory[]
  /** The changes logged before the edit: a category rename after them applies to `categories` too. */
  loggedBefore: ReadonlySet<string>
}

/** The categories undoing `edit` gives `cardName`, under the names renames since have given them. */
export function restoredCategories(
  edit: CategoryEdit,
  cardName: string,
  changes: readonly ChangeEvent[],
): CardCategory[] {
  const renames = changes.filter(
    (change) => change.action === 'rename-category' && !edit.loggedBefore.has(change.id),
  )
  const record = applyCategoryChangesToRecord(emptyCardCategoriesRecord(), [
    createSetCategoriesChange(cardName, edit.categories),
    ...renames,
  ])
  return categoriesForCard(record, cardName)
}

/** The session's categories as they stand, or why the sidecar could not be read. */
export type SessionCategoriesLookup =
  { ok: true; record: CardCategoriesRecord } | { ok: false; message: string }

/** A session's category bookkeeping, empty. */
export function createSessionCategories(): SessionCategories {
  return { baseline: null }
}

/**
 * The list's categories as they stand in an unsaved session: the sidecar on disk
 * (read once and remembered until the session saves) with the session's own
 * logged events replayed over it.
 *
 * No `knownCardNames` is passed: a read must not warn about lines the session
 * has already removed, and it is the session's own save that prunes. An
 * unreadable sidecar is reported rather than treated as "no categories" — the
 * editor refuses the action instead of offering to overwrite a file it cannot
 * read.
 */
export async function currentSessionCategories(
  listFilePath: string,
  state: SessionCategories,
  changes: readonly ChangeEvent[],
): Promise<SessionCategoriesLookup> {
  if (state.baseline === null) {
    const loaded = await loadCardCategories(diskFiles, listFilePath)
    // Rendered for the session's own console, in the CLI's language.
    if (!loaded.ok) return { ok: false, message: renderSyncMessage(loaded.message) }
    state.baseline = loaded.categories
  }
  return { ok: true, record: applyCategoryChangesToRecord(state.baseline, changes) }
}

/**
 * Record that `cardName`'s categories are now `categories`, for an edit and for
 * the undo of one alike. The card's earlier `set-categories` gives way, and the
 * new one goes last, after any rename it must not be caught by. Nothing is
 * recorded when the other events already leave the card with those categories, so
 * restoring what the file had leaves no trace. Without a baseline (a save that
 * failed partway drops it) the file is not known, so everything is recorded.
 */
export function logCardCategories(
  ctx: CardSessionContext,
  state: SessionCategories,
  cardName: string,
  categories: readonly CardCategory[],
): void {
  const folded = foldCategoryCardName(cardName)
  const others = ctx.sessionChanges.filter((change) => !isSetCategoriesFor(change, folded))
  const record = applyCategoryChangesToRecord(state.baseline ?? emptyCardCategoriesRecord(), others)
  const settled =
    state.baseline !== null && sameCardCategories(categoriesForCard(record, cardName), categories)
  replaceSessionChanges(
    ctx,
    settled ? others : [...others, createSetCategoriesChange(cardName, categories)],
  )
}

/**
 * The session's changes without its dormant ones: each `set-categories` whose
 * card has no line among `cardNames` (folded). What a save logs and a menu counts.
 */
export function liveSessionChanges(
  changes: readonly ChangeEvent[],
  cardNames: ReadonlySet<string>,
): ChangeEvent[] {
  return changes.filter(
    (change) =>
      change.action !== 'set-categories' || cardNames.has(foldCategoryCardName(change.cardName)),
  )
}

/** One card's categories in a replayed record, primary first; empty when it has none. */
export function categoriesForCard(record: CardCategoriesRecord, cardName: string): CardCategory[] {
  return record.cards.get(foldCategoryCardName(cardName))?.categories ?? []
}

/**
 * The vocabulary the prompts offer: the categories this list already uses, in
 * their display order, followed by any configured `defaultCategories` the list
 * has not used yet.
 *
 * The union happens **here**, not in {@link resolveCategoryOrder}: that value is
 * persisted as the sidecar's `order` and hashed, so seeding it with unused
 * defaults would churn the file's bytes. A suggestion list is free to be wider
 * than what the file records.
 */
export async function sessionCategoryVocabulary(
  record: CardCategoriesRecord,
): Promise<CardCategory[]> {
  const defaults = await loadDefaultCategories()
  const order = resolveCategoryOrder(record, defaults)
  const used = new Set(order.map((category) => foldCardCategory(category)))
  return [...order, ...defaults.filter((category) => !used.has(foldCardCategory(category)))]
}

/**
 * Replay a saved session's category edits onto the sidecar, and leave in the
 * session's changelog exactly what was applied: the dormant events go, and every
 * category event goes when the sidecar could not be read, as in the web editors'
 * save, since a changelog entry must not describe an edit the file never got.
 *
 * `knownCardNames` is always supplied, so an ordinary save prunes and
 * canonicalizes exactly as the admin save tail does (the entry is pruned on
 * that save). The remembered baseline goes however the commit went: a save with
 * nothing pending is still a save, and the remembered sidecar must not go on
 * answering for a file `set-card --categories` may have rewritten meanwhile.
 */
export async function commitSessionCategories(
  listFilePath: string,
  state: SessionCategories,
  ctx: CardSessionContext,
  knownCardNames: ReadonlySet<string>,
): Promise<CommitCategoryChangesResult> {
  state.baseline = null
  const live = liveSessionChanges(ctx.sessionChanges, knownCardNames)
  const result = await commitCategoryChanges(directFiles, listFilePath, live, {
    knownCardNames,
    defaultCategories: await loadDefaultCategories(),
  })
  const applied =
    result.error === undefined ? live : live.filter((change) => !isCategoryChange(change))
  replaceSessionChanges(ctx, applied)
  return result
}

/**
 * Report what a saved session's categories commit could not do. The card lines
 * were written correctly, so both of these are warnings — but neither may be
 * silent: a sidecar the save could not read still holds the old assignments,
 * and a prune drops assignments the user made.
 */
export function warnUnreconciledCategories(result: CommitCategoryChangesResult): void {
  if (result.error !== undefined) {
    console.warn(
      t('cli.session.categoriesSidecarUnreadable', { reason: renderSyncMessage(result.error) }),
    )
  }
  if (result.pruned.length > 0) {
    console.warn(
      t('cli.session.categoriesPruned', { names: formatUnitList(currentLocale(), result.pruned) }),
    )
  }
}

/** What the two list-level category menu rows need from their session. */
export type CategoryMenuDeps = {
  filePath: string
  categories: SessionCategories
  markDirty: () => void
}

/** The `Rename Category…` / `Reorder Categories…` rows, in menu order. */
export function categoryMenuItems(): MenuChoice[] {
  return [
    menuRow('🗂️ ', '__RENAME_CATEGORY__', 'cli.categories.menuRename'),
    menuRow('🗂️ ', '__REORDER_CATEGORIES__', 'cli.categories.menuReorder'),
  ]
}

/**
 * Run whichever of the two list-level category rows `value` names; false when it
 * names neither.
 *
 * Neither row records an undo entry: {@link EditUndoEntry} names a card, and a
 * rename or reorder has none — the same rule the `Edit Deck Tags` and
 * `Edit List Labels` rows already follow. Both still append their event to
 * `ctx.sessionChanges`, so the session's save writes them to the changelog.
 */
export async function handleCategoryMenuSentinel(
  ctx: CardSessionContext,
  value: MenuSentinel,
  deps: CategoryMenuDeps,
): Promise<boolean> {
  if (value !== '__RENAME_CATEGORY__' && value !== '__REORDER_CATEGORIES__') return false
  const lookup = await currentSessionCategories(deps.filePath, deps.categories, ctx.sessionChanges)
  if (!lookup.ok) {
    // The row was handled — it just refused rather than offering to overwrite a
    // sidecar it could not read.
    console.error(t('cli.session.categoriesSidecarUnreadable', { reason: lookup.message }))
    return true
  }
  const vocabulary = await sessionCategoryVocabulary(lookup.record)
  if (vocabulary.length === 0) {
    console.log(t('cli.edit.categoriesNone'))
    return true
  }

  if (value === '__RENAME_CATEGORY__') {
    const rename = await promptCategoryRename(vocabulary)
    if (rename === null) return true
    if (foldCardCategory(rename.from) === foldCardCategory(rename.to)) return true
    const change = createRenameCategoryChange(rename.from, rename.to)
    ctx.sessionChanges.push(change)
    deps.markDirty()
    console.log(t('cli.edit.categoriesRenamed', { from: rename.from, to: rename.to }))
    return true
  }

  const order = await promptCategoryOrder(vocabulary)
  if (order === null) return true
  const change = createSetCategoryOrderChange(order)
  ctx.sessionChanges.push(change)
  deps.markDirty()
  console.log(t('cli.edit.categoriesReordered', { order: formatCardCategories(order) }))
  return true
}
