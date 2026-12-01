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

/**
 * One comparison per field of `T`, every field required: a gate built from it
 * fails to compile when `T` gains a field the gate does not compare.
 */
export type FieldEquals<T> = { [K in keyof T]-?: (a: T[K], b: T[K]) => boolean }

/**
 * An equality gate over objects of `T`: true for the same object, otherwise
 * when every field's comparison holds.
 */
export function sameFields<T>(fields: FieldEquals<T>): (a: T, b: T) => boolean {
  const keys = Object.keys(fields) as (keyof T)[]
  return (a, b) => a === b || keys.every((key) => fields[key](a[key], b[key]))
}
