/**
 * Run by `test/integration/card-store.test.ts` under `bun --conditions=browser`,
 * so `solid-js` is Solid's client reactive core, where a store's slots are
 * proxies over the objects written into them. Prints what each read answered,
 * as JSON.
 */
import { createMemo, createRoot, createSignal, flush } from 'solid-js'
import type { ScryfallCard } from '../../src/scryfall/types'
import { useDeckCardData, type DeckCardData } from '../../src/editor/useDeckCardData'
import { useEntryCardData, type EntryCardData } from '../../src/editor/useEntryCardData'
import { makePrintingIn } from './cards'

/** The card names a store's `cards` and `printings` hold. */
type StoreNames = { cards: string[]; printings: string[] }

/** What the probe read, by name. */
export type CardStoreProbe = {
  /** A re-fetch of the held card merged into its slot (`setPrices`). */
  merge: {
    /** The slot read before and after the merge is the same object. */
    sameSlot: boolean
    /** The slot shows the re-fetch's price. */
    price: string | null | undefined
    /** The object the store was loaded from still has its own price. */
    loadedPrice: string | null | undefined
    /** The object handed to `setPrices` still has its own price. */
    incomingPrice: string | null | undefined
    /** Runs of a reader of the price (changed) and of the name (unchanged). */
    priceRuns: number
    nameRuns: number
  }
  /** Another card filed under a held slot: assigned, not merged. */
  replace: { sameSlot: boolean; set: string | undefined }
  /** One object filed under two keys is one row. */
  oneObjectTwoKeys: boolean
  /**
   * The load holds a foreign-only printing as two objects with one id, under
   * `set:cn@lang` and `set:cn`; an add files one object under both; a later
   * arrival lands on `set:cn@lang` alone.
   */
  twoSlots: {
    afterAdd: { lang: string | null | undefined; plain: string | null | undefined }
    afterLater: { lang: string | null | undefined }
    langRuns: number
  }
  /** The store is derived from its load: what the session adds, and what the next load does to it. */
  derived: {
    /** The card the session added is in the store. */
    added: boolean
    /** The load the store was derived from gained nothing: its card names. */
    loadedNames: string[]
    /** Nor did its printings: their card names. */
    loadedPrintingNames: string[]
    /**
     * After a load that hands back the same `cards` and `printings` maps (the
     * public editor's discard re-reads its baked detail): the store's card
     * names and printing names.
     */
    afterSameMapsLoad: StoreNames
    /** After a load with fresh maps: the store's card names (the session's additions are gone). */
    afterNextLoad: string[]
  }
}

/** A fresh copy of `card` with its USD price set: a re-fetch of the same card. */
function repriced(card: ScryfallCard, usd: string): ScryfallCard {
  return { ...card, prices: { ...card.prices, usd } }
}

const probe = createRoot((dispose): CardStoreProbe => {
  // A merge, and a replacement, in the deck store.
  const [deckLoad, setDeckLoad] = createSignal<DeckCardData | undefined>(undefined)
  const [deck, deckActions] = useDeckCardData(deckLoad)
  const loaded = repriced(makePrintingIn('lea', '161'), '1.00')
  const firstLoad: DeckCardData = {
    cards: { 'Lightning Bolt': loaded },
    printings: { 'Lightning Bolt': [loaded] },
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    symbolMap: {},
  }
  setDeckLoad(firstLoad)
  flush()
  let priceRuns = 0
  let nameRuns = 0
  const price = createMemo(() => {
    priceRuns++
    return deck.cards['Lightning Bolt']?.prices.usd
  })
  const name = createMemo(() => {
    nameRuns++
    return deck.cards['Lightning Bolt']?.name
  })
  price()
  name()
  const before = deck.cards['Lightning Bolt']
  const incoming = repriced(loaded, '9.99')
  deckActions.setPrices('Lightning Bolt', null, null, null, incoming)
  flush()
  price()
  name()
  const merge: CardStoreProbe['merge'] = {
    sameSlot: deck.cards['Lightning Bolt'] === before,
    price: deck.cards['Lightning Bolt']?.prices.usd,
    loadedPrice: loaded.prices.usd,
    incomingPrice: incoming.prices.usd,
    priceRuns,
    nameRuns,
  }
  const merged = deck.cards['Lightning Bolt']
  deckActions.setPrices('Lightning Bolt', null, null, null, makePrintingIn('m10', '146'))
  flush()
  const replace: CardStoreProbe['replace'] = {
    sameSlot: deck.cards['Lightning Bolt'] === merged,
    set: deck.cards['Lightning Bolt']?.set,
  }

  // The session adds a card; the next load replaces what the store holds.
  const opt = makePrintingIn('m10', '146')
  deckActions.addCard('Opt', opt, [opt])
  flush()
  const added = deck.cards['Opt'] !== undefined
  const loadedNames = Object.keys(firstLoad.cards)
  const loadedPrintingNames = Object.keys(firstLoad.printings)
  setDeckLoad({ ...firstLoad })
  flush()
  const afterSameMapsLoad: StoreNames = {
    cards: Object.keys(deck.cards),
    printings: Object.keys(deck.printings),
  }
  deckActions.addCard('Opt', opt, [opt])
  flush()
  setDeckLoad({ ...firstLoad, cards: { 'Lightning Bolt': loaded } })
  flush()
  const derived: CardStoreProbe['derived'] = {
    added,
    loadedNames,
    loadedPrintingNames,
    afterSameMapsLoad,
    afterNextLoad: Object.keys(deck.cards),
  }

  // One object under two keys, and two slots of one card, in the entry store.
  const ja = (usd: string): ScryfallCard => repriced(makePrintingIn('sta', '42', 'ja'), usd)
  const [entryLoad] = createSignal<EntryCardData | undefined>({
    cards: { 'sta:42@ja': ja('1'), 'sta:42': ja('1') },
    printings: {},
    symbolMap: {},
  })
  const [entry, entryActions] = useEntryCardData(entryLoad)
  flush()
  let langRuns = 0
  const lang = createMemo(() => {
    langRuns++
    return entry.cards['sta:42@ja']?.prices.usd
  })
  lang()
  entryActions.addCard('Lightning Bolt', undefined, [ja('2')])
  flush()
  const afterAdd = { lang: lang(), plain: entry.cards['sta:42']?.prices.usd }
  entryActions.addCard('Lightning Bolt', ja('3'))
  flush()
  const twoSlots: CardStoreProbe['twoSlots'] = {
    afterAdd,
    afterLater: { lang: lang() },
    langRuns,
  }

  const [single, singleActions] = useEntryCardData(() => undefined)
  singleActions.addCard('Lightning Bolt', undefined, [ja('5')])
  flush()
  const oneObjectTwoKeys = single.cards['sta:42@ja'] === single.cards['sta:42']

  dispose()
  return { merge, replace, oneObjectTwoKeys, twoSlots, derived }
})

process.stdout.write(JSON.stringify(probe))
