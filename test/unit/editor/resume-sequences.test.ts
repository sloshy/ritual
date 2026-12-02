import { describe, expect, test } from 'bun:test'
import {
  WALK_TIMEOUT_MS,
  collectionUniverse,
  deckUniverse,
  expectResumeSafe,
} from '../../helpers/line-targeting-walk'

/**
 * A remembered session resumed over the list it was recorded against, and
 * over that list changed under it (`expectResumeSafe` in
 * `test/helpers/line-targeting-walk.ts`): every pending list the line-targeting
 * walk reaches.
 */
const LENGTH = 3

describe('a remembered session resumed over a list that changed', () => {
  test(
    `a collection: every pending list of up to ${LENGTH} gestures`,
    () => {
      const counts = expectResumeSafe(collectionUniverse(), LENGTH)
      expect(counts.verbatim).toBeGreaterThan(0)
      expect(counts.reAimed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
  test(
    `a deck: every pending list of up to ${LENGTH} gestures`,
    () => {
      const counts = expectResumeSafe(deckUniverse(), LENGTH)
      expect(counts.verbatim).toBeGreaterThan(0)
      expect(counts.reAimed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
})
