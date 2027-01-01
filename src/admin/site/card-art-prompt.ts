import type { CardArtRef } from '../../list/card-art'
import type { ListType } from '../../list/list-type'
import type { NumberedList } from '../../list/numbered-lines'
import { promptKey } from '../../ui/prompt-host'

/**
 * The "Set Custom Art…" dialog, opened from a card's context menu.
 *
 * A prompt-host request like `move-prompt.ts`: the three editor pages open it
 * with the card they targeted, and one {@link CardArtModal} mounted in the app
 * shell renders whatever is pending.
 * Admin-only, because the write goes straight to `PUT /api/art/:type/:slug` —
 * custom art is list metadata and never joins the deferred change pipeline the
 * public editor exports. The one exception is a card the session added, whose
 * line the route cannot find yet: see {@link CardArtPrompt.staged}.
 */

/** The card a pending custom-art edit targets, and what to do with the result. */
export type CardArtPrompt = {
  listType: ListType
  slug: string
  /** The card line's `&N` — the sidecar's key. */
  cardId: number
  /** The version of the list `cardId` was read from. */
  contentHash: string
  /** Named in the dialog so the user can see which card they picked. */
  cardName: string
  /** The card's current reference, seeding the form; null when it has none. */
  current: CardArtRef | null
  /**
   * The card has no line in the saved file yet (this session added it), so the
   * art route would refuse its id. The dialog writes nothing and hands the
   * reference back to be staged with the pending changes, which the next save
   * flushes — see `src/editor/pending-art.ts`.
   */
  staged?: boolean
  /**
   * Adopt the write into the page's in-memory art, so the tile re-renders, and
   * the list file's new hash when the write had to number it.
   */
  onSaved: (art: CardArtRef | null, listNumbered?: NumberedList) => void
}

/** The custom-art dialog's key. Only the admin app offers it. */
export const CARD_ART_PROMPT = promptKey<CardArtPrompt>('card-art')
