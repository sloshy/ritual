import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import prompts from 'prompts'
import { createAddChange, type ChangeEvent } from '../../src/changes/change-event'
import { buildInitialSessionConfig } from '../../src/commands/session/config'
import { openListSession, saveOpenList, type OpenList } from '../../src/commands/session/edit-lists'
import { applyCategoryChangesToRecord } from '../../src/list/card-categories-record'
import { loadCardCategories, saveCardCategories } from '../../src/list/card-categories-sidecar'
import type { ListType } from '../../src/list/list-type'
import { captureConsole } from '../helpers/capture'
import { categoriesOf, categoriesRecord } from '../helpers/card-categories'
import {
  bindWorkspace,
  writeCollectionFile,
  writeDeckFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { stubTty } from '../test-utils'

/**
 * A `ritual edit` save writes a card's categories to the sidecar and its history
 * to the changelog. Whatever happened to the card in between, replaying the one
 * over the file as it was has to give the other.
 */

stubTty({ stdin: true })

const BOLT = { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }
const ISLAND = { name: 'Island', set: 'm10', collectorNumber: '234', cardId: 2 }
const ON_FILE = categoriesRecord(['Burn', 'Land'], {
  'Lightning Bolt': ['Burn'],
  Island: ['Land'],
})

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: { defaultCategories: [] } })
  await writeCollectionFile(ws.dir, 'binder', { title: 'Binder', entries: [BOLT, ISLAND] })
  await writeDeckFile(ws.dir, 'my-deck', {
    name: 'My Deck',
    cards: [
      { ...BOLT, quantity: 1 },
      { ...ISLAND, quantity: 1 },
    ],
  })
})

afterEach(async () => {
  await ws.dispose()
})

/** The actions a case takes on an open list. */
type Gestures = {
  list: OpenList
  categorize: (cardId: number, typed: string) => Promise<void>
  remove: (cardId: number) => Promise<void>
  /** Add an Island back on `cardId`. */
  readd: (cardId: number) => void
  /** Rename the category at `index` of the list's vocabulary. */
  rename: (index: number, to: string) => Promise<void>
  /** Discard the session change whose row holds every one of `words`. */
  discard: (...words: string[]) => Promise<void>
}

function gestures(list: OpenList, removal: string): Gestures {
  const { strategy, ctx } = list
  return {
    list,
    categorize: (cardId, typed) => {
      prompts.inject(['categories', typed])
      return strategy.editEntry(ctx, cardId)
    },
    remove: (cardId) => {
      prompts.inject([removal, true])
      return strategy.editEntry(ctx, cardId)
    },
    readd: (cardId) => {
      const { name, set, collectorNumber } = ISLAND
      const added = createAddChange(name, { set, collectorNumber, cardId, section: 'Main' })
      strategy.applyChange(added)
      ctx.sessionChanges.push(added)
    },
    rename: async (index, to) => {
      prompts.inject([index, to])
      await strategy.handleSentinel?.(ctx, '__RENAME_CATEGORY__')
    },
    discard: async (...words) => {
      const rows = strategy.listSessionChanges()
      const index = rows.findIndex(({ label }) => words.every((word) => label.includes(word)))
      expect(rows[index]?.blocked).toBeUndefined()
      await strategy.discardSessionChange(ctx, index)
    },
  }
}

type SaveCase = {
  what: string
  steps: (g: Gestures) => Promise<void>
  /** Island's categories once saved; `undefined` when it has none. */
  island: string[] | undefined
}

const CASES: SaveCase[] = [
  {
    what: 'edited, removed and added back',
    steps: async ({ categorize, remove, readd }) => {
      await categorize(2, 'Blue')
      await remove(2)
      readd(2)
    },
    island: ['Blue'],
  },
  {
    what: 'edited again after coming back, with the removal then undone',
    steps: async ({ categorize, remove, readd, discard }) => {
      await categorize(2, 'Blue')
      await remove(1)
      await remove(2)
      readd(1)
      await categorize(1, 'Basic')
      await discard('🗑️', 'Island')
    },
    island: ['Basic'],
  },
  {
    what: 'removed while its category is renamed, then brought back',
    steps: async ({ list, categorize, remove, rename }) => {
      await categorize(1, 'Blue')
      await categorize(2, 'Blue')
      await remove(2)
      await rename(2, 'Water')
      await list.strategy.undoLastEdit(list.ctx)
    },
    island: ['Water'],
  },
  {
    what: 'edited after a rename, with that edit then undone',
    steps: async ({ list, categorize, rename }) => {
      await categorize(2, 'Blue')
      await rename(2, 'Water')
      await categorize(2, 'Basic')
      await list.strategy.undoLastEdit(list.ctx)
    },
    island: ['Water'],
  },
  {
    what: 'edited before a rename of what it had, with that edit then undone',
    steps: async ({ categorize, rename, discard }) => {
      await categorize(2, 'Blue')
      await rename(1, 'Terrain')
      await discard('Island')
    },
    island: ['Terrain'],
  },
  {
    what: 'edited and removed for good',
    steps: async ({ categorize, remove }) => {
      await categorize(2, 'Blue')
      await remove(2)
    },
    island: undefined,
  },
]

const LISTS: [ListType, string, string, string][] = [
  ['collection', 'Binder', 'collections/binder.md', 'remove'],
  ['deck', 'My Deck', 'decks/my-deck.md', 'remove-line'],
]

describe.each(LISTS)('categories saved from a %s', (type, name, file, removal) => {
  test.each(CASES)('$what: the changelog replays to the sidecar', async ({ steps, island }) => {
    const listFile = path.join(ws.dir, file)
    await saveCardCategories(listFile, ON_FILE)
    const list = await openListSession(
      { type, name, file: listFile },
      buildInitialSessionConfig({}, undefined),
      true,
    )
    let logged: ChangeEvent[] = []
    await captureConsole(['log', 'warn'], async () => {
      await steps(gestures(list, removal))
      // The save hands the changelog what `persist` left, then resets the session.
      const { persist } = list.strategy
      list.strategy.persist = async (ctx) => {
        await persist(ctx)
        logged = [...ctx.sessionChanges]
      }
      expect(await saveOpenList(list, () => [list])).toBe(true)
    })

    const loaded = await loadCardCategories(listFile)
    const saved = loaded.ok ? categoriesOf(loaded.categories) : {}
    expect(saved.Island).toEqual(island)
    const replayed = categoriesOf(applyCategoryChangesToRecord(ON_FILE, logged))
    for (const [card, categories] of Object.entries(saved)) {
      expect(replayed[card]).toEqual(categories)
    }
    const history = logged.filter((change) => change.action === 'set-categories')
    if (island === undefined) expect(history.map((c) => c.cardName)).not.toContain('Island')
  })
  test('an edit undone after its changelog could not be written is undone on disk', async () => {
    const listFile = path.join(ws.dir, file)
    const changelog = listFile.replace(/\.md$/, '.changes.md')
    const list = await openListSession(
      { type, name, file: listFile },
      buildInitialSessionConfig({}, undefined),
      true,
    )
    // A directory in the changelog's place makes the save fail after the sidecar.
    await fs.mkdir(changelog)
    await captureConsole(['log', 'warn', 'error'], async () => {
      await gestures(list, removal).categorize(2, 'Blue')
      expect(await saveOpenList(list, () => [list])).toBe(false)
      await fs.rm(changelog, { recursive: true })
      await list.strategy.undoLastEdit(list.ctx)
      expect(await saveOpenList(list, () => [list])).toBe(true)
    })
    const loaded = await loadCardCategories(listFile)
    expect(loaded.ok && categoriesOf(loaded.categories)).toEqual({})
  })
})
