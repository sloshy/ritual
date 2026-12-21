import {
  applyDeckAddToContent,
  type DeckAddPlacement,
  type DeckAddResult,
  type DeckLineArt,
} from '../../src/list/line-mutate'
import type { EntryRef } from '../../src/list/entry-ref'

/** A deck add over markdown, with no placement and no line wearing art unless a test says so. */
export function addToDeckText(
  content: string,
  card: EntryRef,
  copies: number,
  placement: DeckAddPlacement = {},
  artOf: DeckLineArt = () => undefined,
): DeckAddResult {
  return applyDeckAddToContent(content, card, copies, placement, artOf)
}
