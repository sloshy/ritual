import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { execSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { getDefaultRitualConfig } from '../../src/config/ritual-config'
import { handleMoveCommit } from '../../src/admin/api/move'
import type { MoveCommitItem, MovePhysicalCard } from '../../src/admin/api/move'
import { handleCardIndex, type CardIndexResponse } from '../../src/admin/api/card-index'
import {
  bindWorkspace,
  initGitRepo,
  snapshotTree,
  writeCollectionFile,
  writeConfig,
  writeDeckFile,
  writeWantedFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { callJson } from './helpers/request'

/**
 * End-to-end coverage for the admin move endpoints. Exercises the slug-based key
 * round-trip (the load endpoint issues a key, the commit endpoint reconstructs it
 * from disk) and the destination printing override used for collection moves.
 */

let ws: BoundWorkspace
let tmpDir: string

beforeEach(async () => {
  ws = await bindWorkspace({ config: false })
  tmpDir = ws.dir
})

afterEach(async () => {
  await ws.dispose()
})

async function loadData(): Promise<CardIndexResponse> {
  const { body } = await callJson<CardIndexResponse>(handleCardIndex, 'GET', '/api/card-index')
  return body
}

function findCard(data: CardIndexResponse, name: string): MovePhysicalCard {
  const card = data.cards.find((c) => c.name === name)
  if (!card) throw new Error(`card ${name} not found in move data`)
  return card
}

type CommitResult = {
  success: boolean
  moved: number
  skipped: number
  droppedNotes: { cardName: string; cardId?: number; note: string }[]
}

/** A commit item for an index card, carrying the name the index reported. */
function moveOf(card: MovePhysicalCard, toSlug: string): MoveCommitItem {
  return { cardKey: card.key, name: card.name, toListType: 'collection', toSlug }
}

async function commit(moves: unknown[]): Promise<CommitResult> {
  const { body } = await callJson<CommitResult>(handleMoveCommit, 'POST', '/api/move/commit', {
    moves,
  })
  return body
}

describe('move API', () => {
  test('commits a move using the key issued by the load endpoint', async () => {
    const srcPath = await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [
        { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', finish: 'foil', cardId: 1 },
      ],
    })
    const dstPath = await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })

    const data = await loadData()
    const card = findCard(data, 'Lightning Bolt')

    const result = await commit([moveOf(card, 'dst')])
    expect(result.success).toBe(true)
    expect(result.moved).toBe(1)
    expect(result.skipped).toBe(0)

    expect(await fs.readFile(srcPath, 'utf-8')).not.toContain('Lightning Bolt')
    expect(await fs.readFile(dstPath, 'utf-8')).toContain('Lightning Bolt')
  })

  test('applies a destination printing override for a name-only card into a collection', async () => {
    await writeWantedFile(tmpDir, 'wishlist', {
      title: 'Wishlist',
      entries: [{ name: 'Mana Crypt', cardId: 1 }],
    })
    const binderPath = await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [],
    })

    const data = await loadData()
    const card = findCard(data, 'Mana Crypt')

    const result = await commit([
      {
        ...moveOf(card, 'binder'),
        set: '2XM',
        collectorNumber: '270',
        finish: 'nonfoil',
        condition: 'NM',
      },
    ])
    expect(result.moved).toBe(1)

    const binder = await fs.readFile(binderPath, 'utf-8')
    expect(binder).toContain('Mana Crypt')
    // Set codes are uppercased in markdown output, normalized from the override.
    expect(binder).toContain('(2XM:270)')
  })

  test('skips a move whose card key no longer resolves', async () => {
    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })

    const result = await commit([
      {
        cardKey: 'collection:src:999:0',
        name: 'Sol Ring',
        toListType: 'collection',
        toSlug: 'dst',
      },
    ])
    expect(result.success).toBe(true)
    expect(result.moved).toBe(0)
    expect(result.skipped).toBe(1)
  })

  test('auto-commits the written files when git auto-commit is enabled', async () => {
    initGitRepo(tmpDir)

    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })

    // A full, valid admin config with git auto-commit enabled (so loadRitualConfig keeps it).
    const base = getDefaultRitualConfig()
    await writeConfig(tmpDir, {
      admin: { ...base.admin, gitEnabled: true, gitAutoCommit: true, gitAutoPush: false },
    })

    const data = await loadData()
    const card = findCard(data, 'Sol Ring')
    const result = await commit([moveOf(card, 'dst')])
    expect(result.moved).toBe(1)

    const subject = execSync('git log -1 --pretty=%s', { cwd: tmpDir, encoding: 'utf-8' }).trim()
    expect(subject).toBe('Move 1 card')

    // The moved list files were committed, not left as working-tree changes.
    const tracked = execSync('git ls-files', { cwd: tmpDir, encoding: 'utf-8' })
    expect(tracked).toContain('collections/src.md')
    expect(tracked).toContain('collections/dst.md')
  })

  test('toSection places the card in the named deck section and reports dropped notes', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [
        {
          name: 'Duress',
          set: 'usg',
          collectorNumber: '132',
          note: 'sideboard tech',
          cardId: 1,
        },
      ],
    })
    const deckPath = await writeDeckFile(tmpDir, 'my-deck', {
      name: 'My Deck',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })

    const data = await loadData()
    const card = findCard(data, 'Duress')

    const result = await commit([
      {
        cardKey: card.key,
        name: card.name,
        toListType: 'deck',
        toSlug: 'my-deck',
        toSection: 'Sideboard',
      },
    ])
    expect(result.moved).toBe(1)
    // No quantity-merge happened, so nothing was dropped.
    expect(result.droppedNotes).toEqual([])

    const deck = await fs.readFile(deckPath, 'utf-8')
    expect(deck).toContain('## Sideboard')
    expect(deck.indexOf('Duress')).toBeGreaterThan(deck.indexOf('## Sideboard'))
  })

  test('a quantity-merge into a deck reports the discarded note', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [
        {
          name: 'Sol Ring',
          set: 'c21',
          collectorNumber: '167',
          note: 'from trade',
          cardId: 3,
        },
      ],
    })
    await writeDeckFile(tmpDir, 'my-deck', {
      name: 'My Deck',
      cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 1 }],
    })

    const data = await loadData()
    // The load endpoint returns both copies; pick the collection one as the source.
    const source = data.cards.find((c) => c.name === 'Sol Ring' && c.listType === 'collection')!

    const result = await commit([
      { cardKey: source.key, name: source.name, toListType: 'deck', toSlug: 'my-deck' },
    ])
    expect(result.moved).toBe(1)
    expect(result.droppedNotes).toEqual([{ cardName: 'Sol Ring', cardId: 3, note: 'from trade' }])
  })

  test('rejects toSection when the destination is not a deck', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '167', cardId: 1 }],
    })
    const req = new Request('http://localhost/api/move/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        moves: [
          {
            cardKey: 'collection:binder:1:0',
            name: 'Sol Ring',
            toListType: 'collection',
            toSlug: 'binder',
            toSection: 'Main',
          },
        ],
      }),
    })
    const resp = await handleMoveCommit(req)
    expect(resp.status).toBe(400)
    const body = (await resp.json()) as { success: boolean; message: string }
    expect(body.success).toBe(false)
    expect(body.message).toContain('toSection')
  })

  test('a language arrival-override stamps the destination line', async () => {
    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    const dstPath = await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })

    const data = await loadData()
    const card = findCard(data, 'Sol Ring')

    const result = await commit([{ ...moveOf(card, 'dst'), language: 'ja' }])
    expect(result.moved).toBe(1)
    expect(await fs.readFile(dstPath, 'utf-8')).toContain('Sol Ring (C21:240) [ja]')
  })

  test('rejects an unknown language code without moving anything', async () => {
    const srcPath = await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const before = await fs.readFile(srcPath, 'utf-8')

    const req = new Request('http://localhost/api/move/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        moves: [
          {
            cardKey: 'collection:src:1:0',
            name: 'Sol Ring',
            toListType: 'collection',
            toSlug: 'dst',
            language: 'jp',
          },
        ],
      }),
    })
    const resp = await handleMoveCommit(req)
    expect(resp.status).toBe(400)
    expect(((await resp.json()) as { success: boolean }).success).toBe(false)
    // The refusal happens at validation, before any file is touched.
    expect(await fs.readFile(srcPath, 'utf-8')).toBe(before)
  })

  test('rejects a move item whose printing override holds a line break', async () => {
    const req = new Request('http://localhost/api/move/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        moves: [
          {
            cardKey: 'collection:src:1:0',
            name: 'Sol Ring',
            toListType: 'collection',
            toSlug: 'dst',
            set: 'lea',
            collectorNumber: '161\n- Black Lotus (LEA:232) &9',
          },
        ],
      }),
    })
    const resp = await handleMoveCommit(req)
    expect(resp.status).toBe(400)
    const body = (await resp.json()) as { messageKey?: string; message: string }
    expect(body.messageKey).toBe('admin.api.save.lineBreak')
    expect(body.message).toContain('moves[0].collectorNumber')
  })

  test('rejects a request whose moves field is not an array', async () => {
    const req = new Request('http://localhost/api/move/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notMoves: true }),
    })
    const resp = await handleMoveCommit(req)
    expect(resp.status).toBe(400)
  })

  test('rejects a move item with an invalid field', async () => {
    const req = new Request('http://localhost/api/move/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // cardKey must be a string and toListType must be a valid list type.
      body: JSON.stringify({
        moves: [{ cardKey: 123, name: 'Sol Ring', toListType: 'bogus', toSlug: 'dst' }],
      }),
    })
    const resp = await handleMoveCommit(req)
    expect(resp.status).toBe(400)
  })

  test('refuses a move item that is not an object', async () => {
    const { status, body } = await callJson<{ messageKey?: string }>(
      handleMoveCommit,
      'POST',
      '/api/move/commit',
      { moves: [null] },
    )
    expect(status).toBe(400)
    expect(body.messageKey).toBe('admin.api.move.invalidMove')
  })

  test('moves both copies of a deck line queued in one batch', async () => {
    // Each copy has its own key and both carry the line's name: the name check
    // reads each copy's own card, so the first move does not disturb the second.
    await writeDeckFile(tmpDir, 'src-deck', {
      name: 'Source Deck',
      cards: [{ quantity: 2, name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    const dstPath = await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const copies = (await loadData()).cards.filter((c) => c.name === 'Sol Ring')
    expect(copies).toHaveLength(2)

    const result = await commit(copies.map((copy) => moveOf(copy, 'dst')))
    expect(result.moved).toBe(2)
    expect(result.skipped).toBe(0)
    expect((await fs.readFile(dstPath, 'utf-8')).match(/Sol Ring/g)).toHaveLength(2)
  })

  test('refuses a move item without a name and writes nothing', async () => {
    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const card = findCard(await loadData(), 'Sol Ring')
    const before = await snapshotTree(tmpDir)

    const { status, body } = await callJson<{ messageKey?: string }>(
      handleMoveCommit,
      'POST',
      '/api/move/commit',
      { moves: [{ cardKey: card.key, toListType: 'collection', toSlug: 'dst' }] },
    )
    expect(status).toBe(400)
    expect(body.messageKey).toBe('admin.api.move.invalidMove')
    expect(await snapshotTree(tmpDir)).toEqual(before)
  })
})

/**
 * Card ids are reused after a removal, so a key the index issued can come to
 * name a different card when a list changes while the queue is open. Each test
 * reads the index, then rewrites the source so its `&1` holds another card.
 */
describe('move API when the key now names another card', () => {
  test('skips the move and leaves the workspace unchanged', async () => {
    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const card = findCard(await loadData(), 'Sol Ring')

    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }],
    })
    const before = await snapshotTree(tmpDir)

    const result = await commit([moveOf(card, 'dst')])
    expect(result.moved).toBe(0)
    expect(result.skipped).toBe(1)
    expect(await snapshotTree(tmpDir)).toEqual(before)
  })

  test('compares the name exactly, case included', async () => {
    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const card = findCard(await loadData(), 'Sol Ring')
    const before = await snapshotTree(tmpDir)

    const result = await commit([{ ...moveOf(card, 'dst'), name: 'sol ring' }])
    expect(result.moved).toBe(0)
    expect(result.skipped).toBe(1)
    expect(await snapshotTree(tmpDir)).toEqual(before)
  })

  test('applies the rest of the batch', async () => {
    const srcPath = await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [
        { name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 },
        { name: 'Counterspell', set: 'lea', collectorNumber: '54', cardId: 2 },
      ],
    })
    const dstPath = await writeCollectionFile(tmpDir, 'dst', { title: 'Dest', entries: [] })
    const data = await loadData()
    const solRing = findCard(data, 'Sol Ring')
    const counterspell = findCard(data, 'Counterspell')

    await writeCollectionFile(tmpDir, 'src', {
      title: 'Source',
      entries: [
        { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
        { name: 'Counterspell', set: 'lea', collectorNumber: '54', cardId: 2 },
      ],
    })

    // The mismatched move goes first, so a skip that stopped the batch would
    // leave Counterspell behind.
    const result = await commit([moveOf(solRing, 'dst'), moveOf(counterspell, 'dst')])
    expect(result.moved).toBe(1)
    expect(result.skipped).toBe(1)

    const src = await fs.readFile(srcPath, 'utf-8')
    const dst = await fs.readFile(dstPath, 'utf-8')
    expect(src).toContain('Lightning Bolt')
    expect(src).not.toContain('Counterspell')
    expect(dst).toContain('Counterspell')
    expect(dst).not.toContain('Lightning Bolt')
  })
})
