import { describe, test } from 'bun:test'
import {
  WALK_TIMEOUT_MS,
  collectionUniverse,
  deckUniverse,
  expectEveryLineTargeted,
} from '../helpers/line-targeting-walk'

/**
 * The editor model's line-targeting walk at its full length: every sequence of
 * five gestures. It takes some fifteen seconds, which is why it runs here and
 * the unit suite walks one gesture less
 * (`test/unit/editor/line-targeting-sequences.test.ts`).
 */
const LENGTH = 5

describe('an edit lands only on the line its id names (full walk)', () => {
  test(
    `a collection: every sequence of up to ${LENGTH} gestures`,
    () => {
      expectEveryLineTargeted(collectionUniverse(), LENGTH)
    },
    WALK_TIMEOUT_MS,
  )
  test(
    `a deck: every sequence of up to ${LENGTH} gestures`,
    () => {
      expectEveryLineTargeted(deckUniverse(), LENGTH)
    },
    WALK_TIMEOUT_MS,
  )
})
