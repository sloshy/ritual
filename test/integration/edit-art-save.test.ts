import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import prompts from 'prompts'
import { createAddChange } from '../../src/changes/change-event'
import { readListImageFile, writeListImage } from '../../src/list/list-image-file'
import { loadCardArt, saveCardArt, type CardArtRef } from '../../src/list/card-art'
import { buildInitialSessionConfig } from '../../src/commands/session/config'
import type { SessionConfig } from '../../src/commands/session/config'
import {
  hasUnsavedChanges,
  openListSession,
  saveOpenList,
  type OpenList,
} from '../../src/commands/session/edit-lists'
import type { ListType } from '../../src/list/list-type'
import { makeScryfallCard, stubTty } from '../test-utils'
import {
  bindWorkspace,
  writeCollectionFile,
  writeDeckFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { captureConsole } from '../helpers/capture'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/**
 * The editor's Set Custom Art action end to end: the action stages a reference,
 * and the session's save is what writes `<list>.art.json`. The staging rules
 * themselves are pinned by the unit tests (`session-art.test.ts` and the two
 * strategies'); this covers the wiring and the file side effects — including
 * that exiting without saving writes nothing.
 */

// `ask` refuses to prompt without a terminal; the action is answered with
// prompts.inject, so pretend stdin is one.
stubTty({ stdin: true })

let ws: BoundWorkspace
let tmpDir: string
let sessionConfig: SessionConfig

beforeEach(async () => {
  sessionConfig = buildInitialSessionConfig({}, undefined)
  ws = await bindWorkspace({ config: false })
  tmpDir = ws.dir
  await writeCollectionFile(tmpDir, 'binder', {
    title: 'Binder',
    entries: [{ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }],
  })
  await writeDeckFile(tmpDir, 'my-deck', {
    name: 'My Deck',
    cards: [{ quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 }],
  })
})

afterEach(async () => {
  await ws.dispose()
})

function openList(type: ListType, name: string, file: string): Promise<OpenList> {
  return openListSession({ type, name, file: path.join(tmpDir, file) }, sessionConfig, true)
}

const binderFile = (): string => path.join(tmpDir, 'collections', 'binder.md')
const deckFile = (): string => path.join(tmpDir, 'decks', 'my-deck.md')

describe('the editor’s Set Custom Art action', () => {
  test('a collection entry’s art is written by the save, not by the action', async () => {
    const binder = await openList('collection', 'Binder', 'collections/binder.md')

    prompts.inject(['art', 'url', 'https://example.test/bolt.png'])
    await binder.strategy.editEntry(binder.ctx, 1)
    // Nothing on disk yet — the sidecar rides the session's save.
    expect(await loadCardArt(diskFiles, binderFile())).toEqual({
      ok: true,
      art: new Map(),
      warnings: [],
    })

    expect(await saveOpenList(binder, () => [binder])).toBe(true)

    const saved = await loadCardArt(diskFiles, binderFile())
    expect(saved.ok && [...saved.art.entries()]).toEqual([
      [1, { url: 'https://example.test/bolt.png' }],
    ])
    // Art is metadata: the card line is untouched and the changelog records nothing.
    expect(await fs.readFile(binderFile(), 'utf-8')).toContain('- Lightning Bolt (LEA:161) &1')
    expect(
      await Bun.file(path.join(tmpDir, 'collections', 'binder.changes.md')).exists(),
    ).toBeFalse()
  })

  test('clearing a deck line’s art deletes the sidecar it emptied', async () => {
    await saveCardArt(
      directFiles,
      deckFile(),
      new Map<number, CardArtRef>([[1, { file: 'proxies/ring.png' }]]),
    )
    const deck = await openList('deck', 'My Deck', 'decks/my-deck.md')

    // The clear row is offered because the card already has art — read from the
    // sidecar on disk, which is what the prompt shows as its current value.
    prompts.inject(['art', 'clear'])
    await deck.strategy.editEntry(deck.ctx, 1)
    expect(await saveOpenList(deck, () => [deck])).toBe(true)

    expect(await Bun.file(deckFile().replace(/\.md$/, '.art.json')).exists()).toBeFalse()
  })

  test('Edit Previous Card takes the art along with the copy it changes', async () => {
    const deck = await openList('deck', 'My Deck', 'decks/my-deck.md')
    const { strategy, ctx } = deck
    const enter = (collector_number: string, intent: 'add' | 'edit-last'): Promise<void> =>
      strategy.handleCard(ctx, {
        cardName: 'Opt',
        preselected: makeScryfallCard({ name: 'Opt', set: 'dom', collector_number }),
        forcePrompts: false,
        intent,
      })
    sessionConfig.finish = 'nonfoil'
    sessionConfig.condition = 'NONE'
    sessionConfig.targetSection = 'Main'
    await enter('60', 'add')
    await strategy.addAnotherCopy(ctx)
    prompts.inject(['art', 'url', 'https://example.test/opt.png'])
    await strategy.editEntry(ctx, 2)
    await enter('61', 'edit-last')
    expect(await saveOpenList(deck, () => [deck])).toBe(true)

    expect(await fs.readFile(deckFile(), 'utf-8')).toContain('Opt (DOM:61) &3')
    const saved = await loadCardArt(diskFiles, deckFile())
    const opt = { url: 'https://example.test/opt.png' }
    expect(saved.ok && [...saved.art.entries()]).toEqual([
      [2, opt],
      [3, opt],
    ])
  })

  test('browsing the art directory stages the path of the file picked, two levels down', async () => {
    // The browser walks real directories, so the tree has to be real: the rows
    // it offers come from `fs.readdir` and the value it stages is the path it
    // built while descending.
    await fs.mkdir(path.join(tmpDir, 'art', 'proxies', 'mono'), { recursive: true })
    await fs.writeFile(path.join(tmpDir, 'art', 'proxies', 'mono', 'sol-ring.jpg'), 'jpeg')
    const deck = await openList('deck', 'My Deck', 'decks/my-deck.md')

    prompts.inject([
      'art',
      'file',
      { kind: 'dir', path: 'proxies' },
      { kind: 'dir', path: 'proxies/mono' },
      { kind: 'file', path: 'proxies/mono/sol-ring.jpg' },
    ])
    await deck.strategy.editEntry(deck.ctx, 1)
    expect(await saveOpenList(deck, () => [deck])).toBe(true)

    const saved = await loadCardArt(diskFiles, deckFile())
    expect(saved.ok && [...saved.art.entries()]).toEqual([
      [1, { file: 'proxies/mono/sol-ring.jpg' }],
    ])
  })

  test('an art directory that is not there leaves the session untouched', async () => {
    // `artDir` is never created eagerly, so "browse for a file" before the user
    // has made one must back out rather than stage anything.
    const binder = await openList('collection', 'Binder', 'collections/binder.md')

    prompts.inject(['art', 'file'])
    await binder.strategy.editEntry(binder.ctx, 1)

    expect(binder.strategy.hasUnsavedChanges()).toBeFalse()
    expect(await Bun.file(binderFile().replace(/\.md$/, '.art.json')).exists()).toBeFalse()
  })

  test('submitting the URL prompt empty backs out rather than refusing a blank URL', async () => {
    // The parser would report `"" is not a valid URL`, which reads as a typo
    // rather than as the "never mind" it was; dropping art is the Clear row's job.
    await saveCardArt(
      directFiles,
      binderFile(),
      new Map<number, CardArtRef>([[1, { file: 'alters/one.png' }]]),
    )
    const binder = await openList('collection', 'Binder', 'collections/binder.md')

    const { lines } = await captureConsole(['error'], () => {
      prompts.inject(['art', 'url', ''])
      return binder.strategy.editEntry(binder.ctx, 1)
    })

    expect(lines.error).toEqual([])
    expect(binder.strategy.hasUnsavedChanges()).toBeFalse()
    expect(await saveOpenList(binder, () => [binder])).toBe(true)
    const saved = await loadCardArt(diskFiles, binderFile())
    expect(saved.ok && [...saved.art.entries()]).toEqual([[1, { file: 'alters/one.png' }]])
  })

  test('a sidecar that cannot be read refuses the action instead of overwriting it', async () => {
    // Saving re-files the whole sidecar, so an art edit staged against a file
    // Ritual cannot read would erase whatever is in it. The action stops before
    // it prompts for a reference — the only injection consumed is the menu row.
    const sidecar = binderFile().replace(/\.md$/, '.art.json')
    await fs.writeFile(sidecar, '{ "1": { "file": ')
    const binder = await openList('collection', 'Binder', 'collections/binder.md')

    prompts.inject(['art'])
    await binder.strategy.editEntry(binder.ctx, 1)

    expect(binder.strategy.hasUnsavedChanges()).toBeFalse()
    expect(await fs.readFile(sidecar, 'utf-8')).toBe('{ "1": { "file": ')
  })

  // The undo restore lives in each session kind's own edit module
  // (`flat-list-edit`'s and `deck-edit`'s `restoreArt` branch), so both are
  // pinned by the value that survives the save rather than by the undo label.
  const UNDO_LISTS: [ListType, string, string][] = [
    ['collection', 'Binder', 'collections/binder.md'],
    ['deck', 'My Deck', 'decks/my-deck.md'],
  ]

  test.each(UNDO_LISTS)(
    'a %s art edit taken back before the save leaves the sidecar as it was',
    async (type, name, file) => {
      const listFile = path.join(tmpDir, file)
      await saveCardArt(
        directFiles,
        listFile,
        new Map<number, CardArtRef>([[1, { file: 'alters/one.png' }]]),
      )
      const open = await openList(type, name, file)

      prompts.inject(['art', 'url', 'https://example.test/other.png'])
      await open.strategy.editEntry(open.ctx, 1)
      await open.strategy.undoLastEdit(open.ctx)
      expect(await saveOpenList(open, () => [open])).toBe(true)

      const saved = await loadCardArt(diskFiles, listFile)
      expect(saved.ok && [...saved.art.entries()]).toEqual([[1, { file: 'alters/one.png' }]])
    },
  )
})

/**
 * The cover is filed under the same `&N` as the art, but it follows the line, not
 * the picture: art changes leave it alone, and a removal clears it even when the
 * card that took the number has art of its own.
 */
describe('the list’s cover and the editor’s art edits', () => {
  const COVER_LISTS: [ListType, string, string, string][] = [
    ['collection', 'Binder', 'collections/binder.md', 'remove'],
    ['deck', 'My Deck', 'decks/my-deck.md', 'remove-line'],
  ]

  test.each(COVER_LISTS)(
    'the session’s next save of a %s does not bring back a cover the last one dropped',
    async (type, name, file, removal) => {
      const listFile = path.join(tmpDir, file)
      await writeListImage(directFiles, listFile, { card: 1 })
      const open = await openList(type, name, file)
      prompts.inject([removal, true])
      await open.strategy.editEntry(open.ctx, 1)
      expect(await saveOpenList(open, () => [open])).toBe(true)

      const added = createAddChange('Island', {
        set: 'm10',
        collectorNumber: '234',
        cardId: 1,
        section: 'Main',
      })
      open.strategy.applyChange(added)
      open.ctx.sessionChanges.push(added)
      expect(await saveOpenList(open, () => [open])).toBe(true)

      expect(await fs.readFile(listFile, 'utf-8')).toContain('Island (M10:234) &1')
      expect((await readListImageFile(diskFiles, listFile)).image).toBeUndefined()
    },
  )

  test.each(COVER_LISTS)(
    'a %s whose changelog cannot be written is not saved, and the next save writes it all',
    async (type, name, file, removal) => {
      const listFile = path.join(tmpDir, file)
      const changelog = listFile.replace(/\.md$/, '.changes.md')
      const open = await openList(type, name, file)
      prompts.inject([removal, true])
      await open.strategy.editEntry(open.ctx, 1)
      const before = await fs.readFile(listFile, 'utf-8')
      // A directory in the changelog's place fails the save's last step.
      await fs.mkdir(changelog)
      const failed = await captureConsole(['error', 'log'], () => saveOpenList(open, () => [open]))
      expect(failed.result).toBe(false)
      expect(await fs.readFile(listFile, 'utf-8')).toBe(before)
      expect(open.strategy.lastEditUndoLabel()).not.toBeNull()

      await fs.rm(changelog, { recursive: true })
      expect(await saveOpenList(open, () => [open])).toBe(true)
      expect(hasUnsavedChanges(open)).toBe(false)
      expect((await fs.readFile(changelog, 'utf-8')).match(/Removed/g)).toHaveLength(1)
    },
  )

  test('a cover re-pointed by a save’s combine stays there on the next save', async () => {
    const ring = { quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221' }
    await writeDeckFile(tmpDir, 'my-deck', {
      name: 'My Deck',
      cards: [
        { ...ring, cardId: 1 },
        { ...ring, cardId: 2 },
      ],
    })
    await writeListImage(directFiles, deckFile(), { card: 2 })
    const deck = await openList('deck', 'My Deck', 'decks/my-deck.md')
    for (const cardId of [3, 4]) {
      const added = createAddChange('Island', { cardId, section: 'Main' })
      deck.strategy.applyChange(added)
      deck.ctx.sessionChanges.push(added)
      expect(await saveOpenList(deck, () => [deck])).toBe(true)
      expect((await readListImageFile(diskFiles, deckFile())).image).toEqual({ card: 1 })
    }
  })

  test.each(COVER_LISTS)(
    'clearing the cover card’s art keeps it the cover of a %s',
    async (type, name, file) => {
      const listFile = path.join(tmpDir, file)
      await writeListImage(directFiles, listFile, { card: 1 })
      await saveCardArt(
        directFiles,
        listFile,
        new Map<number, CardArtRef>([[1, { file: 'alters/one.png' }]]),
      )
      const open = await openList(type, name, file)

      prompts.inject(['art', 'clear'])
      await open.strategy.editEntry(open.ctx, 1)
      expect(await saveOpenList(open, () => [open])).toBe(true)

      expect((await readListImageFile(diskFiles, listFile)).image).toEqual({ card: 1 })
      const saved = await loadCardArt(diskFiles, listFile)
      expect(saved.ok && saved.art.size).toBe(0)
    },
  )

  test.each(COVER_LISTS)(
    'a card with art on the removed cover card’s number is not the cover of a %s',
    async (type, name, file, removal) => {
      const listFile = path.join(tmpDir, file)
      await writeListImage(directFiles, listFile, { card: 1 })
      const open = await openList(type, name, file)

      prompts.inject([removal, true])
      await open.strategy.editEntry(open.ctx, 1)
      const added = createAddChange('Brainstorm', {
        set: 'ice',
        collectorNumber: '61',
        section: 'Main',
        cardId: 1,
      })
      open.strategy.applyChange(added)
      open.ctx.sessionChanges.push(added)
      prompts.inject(['art', 'url', 'https://example.test/brainstorm.png'])
      await open.strategy.editEntry(open.ctx, 1)
      expect(await saveOpenList(open, () => [open])).toBe(true)

      expect((await readListImageFile(diskFiles, listFile)).image).toBeUndefined()
      const saved = await loadCardArt(diskFiles, listFile)
      expect(saved.ok && [...saved.art.entries()]).toEqual([
        [1, { url: 'https://example.test/brainstorm.png' }],
      ])
    },
  )
})

/**
 * A moved card takes the art it shows in the session, which the file on disk may
 * not have yet, or may have under a number that used to be another card's.
 */
describe('art of a card moved to another list before the save', () => {
  const BOLT_ART: CardArtRef = { file: 'alters/bolt.png' }
  const NEW_ART = { url: 'https://example.test/new.png' }

  type MoveCase = {
    what: string
    prepare: (binder: OpenList) => Promise<void>
    arrives: CardArtRef[]
  }

  /** Run one row of the entry's edit menu, answering its prompts. */
  const act = async (list: OpenList, ...answers: unknown[]): Promise<void> => {
    prompts.inject(answers)
    await list.strategy.editEntry(list.ctx, 1)
  }

  /** Remove the bolt and add a card that takes its `&1`. */
  const replaceBolt = async (binder: OpenList): Promise<void> => {
    await act(binder, 'remove', true)
    const added = createAddChange('Brainstorm', { set: 'ice', collectorNumber: '61', cardId: 1 })
    binder.strategy.applyChange(added)
    binder.ctx.sessionChanges.push(added)
  }

  const CASES: MoveCase[] = [
    { what: 'the art on file', prepare: async () => {}, arrives: [BOLT_ART] },
    {
      what: 'art set this session',
      prepare: (binder) => act(binder, 'art', 'url', NEW_ART.url),
      arrives: [NEW_ART],
    },
    { what: 'no art once cleared', prepare: (binder) => act(binder, 'art', 'clear'), arrives: [] },
    { what: 'no art from a removed card’s id', prepare: replaceBolt, arrives: [] },
    {
      what: 'its own art on a removed card’s id',
      prepare: async (binder) => {
        await replaceBolt(binder)
        await act(binder, 'art', 'url', NEW_ART.url)
      },
      arrives: [NEW_ART],
    },
  ]

  for (const destination of ['closed', 'open'] as const) {
    test.each(CASES)(`takes $what to a list that is ${destination}`, async (moveCase) => {
      await saveCardArt(directFiles, binderFile(), new Map([[1, BOLT_ART]]))
      const target = {
        type: 'deck' as const,
        name: 'My Deck',
        file: deckFile(),
      }
      const binder = await openListSession(
        { type: 'collection', name: 'Binder', file: binderFile() },
        sessionConfig,
        true,
        async () => [target],
      )
      const open = [binder]
      if (destination === 'open') open.push(await openList('deck', 'My Deck', 'decks/my-deck.md'))

      await moveCase.prepare(binder)
      await act(binder, 'move-list', target)
      expect(await saveOpenList(binder, () => open)).toBe(true)

      const arrived = await loadCardArt(diskFiles, deckFile())
      expect(arrived.ok && [...arrived.art.values()]).toEqual(moveCase.arrives)
      const left = await loadCardArt(diskFiles, binderFile())
      expect(left.ok && left.art.size).toBe(0)
    })
  }
})
