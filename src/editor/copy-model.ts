/**
 * How a list models multiple copies of the same printing. Decks keep one entry
 * carrying a quantity, so every copy shares a single card ID; collections and
 * wanted lists store one entry per copy, so each copy needs its own ID.
 */
export type CopyModel = 'quantity' | 'per-entry'
