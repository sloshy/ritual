import { createContext, createSignal, type Accessor } from 'solid-js'
import type { ScryfallCard } from '../scryfall/types'

/**
 * In-memory, per-tab Scryfall cache for the browser apps.
 *
 * Two jobs:
 *  - **Avoid redundant network calls.** Card data already shipped in the baked
 *    deck/collection/wanted JSON (seeded here) is preferred over a fresh Scryfall
 *    request, and anything fetched during the session is reused afterwards — by the
 *    list editors' card search and by the trade page's browser search alike.
 *  - **Track price freshness.** Seeded cards carry `updatedAt: null` (their prices
 *    are as old as the static build); cards re-fetched via "Update Prices" carry the
 *    epoch-ms time of that fetch. The staleness disclaimer reads these to point out
 *    cards whose prices predate the latest in-session refresh.
 *
 * Each app creates one cache in its root providers component and provides it
 * through {@link SessionCacheContext}; it is never persisted. The cache is an
 * external mutable store (an accumulation of everything fetched this tab), and
 * {@link SessionCache.version} is its change notification: it bumps on every
 * session fetch, and the memos that overlay cards read the overlay through
 * {@link SessionCache.overlaid}, which subscribes them to it.
 */

/** Replace a card with its copy fetched this session, if there is one. Not reactive by itself. */
export type CardOverlay = {
  (card: ScryfallCard): ScryfallCard
  (card: ScryfallCard | null): ScryfallCard | null
  (card: ScryfallCard | null | undefined): ScryfallCard | null | undefined
}

export type SessionCache = {
  /** Bumps whenever fresh data is fetched this session. */
  version: Accessor<number>
  /** Seed a single baked card (does not overwrite a fresher session-fetched entry). Writes no signal. */
  seedCard: (card: ScryfallCard | null | undefined) => void
  /** Seed the baked `cards` map shipped with a list's JSON. Writes no signal. */
  seedCards: (cards: Record<string, ScryfallCard | null>) => void
  /** Seed the baked `printings` map (and each printing as a card). Writes no signal. */
  seedPrintings: (printings: Record<string, ScryfallCard[]>) => void
  /** The cached card for a Scryfall id, preferring session-fetched over baked data. */
  cardById: (id: string) => ScryfallCard | undefined
  /** When the cached card was last refreshed: a timestamp, `null` (baked), or `undefined` (absent). */
  updatedAt: (id: string) => number | null | undefined
  /** {@link SessionCache.updatedAt}, read through `version`: a memo that dates cards calls this. */
  updatedAtOf: Accessor<(id: string) => number | null | undefined>
  /** Cached printings for an exact card name, if known this session. */
  printingsByName: (name: string) => ScryfallCard[] | undefined
  /**
   * Replace a card with the copy fetched for it this session (matched by
   * Scryfall id); a card the cache only holds seeded passes through.
   * Null/undefined pass through. Not reactive: a handler calls it directly.
   */
  overlay: CardOverlay
  /**
   * {@link SessionCache.overlay}, read through `version`: a memo that overlays
   * calls this, so it re-overlays after an in-session refresh.
   */
  overlaid: Accessor<CardOverlay>
  /**
   * Record session-fetched cards (fresh prices) at time `at`, overwriting baked
   * entries, and bump `version`. A signal write: call it from a handler, after an
   * action's `yield`, or in a promise continuation.
   */
  putFetchedCards: (cards: Iterable<ScryfallCard>, at: number) => void
  /** Record session-fetched printings for a name (and the cards); the same rule as `putFetchedCards`. */
  putFetchedPrintings: (name: string, cards: ScryfallCard[], at: number) => void
}

type CacheEntry = {
  card: ScryfallCard
  /** null = from the static build; number = epoch-ms of an in-session refresh. */
  updatedAt: number | null
}

/** Create an empty session cache. Called once, in an app's root providers component. */
export function createSessionCache(): SessionCache {
  const byId = new Map<string, CacheEntry>()
  const printings = new Map<string, ScryfallCard[]>()
  const [version, setVersion] = createSignal(0)

  const seedCard = (card: ScryfallCard | null | undefined): void => {
    if (!card) return
    if (!byId.has(card.id)) byId.set(card.id, { card, updatedAt: null })
  }

  const cardById = (id: string): ScryfallCard | undefined => byId.get(id)?.card

  const updatedAt = (id: string): number | null | undefined => {
    const entry = byId.get(id)
    return entry ? entry.updatedAt : undefined
  }

  function overlay(card: ScryfallCard): ScryfallCard
  function overlay(card: ScryfallCard | null): ScryfallCard | null
  function overlay(card: ScryfallCard | null | undefined): ScryfallCard | null | undefined
  function overlay(card: ScryfallCard | null | undefined): ScryfallCard | null | undefined {
    if (!card) return card
    // Only a card fetched this session replaces the caller's. A seeded entry is
    // the first baked copy any surface saw, and the caller's own copy is at
    // least as new (a live list, or the admin after a cache refresh, loads the
    // card again with other prices).
    const entry = byId.get(card.id)
    return entry !== undefined && entry.updatedAt !== null ? entry.card : card
  }

  const putFetchedCards = (cards: Iterable<ScryfallCard>, at: number): void => {
    let changed = false
    for (const card of cards) {
      byId.set(card.id, { card, updatedAt: at })
      changed = true
    }
    if (changed) setVersion((v) => v + 1)
  }

  return {
    version,
    seedCard,
    seedCards: (cards) => {
      for (const card of Object.values(cards)) seedCard(card)
    },
    seedPrintings: (map) => {
      for (const [name, list] of Object.entries(map)) {
        if (list.length > 0 && !printings.has(name)) printings.set(name, list)
        for (const card of list) seedCard(card)
      }
    },
    cardById,
    updatedAt,
    updatedAtOf: () => {
      version()
      return updatedAt
    },
    printingsByName: (name) => printings.get(name),
    overlay,
    overlaid: () => {
      version()
      return overlay
    },
    putFetchedCards,
    putFetchedPrintings: (name, cards, at) => {
      if (cards.length > 0) printings.set(name, cards)
      putFetchedCards(cards, at)
    },
  }
}

/** The app's session cache. Default-less: each app's root providers component provides it. */
export const SessionCacheContext = createContext<SessionCache>()
