/**
 * The editors' card stores' one writer of a card slot. Store-only: the rules
 * in `card-data-utils.ts` that the admin server also runs import nothing from
 * Solid, and take this writer as their `put` when a store calls them.
 */

import { reconcile } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { buildPrintingKeys, type PutCard } from './card-data-utils'

/**
 * File `card` under `key` of a store's card map, inside the store's setter.
 * The slot's own object is merged when it holds the same card (a re-fetch with
 * fresh prices), so only the readers of the leaves that moved re-run; anything
 * else is assigned. Two slots merged from one incoming object (a foreign
 * printing filed under its language key and its plain key) keep their own
 * roots but share its nested objects, so a later arrival for one also shows
 * its prices under the other: the same card's fresher prices.
 *
 * A different card is assigned, never merged leaf by leaf: a slot's root and
 * its nested objects may be shared with other slots, which a merge of another
 * card would rewrite too. That assignment is routine: an ordinary add runs it
 * when the placeholder a just-added card was seeded with (the picked printing,
 * filed into every empty by-name lowest-price slot by `useDeckCardData.addCard`)
 * gives way to the cheapest printing the price lookup names (`setPrices`), as
 * it does when a cheapest printing changed because prices moved. When the two
 * are printings of one card, Solid's dev check `IMMUTABLE_UPDATE_IN_STORE` can
 * print for the assignment, since real printings of one card share most of
 * their fields; the admin deck editor's e2e spec pins that case ("a price
 * lookup that names another cheapest printing").
 *
 * In the browser build the slot is a store proxy and the merge writes the
 * store, leaving `card` and the object the slot was loaded from untouched.
 * Solid's server build (what `bun test` runs) has no proxies: its merge copies
 * the fields onto the held object itself and does not throw.
 */
export const putCard: PutCard = (map, key, card) => {
  const held = map[key]
  if (held && card && held !== card && held.id === card.id) reconcile(card, 'id')(held)
  else map[key] = card
}

/** File every printing under its printing keys ({@link buildPrintingKeys}), each slot through {@link putCard}. */
export function putPrintingKeys(
  cards: Record<string, ScryfallCard | null>,
  printings: readonly ScryfallCard[],
): void {
  for (const [key, card] of Object.entries(buildPrintingKeys(printings))) putCard(cards, key, card)
}
