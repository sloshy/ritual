import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import path from 'node:path'
import prompts from 'prompts'
import {
  categoryMenuItems,
  commitSessionCategories,
  createSessionCategories,
  currentSessionCategories,
  handleCategoryMenuSentinel,
  liveSessionChanges,
  logCardCategories,
  sessionCategoryVocabulary,
  warnUnreconciledCategories,
} from '../../src/commands/session/categories'
import {
  createRemoveChange,
  createRenameCategoryChange,
  createSetCategoriesChange,
} from '../../src/changes/change-event'
import { loadCardCategories, saveCardCategories } from '../../src/list/card-categories-sidecar'
import { createCardSessionContext } from '../../src/commands/session/strategy'
import {
  categoriesOf,
  categoriesRecord,
  writeUnreadableCategoriesSidecar,
} from '../helpers/card-categories'
import { bindWorkspace, type BoundWorkspace } from '../helpers/workspace'
import { captureConsole } from '../helpers/capture'
import { stubTty } from '../test-utils'
import { syncText } from '../../src/sync/message'
import { directFiles, diskFiles } from '../../src/save/files'

/**
 * The session wrapper around the phase-1 sidecar engine. Only what the wrapper
 * itself adds is asserted here: the read-once baseline, the replay of staged
 * events over it, and the save's pass-through of `knownCardNames`. The sidecar
 * bytes, `writtenFiles` and the `unchanged` action are pinned by
 * `card-categories-sidecar.test.ts` and are not re-asserted.
 */

const listFile = (dir: string): string => path.join(dir, 'collections', 'Binder.md')

/**
 * A workspace whose configured `defaultCategories` is empty, so a list with no
 * categories of its own really does present an empty vocabulary. The shipped
 * fourteen are suggestions the prompts offer on top of the list's own — see
 * `sessionCategoryVocabulary` — and they are what the last case here seeds back.
 */
let ws: BoundWorkspace
beforeEach(async () => {
  ws = await bindWorkspace({ config: { defaultCategories: [] } })
})
afterEach(async () => {
  await ws.dispose()
})

describe('currentSessionCategories', () => {
  test('an absent sidecar reads as an empty record', async () => {
    const state = createSessionCategories()
    const lookup = await currentSessionCategories(listFile(ws.dir), state, [])
    expect(lookup.ok && categoriesOf(lookup.record)).toEqual({})
    expect(lookup.ok && lookup.record.order).toEqual([])
  })

  test('logged events replay over the on-disk baseline, which stays as loaded', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp'], { 'Sol Ring': ['Ramp'] }),
    )
    const state = createSessionCategories()
    const lookup = await currentSessionCategories(listFile(ws.dir), state, [
      createSetCategoriesChange('Sol Ring', ['Draw']),
    ])
    expect(lookup.ok && categoriesOf(lookup.record)).toEqual({ 'Sol Ring': ['Draw'] })
    expect(state.baseline && categoriesOf(state.baseline)).toEqual({ 'Sol Ring': ['Ramp'] })
  })

  test('the sidecar is read once per save cycle', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp'], { 'Sol Ring': ['Ramp'] }),
    )
    const state = createSessionCategories()
    await currentSessionCategories(listFile(ws.dir), state, [])
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Draw'], { Ponder: ['Draw'] }),
    )
    const again = await currentSessionCategories(listFile(ws.dir), state, [])
    expect(again.ok && categoriesOf(again.record)).toEqual({ 'Sol Ring': ['Ramp'] })
  })

  test('an unreadable sidecar is reported, never read as "no categories"', async () => {
    await writeUnreadableCategoriesSidecar(listFile(ws.dir))
    const lookup = await currentSessionCategories(listFile(ws.dir), createSessionCategories(), [])
    expect(lookup.ok).toBe(false)
  })
})

describe('commitSessionCategories', () => {
  test('passes knownCardNames through, so a save prunes what the list no longer holds', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'], 'Rhystic Study': ['Draw'] }),
    )
    const state = createSessionCategories()
    const result = await commitSessionCategories(
      listFile(ws.dir),
      state,
      createCardSessionContext(),
      new Set(['sol ring']),
    )
    expect(result.pruned).toEqual(['Rhystic Study'])
    const loaded = await loadCardCategories(diskFiles, listFile(ws.dir))
    expect(loaded.ok && categoriesOf(loaded.categories)).toEqual({ 'Sol Ring': ['Ramp'] })
  })

  test('applies the logged events, leaving out a card the list no longer holds', async () => {
    const ctx = createCardSessionContext()
    const kept = createSetCategoriesChange('Sol Ring', ['Draw'])
    ctx.sessionChanges = [createSetCategoriesChange('Ponder', ['Draw']), kept]
    const state = createSessionCategories()
    await currentSessionCategories(listFile(ws.dir), state, ctx.sessionChanges)
    await commitSessionCategories(listFile(ws.dir), state, ctx, new Set(['sol ring']))

    const loaded = await loadCardCategories(diskFiles, listFile(ws.dir))
    expect(loaded.ok && categoriesOf(loaded.categories)).toEqual({ 'Sol Ring': ['Draw'] })
    expect(ctx.sessionChanges).toEqual([kept])
    expect(state.baseline).toBeNull()
  })

  test('a sidecar it cannot read takes the category events out of the changelog', async () => {
    await writeUnreadableCategoriesSidecar(listFile(ws.dir))
    const ctx = createCardSessionContext()
    const removal = createRemoveChange('Ponder', { cardId: 2 })
    ctx.sessionChanges = [removal, createSetCategoriesChange('Sol Ring', ['Ramp'])]
    const failed = await commitSessionCategories(
      listFile(ws.dir),
      createSessionCategories(),
      ctx,
      new Set(['sol ring']),
    )
    expect(failed.error).toBeDefined()
    expect(ctx.sessionChanges).toEqual([removal])
  })
})

describe('logCardCategories', () => {
  test('the newest assignment replaces the card’s earlier one, after a rename between them', () => {
    const ctx = createCardSessionContext()
    const rename = createRenameCategoryChange('Ramp', 'Mana')
    ctx.sessionChanges = [createSetCategoriesChange('Sol Ring', ['Ramp']), rename]
    logCardCategories(ctx, createSessionCategories(), 'Sol Ring', ['Ramp'])
    expect(ctx.sessionChanges).toHaveLength(2)
    expect(ctx.sessionChanges[0]).toBe(rename)
    expect(ctx.sessionChanges[1]).toMatchObject({ categories: ['Ramp'] })
  })

  test('records nothing when the rest of the changelog already gives those categories', () => {
    const ctx = createCardSessionContext()
    const rename = createRenameCategoryChange('Ramp', 'Mana')
    ctx.sessionChanges = [rename, createSetCategoriesChange('Sol Ring', ['Draw'])]
    const state = createSessionCategories()
    state.baseline = categoriesRecord(['Ramp'], { 'Sol Ring': ['Ramp'] })
    logCardCategories(ctx, state, 'Sol Ring', ['Mana'])
    expect(ctx.sessionChanges).toEqual([rename])
  })
})

describe('liveSessionChanges', () => {
  test('leaves out only the category edits of cards with no line', () => {
    const removal = createRemoveChange('Ponder', { cardId: 2 })
    const live = createSetCategoriesChange('Sol Ring', ['Ramp'])
    const changes = [createSetCategoriesChange('Ponder', ['Draw']), removal, live]
    expect(liveSessionChanges(changes, new Set(['sol ring']))).toEqual([removal, live])
  })
})

describe('warnUnreconciledCategories', () => {
  test('names the pruned cards, so a save that drops assignments says so', async () => {
    const capture = await captureConsole(['warn'], () => {
      warnUnreconciledCategories({ writtenFiles: [], pruned: ['Ponder', 'Sol Ring'], warnings: [] })
    })
    expect(capture.all.join('\n')).toContain('Ponder, Sol Ring')
  })

  test('reports a sidecar the save could not read', async () => {
    const capture = await captureConsole(['warn'], () => {
      warnUnreconciledCategories({
        writtenFiles: [],
        pruned: [],
        warnings: [],
        error: syncText('not json'),
      })
    })
    expect(capture.all.join('\n')).toContain('not json')
  })
})

describe('categoryMenuItems / handleCategoryMenuSentinel', () => {
  stubTty({ stdin: true })

  test('the two rows come back in order, on their own sentinels', () => {
    expect(categoryMenuItems().map((row) => row.value)).toEqual([
      '__RENAME_CATEGORY__',
      '__REORDER_CATEGORIES__',
    ])
  })

  test('a value that is neither sentinel is not handled', async () => {
    const handled = await handleCategoryMenuSentinel(createCardSessionContext(), '__SAVE__', {
      filePath: listFile(ws.dir),
      categories: createSessionCategories(),
      markDirty: () => {},
    })
    expect(handled).toBe(false)
  })

  test('rename records the event in the changelog and marks dirty', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'] }),
    )
    const state = createSessionCategories()
    const ctx = createCardSessionContext()
    let dirty = false
    prompts.inject([1, 'Card Draw'])
    const handled = await handleCategoryMenuSentinel(ctx, '__RENAME_CATEGORY__', {
      filePath: listFile(ws.dir),
      categories: state,
      markDirty: () => {
        dirty = true
      },
    })
    expect(handled).toBe(true)
    expect(dirty).toBe(true)
    expect(ctx.sessionChanges).toHaveLength(1)
    expect(ctx.sessionChanges[0]).toMatchObject({
      action: 'rename-category',
      category: 'Draw',
      newCategory: 'Card Draw',
    })
  })

  test('renaming a category to a case variant of itself stages nothing', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'] }),
    )
    const state = createSessionCategories()
    const ctx = createCardSessionContext()
    let dirty = false
    prompts.inject([1, 'draw'])
    const handled = await handleCategoryMenuSentinel(ctx, '__RENAME_CATEGORY__', {
      filePath: listFile(ws.dir),
      categories: state,
      markDirty: () => {
        dirty = true
      },
    })
    // Handled — the row ran — but a rename to the same name is not a change,
    // and a `rename-category` event would record one the user never made.
    expect(handled).toBe(true)
    expect(ctx.sessionChanges).toEqual([])
    expect(dirty).toBe(false)
  })

  test('reorder records the order event in the changelog and marks dirty', async () => {
    await saveCardCategories(
      directFiles,
      listFile(ws.dir),
      categoriesRecord(['Ramp', 'Draw'], { 'Sol Ring': ['Ramp'] }),
    )
    const state = createSessionCategories()
    const ctx = createCardSessionContext()
    let dirty = false
    prompts.inject(['Draw, Ramp'])
    const handled = await handleCategoryMenuSentinel(ctx, '__REORDER_CATEGORIES__', {
      filePath: listFile(ws.dir),
      categories: state,
      markDirty: () => {
        dirty = true
      },
    })
    expect(handled).toBe(true)
    expect(dirty).toBe(true)
    expect(ctx.sessionChanges).toHaveLength(1)
    expect(ctx.sessionChanges[0]).toMatchObject({
      action: 'set-category-order',
      order: ['Draw', 'Ramp'],
    })
  })

  test('an empty vocabulary says so, stages nothing, and still counts as handled', async () => {
    const state = createSessionCategories()
    const ctx = createCardSessionContext()
    const capture = await captureConsole(['log'], () =>
      handleCategoryMenuSentinel(ctx, '__REORDER_CATEGORIES__', {
        filePath: listFile(ws.dir),
        categories: state,
        markDirty: () => {},
      }),
    )
    expect(capture.result).toBe(true)
    expect(ctx.sessionChanges).toEqual([])
    expect(capture.all.join('\n')).toContain('no categories yet')
  })

  test('an unreadable sidecar refuses the row rather than overwriting it', async () => {
    await writeUnreadableCategoriesSidecar(listFile(ws.dir))
    const state = createSessionCategories()
    const ctx = createCardSessionContext()
    const capture = await captureConsole(['error'], () =>
      handleCategoryMenuSentinel(ctx, '__RENAME_CATEGORY__', {
        filePath: listFile(ws.dir),
        categories: state,
        markDirty: () => {},
      }),
    )
    expect(capture.result).toBe(true)
    expect(ctx.sessionChanges).toEqual([])
    expect(capture.all.join('\n')).toContain('could not be read')
  })
})

/**
 * The prompts' suggestion list is wider than the sidecar's persisted `order`:
 * the list's vocabulary, then config defaults. The
 * union happens in `sessionCategoryVocabulary` rather than in
 * `resolveCategoryOrder`, whose value is hashed into the file.
 */
describe('sessionCategoryVocabulary', () => {
  test("offers the list's own categories first, then the configured defaults", async () => {
    const configured = await bindWorkspace({ config: { defaultCategories: ['Ramp', 'Removal'] } })
    try {
      const record = categoriesRecord(['Draw'], { 'Sol Ring': ['Draw'] })
      expect(await sessionCategoryVocabulary(record)).toEqual(['Draw', 'Ramp', 'Removal'])
    } finally {
      await configured.dispose()
    }
  })

  test('a fresh list still offers the configured defaults', async () => {
    const configured = await bindWorkspace({ config: { defaultCategories: ['Ramp'] } })
    try {
      expect(await sessionCategoryVocabulary(categoriesRecord([], {}))).toEqual(['Ramp'])
    } finally {
      await configured.dispose()
    }
  })
})
