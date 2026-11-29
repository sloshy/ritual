import { describe, expect, test } from 'bun:test'
import { bulkAddTags, tagSuggestions } from '../../src/editor/card-tags-edit'
import { tagEditInputs } from '../../src/editor/tag-edits'
import { TAGS_PROMPT } from '../../src/editor/tags-prompt'
import type { CardTag } from '../../src/card/card-tags'
import { fakePromptHost } from '../helpers/fake-prompt-host'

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

/** One `setTags` call the bulk add made, as the controller's setter would see it. */
type SetTagsCall = {
  cardName: string
  tags: readonly CardTag[]
  currentTags: readonly CardTag[] | undefined
  cardId: number | undefined
}

describe('bulkAddTags', () => {
  test("opens the dialog in add mode and unions onto each target's live tags on save", () => {
    const calls: SetTagsCall[] = []
    let applied = 0
    const prompts = fakePromptHost([TAGS_PROMPT])
    bulkAddTags(prompts, {
      suggestions: ['ramp', 'staple'],
      targets: [
        { cardName: 'Sol Ring', cardId: 1 },
        { cardName: 'Mox Opal', cardId: 3 },
        // A card added this session, with no `&N` yet.
        { cardName: 'New Card' },
      ],
      liveTagsOf: (_name, cardId) => {
        if (cardId === 1) return ['ramp']
        if (cardId === 3) return ['Signed']
        return undefined
      },
      setTags: (cardName, tags, currentTags, cardId) =>
        calls.push({ cardName, tags, currentTags, cardId }),
      onApplied: () => applied++,
    })

    const prompt = prompts.pending(TAGS_PROMPT)
    expect(prompt?.mode).toBe('add')
    expect(prompt?.current).toBeUndefined()
    expect(prompt?.suggestions).toEqual(['ramp', 'staple'])
    // Nothing is applied — and the selection is not cleared — until a save.
    expect(calls).toHaveLength(0)
    expect(applied).toBe(0)

    prompt?.onSave(['Signed', 'ramp'])
    // Each target's own live set is the baseline, and a tag it already has is
    // kept rather than doubled; the union is canonical.
    expect(calls).toEqual([
      { cardName: 'Sol Ring', tags: ['ramp', 'Signed'], currentTags: ['ramp'], cardId: 1 },
      { cardName: 'Mox Opal', tags: ['ramp', 'Signed'], currentTags: ['Signed'], cardId: 3 },
      { cardName: 'New Card', tags: ['ramp', 'Signed'], currentTags: undefined, cardId: undefined },
    ])
    expect(calls[2]?.cardId).toBeUndefined()
    expect(applied).toBe(1)
  })
})
