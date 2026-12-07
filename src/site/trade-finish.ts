import { type Finish, isFinish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'

export const FINISH_PRIORITY: readonly Finish[] = ['nonfoil', 'foil', 'etched']

export function asFinish(value: string | undefined): Finish | undefined {
  return value === 'nonfoil' || value === 'foil' || value === 'etched' ? value : undefined
}

/**
 * Pick the default finish for a printing in the order: nonfoil > foil > etched.
 * Falls back to the printing's first listed finish, then 'nonfoil' if no scryfall data is available.
 */
export function defaultFinishForCard(card: ScryfallCard | null): Finish {
  const finishes = card?.finishes ?? []
  for (const pref of FINISH_PRIORITY) {
    if (finishes.includes(pref)) return pref
  }
  return asFinish(finishes[0]) ?? 'nonfoil'
}

/**
 * The finishes the printing picker offers for a printing, one chip each: the
 * printing's known finishes, or nonfoil alone when it lists none.
 */
export function offeredFinishes(card: ScryfallCard): Finish[] {
  const offered = card.finishes.filter(isFinish)
  return offered.length > 0 ? offered : ['nonfoil']
}

/**
 * The finish the printing picker starts a printing on: `preferred` (the finish
 * the card already carries) where the printing offers it
 * ({@link offeredFinishes}), otherwise the printing's default. So a `[foil]`
 * name-only line being pinned to a printing stays foil unless the printing it
 * lands on has no foil. Unlike {@link resolveTradeFinish}, a printing with no
 * finish data starts on nonfoil, the one chip the picker shows for it.
 */
export function startingFinishFor(card: ScryfallCard, preferred: Finish | undefined): Finish {
  return preferred !== undefined && offeredFinishes(card).includes(preferred)
    ? preferred
    : defaultFinishForCard(card)
}

/**
 * Resolve a (possibly-missing or invalid) finish against a printing's available finishes.
 * Returns the requested finish if the printing supports it; otherwise the default per priority.
 */
export function resolveTradeFinish(card: ScryfallCard | null, requested?: string): Finish {
  const requestedFinish = asFinish(requested)
  const finishes = card?.finishes ?? []
  if (requestedFinish && finishes.includes(requestedFinish)) return requestedFinish
  if (requestedFinish && finishes.length === 0) return requestedFinish
  return defaultFinishForCard(card)
}
