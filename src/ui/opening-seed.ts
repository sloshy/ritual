import { createMemo, type Accessor } from 'solid-js'

/** What {@link createOpeningSeed} hands back. */
export type OpeningSeed<S> = {
  /**
   * What this opening started from; null while closed. One object per
   * opening: its identity is the opening.
   */
  seed: Accessor<S | null>
  /**
   * The function of a writable derivation that starts afresh on each opening:
   * `fromSeed` while open (so a container it builds is new per opening);
   * while closed, the last value, kept for the exit animation (`closed`
   * before the first opening). A kept `null` or `undefined` reads as "never
   * opened" and gives `closed`, so when `T` includes a nullish value, `closed`
   * is that value.
   */
  perOpening: <T>(fromSeed: (start: S) => T, closed: T) => (prev?: T) => T
}

/** The seed paired with the key it was read for. */
type Latched<K, S> = { readonly key: K; readonly seed: S }

/**
 * A dialog's per-opening seed: `read(key)` copies what an opening starts from
 * into a plain object when `key` turns non-null or changes (compared by
 * identity), and the seed is kept, unread again, while the key stays the
 * same, so an input `read` touched re-seeds nothing. `key` is a gated memo of
 * the dialog's opening (its request, or its open flag and subject); null
 * while closed.
 */
export function createOpeningSeed<K, S extends object>(
  key: Accessor<K | null>,
  read: (key: K) => S,
): OpeningSeed<S> {
  const latched = createMemo<Latched<K, S> | null>((prev) => {
    const current = key()
    if (current === null) return null
    return prev?.key === current ? prev : { key: current, seed: read(current) }
  })
  const seed = createMemo<S | null>(() => latched()?.seed ?? null)
  const perOpening =
    <T>(fromSeed: (start: S) => T, closed: T) =>
    (prev?: T): T => {
      const current = seed()
      return current ? fromSeed(current) : (prev ?? closed)
    }
  return { seed, perOpening }
}
