import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import {
  createAddChange,
  createAddSectionChange,
  createMoveFromChange,
  createMoveToChange,
  createRemoveChange,
  createSetLabelChange,
  createSetNoteChange,
  type AddRemoveOptions,
  type ListRef,
} from '../../src/changes/change-event'
import { toWireChange } from '../../src/changes/wire-changes'
import { MAX_SAVE_CHANGES } from '../../src/changes/save-limits'
import { parseChangelog } from '../../src/changes/changelog-parser'
import {
  handleListSave,
  type ListSaveRefusal,
  type ListSaveResponse,
} from '../../src/admin/api/list-save'
import type { ApiErrorResponse } from '../../src/api/http'
import { parseDeckFrontMatter } from '../../src/list/deck-file'
import type { ListType } from '../../src/list/list-type'
import { saveCardCategories } from '../../src/list/card-categories-sidecar'
import { categoriesRecord } from '../helpers/card-categories'
import {
  bindWorkspace,
  snapshotTree,
  writeCollectionFile,
  writeDeckFile,
  writeWantedFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { hashOf, listSaveRequest, saveList } from '../helpers/list-save'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/**
 * The save route's contract: a request carries only the changes (in wire form,
 * no envelope), and the route replays them over the file. These pin the parts
 * only the route owns — what it takes from the file rather than the client,
 * and how it refuses. Replay semantics are the reducers' own unit tests.
 */

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: false })
})

afterEach(async () => {
  await ws.dispose()
})

/** The one-card wanted list most refusal cases save against. */
function writeWishlist(): Promise<string> {
  return writeWantedFile(ws.dir, 'wishlist', { entries: [{ name: 'Sol Ring', cardId: 1 }] })
}

/** The changelog sidecar of a list file. */
function changelogOf(filePath: string): string {
  return filePath.replace(/\.md$/, '.changes.md')
}

/** A changelog's prose bullets, without the fenced event blocks. */
function changelogProse(changelog: string): string[] {
  let fenced = false
  const prose: string[] = []
  for (const line of changelog.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    else if (!fenced && line.startsWith('- ')) prose.push(line)
  }
  return prose
}

/** A list file as one save left it, and its changelog's prose bullets. */
type SavedList = { list: string; prose: string[] }

/** What one save of a collection with moves out left on disk: each list, and the collection's whole changelog. */
type SavedFiles = { collection: SavedList; deck: SavedList; wanted: SavedList; changelog: string }

describe('POST /api/:type/:slug/save', () => {
  test('a deck save of changes alone writes the replayed deck and reports the allocated id', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      name: 'Burn',
      frontMatter: { description: 'Go face.', image: { card: 1 }, labels: ['proxy'] },
      cards: [
        { name: 'Lightning Bolt', quantity: 2, set: 'lea', collectorNumber: '161', cardId: 1 },
      ],
    })

    const resp = await saveList('deck', 'burn', filePath, [
      toWireChange(createAddChange('Shock', { set: 'm19', collectorNumber: '156' })),
    ])

    expect(resp.status).toBe(200)
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toContain('2 Lightning Bolt (LEA:161) &1')
    expect(content).toContain('1 Shock (M19:156) &2')
    // Front matter is the file's own: nothing in the request could carry it —
    // including the cover and the default labels the metadata route writes
    // mid-session, which a stale client snapshot would otherwise delete.
    expect(await parseDeckFrontMatter(diskFiles, filePath)).toMatchObject({
      description: 'Go face.',
      image: { card: 1 },
      labels: ['proxy'],
    })
    const body = (await resp.json()) as ListSaveResponse
    expect(body.effects).toHaveLength(1)
    expect(body.effects[0]).toMatchObject({ action: 'added', cardId: 2, name: 'Shock' })
  })

  test('a change that misses its card refuses the whole batch with the misses listed', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      name: 'Burn',
      cards: [
        { name: 'Lightning Bolt', quantity: 2, set: 'lea', collectorNumber: '161', cardId: 1 },
      ],
    })
    const before = await snapshotTree(ws.dir)

    const resp = await saveList('deck', 'burn', filePath, [
      toWireChange(createAddChange('Shock', { set: 'm19', collectorNumber: '156' })),
      toWireChange(createRemoveChange('Black Lotus', { cardId: 9 })),
    ])

    expect(resp.status).toBe(400)
    const body = (await resp.json()) as ListSaveRefusal
    expect(body.unmatched).toHaveLength(1)
    expect(body.unmatched[0]).toContain('Black Lotus')
    expect(body.messageKey).toBe('domain.changes.unmatched.summary')
    expect(body.message).toMatch(/^1 change matched no card in deck "burn": /)
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a section the session added survives the write even while empty', async () => {
    const filePath = await writeWishlist()

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createAddSectionChange('Upgrades')),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain('## Upgrades')
  })

  test('a stale content hash is a 409 flagged as a conflict that writes nothing', async () => {
    const filePath = await writeWishlist()
    const before = await snapshotTree(ws.dir)

    const resp = await saveList(
      'wanted',
      'wishlist',
      filePath,
      [toWireChange(createAddChange('Mana Crypt'))],
      { contentHash: 'stale' },
    )

    expect(resp.status).toBe(409)
    // The flag, not the status alone, is what a client branches on to offer a reload.
    expect(((await resp.json()) as { conflict?: boolean }).conflict).toBe(true)
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a change the file format cannot hold is refused before the list is even resolved', async () => {
    // No such list: a route that read the file first would answer 404. The
    // decoder's 400 proves the batch is judged before any file is touched.
    const resp = await handleListSave(
      listSaveRequest(
        'wanted',
        'no-such-list',
        [{ action: 'set-language', cardName: 'Sol Ring', cardId: 1, language: 'xx' }],
        { contentHash: 'unused' },
      ),
      'wanted',
    )

    expect(resp.status).toBe(400)
    expect(((await resp.json()) as ListSaveRefusal).message).toContain('changes[0]')
  })

  test('a set-note with a pasted trailing newline is stored trimmed', async () => {
    const filePath = await writeWishlist()

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createSetNoteChange('Sol Ring', { note: 'Signed\n', cardId: 1 })),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain('- Sol Ring {Signed} &1\n')
    expect(await fs.readFile(changelogOf(filePath), 'utf-8')).toContain(
      'Set note on "Sol Ring" &1 to "Signed"',
    )
  })

  test('an add sent without an id is logged with the id its line got', async () => {
    // Raw API clients (the MCP server among them) send adds with no `&N`; the
    // route gives one out as it replays, so the changelog records it too — the
    // id the removal before it released.
    const filePath = await writeWantedFile(ws.dir, 'wishlist', {
      entries: [
        { name: 'Sol Ring', cardId: 1 },
        { name: 'Opt', cardId: 2 },
        { name: 'Ponder', cardId: 3 },
      ],
    })

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createRemoveChange('Opt', { cardId: 2 })),
      toWireChange(createAddChange('Lightning Bolt')),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain('- Lightning Bolt &2\n')
    const changelog = await fs.readFile(changelogOf(filePath), 'utf-8')
    const logged = parseChangelog(changelog).pages.flatMap((page) => page.changes)
    expect(logged.find((change) => change.action === 'add')).toMatchObject({
      cardName: 'Lightning Bolt',
      cardId: 2,
    })
  })

  test('a bare collection line’s events with the finish and condition resolved write what bare events write', async () => {
    // The admin flat editors hold a load through the change engine's mapping,
    // so the events of a bare line carry `finish: 'nonfoil'`, `condition: 'NM'`.
    // Every list file and every changelog's prose must be byte-for-byte what
    // the same edit without those fields writes; only the event block names them.
    const bolt = { set: 'lea', collectorNumber: '161' } as const
    const solRing = { set: 'c21', collectorNumber: '263' } as const
    const counterspell = { set: 'lea', collectorNumber: '55' } as const
    const save = async (
      resolved: Pick<AddRemoveOptions, 'finish' | 'condition'>,
    ): Promise<SavedFiles> => {
      // Each run in a workspace of its own: the same slugs and titles, so the
      // two runs' files and prose can be compared byte for byte.
      const run = await bindWorkspace({ config: false })
      try {
        const binderPath = await writeCollectionFile(run.dir, 'binder', {
          title: 'Binder',
          entries: [
            { name: 'Lightning Bolt', ...bolt, cardId: 1 },
            { name: 'Lightning Bolt', ...bolt, finish: 'foil', cardId: 2 },
            { name: 'Sol Ring', ...solRing, condition: 'LP', cardId: 3 },
            { name: 'Sol Ring', ...solRing, cardId: 4 },
            { name: 'Counterspell', ...counterspell, cardId: 5 },
          ],
        })
        // The deck already holds the bare printing the move brings: it merges.
        const deckPath = await writeDeckFile(run.dir, 'burn', {
          name: 'Burn',
          cards: [{ name: 'Lightning Bolt', quantity: 1, ...bolt, cardId: 1 }],
        })
        const wantedPath = await writeWantedFile(run.dir, 'wants', {
          title: 'Wants',
          entries: [{ name: 'Shock', cardId: 1 }],
        })
        const resp = await saveList('collection', 'binder', binderPath, [
          toWireChange(createAddChange('Lightning Bolt', { ...bolt, ...resolved, cardId: 6 })),
          toWireChange(createRemoveChange('Sol Ring', { ...solRing, ...resolved, cardId: 4 })),
          toWireChange(
            createRemoveChange('Sol Ring', {
              ...solRing,
              finish: resolved.finish,
              condition: 'LP',
              cardId: 3,
            }),
          ),
          toWireChange(
            createMoveFromChange('Lightning Bolt', {
              ...bolt,
              ...resolved,
              cardId: 1,
              to: { type: 'deck', name: 'Burn' },
            }),
          ),
          toWireChange(
            createMoveFromChange('Counterspell', {
              ...counterspell,
              ...resolved,
              cardId: 5,
              to: { type: 'wanted', name: 'Wants' },
            }),
          ),
        ])
        expect(resp.status).toBe(200)
        const savedList = async (filePath: string): Promise<SavedList> => ({
          list: await fs.readFile(filePath, 'utf-8'),
          prose: changelogProse(await fs.readFile(changelogOf(filePath), 'utf-8')),
        })
        return {
          collection: await savedList(binderPath),
          deck: await savedList(deckPath),
          wanted: await savedList(wantedPath),
          changelog: await fs.readFile(changelogOf(binderPath), 'utf-8'),
        }
      } finally {
        await run.dispose()
      }
    }

    const bare = await save({})
    const resolved = await save({ finish: 'nonfoil', condition: 'NM' })

    expect(resolved.collection).toEqual(bare.collection)
    expect(resolved.deck).toEqual(bare.deck)
    expect(resolved.wanted).toEqual(bare.wanted)
    expect(resolved.collection.list).toContain('- Lightning Bolt (LEA:161) &6\n')
    expect(resolved.collection.prose).toEqual([
      '- Added "Lightning Bolt" (LEA:161) &6',
      '- Removed "Sol Ring" (C21:263) &4',
      '- Removed "Sol Ring" (C21:263) [LP] &3',
      `- Moved "Lightning Bolt" (LEA:161) &1 to Deck 'Burn'`,
      `- Moved "Counterspell" (LEA:55) &5 to Wanted list 'Wants'`,
    ])
    // The move merged onto the deck's line of the same printing.
    expect(resolved.deck.list.match(/Lightning Bolt/g)).toHaveLength(1)
    expect(resolved.deck.list).toContain('2 Lightning Bolt (LEA:161)')
    expect(resolved.wanted.list).toContain('Counterspell (LEA:55)')
    // The event block is where the two differ: it records what the save sent.
    const logged = parseChangelog(resolved.changelog).pages.flatMap((page) => page.changes)
    expect(logged.find((change) => change.action === 'add')).toMatchObject({
      cardId: 6,
      finish: 'nonfoil',
      condition: 'NM',
    })
  })

  test('the save route accepts a signed set-label on the wire and logs it signed', async () => {
    const filePath = await writeDeckFile(ws.dir, 'proxies', {
      frontMatter: { labels: ['proxy'] },
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })

    const resp = await saveList('deck', 'proxies', filePath, [
      toWireChange(createSetLabelChange('Sol Ring', { labels: ['no-proxy'], cardId: 1 })),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain('1 Sol Ring [no-proxy] &1')
    const changelog = await fs.readFile(changelogOf(filePath), 'utf-8')
    expect(changelog).toContain('Set labels on "Sol Ring" &1 to [no-proxy]')
    expect(changelog).toContain('"labels":["no-proxy"]')
  })

  test('a set-note holding a control character is a 400 that writes nothing', async () => {
    const filePath = await writeWishlist()
    const before = await snapshotTree(ws.dir)

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createSetNoteChange('Sol Ring', { note: 'Signed\tby Rob', cardId: 1 })),
    ])

    expect(resp.status).toBe(400)
    expect(((await resp.json()) as ApiErrorResponse).message).toContain('single-line text')
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a line break in a card name is a 400 naming the field by message key and path', async () => {
    const filePath = await writeWishlist()
    const before = await snapshotTree(ws.dir)

    const resp = await saveList('wanted', 'wishlist', filePath, [
      { action: 'add', cardName: 'Sol Ring\n- Black Lotus &3' },
    ])

    expect(resp.status).toBe(400)
    expect(await resp.json()).toMatchObject({
      success: false,
      messageKey: 'admin.api.save.lineBreak',
      messageParams: { field: 'changes[0].cardName' },
    })
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('two changes sharing a client-sent id both apply: the route stamps its own envelope', async () => {
    const filePath = await writeWishlist()

    const resp = await saveList('wanted', 'wishlist', filePath, [
      { id: 'dup', timestamp: 1, action: 'add', cardName: 'Mana Crypt' },
      { id: 'dup', timestamp: 1, action: 'add', cardName: 'Mana Vault' },
    ])

    expect(resp.status).toBe(200)
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toContain('- Mana Crypt &2')
    expect(content).toContain('- Mana Vault &3')
  })

  test('an add claiming an id past the save limit’s allowance is a 400 that writes nothing', async () => {
    // The id pool fills every number up to the file's highest, so honouring a
    // runaway id would cost every later load of this list that many entries.
    const filePath = await writeWishlist()
    const before = await snapshotTree(ws.dir)
    const cardId = 1 + MAX_SAVE_CHANGES + 1

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createAddChange('Mana Crypt', { cardId })),
    ])

    expect(resp.status).toBe(400)
    expect((await resp.json()) as ApiErrorResponse).toMatchObject({
      messageKey: 'admin.api.save.idPastCeiling',
      messageParams: { id: cardId, ceiling: 1 + MAX_SAVE_CHANGES },
    })
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('an add claiming the last id the allowance covers is saved under it', async () => {
    const filePath = await writeWishlist()
    const cardId = 1 + MAX_SAVE_CHANGES

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createAddChange('Mana Crypt', { cardId })),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain(`- Mana Crypt &${cardId}\n`)
  })

  test('an add whose id leaves a gap below it is saved under that id', async () => {
    // What an editor sends after two cards were added and the first taken
    // back: the surviving add keeps the second id, and no other change in the
    // batch makes room for it.
    const filePath = await writeWishlist()

    const resp = await saveList('wanted', 'wishlist', filePath, [
      toWireChange(createAddChange('Mana Crypt', { cardId: 3 })),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(filePath, 'utf-8')).toContain('- Mana Crypt &3\n')
  })

  test('a line added under a placeholder can be edited in the same batch, and the answer names its id', async () => {
    const filePath = await writeWishlist()
    const response = await saveList('wanted', 'wishlist', filePath, [
      { action: 'remove', cardName: 'Sol Ring', cardId: 1 },
      { action: 'add', cardName: 'Opt', cardId: -2 },
      { action: 'add', cardName: 'Opt', cardId: -1 },
      { action: 'set-note', cardName: 'Opt', cardId: -1, note: 'foil one' },
      { action: 'add', cardName: 'Ponder', cardId: -3 },
      { action: 'remove', cardName: 'Ponder', cardId: -3 },
    ])
    expect(response.status).toBe(200)
    const body = (await response.json()) as ListSaveResponse
    expect(body.assignedIds).toEqual([
      { placeholder: -2, cardId: 1 },
      { placeholder: -1, cardId: 2 },
    ])
    const list = await fs.readFile(filePath, 'utf-8')
    expect(list).toContain('- Opt &1')
    expect(list).toContain('- Opt {foil one} &2')
    expect(await fs.readFile(changelogOf(filePath), 'utf-8')).not.toMatch(/&-|"cardId":-/)
  })

  test('a placeholder is answered with the deck line its copy ended on', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      sections: [{ name: 'Main', cards: [{ quantity: 1, name: 'Opt', cardId: 4 }] }],
    })
    // Each starts a line of its own; the save combines the identical ones.
    const response = await saveList('deck', 'burn', filePath, [
      { action: 'add', cardName: 'Opt', cardId: -1, section: 'Main' },
      { action: 'add', cardName: 'Opt', cardId: -2, section: 'Main', tags: ['Draw'] },
      { action: 'remove-tag', cardName: 'Opt', cardId: -2, tag: 'Draw' },
    ])
    const body = (await response.json()) as ListSaveResponse
    expect(body.assignedIds).toEqual([
      { placeholder: -1, cardId: 4 },
      { placeholder: -2, cardId: 4 },
    ])
    expect(body.linesCombined).toMatchObject([
      { survivorId: 4, foldedId: 1 },
      { survivorId: 4, foldedId: 2 },
    ])
    expect(await fs.readFile(filePath, 'utf-8')).toContain('3 Opt &4')
  })

  test('a note for a card added beside an identical deck line lands on the new copy alone', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      sections: [{ name: 'Main', cards: [{ quantity: 3, name: 'Opt', cardId: 4 }] }],
    })
    const response = await saveList('deck', 'burn', filePath, [
      { action: 'add', cardName: 'Opt', cardId: -1, section: 'Main' },
      { action: 'set-note', cardName: 'Opt', cardId: -1, note: 'signed' },
    ])
    expect(response.status).toBe(200)
    const deck = await fs.readFile(filePath, 'utf-8')
    expect(deck).toContain('3 Opt &4')
    expect(deck).toContain('1 Opt {signed} &1')
  })

  test('a copy whose art is still to come keeps a line of its own through the save', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      sections: [{ name: 'Main', cards: [{ quantity: 1, name: 'Opt', cardId: 1 }] }],
    })
    const response = await saveList(
      'deck',
      'burn',
      filePath,
      [{ action: 'add', cardName: 'Opt', cardId: -1, section: 'Main' }],
      { pendingArt: [-1] },
    )
    const body = (await response.json()) as ListSaveResponse
    expect(body.assignedIds).toEqual([{ placeholder: -1, cardId: 2 }])
    expect(body.linesCombined).toBeUndefined()
    expect(await fs.readFile(filePath, 'utf-8')).toContain('1 Opt &2')
  })

  test('a removal naming an &N no line carries refuses the batch, and takes no other copy', async () => {
    const filePath = await writeDeckFile(ws.dir, 'burn', {
      sections: [
        { name: 'Main', cards: [{ quantity: 1, name: 'Opt', cardId: 1, note: 'precious' }] },
      ],
    })
    const before = await snapshotTree(ws.dir)
    const response = await saveList('deck', 'burn', filePath, [
      { action: 'remove', cardName: 'Opt', cardId: 6 },
    ])
    expect(response.status).toBe(400)
    expect(((await response.json()) as ListSaveRefusal).unmatched).toHaveLength(1)
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a placeholder no line answers to refuses the batch and writes nothing', async () => {
    const filePath = await writeWishlist()
    const before = await snapshotTree(ws.dir)
    const response = await saveList('wanted', 'wishlist', filePath, [
      { action: 'set-note', cardName: 'Sol Ring', cardId: -1, note: 'x' },
      { action: 'add', cardName: 'Sol Ring', cardId: -1 },
    ])
    expect(response.status).toBe(400)
    expect(((await response.json()) as ListSaveRefusal).unmatched).toHaveLength(1)
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a deck without a # Title, found through a loose slug, keeps its file name as its title', async () => {
    // `winota-stax` resolves to `Winota Stax.md`; the title the write gives the
    // heading-less deck must be the file's name, never the request's slug.
    const filePath = path.join(ws.dir, 'decks', 'Winota Stax.md')
    await fs.writeFile(filePath, '## Main\n\n1 Lightning Bolt (LEA:161) &1\n')

    const resp = await saveList('deck', 'winota-stax', filePath, [
      toWireChange(createAddChange('Shock', { set: 'm19', collectorNumber: '156' })),
    ])

    expect(resp.status).toBe(200)
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toMatch(/^\s*# Winota Stax\n/)
    expect(content).not.toContain('winota-stax')
    expect(content).toContain('1 Shock (M19:156) &2')
  })
})

/** A save body carrying a field the route used to read, beside the changes. */
type LegacyKeysCase = {
  type: Extract<ListType, 'deck' | 'wanted'>
  write: () => Promise<string>
  legacy: Record<string, unknown>
}

const LEGACY_KEYS: LegacyKeysCase[] = [
  {
    type: 'deck',
    write: () =>
      writeDeckFile(ws.dir, 'list', {
        name: 'List',
        cards: [{ name: 'Sol Ring', quantity: 1, cardId: 1 }],
      }),
    legacy: {
      deck: {
        name: 'Hijacked',
        sections: [{ name: 'Injected', cards: [{ name: 'Black Lotus', quantity: 1 }] }],
      },
      frontMatter: { description: 'Injected' },
    },
  },
  {
    type: 'wanted',
    write: () =>
      writeWantedFile(ws.dir, 'list', {
        title: 'List',
        entries: [{ name: 'Sol Ring', cardId: 1 }],
      }),
    legacy: {
      entries: [{ name: 'Black Lotus', section: 'Injected' }],
      sectionOrder: ['Injected'],
      frontMatter: { description: 'Injected' },
    },
  },
]

describe.each(LEGACY_KEYS)(
  'POST /api/$type/:slug/save — body fields',
  ({ type, write, legacy }) => {
    test('the list fields older clients sent beside the changes are ignored', async () => {
      const filePath = await write()
      const req = new Request(`http://localhost/api/${type}/list/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          changes: [toWireChange(createAddChange('Mana Crypt'))],
          contentHash: await hashOf(filePath),
          ...legacy,
        }),
      })

      const resp = await handleListSave(req, type)

      expect(resp.status).toBe(200)
      const content = await fs.readFile(filePath, 'utf-8')
      expect(content).toContain('# List')
      expect(content).toContain('Sol Ring')
      expect(content).toContain('Mana Crypt')
      for (const injected of ['Hijacked', 'Injected', 'Black Lotus']) {
        expect(content).not.toContain(injected)
      }
    })
  },
)

describe('cross-list moves through the save route', () => {
  /** The collection's title differs from its slug and file name on purpose. */
  const TRADE_BINDER: ListRef = { type: 'collection', name: 'Trade Binder' }
  const BURN: ListRef = { type: 'deck', name: 'Burn' }

  let binderPath: string
  let deckPath: string

  beforeEach(async () => {
    binderPath = await writeCollectionFile(ws.dir, 'binder', {
      title: 'Trade Binder',
      entries: [
        { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
        { name: 'Counterspell', set: 'lea', collectorNumber: '55', cardId: 2 },
      ],
    })
    deckPath = await writeDeckFile(ws.dir, 'burn', {
      name: 'Burn',
      cards: [{ name: 'Shock', quantity: 1, set: 'm19', collectorNumber: '156', cardId: 1 }],
    })
  })

  test('a collection’s outgoing move names it by its # Title in the other list’s changelog', async () => {
    const resp = await saveList('collection', 'binder', binderPath, [
      toWireChange(
        createMoveFromChange('Lightning Bolt', {
          set: 'lea',
          collectorNumber: '161',
          cardId: 1,
          to: BURN,
        }),
      ),
    ])

    expect(resp.status).toBe(200)
    expect(await fs.readFile(deckPath, 'utf-8')).toContain('Lightning Bolt (LEA:161)')
    const deckLog = await fs.readFile(changelogOf(deckPath), 'utf-8')
    expect(deckLog).toMatch(/Moved "Lightning Bolt".*from Collection 'Trade Binder'/)
    expect(deckLog).not.toContain("Collection 'binder'")
  })

  test('a move that drains the source’s last copy of a categorized name reports the prune', async () => {
    // The prune happens on the *other* list's write; the response is still the
    // one place the client learns of it.
    await saveCardCategories(
      directFiles,
      binderPath,
      categoriesRecord(['Burn', 'Control'], {
        'Lightning Bolt': ['Burn'],
        Counterspell: ['Control'],
      }),
    )

    const resp = await saveList('deck', 'burn', deckPath, [
      toWireChange(
        createMoveToChange('Lightning Bolt', {
          set: 'lea',
          collectorNumber: '161',
          cardId: 2,
          sourceCardId: 1,
          from: TRADE_BINDER,
        }),
      ),
    ])

    expect(resp.status).toBe(200)
    expect(((await resp.json()) as ListSaveResponse).prunedCategories).toEqual(['Lightning Bolt'])
  })
})
