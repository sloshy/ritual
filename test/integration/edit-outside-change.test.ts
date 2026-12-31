import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import prompts from 'prompts'
import { parseChangelog } from '../../src/changes/changelog-parser'
import { buildInitialSessionConfig } from '../../src/commands/session/config'
import {
  hasUnsavedChanges,
  openListSession,
  saveOpenList,
  type OpenList,
  type UnifiedListRef,
} from '../../src/commands/session/edit-lists'
import type { ListType } from '../../src/list/list-type'
import { captureConsole } from '../helpers/capture'
import {
  bindWorkspace,
  writeCollectionFile,
  writeDeckFile,
  writeWantedFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { makeScryfallCard, stubTty } from '../test-utils'

/**
 * A list that something else changed while it was open in `ritual edit`: the save
 * asks before replacing it, and puts it back as it was opened first.
 */

stubTty({ stdin: true })

const FOLDERS = { deck: 'decks', collection: 'collections', wanted: 'wanted' } as const
const SOL = { name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: { defaultCategories: [] } })
  await writeDeckFile(ws.dir, 'list', { name: 'List', cards: [{ ...SOL, quantity: 1 }] })
  await writeCollectionFile(ws.dir, 'list', { title: 'List', entries: [SOL] })
  await writeWantedFile(ws.dir, 'list', { title: 'List', entries: [SOL] })
})

afterEach(async () => {
  prompts.inject([])
  await ws.dispose()
})

function fileOf(type: ListType, extension = '.md'): string {
  return path.join(ws.dir, FOLDERS[type], `list${extension}`)
}

function open(type: ListType): Promise<OpenList> {
  const config = buildInitialSessionConfig({}, undefined)
  config.finish = 'nonfoil'
  config.condition = 'NONE'
  config.targetSection = 'Main'
  const ref: UnifiedListRef = { type, name: 'List', file: fileOf(type) }
  return openListSession(ref, config, true)
}

async function add(list: OpenList, name: string, collectorNumber: string): Promise<void> {
  if (list.ref.type === 'wanted') prompts.inject(['specific'])
  await list.strategy.handleCard(list.ctx, {
    cardName: name,
    preselected: makeScryfallCard({
      name,
      set: 'dom',
      collector_number: collectorNumber,
      finishes: ['nonfoil'],
    }),
    forcePrompts: false,
    intent: 'add',
  })
}

/** Save, answering the question about a changed list; the console's lines. */
async function save(
  list: OpenList,
  ...answers: unknown[]
): Promise<{ saved: boolean; log: string }> {
  prompts.inject(answers)
  const { result, lines } = await captureConsole(['log', 'warn', 'error'], () =>
    saveOpenList(list, () => [list]),
  )
  return { saved: result, log: lines.log.join('\n') }
}

/** The names the changelog leaves in the list, replayed over the first version's. */
async function replayedNames(type: ListType): Promise<string[]> {
  const { pages } = parseChangelog(await Bun.file(fileOf(type, '.changes.md')).text())
  const names = new Set([SOL.name])
  for (const event of pages.reverse().flatMap((page) => page.changes)) {
    if (event.action === 'add') names.add(event.cardName)
    if (event.action === 'remove') names.delete(event.cardName)
  }
  return [...names].sort()
}

describe.each(['deck', 'collection', 'wanted'] as const)(
  'a %s changed while it was open',
  (type) => {
    test('by another Ritual command: replacing it takes its cards, art and history out', async () => {
      const mine = await open(type)
      const other = await open(type)
      await add(other, 'Opt', '60')
      expect((await save(other)).saved).toBe(true)
      // The other version's card 2 wears art; this session gives the id to its own.
      await Bun.write(fileOf(type, '.art.json'), '{"2":{"url":"https://example.test/opt.png"}}')
      await add(mine, 'Shock', '61')
      const theirs = await Bun.file(fileOf(type)).text()

      const { saved, log } = await save(mine, 'replace')

      expect(saved).toBe(true)
      const text = await Bun.file(fileOf(type)).text()
      expect(text).toMatch(/Shock .*&2$/m)
      expect(text).not.toContain('Opt')
      expect(await Bun.file(fileOf(type, '.art.json')).exists()).toBe(false)
      expect(await replayedNames(type)).toEqual(['Shock', 'Sol Ring'])
      const [folder] = await fs.readdir(path.join(ws.dir, '.backups'))
      expect(log).toContain(folder!)
      const backup = path.join(ws.dir, '.backups', folder!, FOLDERS[type], 'list.md')
      expect(await Bun.file(backup).text()).toBe(theirs)

      // The list is this session's again: the next save has nothing to ask.
      await add(mine, 'Ponder', '62')
      expect((await save(mine)).saved).toBe(true)
    })

    test('by hand: declining saves nothing and keeps the changes open', async () => {
      const mine = await open(type)
      await add(mine, 'Shock', '61')
      const edited = `${await Bun.file(fileOf(type)).text()}\n<!-- mine -->\n`
      await Bun.write(fileOf(type), edited)

      expect((await save(mine, 'cancel')).saved).toBe(false)
      expect(await Bun.file(fileOf(type)).text()).toBe(edited)
      expect(hasUnsavedChanges(mine)).toBe(true)

      // The other edit was never in the history, and is not taken out of it.
      expect((await save(mine, 'replace')).saved).toBe(true)
      const { pages } = parseChangelog(await Bun.file(fileOf(type, '.changes.md')).text())
      expect(pages.flatMap((page) => page.changes).map((event) => event.action)).toEqual(['add'])
    })
  },
)

test('replacing a version puts back the history, art and categories it changed', async () => {
  const sidecars = {
    '.changes.md': '# Changelog for List\n',
    '.art.json': '{"1":{"url":"https://example.test/sol.png"}}',
    '.categories.json': '{"cards":{"Sol Ring":["Ramp"]}}\n',
  }
  for (const [extension, text] of Object.entries(sidecars)) {
    await Bun.write(fileOf('deck', extension), text)
  }
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  // The other version gave Sol Ring's id, art and all, to another card.
  const text = await Bun.file(fileOf('deck')).text()
  await Bun.write(fileOf('deck'), text.replace('Sol Ring', 'Opt'))
  await Bun.write(fileOf('deck', '.changes.md'), '# Changelog for List\n\ntheirs\n')
  await Bun.write(fileOf('deck', '.art.json'), '{"1":{"url":"https://example.test/opt.png"}}')
  await fs.rm(fileOf('deck', '.categories.json'))

  expect((await save(mine, 'replace')).saved).toBe(true)

  expect(await Bun.file(fileOf('deck')).text()).toMatch(/Sol Ring .*&1$/m)
  expect(await Bun.file(fileOf('deck', '.art.json')).text()).toContain('sol.png')
  expect(await Bun.file(fileOf('deck', '.categories.json')).text()).toContain('Ramp')
  expect(await replayedNames('deck')).toEqual(['Shock', 'Sol Ring'])
  expect(await Bun.file(fileOf('deck', '.changes.md')).text()).not.toContain('theirs')
  const [folder] = await fs.readdir(path.join(ws.dir, '.backups'))
  const backup = path.join(ws.dir, '.backups', folder!, 'decks', 'list.changes.md')
  expect(await Bun.file(backup).text()).toContain('theirs')
})

test('a list deleted while it was open is only written again when asked to be', async () => {
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  await fs.rm(fileOf('deck'))
  expect((await save(mine, 'cancel')).saved).toBe(false)
  expect(await Bun.file(fileOf('deck')).exists()).toBe(false)
  expect((await save(mine, 'replace')).saved).toBe(true)
  expect(await Bun.file(fileOf('deck')).text()).toContain('Shock')
})

test('an outside edit that broke the front matter can be replaced', async () => {
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  await Bun.write(fileOf('deck'), '---\nname: [\n---\n\n## Main\n\n- 1 Opt &2\n')
  expect((await save(mine, 'replace')).saved).toBe(true)
  expect(await Bun.file(fileOf('deck')).text()).toContain('Shock')
})

test('an answer covers the files beside the list too', async () => {
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  await fs.appendFile(fileOf('deck'), '1 Opt &9\n')
  // Art filed as the first answer's backup is finished: neither asked about nor copied.
  const { cp } = fs
  let copies = 0
  const copying = spyOn(fs, 'cp').mockImplementation(async (from, to, options) => {
    await cp(from, to, options).finally(async () => {
      if (++copies === 6) await Bun.write(fileOf('deck', '.art.json'), '{"9":{"file":"late.png"}}')
    })
  })
  try {
    expect((await save(mine, 'replace', 'replace')).saved).toBe(true)
  } finally {
    copying.mockRestore()
  }
  const folders = await fs.readdir(path.join(ws.dir, '.backups'))
  expect(folders).toHaveLength(2)
  const kept = await Promise.all(
    folders.map((name) =>
      Bun.file(path.join(ws.dir, '.backups', name, 'decks', 'list.art.json')).exists(),
    ),
  )
  expect(kept.sort()).toEqual([false, true])
})

test('a list changed back after the answer keeps the files beside it', async () => {
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  const opened = await Bun.file(fileOf('deck')).text()
  await fs.appendFile(fileOf('deck'), '1 Opt &9\n')
  const { cp } = fs
  const copying = spyOn(fs, 'cp').mockImplementation(async (from, to, options) => {
    await cp(from, to, options).finally(async () => {
      await Bun.write(fileOf('deck'), opened)
      await Bun.write(fileOf('deck', '.art.json'), '{"1":{"file":"late.png"}}')
    })
  })
  try {
    expect((await save(mine, 'replace')).saved).toBe(true)
  } finally {
    copying.mockRestore()
  }
  expect(await Bun.file(fileOf('deck')).text()).toContain('Shock')
  expect(await Bun.file(fileOf('deck', '.art.json')).text()).toContain('late.png')
})

test('a file that could not be read at opening stops the list from being replaced', async () => {
  await fs.mkdir(fileOf('deck', '.art.json'))
  const mine = await open('deck')
  await fs.rmdir(fileOf('deck', '.art.json'))
  await add(mine, 'Shock', '61')
  const theirs = `${await Bun.file(fileOf('deck')).text()}1 Opt &2\n`
  await Bun.write(fileOf('deck'), theirs)
  expect((await save(mine, 'replace')).saved).toBe(false)
  expect(await Bun.file(fileOf('deck')).text()).toBe(theirs)
})

test('line endings alone are not a change', async () => {
  const mine = await open('deck')
  await add(mine, 'Shock', '61')
  const text = await Bun.file(fileOf('deck')).text()
  await Bun.write(fileOf('deck'), text.replaceAll('\n', '\r\n'))
  expect((await save(mine)).saved).toBe(true)
})
