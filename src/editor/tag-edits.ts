/**
 * The editor's tag-edit rules, pure over a tag edit: what one "set the tags
 * to …" gesture targets, and the per-tag inputs it applies. A leaf module, so
 * the editor model can use it without reaching the prompts.
 */

import { tagEditChanges, type ChangeInput } from '../changes/change-event'
import type { CardTag } from '../card/card-tags'

/** What one tag edit targets and asks for. */
export type CardTagsEdit = {
  cardName: string
  /** The exact copy, when the tile has an `&N`; a card added this session may not yet. */
  cardId?: number
  /** The tags the card should end up with — `[]` clears every tag. */
  tags: readonly CardTag[]
  /** The card's tags right now, as the live data holds them. */
  currentTags: readonly CardTag[] | undefined
}

/**
 * The `add-tag` / `remove-tag` inputs that turn `currentTags` into `tags`, in
 * canonical order — what the live data is updated with.
 */
export function tagEditInputs(edit: CardTagsEdit): ChangeInput[] {
  // The one statement of the per-tag delta, shared with `consolidateTagEdits`,
  // so the live data and the recorded events cannot disagree.
  return tagEditChanges(edit.cardName, edit.tags, edit.currentTags, edit.cardId)
}
