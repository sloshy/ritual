/**
 * What the three admin editor pages' loaders and price hooks share: the
 * fields every load takes from its body the same way, and the price lookup
 * for an added card. Plain functions; nothing reactive.
 */

import type { ListLoad } from '../../editor/editor-model'
import type { DeckCardDataActions } from '../../editor/useDeckCardData'
import type { EntryCardDataActions } from '../../editor/useEntryCardData'
import type { ListImageRef } from '../../list/list-image'
import type { ListType } from '../../list/list-type'
import type { ScryfallCard } from '../../scryfall/types'
import * as api from './api'
import type { WholeListLoad } from './api'
import type { ListImageCardOption } from './list-image-cards'

/** What the admin page shows beside the list, from the same load: its cover and the cards a cover may point at. */
export type AdminLoadExtras = {
  /** The list's cover image, as the file has it. */
  image: ListImageRef | undefined
  /**
   * The cover picker's rows. They come from the load body, so a card added in
   * this session (whose `&N` exists only client-side until the next save) is
   * never offered as a cover.
   */
  imageCards: readonly ListImageCardOption[]
}

/** The fields every admin editor load takes from its body the same way. */
type AdminLoadShared = Pick<
  ListLoad<unknown>,
  'slug' | 'contentHash' | 'unnumbered' | 'categories' | 'categoryWarnings' | 'customArt'
> &
  Pick<AdminLoadExtras, 'image'>

/** The part of a full load body {@link adminLoadShared} reads. */
export type SharedLoadBody = Pick<
  WholeListLoad<ListType>,
  'contentHash' | 'unnumbered' | 'categories' | 'categoryWarnings' | 'customArt' | 'image'
>

/** A load's shared fields from its body: an absent categories record is null, absent warnings are none. */
export function adminLoadShared(slug: string, body: SharedLoadBody): AdminLoadShared {
  return {
    slug,
    contentHash: body.contentHash,
    unnumbered: body.unnumbered,
    categories: body.categories ?? null,
    categoryWarnings: body.categoryWarnings ?? [],
    customArt: body.customArt,
    image: body.image,
  }
}

/** No cover options: what the picker shows before a load. */
export const NO_IMAGE_CARDS: readonly ListImageCardOption[] = []

/**
 * A flat editor's `onCardAdded`: the added card's representative printing and
 * its printings, from `/api/card-price`. A card the search already resolved
 * keeps its own printing. Rejects when the request does (the editor ignores it).
 */
export function flatCardPriceLoader(
  setPrices: EntryCardDataActions['setPrices'],
): (cardName: string, scryfallCard?: ScryfallCard) => Promise<void> {
  return async (cardName, scryfallCard) => {
    const data = await api.cardPrice(cardName)
    setPrices(
      cardName,
      scryfallCard ? undefined : (data.representative ?? undefined),
      data.printings.length > 0 ? data.printings : undefined,
    )
  }
}

/**
 * The deck editor's `onCardAdded`: {@link flatCardPriceLoader}'s lookup, with
 * the cheapest printing per store the deck's card store also keeps. Rejects
 * when the request does (the editor ignores it).
 */
export function deckCardPriceLoader(
  setPrices: DeckCardDataActions['setPrices'],
): (cardName: string, scryfallCard?: ScryfallCard) => Promise<void> {
  return async (cardName, scryfallCard) => {
    const data = await api.cardPrice(cardName)
    setPrices(
      cardName,
      data.lowestPriceCard,
      data.lowestPriceCardEur,
      data.lowestPriceCardTix,
      scryfallCard ? undefined : (data.representative ?? undefined),
      data.printings.length > 0 ? data.printings : undefined,
    )
  }
}
