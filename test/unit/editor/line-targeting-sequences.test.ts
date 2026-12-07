import { describe, test } from 'bun:test'
import {
  IDLESS_LENGTH,
  WALK_TIMEOUT_MS,
  collectionUniverse,
  deckUniverse,
  expectEveryLineTargeted,
  idlessUniverse,
} from '../../helpers/line-targeting-walk'

/**
 * The walk of `test/helpers/line-targeting-walk.ts` at a length that runs in
 * about a second on a developer machine. The integration suite walks one
 * gesture further (`test/integration/editor-line-targeting.test.ts`).
 *
 * Each walk carries the walks' own timeout: a CI runner, with the whole unit
 * suite running beside it, has taken nearly ten seconds over the collection's.
 */
const LENGTH = 4

describe('an edit lands only on the line its id names', () => {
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
  test(
    `a collection with id-less lines: no gesture at a tile without an id changes a line, over ${IDLESS_LENGTH} steps`,
    () => {
      expectEveryLineTargeted(idlessUniverse(), IDLESS_LENGTH)
    },
    WALK_TIMEOUT_MS,
  )
})
