/**
 * What a list save leaves on disk besides the list itself, and that it is all or
 * nothing.
 *
 * The failure is injected by making the changelog path unwritable — a directory
 * where the `.changes.md` file belongs — which is deterministic and needs no
 * seam in production code.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { loadDeck } from '../../src/list/deck-io'
import { newDeckFile } from '../helpers/deck-files'
import {
  createAddChange,
  createMoveFromChange,
  createRemoveChange,
  createSetCategoriesChange,
  createSetCategoryOrderChange,
  type ChangeEvent,
} from '../../src/changes/change-event'
import type { ListSaveResponse } from '../../src/admin/api/list-save'
import { computeHash } from '../../src/changes/content-hash'
import { bindWorkspace, writeDeckFile, type BoundWorkspace } from '../helpers/workspace'
import { validateContentHash } from '../../src/admin/api/save-helpers'
import { diskFiles } from '../../src/save/files'
import { saveList } from '../helpers/list-save'

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace()
})

afterEach(async () => {
  await ws.dispose()
})

describe('a list save that cannot write its changelog (Integration)', () => {
  test('leaves the list as it was', async () => {
    const filePath = await newDeckFile('Ordering Deck', 'commander')
    const before = await fs.readFile(filePath, 'utf-8')
    await fs.mkdir(filePath.replace(/\.md$/, '.changes.md'))

    const resp = await saveList('deck', 'Ordering Deck', filePath, [
      createAddChange('Sol Ring', { section: 'Main' }),
    ])

    expect(resp.status).toBe(500)
    expect(await fs.readFile(filePath, 'utf-8')).toBe(before)
  })

  test('leaves the list a card was moving to as it was', async () => {
    const source = await writeDeckFile(ws.dir, 'source', {
      name: 'Source',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })
    const dest = await writeDeckFile(ws.dir, 'dest', { name: 'Dest', cards: [] })
    const before = await fs.readFile(dest, 'utf-8')
    await fs.mkdir(source.replace(/\.md$/, '.changes.md'))

    const resp = await saveList('deck', 'source', source, [
      createMoveFromChange('Sol Ring', { to: { type: 'deck', name: 'Dest' }, cardId: 1 }),
    ])

    expect(resp.status).toBe(500)
    expect(await fs.readFile(dest, 'utf-8')).toBe(before)
    expect(await fs.readdir(path.dirname(dest))).not.toContain('dest.changes.md')
  })
})

describe('a list changed while a save of it is being prepared (Integration)', () => {
  /** Run `change` just before the next save commits, after its steps have read their files. */
  function beforeCommit(change: () => Promise<void>): void {
    const { mkdir } = fs
    const stub = spyOn(fs, 'mkdir').mockImplementation((async (
      ...args: Parameters<typeof mkdir>
    ) => {
      stub.mockRestore()
      await change()
      return mkdir(...args)
    }) as typeof mkdir)
  }

  test('the other list of a move keeps the change, and the move lands on it', async () => {
    const source = await writeDeckFile(ws.dir, 'source', {
      name: 'Source',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })
    const dest = await writeDeckFile(ws.dir, 'dest', { name: 'Dest', cards: [] })
    beforeCommit(async () => {
      await writeDeckFile(ws.dir, 'dest', {
        name: 'Dest',
        cards: [{ quantity: 1, name: 'Opt', cardId: 1 }],
      })
    })

    const resp = await saveList('deck', 'source', source, [
      createMoveFromChange('Sol Ring', { to: { type: 'deck', name: 'Dest' }, cardId: 1 }),
    ])

    expect(resp.status).toBe(200)
    const saved = await fs.readFile(dest, 'utf-8')
    expect(saved).toContain('1 Opt &1')
    expect(saved).toContain('1 Sol Ring &2')
  })

  test('a list that starts with a byte order mark can be saved', async () => {
    const filePath = await newDeckFile('Marked', 'commander')
    await fs.writeFile(filePath, `\uFEFF${await fs.readFile(filePath, 'utf-8')}`)
    const loaded = await Bun.file(filePath).text()
    const validation = await validateContentHash(diskFiles, filePath, computeHash(loaded), 'deck')
    expect(validation.valid).toBe(true)
    // What the save works from has no mark, so the front matter is still the first line.
    expect(await diskFiles.read(filePath)).toStartWith('---')
  })

  test('the saved list itself is refused as a conflict, keeping the change', async () => {
    const filePath = await newDeckFile('Edited', 'commander')
    beforeCommit(() => fs.appendFile(filePath, '\n'))
    const resp = await saveList('deck', 'Edited', filePath, [
      createAddChange('Sol Ring', { section: 'Main' }),
    ])
    expect(resp.status).toBe(409)
    expect(await fs.readFile(filePath, 'utf-8')).not.toContain('Sol Ring')
  })
})

describe('a list save — categories sidecar (Integration)', () => {
  /** Post `changes` as a deck save against the file's current state. */
  async function save(
    filePath: string,
    changes: ChangeEvent[],
    slug: string,
  ): Promise<ListSaveResponse> {
    const resp = await saveList('deck', slug, filePath, changes)
    expect(resp.status).toBe(200)
    return (await resp.json()) as ListSaveResponse
  }

  test('a set-categories writes the sidecar and its hash, and a later removal prunes it', async () => {
    const filePath = await newDeckFile('Categorized', 'commander')
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')

    await save(
      filePath,
      [
        createAddChange('Sol Ring', { section: 'Main' }),
        createSetCategoriesChange('Sol Ring', ['Ramp', 'Artifacts']),
      ],
      'Categorized',
    )
    const written = JSON.parse(await fs.readFile(sidecarPath, 'utf-8')) as {
      cards: Record<string, string[]>
    }
    expect(written.cards).toEqual({ 'Sol Ring': ['Ramp', 'Artifacts'] })
    expect((await fs.readFile(`${sidecarPath}.sha256`, 'utf-8')).trim()).toBe(
      computeHash(await fs.readFile(sidecarPath, 'utf-8')),
    )

    // The same card removed: the sidecar is keyed by name, so the entry goes
    // with the last line of that name, and the save reports what it dropped.
    const loaded = await loadDeck(filePath)
    const cardId = loaded.deck.sections[0]?.cards[0]?.cardId
    const body = await save(
      filePath,
      [createRemoveChange('Sol Ring', { section: 'Main', cardId })],
      'Categorized',
    )
    expect(body.prunedCategories).toEqual(['Sol Ring'])
    const pruned = JSON.parse(await fs.readFile(sidecarPath, 'utf-8')) as {
      order: string[]
      cards: Record<string, string[]>
    }
    expect(pruned.cards).toEqual({})
    // The vocabulary survives the last card: it is the owner's, not the card's.
    expect(pruned.order).toEqual(['Ramp', 'Artifacts'])
  })

  test('clearing the last assignment removes the sidecar and its hash', async () => {
    const filePath = await newDeckFile('Cleared', 'commander')
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')
    await save(
      filePath,
      [
        createAddChange('Sol Ring', { section: 'Main' }),
        createSetCategoriesChange('Sol Ring', ['Ramp']),
      ],
      'Cleared',
    )
    expect(await Bun.file(sidecarPath).exists()).toBe(true)

    // Clearing the card alone keeps the file: the vocabulary is the owner's, not
    // the card's. Clearing the vocabulary too empties the record entirely.
    await save(
      filePath,
      [createSetCategoriesChange('Sol Ring', []), createSetCategoryOrderChange([])],
      'Cleared',
    )
    // An empty record leaves no file behind — the list is as it was before any
    // category was set — and both deletions are what the save reports.
    expect(await Bun.file(sidecarPath).exists()).toBe(false)
    expect(await Bun.file(`${sidecarPath}.sha256`).exists()).toBe(false)
  })

  test('an unreadable sidecar warns, writes the card lines, and records no category history', async () => {
    const filePath = await newDeckFile('Broken Sidecar', 'commander')
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')
    const malformed = '{ nope'
    await fs.writeFile(sidecarPath, malformed)

    const body = await save(
      filePath,
      [
        createAddChange('Sol Ring', { section: 'Main' }),
        createSetCategoriesChange('Sol Ring', ['Ramp']),
      ],
      'Broken Sidecar',
    )

    // The card lines are written; the sidecar Ritual cannot parse is left alone.
    expect(await fs.readFile(filePath, 'utf-8')).toContain('Sol Ring')
    expect(await fs.readFile(sidecarPath, 'utf-8')).toBe(malformed)
    expect(body.categoryWarnings?.join(' ')).toContain(sidecarPath)
    // No phantom history: the categories event never reached the sidecar, so it
    // is not recorded as though it had.
    const changelog = await fs.readFile(filePath.replace(/\.md$/, '.changes.md'), 'utf-8')
    expect(changelog).toContain('Added')
    expect(changelog).not.toContain('Set categories')
  })

  test('a save touching no category leaves a hand-edited sidecar byte-identical', async () => {
    const filePath = await newDeckFile('Untouched', 'commander')
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')
    await save(filePath, [createAddChange('Sol Ring', { section: 'Main' })], 'Untouched')

    // A hand-written sidecar, already canonical, with a deliberately stale hash.
    const handWritten = `{
  "order": [
    "Ramp"
  ],
  "cards": {
    "Sol Ring": [
      "Ramp"
    ]
  }
}
`
    await fs.writeFile(sidecarPath, handWritten)
    await fs.writeFile(`${sidecarPath}.sha256`, 'stalehash\n')

    const body = await save(filePath, [createAddChange('Island', { section: 'Main' })], 'Untouched')
    expect(await fs.readFile(sidecarPath, 'utf-8')).toBe(handWritten)
    expect(await fs.readFile(`${sidecarPath}.sha256`, 'utf-8')).toBe('stalehash\n')
    // Nothing was pruned and nothing warned, so neither field is on the body.
    expect(Object.keys(body)).not.toContain('prunedCategories')
    expect(Object.keys(body)).not.toContain('categoryWarnings')
  })
})
