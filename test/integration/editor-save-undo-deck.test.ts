import { describe, expect, test } from 'bun:test'
import {
  WALK_TIMEOUT_MS,
  deckUniverse,
  expectUndoAcrossSaves,
} from '../helpers/line-targeting-walk'

/**
 * Undo across a save over a deck at four gestures. The collection's walk, at
 * three, is in `editor-line-targeting.test.ts`; the unit suite walks two
 * (`test/unit/editor/save-undo-sequences.test.ts`).
 */
const LENGTH = 4

describe('an edit made while a save is out can be undone once it has landed (full walk)', () => {
  test(
    `a deck: every sequence of up to ${LENGTH} gestures with one save anywhere`,
    () => {
      const counts = expectUndoAcrossSaves(deckUniverse(), LENGTH)
      expect(counts.assigned).toBeGreaterThan(0)
      expect(counts.combined).toBeGreaterThan(0)
      expect(counts.keptEntries).toBeGreaterThan(0)
      expect(counts.failed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
})
