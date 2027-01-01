/**
 * The cross-list physical-card index's own vocabulary.
 *
 * These live here rather than in the move endpoints because the index is the
 * general shape — `GET /api/card-index`, the MCP `find_cards` tool, `ritual
 * where`, and the admin Move Cards page all speak it — and the move flow is one
 * consumer of it.
 * `card-index.ts` importing them from `move.ts` inverted that dependency.
 */

import type { ListEntryLabel } from '../list/list-identity'
import type { CardLabel, LabelOverride } from './card-labels'
import type { CardTag } from './card-tags'
import type { Condition, Finish } from './finish-condition'
import type { CardLanguage } from './card-language'
import type { ListType } from '../list/list-type'

/**
 * One physical card in the cross-list index: the row `GET /api/card-index`, the
 * MCP `find_cards` tool and `ritual where --output json` all return, and the
 * unit the admin Move Cards page moves. Mirrors the move engine's
 * `PhysicalCard` but uses a slug-based, path-free `key` so the browser can echo
 * it back on commit without ever seeing absolute server paths. Deck entries
 * with quantity > 1 expand to one card per copy (distinguished by `copyIndex`).
 *
 * Every field a line carries is here — its list (identity and display name),
 * its section, printing, the line's own signed label override beside the
 * labels it ends up with, its tags and note — so a client finding where a card
 * lives never has to re-read the list. `categories` (a deck's name-keyed
 * sidecar) stays out: it belongs to a card name in a deck, not to a copy.
 */
export type MovePhysicalCard = ListEntryLabel & {
  key: string
  /** The section the source line sits in (a deck board, a flat list's heading; `Main` by default). */
  section: string
  name: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The line's language token, when present. Absent means `en`. */
  language?: CardLanguage
  /** The line's own signed label override, when it states one. */
  labels?: LabelOverride
  /**
   * The labels the copy ends up with: its override applied to the list's
   * default. Present (possibly empty) on deck and collection copies; absent on
   * wanted-list entries, which take no labels.
   */
  effectiveLabels?: CardLabel[]
  tags?: CardTag[]
  note?: string
  cardId?: number
  copyIndex?: number
  /**
   * Present only when the line has no `&N` in its file yet: the hash of the
   * content this row was read from. `cardId` names the card in that version of
   * the file alone, so a move or removal of it must send this back.
   */
  contentHash?: string
}

/**
 * Stable, path-free key for a physical card within a move session. Reconstructed
 * identically on the server at commit time (from the unchanged files) so the
 * browser only ever round-trips the opaque key. Matches the shape of the move engine's
 * `PhysicalCard.key` but keyed on `type:slug` rather than the absolute file path.
 */
export function moveCardKey(
  type: ListType,
  slug: string,
  cardId: number | undefined,
  name: string,
  copyIndex: number | undefined,
): string {
  return `${type}:${slug}:${cardId ?? name}:${copyIndex ?? 0}`
}

/**
 * The minimum a physical card must expose for {@link indexPhysicalCards} to key
 * it. Structural rather than an import of `move-staging.ts`'s `PhysicalCard`, so this
 * module stays free of the move engine.
 */
export type KeyablePhysicalCard = {
  key: string
  name: string
  cardId?: number
  copyIndex?: number
  listEntry: { filePath: string; ref: { type: ListType } }
}

/**
 * Rebuild the client-facing → internal key map for a batch of physical cards.
 *
 * The producer (`GET /api/card-index`) and every consumer (move commit, remove
 * commit, selected move) must derive the client key by the *same* rule, because
 * a key the consumer builds differently simply fails to resolve and the card is
 * silently reported as skipped. One function makes that impossible rather than
 * merely unlikely.
 */
export function indexPhysicalCards(
  cards: readonly KeyablePhysicalCard[],
  slugByPath: ReadonlyMap<string, string>,
): Map<string, string> {
  const byClientKey = new Map<string, string>()
  for (const card of cards) {
    const slug = slugByPath.get(card.listEntry.filePath)
    if (slug === undefined) continue
    byClientKey.set(
      moveCardKey(card.listEntry.ref.type, slug, card.cardId, card.name, card.copyIndex),
      card.key,
    )
  }
  return byClientKey
}
