import { describe, expect, test } from 'bun:test'
import {
  IDLESS_LENGTH,
  WALK_TIMEOUT_MS,
  boltAndIdlessRingUniverse,
  collectionUniverse,
  deckUniverse,
  expectUndoAcrossSaves,
  idlessDeckUniverse,
  idlessUniverse,
  numberingServer,
} from '../../helpers/line-targeting-walk'

/**
 * Undo across a save (`expectUndoAcrossSaves` in
 * `test/helpers/line-targeting-walk.ts`). The walks without a numbering server
 * run here at two gestures as a tripwire; the integration suite walks them at
 * four (`test/integration/editor-line-targeting.test.ts`,
 * `editor-save-undo-deck.test.ts`). The walks whose server numbers id-less
 * lines (so every landing moves an id) run here in full.
 */
const TRIPWIRE_LENGTH = 2

describe('an edit made while a save is out can be undone once it has landed', () => {
  test(`a collection: every sequence of up to ${TRIPWIRE_LENGTH} gestures with one save anywhere`, () => {
    const counts = expectUndoAcrossSaves(collectionUniverse(), TRIPWIRE_LENGTH)
    expect(counts.keptEntries).toBeGreaterThan(0)
    expect(counts.failed).toBeGreaterThan(0)
  })
  test(`a deck: every sequence of up to ${TRIPWIRE_LENGTH} gestures with one save anywhere`, () => {
    const counts = expectUndoAcrossSaves(deckUniverse(), TRIPWIRE_LENGTH)
    expect(counts.keptEntries).toBeGreaterThan(0)
    expect(counts.failed).toBeGreaterThan(0)
  })
})

describe('a save that numbers id-less lines clears the undo stack, and loses no line or edit', () => {
  test(
    `a collection with id-less lines beside Bolt &1: up to ${IDLESS_LENGTH} gestures`,
    () => {
      const universe = idlessUniverse()
      const counts = expectUndoAcrossSaves(universe, IDLESS_LENGTH, numberingServer(universe))
      expect(counts.movedIds).toBeGreaterThan(0)
      expect(counts.failed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
  test(
    `a collection holding Bolt &1 and an id-less Sol Ring: up to ${IDLESS_LENGTH} gestures`,
    () => {
      const universe = boltAndIdlessRingUniverse()
      const counts = expectUndoAcrossSaves(universe, IDLESS_LENGTH, numberingServer(universe))
      expect(counts.movedIds).toBeGreaterThan(0)
      expect(counts.failed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
  test(
    `a deck holding Bolt &1 and an id-less Opt: up to ${IDLESS_LENGTH} gestures`,
    () => {
      const universe = idlessDeckUniverse()
      const counts = expectUndoAcrossSaves(universe, IDLESS_LENGTH, numberingServer(universe))
      expect(counts.movedIds).toBeGreaterThan(0)
      expect(counts.failed).toBeGreaterThan(0)
    },
    WALK_TIMEOUT_MS,
  )
})
