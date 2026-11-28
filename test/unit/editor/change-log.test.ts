import { describe, expect, test } from 'bun:test'
import {
  EMPTY_CHANGE_LOG,
  consolidateUnfrozen,
  dropChanges,
  dropGoneCardCategories,
  foldGoneCardCategories,
  loadChanges,
  popUndo,
  recordChange,
  recordConsolidation,
  recordTagEdit,
  type ChangeLog,
} from '../../../src/editor/change-log'
import {
  consolidateSetCategories,
  consolidateSetLanguage,
  consolidateTagEdits,
  createSetCategoriesChange,
  createSetLanguageChange,
  type ChangeEvent,
  type ChangeInput,
  type ConsolidateResult,
} from '../../../src/changes/change-event'
import type { CardCategory } from '../../../src/card/card-categories'
import type { CardLanguage } from '../../../src/card/card-language'
import type { CardTag } from '../../../src/card/card-tags'
import { changeCardNames } from '../../helpers/editor-model'

/**
 * The pending list and undo stack as a value. The consolidation and opposite
 * rules themselves are pinned at the engine layer (`change-event.test.ts`,
 * `card-tag-changes.test.ts`, `card-category-changes.test.ts`); this covers
 * what the log adds: which entry each record pushes, what an undo restores,
 * and how drops and folds keep the two lists in step.
 */

const RING = { set: 'c21', collectorNumber: '263', finish: 'nonfoil' } as const

/** Record each input in turn. */
function recordAll(log: ChangeLog, ...inputs: ChangeInput[]): ChangeLog {
  return inputs.reduce((current, input) => recordChange(current, input).log, log)
}

/** Adopt a latest-wins consolidation, or keep the log when it recorded nothing. */
function consolidated(log: ChangeLog, result: ConsolidateResult): ChangeLog {
  return recordConsolidation(log, result)?.log ?? log
}

const setLanguage = (
  log: ChangeLog,
  language: CardLanguage,
  original: CardLanguage | undefined,
): ChangeLog =>
  consolidated(log, consolidateSetLanguage(log.changes, 'Lightning Bolt', language, original, 1))

const setCategories = (
  log: ChangeLog,
  categories: CardCategory[],
  original: CardCategory[] | undefined,
): ChangeLog =>
  consolidated(log, consolidateSetCategories(log.changes, 'Sol Ring', categories, original))

const setTags = (
  log: ChangeLog,
  tags: CardTag[],
  current: CardTag[] | undefined,
): { log: ChangeLog; result: ReturnType<typeof consolidateTagEdits> } => {
  const result = consolidateTagEdits(log.changes, 'Sol Ring', tags, current, 5)
  return { log: recordTagEdit(log, result), result }
}

/** The log a removal of Sol Ring leaves after a pending categories assignment, folded. */
function foldedRemoval(): ChangeLog {
  const assigned = setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined)
  const removed = recordChange(assigned, { action: 'remove', cardName: 'Sol Ring', cardId: 5 }).log
  return foldGoneCardCategories(removed, 'Sol Ring')
}

describe('recordChange', () => {
  test('a recorded add pushes the event it stamped', () => {
    const recorded = recordChange(EMPTY_CHANGE_LOG, {
      action: 'add',
      cardName: 'Sol Ring',
      ...RING,
      cardId: 4,
    })
    const { log, entry } = recorded

    expect(recorded.kind).toBe('added')
    expect(entry.addedChange).toMatchObject({ action: 'add', cardName: 'Sol Ring', cardId: 4 })
    expect(entry.cancelledChange).toBeNull()
    expect(log.changes).toEqual([entry.addedChange!])
    expect(log.undoStack).toEqual([entry])
  })

  test('an add that cancels a removal names the removal, whose id is the surviving line', () => {
    const removed = recordAll(EMPTY_CHANGE_LOG, {
      action: 'remove',
      cardName: 'Sol Ring',
      ...RING,
      cardId: 4,
    })
    // The pool hands the re-add the number the removal released, which is what
    // makes the two opposites in the first place.
    const recorded = recordChange(removed, {
      action: 'add',
      cardName: 'Sol Ring',
      ...RING,
      cardId: 4,
    })
    const { log, entry } = recorded

    expect(recorded).toMatchObject({ kind: 'cancelled', cancelled: { action: 'remove' } })
    // The removal was the last pending event: undo appends it.
    expect(entry.cancelledBefore).toBeUndefined()
    expect(entry.addedChange).toBeNull()
    expect(entry.cancelledChange).toMatchObject({
      action: 'remove',
      cardName: 'Sol Ring',
      cardId: 4,
    })
    // Nothing is left to save: the session leaves the line as it was.
    expect(log.changes).toEqual([])
    expect(log.undoStack).toHaveLength(2)
  })

  test('a re-add under a different label override is not a cancellation', () => {
    const removed = recordAll(EMPTY_CHANGE_LOG, {
      action: 'remove',
      cardName: 'Sol Ring',
      ...RING,
      cardId: 4,
    })
    const { log, entry } = recordChange(removed, {
      action: 'add',
      cardName: 'Sol Ring',
      ...RING,
      cardId: 4,
      labels: ['proxy'],
    })

    // Labels are part of a card's identity, so this re-adds rather than cancels.
    expect(entry.addedChange).not.toBeNull()
    expect(log.changes).toHaveLength(2)
  })

  test('a frozen opposite is never cancelled: the edit is appended', () => {
    const added = recordChange(EMPTY_CHANGE_LOG, { action: 'add', cardName: 'Sol Ring', ...RING })
    const removal: ChangeInput = { action: 'remove', cardName: 'Sol Ring', ...RING }
    const frozen = new Set(added.log.changes.map((c) => c.id))

    const recorded = recordChange(added.log, removal, undefined, frozen)
    expect(recorded.kind).toBe('added')
    expect(recorded.log.changes.map((c) => c.action)).toEqual(['add', 'remove'])
    // Unfrozen, the same removal cancels the add.
    expect(recordChange(added.log, removal).kind).toBe('cancelled')
  })

  test('no log function writes to the log it was given', () => {
    const before = foldedRemoval()
    const snapshot = structuredClone(before)
    recordChange(before, { action: 'add', cardName: 'Sol Ring', cardId: 5 })
    recordConsolidation(before, consolidateSetLanguage(before.changes, 'X', 'ja', undefined, 1))
    popUndo(before)
    dropChanges(before, new Set([before.changes[0]!.id]))
    foldGoneCardCategories(before, 'Sol Ring')

    expect(before).toEqual(snapshot)
  })
})

describe('recordConsolidation — set-language', () => {
  test('records a set-language change and a matching undo entry', () => {
    const log = setLanguage(EMPTY_CHANGE_LOG, 'ja', undefined)

    expect(log.changes).toMatchObject([
      { action: 'set-language', cardName: 'Lightning Bolt', language: 'ja', cardId: 1 },
    ])
    expect(log.undoStack).toHaveLength(1)
    const undone = popUndo(log)
    expect(undone?.entry.addedChange).toMatchObject({ action: 'set-language', language: 'ja' })
    expect(undone?.entry.cancelledChange).toBeNull()
    expect(undone?.log.changes).toEqual([])
  })

  test('latest wins: a second language replaces the pending one, and undo restores it', () => {
    const log = setLanguage(setLanguage(EMPTY_CHANGE_LOG, 'ja', undefined), 'de', undefined)

    expect(log.changes).toMatchObject([{ action: 'set-language', language: 'de' }])
    // Undo of the consolidation puts the cancelled `ja` change back.
    expect(popUndo(log)?.log.changes).toMatchObject([{ action: 'set-language', language: 'ja' }])
  })

  test('restoring the original language cancels the pending change outright', () => {
    const log = setLanguage(setLanguage(EMPTY_CHANGE_LOG, 'ja', 'de'), 'de', 'de')

    expect(log.changes).toEqual([])
    // Both steps are undoable: the cancel first, then the original set.
    expect(log.undoStack).toHaveLength(2)
  })

  test('a no-op set (already the original language, folding missing to en) records nothing', () => {
    const result = consolidateSetLanguage([], 'Lightning Bolt', 'en', undefined, 1)
    expect(recordConsolidation(EMPTY_CHANGE_LOG, result)).toBeNull()
  })
})

describe('consolidateUnfrozen', () => {
  const ja = createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 1 })
  const between = createSetCategoriesChange('Sol Ring', ['Ramp'])
  const de = createSetLanguageChange('Lightning Bolt', { language: 'de', cardId: 1 })

  test('the consolidation never sees a frozen change, which keeps its place', () => {
    const changes = [ja, between, de]
    const result = consolidateUnfrozen(changes, new Set([ja.id]), (unfrozen) => {
      expect(unfrozen).toEqual([between, de])
      return consolidateSetLanguage(unfrozen, 'Lightning Bolt', 'fr', 'ja', 1)
    })

    expect(result.cancelledChange).toBe(de)
    expect(result.changes).toEqual([ja, between, result.addedChange!])
  })

  test('a consolidation that cancels leaves the frozen change in place', () => {
    const result = consolidateUnfrozen([ja, de], new Set([ja.id]), (unfrozen) =>
      consolidateSetLanguage(unfrozen, 'Lightning Bolt', 'ja', 'ja', 1),
    )
    expect(result).toEqual({ changes: [ja], addedChange: null, cancelledChange: de })
  })

  test('with nothing frozen the consolidation sees the whole list', () => {
    const changes = [ja, de]
    const result = consolidateUnfrozen(changes, new Set(), (unfrozen) => {
      expect(unfrozen).toBe(changes)
      return consolidateSetLanguage(unfrozen, 'Sol Ring', 'en', 'en', 2)
    })
    // A consolidation that changed nothing hands the caller's list back.
    expect(result.changes).toBe(changes)
  })
})

describe('loadChanges', () => {
  test('takes a set-language event verbatim and starts with a clean undo history', () => {
    const loaded: ChangeEvent[] = [
      createSetLanguageChange('Lightning Bolt', { language: 'ja', cardId: 1 }),
    ]
    const log = loadChanges(loaded)

    expect(log.changes).toEqual(loaded)
    expect(log.changes).not.toBe(loaded)
    expect(log.undoStack).toEqual([])
  })
})

describe('recordTagEdit', () => {
  test('records one add-tag / remove-tag per changed tag and one undo entry each', () => {
    const { log, result } = setTags(EMPTY_CHANGE_LOG, ['ramp', 'staple'], ['old'])

    expect(log.changes).toMatchObject([
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'ramp', cardId: 5 },
      { action: 'add-tag', tag: 'staple', cardId: 5 },
      { action: 'remove-tag', tag: 'old', cardId: 5 },
    ])
    expect(result.addedChanges).toHaveLength(3)
    expect(result.cancelledChanges).toHaveLength(0)

    // Three tags changed, three undo steps — the gesture's last event pops first.
    expect(log.undoStack).toHaveLength(3)
    const undone = popUndo(log)
    expect(undone?.entry.addedChange).toMatchObject({ action: 'remove-tag', tag: 'old' })
    expect(undone?.entry.cancelledChange).toBeNull()
    expect(undone?.log.changes.map((c) => c.action)).toEqual(['add-tag', 'add-tag'])
  })

  test('removing a tag added this session cancels the pending add, leaving nothing pending', () => {
    const added = setTags(EMPTY_CHANGE_LOG, ['ramp'], undefined).log
    const { log, result } = setTags(added, [], ['ramp'])

    expect(log.changes).toEqual([])
    expect(result.addedChanges).toEqual([])
    expect(result.cancelledChanges).toMatchObject([{ action: 'add-tag', tag: 'ramp' }])

    // The cancel is its own undo step: undoing it restores the pending add.
    expect(log.undoStack).toHaveLength(2)
    const undone = popUndo(log)
    expect(undone?.entry.addedChange).toBeNull()
    expect(undone?.entry.cancelledChange).toMatchObject({ action: 'add-tag', tag: 'ramp' })
    expect(undone?.log.changes).toMatchObject([{ action: 'add-tag', tag: 'ramp' }])
  })

  test('a no-op edit (same set in another order) returns the log itself', () => {
    const { log, result } = setTags(EMPTY_CHANGE_LOG, ['staple', 'ramp'], ['ramp', 'staple'])

    expect(result.addedChanges).toEqual([])
    expect(result.cancelledChanges).toEqual([])
    expect(log).toBe(EMPTY_CHANGE_LOG)
  })
})

describe('recordConsolidation — set-categories', () => {
  test('records one name-keyed event with no cardId, and one undo entry', () => {
    const log = setCategories(EMPTY_CHANGE_LOG, ['Ramp', 'Artifacts'], undefined)

    expect(log.changes).toMatchObject([
      { action: 'set-categories', cardName: 'Sol Ring', categories: ['Ramp', 'Artifacts'] },
    ])
    expect(log.changes[0]).not.toHaveProperty('cardId')
    expect(log.undoStack).toHaveLength(1)
  })

  test('a second gesture on the same name replaces the first — latest wins', () => {
    const log = setCategories(
      setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined),
      ['Artifacts'],
      undefined,
    )

    expect(log.changes).toMatchObject([{ categories: ['Artifacts'] }])
  })

  test('restoring the loaded value records nothing at all', () => {
    expect(setCategories(EMPTY_CHANGE_LOG, ['Ramp'], ['Ramp'])).toBe(EMPTY_CHANGE_LOG)
  })

  test('undo takes the whole assignment back in one step', () => {
    const log = setCategories(EMPTY_CHANGE_LOG, ['Ramp', 'Draw', 'Artifacts'], undefined)
    const undone = popUndo(log)

    expect(undone?.log).toEqual(EMPTY_CHANGE_LOG)
  })
})

describe('foldGoneCardCategories', () => {
  test("moves the name's pending set-categories onto the last undo entry", () => {
    const log = foldedRemoval()

    expect(log.changes.map((c) => c.action)).toEqual(['remove'])
    expect(log.undoStack.at(-1)?.displacedChanges).toMatchObject([
      { action: 'set-categories', cardName: 'Sol Ring' },
    ])
  })

  test('undoing that removal restores the folded event', () => {
    expect(popUndo(foldedRemoval())?.log.changes).toMatchObject([
      { action: 'set-categories', cardName: 'Sol Ring', categories: ['Ramp'] },
    ])
  })

  test('merges onto displaced changes the entry already holds', () => {
    const both = recordAll(
      setCategories(
        consolidated(
          EMPTY_CHANGE_LOG,
          consolidateSetCategories([], 'Brainstorm', ['Draw'], undefined),
        ),
        ['Ramp'],
        undefined,
      ),
      { action: 'remove', cardName: 'Sol Ring', cardId: 5 },
    )
    const log = foldGoneCardCategories(foldGoneCardCategories(both, 'Sol Ring'), 'Brainstorm')

    expect(changeCardNames(log.undoStack.at(-1)?.displacedChanges ?? [])).toEqual([
      'Sol Ring',
      'Brainstorm',
    ])
  })

  test('the fold matches by name fold, not by raw spelling', () => {
    const assigned = setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined)
    const removed = recordChange(assigned, {
      action: 'remove',
      cardName: 'sol ring',
      cardId: 5,
    }).log

    expect(foldGoneCardCategories(removed, 'SOL RING').changes.map((c) => c.action)).toEqual([
      'remove',
    ])
  })

  test('with no undo entry to attach to, the event leaves and no entry is invented', () => {
    // An imported list arrives with an empty undo stack. The card is gone, so its
    // `set-categories` must go too — deliberately unrestorable.
    const log = foldGoneCardCategories(
      loadChanges([createSetCategoriesChange('Sol Ring', ['Ramp'])]),
      'Sol Ring',
    )

    expect(log).toEqual(EMPTY_CHANGE_LOG)
  })

  test('a re-add that cancels the removal revives what it folded, and undo refiles it', () => {
    const readded = recordChange(foldedRemoval(), {
      action: 'add',
      cardName: 'Sol Ring',
      cardId: 5,
    })

    expect(readded.kind).toBe('cancelled')
    expect(changeCardNames(readded.log.changes)).toEqual(['Sol Ring'])
    expect(readded.log.changes.map((c) => c.action)).toEqual(['set-categories'])
    expect(readded.entry.revivedChanges?.map((c) => c.action)).toEqual(['set-categories'])
    expect(readded.log.undoStack.at(-2)).not.toHaveProperty('displacedChanges')

    const undone = popUndo(readded.log)!
    expect(undone.log.changes.map((c) => c.action)).toEqual(['remove'])
    expect(undone.log.undoStack.at(-1)?.displacedChanges?.map((c) => c.action)).toEqual([
      'set-categories',
    ])
  })

  test('a dropped revived change leaves the entry that revived it', () => {
    const readded = recordChange(foldedRemoval(), {
      action: 'add',
      cardName: 'Sol Ring',
      cardId: 5,
    })
    const revived = readded.log.changes[0]!
    const dropped = dropChanges(readded.log, new Set([revived.id]))
    expect(dropped.undoStack.at(-1)).not.toHaveProperty('revivedChanges')
  })

  test('a fold matching nothing returns the log itself', () => {
    const log = setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined)

    expect(foldGoneCardCategories(log, 'Rhystic Study')).toBe(log)
    expect(log.undoStack[0]).not.toHaveProperty('displacedChanges')
  })
})

describe('dropGoneCardCategories', () => {
  test('drops the name’s set-categories and their undo entries, filing nothing', () => {
    const assigned = setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined)
    const unrelated = recordAll(assigned, { action: 'add-section', section: 'Trades' })
    const dropped = dropGoneCardCategories(unrelated, 'sol ring')

    expect(dropped.changes.map((c) => c.action)).toEqual(['add-section'])
    expect(dropped.undoStack).toHaveLength(1)
    expect(dropped.undoStack[0]).not.toHaveProperty('displacedChanges')
  })

  test('matching nothing returns the log itself', () => {
    const log = recordAll(EMPTY_CHANGE_LOG, { action: 'add-section', section: 'Trades' })
    expect(dropGoneCardCategories(log, 'Sol Ring')).toBe(log)
  })
})

describe('dropChanges', () => {
  test('drops the changes and every undo entry naming one, in either slot', () => {
    const removed = recordAll(EMPTY_CHANGE_LOG, { action: 'remove', cardName: 'Bolt', cardId: 2 })
    const removal = removed.changes[0]!
    // An add cancelling the removal: its entry names the removal in its cancelled slot.
    const cancelled = recordChange(removed, { action: 'add', cardName: 'Bolt', cardId: 2 }).log
    const kept = recordAll(cancelled, { action: 'add', cardName: 'Ring', cardId: 3 })

    const log = dropChanges(kept, new Set([removal.id]))

    expect(changeCardNames(log.changes)).toEqual(['Ring'])
    expect(changeCardNames(log.undoStack.map((entry) => entry.addedChange))).toEqual(['Ring'])
  })

  test('a refused displaced event is stripped, and the entry keeps no empty array', () => {
    const assigned = setCategories(EMPTY_CHANGE_LOG, ['Ramp'], undefined)
    const displacedId = assigned.changes[0]!.id
    const removed = recordChange(assigned, {
      action: 'remove',
      cardName: 'Sol Ring',
      cardId: 5,
    }).log
    const log = dropChanges(foldGoneCardCategories(removed, 'Sol Ring'), new Set([displacedId]))

    // The removal is still undoable; only its displaced half is gone…
    expect(log.undoStack).toHaveLength(1)
    expect(log.undoStack[0]).not.toHaveProperty('displacedChanges')
    // …so undo can no longer resurrect the refused event.
    expect(popUndo(log)?.log.changes).toEqual([])
  })

  test('an id the entry does not name leaves its displaced events untouched', () => {
    const log = dropChanges(foldedRemoval(), new Set(['some-other-id']))

    expect(log.undoStack.at(-1)?.displacedChanges).toHaveLength(1)
  })

  test('an empty set returns the log itself', () => {
    const log = foldedRemoval()
    expect(dropChanges(log, new Set())).toBe(log)
  })
})

describe('popUndo', () => {
  test('answers null on an empty stack', () => {
    expect(popUndo(EMPTY_CHANGE_LOG)).toBeNull()
  })

  test('puts a cancelled change back where it stood, not at the end', () => {
    const log = recordAll(
      EMPTY_CHANGE_LOG,
      { action: 'remove', cardName: 'Bolt', cardId: 1 },
      { action: 'remove', cardName: 'Ring', cardId: 2 },
    )
    const order = changeCardNames(log.changes)
    const cancelled = recordChange(log, { action: 'add', cardName: 'Bolt', cardId: 1 }).log

    expect(changeCardNames(popUndo(cancelled)!.log.changes)).toEqual(order)
  })
})
