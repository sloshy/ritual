import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { cleanupAllLists } from '../../src/commands/cleanup'
import { saveCardEdit } from '../../src/commands/save-card-edit'
import { createRemoveChange } from '../../src/changes/change-event'
import { applyCsvImport } from '../../src/importers/csv-apply'
import { applyTargetedChanges, requireTargetLine } from '../../src/list/line-mutate'
import { renameList } from '../../src/list/list-lifecycle'
import { saveDraft } from '../../src/save/draft'
import { diskFiles } from '../../src/save/files'
import { listSidecarPath } from '../../src/list/list-sidecars'
import {
  bindWorkspace,
  snapshotTree,
  writeDeckFile,
  type BoundWorkspace,
} from '../helpers/workspace'

/**
 * Each writer outside the editors saves everything it does in one commit: with
 * its last file impossible to replace, nothing at all is written.
 */

let ws: BoundWorkspace
let deck: string

beforeEach(async () => {
  ws = await bindWorkspace({ init: true })
  deck = await writeDeckFile(ws.dir, 'burn', {
    name: 'Burn',
    cards: [
      { quantity: 1, name: 'Sol Ring', cardId: 1 },
      { quantity: 1, name: 'Opt', cardId: 2 },
      { quantity: 1, name: 'Opt', cardId: 3 },
    ],
  })
  await fs.writeFile(listSidecarPath.art(deck), '{\n  "1": { "file": "a.jpg" }\n}\n')
})

afterEach(async () => {
  mock.restore()
  await ws.dispose()
})

/** Make `file` impossible to replace while `run` runs, and check that it changed no list file. */
async function expectNothingWritten(file: string, run: () => Promise<unknown>): Promise<void> {
  const lists = path.join(ws.dir, 'decks')
  const before = await snapshotTree(lists)
  const { rename, rm } = fs
  let refused = 0
  const guard = (target: unknown): void => {
    if (String(target) !== file) return
    refused++
    throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' })
  }
  spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    guard(to)
    await rename(from, to)
  })
  spyOn(fs, 'rm').mockImplementation(async (target, options) => {
    guard(target)
    await rm(target, options)
  })
  await run()
  mock.restore()
  expect(refused).toBeGreaterThan(0)
  expect(await snapshotTree(lists)).toEqual(before)
}

describe('a write that cannot be finished changes nothing', () => {
  const remove = (): Promise<unknown> => {
    const target = { name: 'Sol Ring', cardId: 1 }
    const change = createRemoveChange('Sol Ring', { cardId: 1 })
    return saveCardEdit(
      'deck',
      deck,
      { joinLastEntry: true },
      { output: 'text', quiet: true },
      (files) => applyTargetedChanges(files, 'deck', deck, target, [change]),
    )
  }

  test.each(['changelog', 'art'] as const)('a one-shot card edit, at its %s', async (kind) => {
    await expectNothingWritten(listSidecarPath[kind](deck), () =>
      expect(remove()).rejects.toThrow('nothing was saved'),
    )
  })

  test('an append import, at its changelog', async () => {
    const append = applyCsvImport.bind(null, { listType: 'deck', name: 'burn', mode: 'append' }, [
      { name: 'Ponder', quantity: 1, section: 'Main' },
    ])
    await expectNothingWritten(listSidecarPath.changelog(deck), () =>
      expect(append()).rejects.toThrow('nothing was saved'),
    )
  })

  test('cleanup, which reports the list and goes on', async () => {
    await fs.appendFile(deck, '1 Ponder\n')
    await expectNothingWritten(deck, async () => {
      const [result] = await cleanupAllLists({ chooseFormat: async () => 'commander' })
      expect(result).toMatchObject({ rewritten: false, notSaved: true })
      expect(result?.linesCombined).toBeUndefined()
      expect(JSON.stringify(result?.warnings)).toContain('cli.cleanup.couldNotSave')
    })
  })
})

describe('a list edited while its save is prepared keeps the edit', () => {
  /** Add a line to the deck as the save takes its lock: after every read outside it. */
  function editDuringSave(): void {
    const { mkdir } = fs
    let edited = false
    const editing = async (...args: unknown[]): Promise<unknown> => {
      if (!edited && String(args[0]).endsWith('.journal')) {
        edited = true
        await fs.appendFile(deck, '1 Black Lotus &9\n')
      }
      return (mkdir as (...args: unknown[]) => Promise<unknown>).apply(fs, args)
    }
    spyOn(fs, 'mkdir').mockImplementation(editing as never)
  }

  test('rename that keeps the file', async () => {
    editDuringSave()
    await expect(renameList('deck', deck, 'BURN')).rejects.toThrow('changed on disk')
    mock.restore()
    expect(await fs.readFile(deck, 'utf-8')).toContain('Black Lotus')
  })

  test('cleanup', async () => {
    await fs.appendFile(deck, '\n\n1 Ponder\n')
    editDuringSave()
    const [result] = await cleanupAllLists({ chooseFormat: async () => 'commander' })
    mock.restore()
    expect(result).toMatchObject({ notSaved: true })
    expect(await fs.readFile(deck, 'utf-8')).toContain('Black Lotus')
  })
})

test.skipIf(process.platform === 'win32')('a renamed list keeps its permissions', async () => {
  await fs.chmod(deck, 0o600)
  await renameList('deck', deck, 'Target')
  const renamed = path.join(ws.dir, 'decks', 'Target.md')
  expect((await fs.stat(renamed)).mode & 0o777).toBe(0o600)
})

test('two lists renamed to one name at once do not become one', async () => {
  const other = await writeDeckFile(ws.dir, 'elves', { name: 'Elves', cards: [] })
  const results = await Promise.allSettled(
    [deck, other].map((file) => renameList('deck', file, 'Target')),
  )
  expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
  const decks = await fs.readdir(path.join(ws.dir, 'decks'))
  expect(decks.filter((name) => name.endsWith('.md'))).toHaveLength(2)
})

test('a one-shot edit refuses when its card id went to another card', async () => {
  const change = createRemoveChange('Opt', { cardId: 1 })
  const target = { name: 'Opt', cardId: 1 }
  const before = await fs.readFile(deck, 'utf-8')
  await expect(
    saveDraft((files) => applyTargetedChanges(files, 'deck', deck, target, [change])),
  ).rejects.toThrow()
  // What `set-card --art` alone relies on: it edits no line.
  await expect(requireTargetLine(diskFiles, 'deck', deck, target)).rejects.toThrow()
  expect(await fs.readFile(deck, 'utf-8')).toBe(before)
})
