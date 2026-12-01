import { type Accessor, createStore } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { type AddCardToStore, seedNameRepresentative } from './card-data-utils'
import { putCard } from './card-store-put'

export type DeckCardData = {
  cards: Record<string, ScryfallCard | null>
  printings: Record<string, ScryfallCard[]>
  lowestPriceCards: Record<string, ScryfallCard | null>
  lowestPriceCardsEur: Record<string, ScryfallCard | null>
  lowestPriceCardsTix: Record<string, ScryfallCard | null>
  symbolMap: Record<string, string>
}

export type DeckCardDataActions = {
  addCard: AddCardToStore
  setPrices: (
    cardName: string,
    lowestPriceCard: ScryfallCard | null,
    lowestPriceCardEur: ScryfallCard | null,
    lowestPriceCardTix: ScryfallCard | null,
    representative?: ScryfallCard,
    printings?: ScryfallCard[],
  ) => void
}

/**
 * No card data. A fresh object per call: the maps are written in place, and
 * under Solid's server build (unit tests) a derived store writes through to
 * the object it was derived from, so two stores must never share one.
 */
export function emptyDeckCardData(): DeckCardData {
  return {
    cards: {},
    printings: {},
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    symbolMap: {},
  }
}

/**
 * The deck editor's card display data: derived from the load's (`source`), so
 * each load replaces it, and written by the cards the session adds and the
 * prices fetched for them. Pends and throws with `source`: read it under the
 * editor's boundary, or from a handler through `editor.read`.
 */
export function useDeckCardData(
  source: Accessor<DeckCardData | undefined>,
): [DeckCardData, DeckCardDataActions] {
  const [state, setState] = createStore<DeckCardData>(
    () => source() ?? emptyDeckCardData(),
    emptyDeckCardData(),
  )

  const actions: DeckCardDataActions = {
    addCard: (cardName, card, printings) => {
      setState((draft) => {
        if (printings && printings.length > 0) {
          draft.printings[cardName] = printings
        }
        if (card) {
          // Every by-name map at once: which one a tile reads depends on the
          // "Lowest Price" toggle, and a deck line that pins a printing resolves
          // it out of `printings` instead — so these slots are what the
          // *name-only* lines render, in whichever mode is live. Seeded rather
          // than assigned so a printing chosen for some copies of a card does
          // not repaint the copies that still pin nothing. The three price maps
          // hold the cheapest printing once `setPrices` has run; this is only
          // the placeholder that lets a just-added card render before then —
          // so a `null` in one of them is knowingly treated as an empty slot
          // rather than as "nothing in this currency has a price", which the
          // next price refresh restates anyway.
          for (const map of [
            draft.cards,
            draft.lowestPriceCards,
            draft.lowestPriceCardsEur,
            draft.lowestPriceCardsTix,
          ]) {
            seedNameRepresentative(map, cardName, card)
          }
          // A deck keys card objects by name only, so `printings` is the sole
          // place a *pinned* line can resolve one from. Now that the by-name
          // slot is seeded rather than assigned, a card handed over without a
          // printing list would otherwise be recorded nowhere at all.
          // Rebuilt, not pushed into: under Solid's server build (unit tests)
          // the stored array is the caller's own, which the session cache also
          // holds, and replacing the key notifies a reader that reads
          // `printings[name]` without iterating it. Nothing depends on the
          // array's identity.
          const known = draft.printings[cardName]
          if (known === undefined) draft.printings[cardName] = [card]
          else if (!known.some((p) => p.id === card.id))
            draft.printings[cardName] = [...known, card]
        }
      })
    },
    setPrices: (
      cardName,
      lowestPriceCard,
      lowestPriceCardEur,
      lowestPriceCardTix,
      representative,
      printings,
    ) => {
      setState((draft) => {
        if (representative) {
          putCard(draft.cards, cardName, representative)
        }
        if (printings && printings.length > 0) {
          draft.printings[cardName] = printings
        }
        putCard(draft.lowestPriceCards, cardName, lowestPriceCard)
        putCard(draft.lowestPriceCardsEur, cardName, lowestPriceCardEur)
        putCard(draft.lowestPriceCardsTix, cardName, lowestPriceCardTix)
      })
    },
  }

  return [state, actions]
}
