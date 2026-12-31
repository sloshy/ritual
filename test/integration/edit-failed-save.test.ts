import { afterEach, describe, expect, mock, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import prompts from 'prompts'
import { createSetPrintingChange } from '../../src/changes/change-event'
import { buildInitialSessionConfig } from '../../src/commands/session/config'
import {
  hasUnsavedChanges,
  openListSession,
  saveOpenList,
  type OpenList,
  type UnifiedListRef,
} from '../../src/commands/session/edit-lists'
import { saveCardArt } from '../../src/list/card-art'
import { saveCardCategories } from '../../src/list/card-categories-sidecar'
import { writeListImage } from '../../src/list/list-image-file'
import { directFiles } from '../helpers/direct-files'
import { captureConsole } from '../helpers/capture'
import { categoriesRecord } from '../helpers/card-categories'
import { failCalls } from '../helpers/fail-calls'
import { bindWorkspace, writeCollectionFile, writeDeckFile } from '../helpers/workspace'
import { makeScryfallCard, stubTty } from '../test-utils'

/**
 * A `ritual edit` save that fails must leave no trace, in the files or in the
 * session: what is saved after it (at once, after undoing the edit, or after one
 * more edit) has to come out as if it had never been tried.
 */

stubTty({ stdin: true })

afterEach(() => {
  mock.restore()
})

type SourceType = 'deck' | 'collection'

const DECK: UnifiedListRef = { type: 'deck', name: 'Deck', file: 'decks/deck.md' }
const BINDER: UnifiedListRef = { type: 'collection', name: 'Binder', file: 'collections/binder.md' }
const OTHER_DECK: UnifiedListRef = { type: 'deck', name: 'Other', file: 'decks/other.md' }
const TRADES: UnifiedListRef = { type: 'collection', name: 'Trades', file: 'collections/trades.md' }

const COVER = { name: 'Cover', set: 'lea', collectorNumber: '9', cardId: 1 }
const BOLT = { name: 'Bolt', set: 'lea', collectorNumber: '1', cardId: 2 }
const RING = { name: 'Ring', set: 'c19', collectorNumber: '5', cardId: 3 }
const RING_AGAIN = { name: 'Ring', set: 'c19', collectorNumber: '6', cardId: 4 }
const RESIDENT = { name: 'Resident', set: 'lea', collectorNumber: '7', cardId: 1 }

/** The gestures a case is made of, on the list being edited. */
class Editor {
  /** Every list open in the editor, the edited one first. */
  readonly open: OpenList[] = []
  constructor(
    readonly dir: string,
    readonly type: SourceType,
  ) {}

  get list(): OpenList {
    return this.open[0]!
  }

  async openList(ref: UnifiedListRef): Promise<void> {
    const config = buildInitialSessionConfig({}, undefined)
    config.finish = 'nonfoil'
    config.condition = 'NONE'
    config.targetSection = 'Main'
    const targets = [DECK, BINDER, OTHER_DECK, TRADES].map((target) => this.at(target))
    this.open.push(await openListSession(this.at(ref), config, true, async () => targets))
  }

  at(ref: UnifiedListRef): UnifiedListRef {
    return { ...ref, file: path.join(this.dir, ref.file) }
  }

  edit(cardId: number, ...answers: unknown[]): Promise<void> {
    prompts.inject(answers)
    return this.list.strategy.editEntry(this.list.ctx, cardId)
  }

  remove(cardId: number): Promise<void> {
    return this.edit(cardId, this.type === 'deck' ? 'remove-line' : 'remove', true)
  }

  setArt(cardId: number, name: string): Promise<void> {
    return this.edit(cardId, 'art', 'url', `https://example.test/${name}.png`)
  }

  moveTo(cardId: number, ref: UnifiedListRef): Promise<void> {
    return this.edit(cardId, 'move-list', this.at(ref))
  }

  add(name: string, collectorNumber: string, to: OpenList = this.list): Promise<void> {
    const preselected = makeScryfallCard({
      name,
      set: 'dom',
      collector_number: collectorNumber,
      finishes: ['nonfoil'],
    })
    return to.strategy.handleCard(to.ctx, {
      cardName: name,
      preselected,
      forcePrompts: false,
      intent: 'add',
    })
  }

  async renameCategory(index: number, to: string): Promise<void> {
    prompts.inject([index, to])
    await this.list.strategy.handleSentinel?.(this.list.ctx, '__RENAME_CATEGORY__')
  }

  /** Give the second Ring the first one's printing, so a deck save combines them. */
  matchRings(): void {
    const change = createSetPrintingChange('Ring', {
      set: RING.set,
      collectorNumber: RING.collectorNumber,
      cardId: RING_AGAIN.cardId,
    })
    this.list.strategy.applyChange(change)
    this.list.ctx.sessionChanges.push(change)
  }

  undo(): Promise<void> {
    return this.list.strategy.undoLastEdit(this.list.ctx)
  }

  /** Save every list with changes, as Save All does. */
  async save(): Promise<boolean> {
    for (const list of this.open) {
      if (hasUnsavedChanges(list) && !(await saveOpenList(list, () => this.open))) return false
    }
    return true
  }

  /** Every file of the workspace, without what differs from run to run. */
  async files(): Promise<Record<string, string>> {
    const names = await fs.readdir(this.dir, { recursive: true, withFileTypes: true })
    const files = names.filter((entry) => entry.isFile())
    const contents = await Promise.all(
      files.map(async (entry): Promise<[string, string]> => {
        const file = path.join(entry.parentPath, entry.name)
        const text = await fs.readFile(file, 'utf-8')
        return [path.relative(this.dir, file), text.replace(/^## .*\d{4}-\d{2}-\d{2}.*$/gm, '##')]
      }),
    )
    return Object.fromEntries(contents.sort(([a], [b]) => (a < b ? -1 : 1)))
  }
}

type Step = (editor: Editor) => Promise<void>
type SaveCase = { what: string; edit: Step; undo?: Step; more?: Step; only?: SourceType }

const undo: Step = (editor) => editor.undo()
const addOpt: Step = (editor) => editor.add('Opt', '60')
/** Take the move back, then give the list it was headed for a card of its own. */
const undoAndAddThere: Step = async (editor) => {
  await editor.undo()
  await editor.add('Opt', '60', editor.open[1])
}

const CASES: SaveCase[] = [
  { what: 'removing the cover card', edit: (e) => e.remove(1), undo, more: addOpt },
  { what: 'removing a card with art', edit: (e) => e.remove(2), undo, more: addOpt },
  {
    what: 'setting art',
    edit: (e) => e.setArt(3, 'ring'),
    undo,
    more: (e) => e.edit(2, 'note', 'hi'),
  },
  { what: 'clearing art', edit: (e) => e.edit(2, 'art', 'clear'), undo, more: addOpt },
  {
    what: 'setting categories',
    edit: (e) => e.edit(2, 'categories', 'Blue'),
    undo,
    more: (e) => e.edit(3, 'categories', 'Blue'),
  },
  {
    what: 'swapping two category names',
    edit: async (e) => {
      await e.renameCategory(0, 'Tmp')
      await e.renameCategory(1, 'Red')
    },
    more: (e) => e.edit(2, 'note', 'hi'),
  },
  {
    what: 'renaming a category just assigned',
    edit: async (e) => {
      await e.edit(2, 'categories', 'Blue')
      await e.renameCategory(0, 'Crimson')
    },
    undo,
    more: addOpt,
  },
  {
    what: 'adding two cards with art',
    edit: async (e) => {
      await e.add('Opt', '60')
      await e.setArt(5, 'opt')
      await e.add('Island', '61')
      await e.setArt(6, 'island')
    },
    undo: (e) => e.list.strategy.discardSessionChange(e.list.ctx, 0),
    more: (e) => e.remove(2),
  },
  { what: 'moving to a closed list', edit: (e) => e.moveTo(2, OTHER_DECK), undo, more: addOpt },
  {
    what: 'moving to an open deck',
    edit: async (e) => {
      await e.openList(OTHER_DECK)
      await e.moveTo(2, OTHER_DECK)
    },
    undo: undoAndAddThere,
    more: addOpt,
  },
  {
    what: 'moving to an open collection with new art',
    edit: async (e) => {
      await e.openList(TRADES)
      await e.setArt(1, 'cover')
      await e.moveTo(1, TRADES)
    },
    undo: undoAndAddThere,
    more: addOpt,
  },
  {
    what: 'combining two lines',
    only: 'deck',
    edit: async (e) => {
      await e.setArt(3, 'ring')
      await e.setArt(4, 'ring')
      e.matchRings()
    },
    more: addOpt,
  },
]

async function startEditor(dir: string, type: SourceType): Promise<Editor> {
  const cards = [COVER, BOLT, RING, RING_AGAIN]
  const quantified = cards.map((card) => ({ ...card, quantity: 1 }))
  await writeDeckFile(dir, 'deck', { name: 'Deck', cards: quantified })
  await writeCollectionFile(dir, 'binder', { title: 'Binder', entries: cards })
  await writeDeckFile(dir, 'other', { name: 'Other', cards: [{ ...RESIDENT, quantity: 1 }] })
  await writeCollectionFile(dir, 'trades', { title: 'Trades', entries: [RESIDENT] })
  const editor = new Editor(dir, type)
  const source = type === 'deck' ? DECK : BINDER
  const { file } = editor.at(source)
  const art = new Map([
    [1, { file: 'cover.png' }],
    [2, { file: 'bolt.png' }],
  ])
  const categories = { Cover: ['Land'], Bolt: ['Red'], Ring: ['Land'] }
  await saveCardArt(directFiles, file, art)
  await saveCardCategories(directFiles, file, categoriesRecord(['Red', 'Land'], categories))
  await writeListImage(directFiles, file, { card: 1 })
  await editor.openList(source)
  return editor
}

type Outcome = {
  saved: boolean
  files: Record<string, string>
  /** Whether the failed save left the files and the session's changes alone. */
  untouched: boolean
}

/** Edit, save with one failing call when `failAt` is given, go on, and save. */
async function run(
  type: SourceType,
  edit: Step,
  next: Step | undefined,
  failAt?: number,
): Promise<Outcome> {
  const ws = await bindWorkspace({ config: { defaultCategories: [] } })
  try {
    const editor = await startEditor(ws.dir, type)
    await edit(editor)
    let untouched = true
    if (failAt !== undefined) {
      const before = await editor.files()
      const changes = editor.open.map((list) => [...list.ctx.sessionChanges])
      failCalls((call) => call === failAt)
      const failed = !(await editor.save())
      mock.restore()
      untouched =
        failed &&
        Bun.deepEquals(await editor.files(), before) &&
        Bun.deepEquals(
          editor.open.map((list) => list.ctx.sessionChanges),
          changes,
        )
    }
    await next?.(editor)
    return { saved: await editor.save(), files: await editor.files(), untouched }
  } finally {
    await ws.dispose()
  }
}

/** A call from before the save's commit point: staging one of its files. */
const STAGING_CALL = 3

const SAVES = (['deck', 'collection'] as const).flatMap((type) =>
  CASES.filter(({ only }) => only === undefined || only === type).flatMap((saveCase) => [
    { type, ...saveCase, then: 'saving again', next: undefined },
    ...(saveCase.undo ? [{ type, ...saveCase, then: 'undoing it', next: saveCase.undo }] : []),
    ...(saveCase.more ? [{ type, ...saveCase, then: 'editing on', next: saveCase.more }] : []),
  ]),
)

describe('a save that fails', () => {
  test.each(SAVES)('$type: $what, then $then', async ({ type, edit, next }) => {
    await captureConsole(['log', 'warn', 'error'], async () => {
      const expected = await run(type, edit, next)
      expect(expected.saved).toBe(true)
      expect(await run(type, edit, next, STAGING_CALL)).toEqual(expected)
    })
  })
})

test.each(['deck', 'collection'] as const)(
  'a card added after a %s received one by a save gets a line of its own',
  async (type) => {
    const ws = await bindWorkspace({ config: { defaultCategories: [] } })
    try {
      const target = type === 'deck' ? OTHER_DECK : TRADES
      const editor = await startEditor(ws.dir, 'deck')
      await captureConsole(['log'], async () => {
        await editor.openList(target)
        await editor.moveTo(2, target)
        expect(await editor.save()).toBe(true)
        await editor.add('Opt', '60', editor.open[1])
        const ids = editor.open[1]!.strategy.listEntries().map(({ cardId }) => cardId)
        expect(ids).toEqual([1, 2, 3])
        expect(await editor.save()).toBe(true)
      })
      const text = (await editor.files())[target.file]
      expect(text).toMatch(/Resident .*&1$/m)
      expect(text).toMatch(/Bolt .*&2$/m)
      expect(text).toMatch(/Opt .*&3$/m)
    } finally {
      await ws.dispose()
    }
  },
)
