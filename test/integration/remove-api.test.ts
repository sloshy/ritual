import { hashOf } from '../helpers/list-save'
import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { execSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getDefaultRitualConfig } from '../../src/config/ritual-config'
import { handleRemoveCommit, type RemoveCommitItem } from '../../src/admin/api/move'
import { handleCollectionLoad } from '../../src/admin/api/collection-load'
import { handleDeckLoad } from '../../src/admin/api/deck-load'
import type {
  CollectionCardsLoadResult,
  DeckCardsLoadResult,
} from '../../src/admin/api/load-results'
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
 * End-to-end coverage for the admin cross-list remove endpoint. The client
 * addresses cards by `{listType, listSlug, name, cardId, copyIndex}`; the handler
 * reconstructs the physical-card key from disk and removes the matching lines.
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

/** One malformed request body the remove endpoint must reject with a 400. */
type InvalidRemoveBody = { label: string; body: unknown }

async function remove(
  removes: unknown[],
): Promise<{ success: boolean; removed: number; skipped: number }> {
  const req = new Request('http://localhost/api/remove/commit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ removes }),
  })
  const resp = await handleRemoveCommit(req)
  return (await resp.json()) as { success: boolean; removed: number; skipped: number }
}

describe('remove API', () => {
  test('an item listed twice is removed once and counted as skipped once', async () => {
    await writeWantedFile(tmpDir, 'wishlist', {
      title: 'Wishlist',
      entries: [{ name: 'Mana Crypt', cardId: 1 }],
    })
    const item = {
      listType: 'wanted',
      listSlug: 'wishlist',
      name: 'Mana Crypt',
      cardId: 1,
      copyIndex: 0,
    }
    expect(await remove([item, item])).toMatchObject({ removed: 1, skipped: 1 })
  })

  test('an item without a cardId is skipped, even for a line the file has not numbered', async () => {
    const filePath = path.join(tmpDir, 'wanted', 'wishlist.md')
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, '# Wishlist\n\n- Mana Crypt\n')
    const item = { listType: 'wanted', listSlug: 'wishlist', name: 'Mana Crypt' }
    expect(await remove([item])).toMatchObject({ removed: 0, skipped: 1 })
    // By the id the load reports, with that load's hash, it is removed.
    const contentHash = await hashOf(filePath)
    expect(await remove([{ ...item, cardId: 1, contentHash }])).toMatchObject({
      removed: 1,
      skipped: 0,
    })
  })

  test('removes cards across two list types in one request', async () => {
    const binderPath = await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [
        { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', finish: 'foil', cardId: 1 },
        { name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 2 },
      ],
    })
    const wishlistPath = await writeWantedFile(tmpDir, 'wishlist', {
      title: 'Wishlist',
      entries: [{ name: 'Mana Crypt', cardId: 1 }],
    })

    const result = await remove([
      {
        listType: 'collection',
        listSlug: 'binder',
        name: 'Lightning Bolt',
        cardId: 1,
        copyIndex: 0,
      },
      { listType: 'wanted', listSlug: 'wishlist', name: 'Mana Crypt', cardId: 1, copyIndex: 0 },
    ])
    expect(result.success).toBe(true)
    expect(result.removed).toBe(2)
    expect(result.skipped).toBe(0)

    const binder = await fs.readFile(binderPath, 'utf-8')
    expect(binder).not.toContain('Lightning Bolt')
    expect(binder).toContain('Sol Ring') // untouched

    expect(await fs.readFile(wishlistPath, 'utf-8')).not.toContain('Mana Crypt')

    // Every source list gets a .changes.md changelog recording the removal,
    // including the wanted list.
    const binderChanges = await fs.readFile(binderPath.replace('.md', '.changes.md'), 'utf-8')
    expect(binderChanges).toContain('Lightning Bolt')
    const wishlistChanges = await fs.readFile(wishlistPath.replace('.md', '.changes.md'), 'utf-8')
    expect(wishlistChanges).toContain('Mana Crypt')
  })

  test('skips a card whose key no longer resolves', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    const result = await remove([
      { listType: 'collection', listSlug: 'binder', name: 'Ghost', cardId: 999, copyIndex: 0 },
    ])
    expect(result.success).toBe(true)
    expect(result.removed).toBe(0)
    expect(result.skipped).toBe(1)
  })

  const invalidBodies: InvalidRemoveBody[] = [
    { label: 'a request whose removes field is not an array', body: { notRemoves: true } },
    {
      label: 'a remove item with an invalid list type',
      body: { removes: [{ listType: 'bogus', listSlug: 'x', name: 'Y' }] },
    },
    {
      label: 'a remove item whose cardId is not a number',
      body: { removes: [{ listType: 'collection', listSlug: 'x', name: 'Y', cardId: 'nope' }] },
    },
  ]

  for (const { label, body } of invalidBodies) {
    test(`rejects ${label}`, async () => {
      const req = new Request('http://localhost/api/remove/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const resp = await handleRemoveCommit(req)
      expect(resp.status).toBe(400)
    })
  }

  test('auto-commits the written files when git auto-commit is enabled', async () => {
    initGitRepo(tmpDir)

    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })

    const base = getDefaultRitualConfig()
    await writeConfig(tmpDir, {
      admin: { ...base.admin, gitEnabled: true, gitAutoCommit: true, gitAutoPush: false },
    })

    const result = await remove([
      { listType: 'collection', listSlug: 'binder', name: 'Sol Ring', cardId: 1, copyIndex: 0 },
    ])
    expect(result.removed).toBe(1)

    const subject = execSync('git log -1 --pretty=%s', { cwd: tmpDir, encoding: 'utf-8' }).trim()
    expect(subject).toBe('Remove 1 card')

    // The changelog written by the removal is part of the auto-commit.
    const committedFiles = execSync('git show --name-only --pretty=format: HEAD', {
      cwd: tmpDir,
      encoding: 'utf-8',
    })
    expect(committedFiles).toContain('collections/binder.changes.md')
  })

  test('refuses a remove item that is not an object', async () => {
    const { status, body } = await callJson<{ messageKey?: string }>(
      handleRemoveCommit,
      'POST',
      '/api/remove/commit',
      { removes: [null] },
    )
    expect(status).toBe(400)
    expect(body.messageKey).toBe('admin.api.move.invalidRemove')
  })
})

/**
 * Card ids are reused after a removal, so an item's `cardId` can come to name a
 * different card when a list changed after the client read it: the mismatch
 * tests write a binder whose `&1` holds Lightning Bolt and remove `&1` as Sol
 * Ring. The comparison is exact, which the case test pins on an unchanged list.
 */
describe('remove API when the cardId now names another card', () => {
  /** A binder item for `&cardId` under `name`. */
  const binderItem = (name: string, cardId: number): RemoveCommitItem => ({
    listType: 'collection',
    listSlug: 'binder',
    name,
    cardId,
    copyIndex: 0,
  })

  test('skips the item and leaves the workspace unchanged', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 }],
    })
    const before = await snapshotTree(tmpDir)

    const result = await remove([binderItem('Sol Ring', 1)])
    expect(result.removed).toBe(0)
    expect(result.skipped).toBe(1)
    expect(await snapshotTree(tmpDir)).toEqual(before)
  })

  test('compares the name exactly, case included', async () => {
    await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
    })
    const before = await snapshotTree(tmpDir)

    const result = await remove([binderItem('sol ring', 1)])
    expect(result.removed).toBe(0)
    expect(result.skipped).toBe(1)
    expect(await snapshotTree(tmpDir)).toEqual(before)
  })

  test('applies the rest of the batch', async () => {
    const binderPath = await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [
        { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
        { name: 'Counterspell', set: 'lea', collectorNumber: '54', cardId: 2 },
      ],
    })

    // The mismatched item goes first, so a skip that stopped the batch would
    // leave Counterspell behind.
    const result = await remove([binderItem('Sol Ring', 1), binderItem('Counterspell', 2)])
    expect(result.removed).toBe(1)
    expect(result.skipped).toBe(1)

    const binder = await fs.readFile(binderPath, 'utf-8')
    expect(binder).toContain('Lightning Bolt')
    expect(binder).not.toContain('Counterspell')
  })
})

/**
 * The admin's "Remove all selected" sends the name and id its load routes
 * reported, and the route refuses a name that differs by one character from the
 * line's. These read a list through the load route and hand the entry straight
 * back, with a double-faced name, the kind a load might be tempted to normalize.
 */
describe('remove API with the names the load routes report', () => {
  const FABLE = 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki'

  test('a collection entry resolves under its loaded name and id', async () => {
    const binderPath = await writeCollectionFile(tmpDir, 'binder', {
      title: 'Binder',
      entries: [
        { name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 },
        { name: FABLE, set: 'neo', collectorNumber: '141', cardId: 2 },
      ],
    })
    const { body } = await callJson<CollectionCardsLoadResult>(
      handleCollectionLoad,
      'GET',
      '/api/collection/binder?view=cards',
    )
    const entry = body.entries.find((e) => e.cardId === 2)
    if (!entry) throw new Error('the loaded binder has no &2')

    const result = await remove([
      { listType: 'collection', listSlug: 'binder', name: entry.name, cardId: entry.cardId },
    ])
    expect(result.removed).toBe(1)
    expect(result.skipped).toBe(0)
    const binder = await fs.readFile(binderPath, 'utf-8')
    expect(binder).not.toContain('Fable')
    expect(binder).toContain('Sol Ring')
  })

  test('a deck copy resolves under its loaded name, id and copy index', async () => {
    const deckPath = await writeDeckFile(tmpDir, 'my-deck', {
      name: 'My Deck',
      cards: [
        { quantity: 1, name: 'Sol Ring', cardId: 1 },
        { quantity: 2, name: FABLE, set: 'neo', collectorNumber: '141', cardId: 2 },
      ],
    })
    const { body } = await callJson<DeckCardsLoadResult>(
      handleDeckLoad,
      'GET',
      '/api/deck/my-deck?view=cards',
    )
    const card = body.deck.sections.flatMap((s) => s.cards).find((c) => c.cardId === 2)
    if (!card) throw new Error('the loaded deck has no &2')

    const result = await remove([
      { listType: 'deck', listSlug: 'my-deck', name: card.name, cardId: card.cardId, copyIndex: 1 },
    ])
    expect(result.removed).toBe(1)
    expect(result.skipped).toBe(0)
    expect(await fs.readFile(deckPath, 'utf-8')).toContain(`1 ${FABLE}`)
  })
})
