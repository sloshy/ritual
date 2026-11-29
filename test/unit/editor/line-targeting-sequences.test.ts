import { describe, test } from 'bun:test'
import {
  IDLESS_LENGTH,
  collectionUniverse,
  deckUniverse,
  expectEveryLineTargeted,
  idlessUniverse,
} from '../../helpers/line-targeting-walk'

/**
 * The walk of `test/helpers/line-targeting-walk.ts` at a length that runs in
 * about a second. The integration suite walks one gesture further
 * (`test/integration/editor-line-targeting.test.ts`).
 */
const LENGTH = 4

describe('an edit lands only on the line its id names', () => {
  test(`a collection: every sequence of up to ${LENGTH} gestures`, () => {
    expectEveryLineTargeted(collectionUniverse(), LENGTH)
  })
  test(`a deck: every sequence of up to ${LENGTH} gestures`, () => {
    expectEveryLineTargeted(deckUniverse(), LENGTH)
  })
  test(`a collection with id-less lines: no gesture at a tile without an id changes a line, over ${IDLESS_LENGTH} steps`, () => {
    expectEveryLineTargeted(idlessUniverse(), IDLESS_LENGTH)
  })
})
