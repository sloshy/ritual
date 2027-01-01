/**
 * The "Edit Tags…" helpers shared by every list type's context and selection
 * menus: the dialog's one-click suggestions, the two tag edits over a
 * transaction, and the bulk "Add Tag…" gesture.
 * A tag edit consolidates against the card's *live* tags (not the on-disk
 * baseline the label edit uses): tags are an additive vocabulary diffed one
 * tag at a time, so adding and then removing a tag in one session leaves
 * nothing pending (`recordTags` in `editor-model.ts`).
 */

import { normalizeCardTags, withCardTags, type CardTag } from '../card/card-tags'
import { compareDisplay } from '../i18n/collate'
import { TAGS_PROMPT } from './tags-prompt'
import type { PromptHost } from '../ui/prompt-host'
import type { EditTransaction } from './edit-transaction'
import type { LineTarget } from './edit-gestures'

/** Anything that can carry a tag set — an entry of any list type. */
export type TaggedEntry = { tags?: readonly CardTag[] }

/**
 * Every tag used anywhere in `entries`, as one canonical set — the dialog's
 * one-click suggestions. The dialog hides the ones the draft already holds, so
 * the targeted card's own tags need no special treatment here.
 */
export function tagSuggestions(entries: readonly TaggedEntry[]): CardTag[] {
  // Chips a person reads, so display collation — the pinned data order
  // `normalizeCardTags` gives is for the file, not the eye.
  return normalizeCardTags(entries.flatMap((entry) => entry.tags ?? [])).sort(compareDisplay)
}

/** One line a tag edit targets: its card name and its `&N` (none for a line without one). */
export type TagTarget = LineTarget

/**
 * Set each targeted line's tags to exactly `tags`, consolidating against the
 * line's live tags as the transaction holds them (the "Edit Tags…" dialog's
 * save). A target without an id is skipped: the editor does not edit a line
 * that has no id.
 */
export function setTagsOn<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  targets: readonly TagTarget[],
  tags: readonly CardTag[],
): void {
  for (const { cardName, cardId } of targets) {
    if (cardId === undefined) continue
    const live = tx.ops.findTags(tx.data, cardName, tx.currentId(cardId))
    tx.setTags({ cardName, cardId, tags, currentTags: live })
  }
}

/**
 * Union `added` onto each targeted line's live tags: one `add-tag` per tag a
 * line lacked, never a replacement. Each line's tags are read from the
 * transaction as the targets before it left them (two targets may share a
 * line). A target without an id is skipped, as for {@link setTagsOn}.
 */
export function addTagsTo<TData, TCardEntry>(
  tx: EditTransaction<TData, TCardEntry>,
  targets: readonly TagTarget[],
  added: readonly CardTag[],
): void {
  for (const { cardName, cardId } of targets) {
    if (cardId === undefined) continue
    const live = tx.ops.findTags(tx.data, cardName, tx.currentId(cardId))
    tx.setTags({ cardName, cardId, tags: withCardTags(live, added), currentTags: live })
  }
}

/** What the selection menu's "Add Tag…" needs from the controller that opens it. */
export type BulkAddTagsParams = {
  /** The list's distinct tags, offered as one-click additions ({@link tagSuggestions}). */
  suggestions: readonly CardTag[]
  /** Union the typed tags onto every targeted line (the controller's transaction over {@link addTagsTo}). */
  apply: (added: readonly CardTag[]) => void
  /**
   * Runs once the union has been applied. The selection menu clears its
   * selection here, so cancelling the dialog keeps the cards selected.
   */
  onApplied: () => void
}

/**
 * The bulk "Add Tag…" gesture, once for every controller: open the tags dialog
 * empty (`mode: 'add'`) and, on save, hand the typed tags to `apply`.
 */
export function bulkAddTags(prompts: PromptHost, params: BulkAddTagsParams): void {
  prompts.open(TAGS_PROMPT, {
    mode: 'add',
    current: undefined,
    suggestions: params.suggestions,
    onSave: (added) => {
      params.apply(added)
      params.onApplied()
    },
  })
}
