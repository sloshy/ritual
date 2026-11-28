/**
 * Equality gates for memos that return arrays (`createMemo(fn, { equals })`),
 * so a run that rebuilds equal content does not re-run the memo's readers.
 */

/**
 * True when both arrays hold equal elements in the same order. Elements
 * compare with `same`, `Object.is` by default.
 */
export function sameItems<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean = Object.is,
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((item, index) => same(item, b[index] as T))
}
