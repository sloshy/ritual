import { type Accessor, createStore } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'
import { type AddCardToStore, indexPrintingCard, seedNameRepresentative } from './card-data-utils'
import { putCard, putPrintingKeys } from './card-store-put'

export type EntryCardData = {
  cards: Record<string, ScryfallCard | null>
  printings: Record<string, ScryfallCard[]>
  symbolMap: Record<string, string>
}

export type EntryCardDataActions = {
  addCard: AddCardToStore
  setPrices: (cardName: string, representative?: ScryfallCard, printings?: ScryfallCard[]) => void
}

/**
 * No card data. A fresh object per call: the maps are written in place, and
 * under Solid's server build (unit tests) a derived store writes through to
 * the object it was derived from, so two stores must never share one.
 */
export function emptyEntryCardData(): EntryCardData {
  return { cards: {}, printings: {}, symbolMap: {} }
}

/**
 * A flat list editor's card display data: derived from the load's
 * (`source`), so each load replaces it, and written by the cards the session
 * adds and the prices fetched for them. Pends and throws with `source`: read
 * it under the editor's boundary, or from a handler through `editor.read`.
 */
export function useEntryCardData(
  source: Accessor<EntryCardData | undefined>,
): [EntryCardData, EntryCardDataActions] {
  const [state, setState] = createStore<EntryCardData>(
    () => source() ?? emptyEntryCardData(),
    emptyEntryCardData(),
  )

  const actions: EntryCardDataActions = {
    addCard: (cardName, card, printings) => {
      setState((draft) => {
        if (card) {
          // Fill the by-name slot only when nothing holds it: this card may be
          // one specific printing chosen for *some* copies, and the copies that
          // pin no printing read that slot.
          seedNameRepresentative(draft.cards, cardName, card)
          // Foreign-language objects key under `set:cn@lang`; the plain slot
          // keeps (or falls back to) the default-language object.
          indexPrintingCard(draft.cards, card, putCard)
        }
        if (printings && printings.length > 0) {
          putPrintingKeys(draft.cards, printings)
          draft.printings[cardName] = printings
        }
      })
    },
    setPrices: (cardName, representative, printings) => {
      setState((draft) => {
        if (representative) {
          putCard(draft.cards, cardName, representative)
        }
        if (printings && printings.length > 0) {
          putPrintingKeys(draft.cards, printings)
          draft.printings[cardName] = printings
        }
      })
    },
  }

  return [state, actions]
}
