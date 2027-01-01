import { applyChangeBundle } from '../../src/admin/api/import-changes'
import { parseChangeBundle } from '../../src/changes/change-bundle'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { Command } from 'commander'
import type { ListSaveResponse } from '../../src/admin/api/list-save'
import {
  createAddChange,
  createMoveToChange,
  createRemoveChange,
  createSetNoteChange,
  createSetPrintingChange,
  type ChangeEvent,
} from '../../src/changes/change-event'
import { applyChangeToDeck } from '../../src/changes/deck-changes'
import { parseChangelog } from '../../src/changes/changelog-parser'
import { hashPath } from '../../src/changes/content-hash'
import { registerImportCommand } from '../../src/commands/import'
import { registerMoveCommand } from '../../src/commands/move'
import { registerNoteCommand } from '../../src/commands/note'
import { registerRemoveCardCommand } from '../../src/commands/remove-card'
import { registerSetCardCommand } from '../../src/commands/set-card'
import { artSidecarPath, loadCardArt, saveCardArt, type CardArtRef } from '../../src/list/card-art'
import { parseDeckText } from '../../src/importers/text-file'
import { captureStream } from '../helpers/capture'
import { runInProcess } from '../helpers/cli'
import { saveList, type ListSaveOptions } from '../helpers/list-save'
import {
  bindWorkspace,
  writeCollectionFile,
  writeDeckFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/**
 * Every path that writes a deck combines its identical lines (#61). What counts
 * as identical is pinned by `deck-combine.test.ts`; `ritual cleanup` and
 * `ritual edit` have their own suites. This covers one representative write per
 * remaining path: the file, the changelog, the report, and the art and cover.
 */

const C21 = { set: 'c21', collectorNumber: '263' }
const LTC = { set: 'ltc', collectorNumber: '284' }
const ART: CardArtRef = { url: 'https://example.test/ring.png' }

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: false })
})

afterEach(async () => {
  await ws.dispose()
})

const deckFile = (): string => path.join(ws.dir, 'decks', 'rings.md')
const readDeck = (): Promise<string> => fs.readFile(deckFile(), 'utf-8')

/** The deck's card lines, as written. */
async function lines(file = deckFile()): Promise<string[]> {
  return (await fs.readFile(file, 'utf-8')).split('\n').filter((line) => line.startsWith('- '))
}

/** The one changelog entry's events, oldest first. */
async function loggedEvents(): Promise<ChangeEvent[]> {
  const { pages } = parseChangelog(
    await fs.readFile(deckFile().replace(/\.md$/, '.changes.md'), 'utf-8'),
  )
  expect(pages).toHaveLength(1)
  return pages[0]!.changes
}

async function savedArt(): Promise<[number, CardArtRef][]> {
  const art = await loadCardArt(diskFiles, deckFile())
  if (!art.ok) throw new Error('art sidecar unreadable')
  return [...art.art]
}

/** `Rings`: a C21 Sol Ring on `&1` and an LTC one on `&2`. */
async function writeRings(cover = false): Promise<void> {
  await writeDeckFile(ws.dir, 'rings', {
    name: 'Rings',
    frontMatter: { format: 'commander', ...(cover ? { image: { card: 2 } } : {}) },
    cards: [
      { quantity: 1, name: 'Sol Ring', ...C21, cardId: 1 },
      { quantity: 2, name: 'Sol Ring', ...LTC, cardId: 2 },
    ],
  })
}

type JsonRun = { code: number; json: Record<string, unknown> }

/** Run one command with `--output json`. */
async function runJson(register: (program: Command) => void, args: string[]): Promise<JsonRun> {
  let code = -1
  const stdout = await captureStream('stdout', async () => {
    code = await runInProcess(register, [...args, '--output', 'json'])
  })
  return { code, json: JSON.parse(stdout) as Record<string, unknown> }
}

const FOLD = { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 2 }

describe('one-shot commands combine identical deck lines', () => {
  test('set-card: the edit and the combine share one changelog entry that replays to the file', async () => {
    await writeRings()
    const before = parseDeckText(await readDeck(), 'rings').deck

    const run = await runJson(registerSetCardCommand, [
      'set-card',
      'Rings',
      '--card-id',
      '2',
      '--set',
      'c21',
      '--collector-number',
      '263',
    ])

    expect(run.code).toBe(0)
    expect(run.json.linesCombined).toEqual([{ ...FOLD, quantity: 2 }])
    expect(await lines()).toEqual(['- 3 Sol Ring (C21:263) &1'])
    const events = await loggedEvents()
    expect(events.map((event) => event.action)).toEqual([
      'set-printing',
      'remove',
      'remove',
      'add',
      'add',
    ])
    const replayed = events.reduce(
      (deck, event) => applyChangeToDeck(deck, event, { listLabels: undefined }),
      before,
    )
    expect(replayed.sections).toEqual(parseDeckText(await readDeck(), 'rings').deck.sections)
  })

  test('only the combined lines are edited: prose, a fenced block and an unreadable line stay', async () => {
    const file = deckFile()
    await fs.mkdir(path.dirname(file), { recursive: true })
    const kept = [
      '# Rings',
      '',
      'Notes to self.',
      '',
      '## Main',
      '- 1 Sol Ring (C21:263) &1',
      '- 1 Mana Crypt (LTC:1) [sale] &3',
      '```',
      '- 1 Sol Ring (C21:263) &2',
      '```',
    ]
    await fs.writeFile(file, [...kept, '- 1 Sol Ring (C21:263) {spare} &2', ''].join('\n'))

    expect(
      await runInProcess(registerNoteCommand, ['note', 'Rings', '--card-id', '2', '--clear']),
    ).toBe(0)

    const expected = kept.with(5, '- 2 Sol Ring (C21:263) &1')
    expect(await readDeck()).toBe([...expected, ''].join('\n'))
  })

  test('remove-card combines duplicates it finds, the cover follows, and the folded line’s art entry goes', async () => {
    await writeRings(true)
    await fs.writeFile(deckFile(), (await readDeck()).replace('LTC:284', 'C21:263'))
    await saveCardArt(
      directFiles,
      deckFile(),
      new Map([
        [1, ART],
        [2, ART],
      ]),
    )

    const run = await runJson(registerRemoveCardCommand, ['remove-card', 'Rings', '--card-id', '2'])

    expect(run.json.linesCombined).toEqual([{ ...FOLD, quantity: 1 }])
    expect(await lines()).toEqual(['- 2 Sol Ring (C21:263) &1'])
    expect(await savedArt()).toEqual([[1, ART]])
    expect(await readDeck()).toContain('  card: 1')
  })

  test.each([
    ['first', ['- 1 Sol Ring [sale] &1', '- 1 Sol Ring &2']],
    ['second', ['- 1 Sol Ring &2', '- 1 Sol Ring [sale] &1']],
  ])('a line whose labels token is refused is left alone, coming %s', async (_, rings) => {
    const file = deckFile()
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, ['# Rings', '', '## Main', ...rings, '- 1 Opt &3', ''].join('\n'))
    expect(
      await runInProcess(registerNoteCommand, ['note', 'Rings', '--card-id', '3', '-n', 'x']),
    ).toBe(0)
    expect(await lines()).toEqual([...rings, '- 1 Opt {x} &3'])
  })

  test('an unreadable art sidecar leaves the lines apart, with a warning', async () => {
    await writeRings()
    await fs.writeFile(artSidecarPath(deckFile()), 'not json')
    const stderr = await captureStream('stderr', () =>
      runInProcess(registerSetCardCommand, [
        'set-card',
        'Rings',
        '--card-id',
        '2',
        '--set',
        'c21',
        '--collector-number',
        '263',
      ]),
    )
    expect(await lines()).toEqual(['- 1 Sol Ring (C21:263) &1', '- 2 Sol Ring (C21:263) &2'])
    expect(stderr).toContain('Identical lines were left apart')
  })

  test('a change to a sidecar alone never rewrites a hand-edited deck', async () => {
    await writeRings()
    await fs.writeFile(hashPath(deckFile()), 'stale')
    // The command gives `&1` the art `&2` wears: only the hand edit keeps them apart.
    await saveCardArt(directFiles, deckFile(), new Map([[2, ART]]))
    const edited = (await readDeck()).replace('LTC:284', 'C21:263')
    await fs.writeFile(deckFile(), edited)
    expect(
      await runInProcess(registerSetCardCommand, [
        'set-card',
        'Rings',
        '--card-id',
        '1',
        '--art',
        'https://example.test/ring.png',
      ]),
    ).toBe(0)
    expect(await readDeck()).toBe(edited)
    expect(await fs.readFile(hashPath(deckFile()), 'utf-8')).toBe('stale')
  })
})

describe('moves and imports combine identical deck lines', () => {
  test('move: the destination’s duplicates fold, reported with their list', async () => {
    await writeRings()
    await fs.writeFile(deckFile(), (await readDeck()).replace('LTC:284', 'C21:263'))
    await writeCollectionFile(ws.dir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', ...C21, cardId: 1 }],
    })
    const run = await runJson(registerMoveCommand, [
      'move',
      'Sol Ring',
      '--from',
      'collection:Binder',
      '--to',
      'deck:Rings',
    ])
    expect(run.code).toBe(0)
    expect(run.json.linesCombined).toEqual([
      { listType: 'deck', slug: 'rings', name: 'Rings', ...FOLD, quantity: 2 },
    ])
    expect(await lines()).toEqual(['- 4 Sol Ring (C21:263) &1'])
    expect((await loggedEvents())[0]?.action).toBe('move-to')
  })

  test('a text import that repeats a card writes it once, and says so', async () => {
    const source = path.join(ws.dir, 'list.txt')
    await fs.writeFile(
      source,
      '# Imported\n\n## Main\n- 1 Sol Ring (C21:263)\n- 2 Sol Ring (C21:263)\n- 1 Opt\n',
    )
    const run = await runJson(registerImportCommand, ['import', source, '--type', 'deck'])
    expect(run.code).toBe(0)
    expect(run.json.advisories).toMatchObject([{ messageKey: 'domain.list.linesCombined' }])
    expect(await lines(path.join(ws.dir, 'decks', 'Imported.md'))).toEqual([
      '- 3 Sol Ring (C21:263) &1',
      '- 1 Opt &2',
    ])
  })
})

describe('the save route combines identical deck lines', () => {
  const matchPrintings = [createSetPrintingChange('Sol Ring', { ...C21, cardId: 2 })]

  async function save(
    changes: ChangeEvent[],
    options: ListSaveOptions = {},
  ): Promise<ListSaveResponse> {
    const response = await saveList('deck', 'rings', deckFile(), changes, options)
    expect(response.status).toBe(200)
    return (await response.json()) as ListSaveResponse
  }

  test('reports the fold, with effects and a hash of the file as written', async () => {
    await writeRings(true)
    const body = await save(matchPrintings)
    expect(await lines()).toEqual(['- 3 Sol Ring (C21:263) &1'])
    expect(body.linesCombined).toEqual([{ ...FOLD, quantity: 2 }])
    expect(body.effects.map((e) => [e.action, e.cardId, e.quantity])).toEqual([
      ['updated', 1, 3],
      ['removed', 2, 2],
    ])
    expect((await loggedEvents()).map((event) => event.action)).toEqual([
      'set-printing',
      'remove',
      'remove',
      'add',
      'add',
    ])
    // The next save goes through on the hash this one returned: the cover that
    // followed the folded line was part of the same write.
    expect(await readDeck()).toContain('  card: 1')
    await save([createSetNoteChange('Sol Ring', { note: 'kept', cardId: 1 })], {
      contentHash: body.contentHash,
    })
    expect(await lines()).toEqual(['- 3 Sol Ring (C21:263) {kept} &1'])
  })

  test('the same art combines, other art and art still to be written do not', async () => {
    await writeRings()
    await saveCardArt(directFiles, deckFile(), new Map([[1, ART]]))
    expect((await save(matchPrintings)).linesCombined).toBeUndefined()
    const other: CardArtRef = { url: 'https://example.test/other.png' }
    await saveCardArt(
      directFiles,
      deckFile(),
      new Map([
        [1, ART],
        [2, other],
      ]),
    )
    const note = [createSetNoteChange('Sol Ring', { note: '', cardId: 2 })]
    expect((await save(note)).linesCombined).toBeUndefined()

    await saveCardArt(
      directFiles,
      deckFile(),
      new Map([
        [1, ART],
        [2, ART],
      ]),
    )
    const touch = [createSetNoteChange('Sol Ring', { note: '', cardId: 1 })]
    expect((await save(touch, { pendingArt: [2] })).linesCombined).toBeUndefined()
    expect((await save(touch)).linesCombined).toHaveLength(1)
    expect(await savedArt()).toEqual([[1, ART]])
  })

  test('an arriving copy that wears the deck line’s art joins it', async () => {
    await writeRings()
    await saveCardArt(directFiles, deckFile(), new Map([[1, ART]]))
    await writeCollectionFile(ws.dir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', ...C21, cardId: 5 }],
    })
    await saveCardArt(
      directFiles,
      path.join(ws.dir, 'collections', 'binder.md'),
      new Map([[5, ART]]),
    )
    // As an editor that could not compare the art sends it: under a placeholder of its own.
    const arriving = createMoveToChange('Sol Ring', {
      ...C21,
      cardId: -1,
      sourceCardId: 5,
      from: { type: 'collection', name: 'Binder' },
    })
    expect((await save([arriving])).linesCombined).toEqual([{ ...FOLD, foldedId: 3, quantity: 1 }])
    expect(await lines()).toEqual(['- 2 Sol Ring (C21:263) &1', '- 2 Sol Ring (LTC:284) &2'])
    expect(await savedArt()).toEqual([[1, ART]])
  })

  test('a copy aimed at a line wearing other art keeps its own, on its own line', async () => {
    await writeRings()
    const other: CardArtRef = { url: 'https://example.test/other.png' }
    await saveCardArt(directFiles, deckFile(), new Map([[1, ART]]))
    await writeCollectionFile(ws.dir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', ...C21, cardId: 5 }],
    })
    await saveCardArt(
      directFiles,
      path.join(ws.dir, 'collections', 'binder.md'),
      new Map([[5, other]]),
    )
    const arriving = createMoveToChange('Sol Ring', {
      ...C21,
      cardId: 1,
      sourceCardId: 5,
      from: { type: 'collection', name: 'Binder' },
    })
    await save([arriving])
    expect(await lines()).toEqual([
      '- 1 Sol Ring (C21:263) &1',
      '- 2 Sol Ring (LTC:284) &2',
      '- 1 Sol Ring (C21:263) &3',
    ])
    expect(await savedArt()).toEqual([
      [1, ART],
      [3, other],
    ])
  })

  test('art and cover of a card this save removed do not follow a line that reused its number', async () => {
    await writeRings(true)
    await saveCardArt(directFiles, deckFile(), new Map([[2, ART]]))
    const { linesCombined } = await save([
      createRemoveChange('Sol Ring', { ...LTC, cardId: 2 }),
      createRemoveChange('Sol Ring', { ...LTC, cardId: 2 }),
      createAddChange('Sol Ring', { ...LTC, cardId: -1 }),
      createSetPrintingChange('Sol Ring', { ...C21, cardId: -1 }),
    ])
    expect(linesCombined).toHaveLength(1)
    expect(await lines()).toEqual(['- 2 Sol Ring (C21:263) &1'])
    expect(await savedArt()).toEqual([])
    expect(await readDeck()).not.toContain('card: 1')
  })

  test('art that cannot be read leaves the lines apart and says so', async () => {
    await writeRings()
    await fs.writeFile(artSidecarPath(deckFile()), 'not json')
    const body = await save(matchPrintings)
    expect(body.linesCombined).toBeUndefined()
    expect(body.artWarnings?.join()).toContain('Identical lines were left apart')
    expect(await lines()).toHaveLength(2)
  })

  test('refuses a pendingArt that is not a list of ids', async () => {
    await writeRings()
    const response = await saveList('deck', 'rings', deckFile(), matchPrintings, {
      pendingArt: ['2'],
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      messageKey: 'admin.api.field.notIntegerArray',
    })
  })
})

describe('a change bundle combines each deck once, after its last batch', () => {
  test('a later change of one line reaches that line alone, though the lines matched in between', async () => {
    await writeRings()
    await writeCollectionFile(ws.dir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Opt', set: 'dom', collectorNumber: '60', cardId: 1 }],
    })
    const deck = { kind: 'deck', slug: 'rings', name: 'Rings' } as const
    // The binder's change falls between the deck's, so the deck is saved twice.
    const parsed = parseChangeBundle(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 2,
        exportedAt: '2026-06-04T00:00:00.000Z',
        moves: [],
        lists: [
          {
            ...deck,
            changes: [
              {
                id: 'a',
                timestamp: 1,
                action: 'set-printing',
                cardName: 'Sol Ring',
                ...C21,
                cardId: 2,
              },
              {
                id: 'c',
                timestamp: 3,
                action: 'set-note',
                cardName: 'Sol Ring',
                note: 'signed',
                cardId: 2,
              },
            ],
          },
          {
            kind: 'collection',
            slug: 'binder',
            name: 'Binder',
            changes: [
              { id: 'b', timestamp: 2, action: 'set-note', cardName: 'Opt', note: 'x', cardId: 1 },
            ],
          },
        ],
      }),
    )
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problem))
    const bundle = parsed.value
    const result = await applyChangeBundle(bundle)
    expect(result.failedCount).toBe(0)
    expect(await lines()).toEqual([
      '- 1 Sol Ring (C21:263) &1',
      '- 2 Sol Ring (C21:263) {signed} &2',
    ])

    // Taking the note back makes them the same card: combined, and reported.
    const again = await applyChangeBundle({
      ...bundle,
      lists: [
        {
          ...bundle.lists[0]!,
          changes: [createSetNoteChange('Sol Ring', { note: '', cardId: 2 })],
        },
      ],
    })
    expect(again.lists[0]?.linesCombined).toEqual([{ ...FOLD, quantity: 2 }])
    expect(await lines()).toEqual(['- 3 Sol Ring (C21:263) &1'])
  })
})
