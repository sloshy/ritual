import { describe, expect, test } from 'bun:test'
import { addTagsTo, bulkAddTags, setTagsOn, tagSuggestions } from '../../src/editor/card-tags-edit'
import { tagEditInputs } from '../../src/editor/tag-edits'
import { TAGS_PROMPT } from '../../src/editor/tags-prompt'
import type { CardTag } from '../../src/card/card-tags'
import { fakePromptHost } from '../helpers/fake-prompt-host'
import { flatEntries, flatTx, withoutStamps } from '../helpers/editor-model'

/**
 * The shared pieces behind "Edit Tags…": the live-data inputs a tag edit turns
 * into, the suggestion set, and the bulk add. The edit itself is the model's
 * `recordTags` (`test/unit/editor/editor-model.test.ts`).
 */
describe('tagEditInputs', () => {
  test('one add-tag per new tag and one remove-tag per dropped tag, canonical order', () => {
    expect(
      tagEditInputs({
        cardName: 'Sol Ring',
        cardId: 3,
        tags: ['staple', ' alpha', 'ramp'],
        currentTags: ['ramp', 'old', 'zed'],
      }),
    ).toMatchObject([
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'alpha', cardId: 3 },
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'staple', cardId: 3 },
      { action: 'remove-tag', cardName: 'Sol Ring', tag: 'old', cardId: 3 },
      { action: 'remove-tag', cardName: 'Sol Ring', tag: 'zed', cardId: 3 },
    ])
  })

  test('an unchanged set yields nothing to apply', () => {
    expect(tagEditInputs({ cardName: 'Sol Ring', tags: ['ramp'], currentTags: ['ramp'] })).toEqual(
      [],
    )
  })
})

describe('tagSuggestions', () => {
  test('is the canonical union of every entry tag set', () => {
    expect(tagSuggestions([{ tags: ['ramp', 'staple'] }, {}, { tags: ['draw', 'ramp'] }])).toEqual([
      'draw',
      'ramp',
      'staple',
    ])
  })
})

/** Bolt `&1` tagged Burn, a second Bolt `&2` untagged, and Sol Ring `&3`. */
const taggedBinder = () =>
  flatTx(
    flatEntries(
      { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1, tags: ['Burn'] },
      { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 2 },
      { name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 3 },
    ),
  )

/** Each entry's `[cardId, tags]`. */
const tagsByLine = (entries: readonly { cardId?: number; tags?: readonly CardTag[] }[]) =>
  entries.map((entry) => [entry.cardId, entry.tags ?? []])

describe('setTagsOn', () => {
  test('sets each targeted line to exactly the tags, against its own live set', () => {
    const tx = taggedBinder()
    setTagsOn(
      tx,
      [
        { cardName: 'Lightning Bolt', cardId: 1 },
        { cardName: 'Lightning Bolt', cardId: 2 },
      ],
      ['Removal'],
    )
    expect(tagsByLine(tx.data)).toEqual([
      [1, ['Removal']],
      [2, ['Removal']],
      [3, []],
    ])
    // `&1` drops Burn and gains Removal; `&2` only gains it.
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'add-tag', cardName: 'Lightning Bolt', tag: 'Removal', cardId: 1 },
      { action: 'remove-tag', cardName: 'Lightning Bolt', tag: 'Burn', cardId: 1 },
      { action: 'add-tag', cardName: 'Lightning Bolt', tag: 'Removal', cardId: 2 },
    ])
  })
})

describe('addTagsTo', () => {
  test('unions onto each line, adding only the tags it lacks', () => {
    const tx = taggedBinder()
    addTagsTo(
      tx,
      [
        { cardName: 'Lightning Bolt', cardId: 1 },
        { cardName: 'Sol Ring', cardId: 3 },
      ],
      ['Burn', 'Staple'],
    )
    expect(tagsByLine(tx.data)).toEqual([
      [1, ['Burn', 'Staple']],
      [2, []],
      [3, ['Burn', 'Staple']],
    ])
    expect(withoutStamps(tx.changes)).toEqual([
      { action: 'add-tag', cardName: 'Lightning Bolt', tag: 'Staple', cardId: 1 },
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'Burn', cardId: 3 },
      { action: 'add-tag', cardName: 'Sol Ring', tag: 'Staple', cardId: 3 },
    ])
  })
})

describe('bulkAddTags', () => {
  test('opens the dialog in add mode and hands the typed tags to apply on save', () => {
    const applied: (readonly CardTag[])[] = []
    let done = 0
    const prompts = fakePromptHost([TAGS_PROMPT])
    bulkAddTags(prompts, {
      suggestions: ['ramp', 'staple'],
      apply: (added) => applied.push(added),
      onApplied: () => done++,
    })

    const prompt = prompts.pending(TAGS_PROMPT)
    expect(prompt?.mode).toBe('add')
    expect(prompt?.current).toBeUndefined()
    expect(prompt?.suggestions).toEqual(['ramp', 'staple'])
    // Nothing is applied — and the selection is not cleared — until a save.
    expect(applied).toHaveLength(0)
    expect(done).toBe(0)

    prompt?.onSave(['Signed', 'ramp'])
    expect(applied).toEqual([['Signed', 'ramp']])
    expect(done).toBe(1)
  })
})
