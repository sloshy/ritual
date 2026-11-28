/**
 * Whether two values of a list hold the same lines — `EditorModelOps.sameLines`
 * for the flat lists and the deck. A list's lines are a multiset: neither their
 * order nor a flat entry's `fileOrder` is content, so two identical id-less
 * lines are interchangeable. Plain TypeScript, no runtime imports.
 */

/** Whether `value` is an object literal's kind of object: its prototype is `Object.prototype` or none. */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether two plain values hold the same thing: primitives by `Object.is`,
 * arrays element by element, plain objects key by key (a key holding
 * `undefined` reads as absent). Anything else — a Map, Set, Date or class
 * instance — is equal only to itself.
 */
export function structurallyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => structurallyEqual(item, b[index]))
    )
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false
  const left = Object.entries(a).filter(([, value]) => value !== undefined)
  const right = new Map(Object.entries(b).filter(([, value]) => value !== undefined))
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && structurallyEqual(value, right.get(key)))
  )
}

/**
 * Whether `a` and `b` hold the same items as multisets: each item of `a`
 * matched to a distinct, structurally equal item of `b`, whatever the order.
 */
function sameMultiset(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  const unmatched = [...b]
  for (const item of a) {
    const index = unmatched.findIndex((other) => structurallyEqual(item, other))
    if (index === -1) return false
    unmatched.splice(index, 1)
  }
  return true
}

/** A flat entry as `sameFlatLines` reads it: anything with an optional file position. */
type PositionedEntry = { fileOrder?: number }

/** An entry without its file position, which is not content. */
function withoutPosition<E extends PositionedEntry>(entry: E): Omit<E, 'fileOrder'> {
  const { fileOrder: _fileOrder, ...rest } = entry
  return rest
}

/** A flat list's `sameLines`: the same entries, their order and `fileOrder` aside. */
export function sameFlatLines<E extends PositionedEntry>(
  a: readonly E[],
  b: readonly E[],
): boolean {
  return sameMultiset(a.map(withoutPosition), b.map(withoutPosition))
}

/** The deck shape `sameDeckLines` reads: named sections of cards, beside any other fields. */
type SectionedDeck = { sections: readonly { name: string; cards: readonly unknown[] }[] }

/** One deck line with the section it sits in. */
type PlacedLine = { section: string; card: unknown }

/**
 * A deck's `sameLines`: the same lines in the same sections and the same
 * section names, whatever the order of the lines; every other field of the
 * deck compared as it stands. Section order is not compared: no deck caller
 * passes an `apply` of its own, so nothing has needed it.
 */
export function sameDeckLines<D extends SectionedDeck>(a: D, b: D): boolean {
  const { sections: aSections, ...aRest } = a
  const { sections: bSections, ...bRest } = b
  const lines = (sections: SectionedDeck['sections']): PlacedLine[] =>
    sections.flatMap((section) => section.cards.map((card) => ({ section: section.name, card })))
  return (
    structurallyEqual(aRest, bRest) &&
    sameMultiset(
      aSections.map((section) => section.name),
      bSections.map((section) => section.name),
    ) &&
    sameMultiset(lines(aSections), lines(bSections))
  )
}
