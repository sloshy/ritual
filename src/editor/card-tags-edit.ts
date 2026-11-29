/**
 * The "Edit Tags…" helpers shared by every list type's context and selection
 * menus: the dialog's one-click suggestions and the bulk "Add Tag…" gesture.
 * A tag edit consolidates against the card's *live* tags (not the on-disk
 * baseline the label edit uses): tags are an additive vocabulary diffed one
 * tag at a time, so adding and then removing a tag in one session leaves
 * nothing pending (`recordTags` in `editor-model.ts`).
 */

import { normalizeCardTags, withCardTags, type CardTag } from '../card/card-tags'
import { compareDisplay } from '../i18n/collate'
import { TAGS_PROMPT } from './tags-prompt'
import type { PromptHost } from '../ui/prompt-host'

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

/** One line a bulk tag add targets: its card name and, when it has one, its `&N`. */
export type TagTarget = { cardName: string; cardId?: number }

/** What the selection menu's "Add Tag…" needs from the controller that opens it. */
export type BulkAddTagsParams = {
  /** The list's distinct tags, offered as one-click additions ({@link tagSuggestions}). */
  suggestions: readonly CardTag[]
  /**
   * Every line the add applies to. The flat controllers expand a tile into its
   * copies (a card added this session may have no `&N` yet, so one target
   * with no id resolves by name); a deck tile is one line under one id.
   */
  targets: readonly TagTarget[]
  /** A line's tags as the live data holds them *now*; read per target at save time. */
  liveTagsOf: (cardName: string, cardId?: number) => readonly CardTag[] | undefined
  /** The editor's per-line setter — `handleSetTagsFor`. */
  setTags: (
    cardName: string,
    tags: readonly CardTag[],
    currentTags: readonly CardTag[] | undefined,
    cardId?: number,
  ) => void
  /**
   * Runs once the union has been applied. The selection menu clears its
   * selection here, so cancelling the dialog keeps the cards selected.
   */
  onApplied: () => void
}

/**
 * The bulk "Add Tag…" gesture, once for every controller: open the tags dialog
 * empty (`mode: 'add'`) and, on save, union the typed tags onto each target's
 * *live* tag set — one `add-tag` per tag a line lacked, never a replacement.
 * The baseline is re-read per target inside the batch, not taken from the
 * selection snapshot: an earlier target in the same batch may share the line.
 */
export function bulkAddTags(prompts: PromptHost, params: BulkAddTagsParams): void {
  prompts.open(TAGS_PROMPT, {
    mode: 'add',
    current: undefined,
    suggestions: params.suggestions,
    onSave: (added) => {
      for (const target of params.targets) {
        const live = params.liveTagsOf(target.cardName, target.cardId)
        params.setTags(target.cardName, withCardTags(live, added), live, target.cardId)
      }
      params.onApplied()
    },
  })
}
