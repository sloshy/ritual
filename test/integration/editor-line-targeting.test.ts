import { describe, expect, test } from 'bun:test'
import {
  WALK_TIMEOUT_MS,
  collectionUniverse,
  deckUniverse,
  expectEveryLineTargeted,
  expectUndoAcrossSaves,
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

/**
 * Undo across a save at four gestures over a collection. The unit suite walks
 * two (`test/unit/editor/save-undo-sequences.test.ts`); the deck's walk at four
 * is `editor-save-undo-deck.test.ts`, a file of its own so the parallel runner
 * spreads the two.
 */
const UNDO_LENGTH = 4

describe('an edit made while a save is out can be undone once it has landed (full walk)', () => {
  test(
    `a collection: every sequence of up to ${UNDO_LENGTH} gestures with one save anywhere`,
    () => {
      const counts = expectUndoAcrossSaves(collectionUniverse(), UNDO_LENGTH)
      expect(counts.keptEntries).toBeGreaterThan(0)
      expect(counts.failed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
})
