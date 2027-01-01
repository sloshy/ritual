import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { handleArtSave, type CardArtSaveResponse } from '../../src/admin/api/art'
import { handleCardIndex, type CardIndexResponse } from '../../src/admin/api/card-index'
import { handleCollectionLoad } from '../../src/admin/api/collection-load'
import { handleDeckLoad } from '../../src/admin/api/deck-load'
import type { DeckCardsLoadResult, FlatCardsLoadResult } from '../../src/admin/api/load-results'
import { handleMetadataSave, type MetadataResponse } from '../../src/admin/api/metadata'
import {
  handleMoveCommit,
  handleRemoveCommit,
  handleSelectedMove,
  type MoveCommitResponse,
  type RemoveCommitResponse,
} from '../../src/admin/api/move'
import { handleWantedListLoad } from '../../src/admin/api/wanted-load'
import type { MovePhysicalCard } from '../../src/card/card-index-types'
import { createRemoveChange, createSetNoteChange } from '../../src/changes/change-event'
import { hashPath } from '../../src/changes/content-hash'
import { artSidecarPath } from '../../src/list/card-art'
import type { FlatLoadEntry } from '../../src/admin/api/list-load'
import { loadCollectionSource } from '../../src/site-build/collection'
import { loadPriceListInputs } from '../../src/pricing/price-report'
import { loadDeckSource } from '../../src/site-build/deck'
import { loadWantedSource } from '../../src/site-build/wanted'
import { bindWorkspace, snapshotTree, type BoundWorkspace } from '../helpers/workspace'
import { hashOf, saveList } from '../helpers/list-save'
import { callJson, type JsonCall } from './helpers/request'

/**
 * A list edited by hand while the server runs holds lines with no `&N`, or two
 * with the same one. Every read answers each line with the number a save will
 * give it, and only a write puts that number in the file. The numbering itself
 * is unit-tested in test/unit/ensure-card-ids.test.ts.
 */

let ws: BoundWorkspace

beforeEach(async () => {
  ws = await bindWorkspace({ config: false })
})

afterEach(async () => {
  await ws.dispose()
})

async function write(relative: string, content: string): Promise<string> {
  const filePath = path.join(ws.dir, relative)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content)
  return filePath
}

const read = (filePath: string): Promise<string> => fs.readFile(filePath, 'utf-8')

const DECK = '---\nname: Burn\n---\n\n## Main\n\n1 Sol Ring &3\n2 Island\n1 Forest &3\n'
const COLLECTION =
  '# Binder\n\n- Sol Ring (LEA:270) &2\n- 3 Island (LEA:288)\n- Forest (LEA:294) &2\n'
const WANTED = '# Wants\n\n- Sol Ring\n- Mox Ruby &1\n'

type Numbered = [name: string, cardId: number | undefined]

async function loadDeck(): Promise<DeckCardsLoadResult> {
  const { body } = await callJson<DeckCardsLoadResult>(
    handleDeckLoad,
    'GET',
    '/api/deck/burn?view=cards',
  )
  return body
}

const numberedDeck = (body: DeckCardsLoadResult): Numbered[] =>
  body.deck.sections.flatMap((s) => s.cards.map((c): Numbered => [c.name, c.cardId]))

const numberedEntries = (body: FlatCardsLoadResult<FlatLoadEntry>): Numbered[] =>
  body.entries.map((e): Numbered => [e.name, e.cardId])

async function index(): Promise<CardIndexResponse> {
  const { body } = await callJson<CardIndexResponse>(handleCardIndex, 'GET', '/api/card-index')
  return body
}

describe('loading a list with unnumbered lines', () => {
  test('every line answers with an id of its own, and nothing is written', async () => {
    await write('decks/burn.md', DECK)
    await write('collections/binder.md', COLLECTION)
    await write('wanted/wants.md', WANTED)
    const before = await snapshotTree(ws.dir)

    expect(numberedDeck(await loadDeck())).toEqual([
      ['Sol Ring', 3],
      ['Island', 1],
      ['Forest', 2],
    ])
    const collection = await callJson<FlatCardsLoadResult<FlatLoadEntry>>(
      handleCollectionLoad,
      'GET',
      '/api/collection/binder?view=cards',
    )
    expect(numberedEntries(collection.body)).toEqual([
      ['Sol Ring', 2],
      ['Island', 1],
      ['Island', 3],
      ['Island', 4],
      ['Forest', 5],
    ])
    const wanted = await callJson<FlatCardsLoadResult<FlatLoadEntry>>(
      handleWantedListLoad,
      'GET',
      '/api/wanted/wants?view=cards',
    )
    expect(numberedEntries(wanted.body)).toEqual([
      ['Sol Ring', 2],
      ['Mox Ruby', 1],
    ])
    const site = await loadDeckSource(path.join(ws.dir, 'decks'), 'burn')
    if (typeof site === 'string') throw new Error(site)
    expect(site.data.sections.flatMap((s) => s.cards.map((c) => c.cardId))).toEqual([3, 1, 2])
    const siteCollection = await loadCollectionSource(path.join(ws.dir, 'collections'), 'binder')
    if (typeof siteCollection === 'string') throw new Error(siteCollection)
    expect(siteCollection.entries.map((e) => e.cardId)).toEqual([2, 1, 3, 4, 5])
    const siteWanted = await loadWantedSource(path.join(ws.dir, 'wanted'), 'wants')
    if (typeof siteWanted === 'string') throw new Error(siteWanted)
    expect(siteWanted.entries.map((e) => e.cardId)).toEqual([2, 1])

    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a save edits the lines the load numbered, and writes their ids', async () => {
    const deckPath = await write('decks/burn.md', DECK)
    const { contentHash } = await loadDeck()

    const response = await saveList(
      'deck',
      'burn',
      deckPath,
      [
        createSetNoteChange('Forest', { note: 'hand added', cardId: 2 }),
        createRemoveChange('Island', { cardId: 1 }),
      ],
      { contentHash },
    )

    expect(response.status).toBe(200)
    const saved = await read(deckPath)
    expect(saved).toContain('1 Sol Ring &3')
    expect(saved).toContain('1 Island &1')
    expect(saved).toContain('1 Forest {hand added} &2')
  })

  test('a save of a collection edits one copy of a quantity line', async () => {
    const binderPath = await write('collections/binder.md', COLLECTION)
    const response = await saveList('collection', 'binder', binderPath, [
      createSetNoteChange('Island', { note: 'mine', cardId: 3 }),
      createSetNoteChange('Forest', { note: 'also mine', cardId: 5 }),
    ])
    expect(response.status).toBe(200)
    const lines = (await read(binderPath)).split('\n').filter((line) => line.startsWith('- '))
    expect(lines).toEqual([
      '- Sol Ring (LEA:270) &2',
      '- Island (LEA:288) &1',
      '- Island (LEA:288) {mine} &3',
      '- Island (LEA:288) &4',
      '- Forest (LEA:294) {also mine} &5',
    ])
  })

  test('warnings name the lines of the file as written', async () => {
    await write('collections/binder.md', '# Binder\n\n- 3 Island (LEA:288)\n- Sol Ring\n')
    const { body } = await callJson<FlatCardsLoadResult<FlatLoadEntry>>(
      handleCollectionLoad,
      'GET',
      '/api/collection/binder?view=cards',
    )
    expect(body.warnings).toHaveLength(1)
    expect(body.warnings[0]?.messageParams).toMatchObject({ line: 4 })
  })
})

describe('the card index', () => {
  const keysOf = (cards: readonly MovePhysicalCard[]): string[] => cards.map((c) => c.key)

  async function moveOne(card: MovePhysicalCard): Promise<MoveCommitResponse> {
    const { body } = await callJson<MoveCommitResponse>(
      handleMoveCommit,
      'POST',
      '/api/move/commit',
      {
        moves: [
          {
            cardKey: card.key,
            name: card.name,
            contentHash: card.contentHash,
            toListType: 'collection',
            toSlug: 'dest',
          },
        ],
      },
    )
    return body
  }

  test('copies of unnumbered lines have keys of their own, and a move takes the one it names', async () => {
    const deckPath = await write(
      'decks/burn.md',
      '---\nname: Burn\n---\n\n## Main\n\n1 Island (LEA:288)\n\n## Sideboard\n\n1 Island (LEA:288)\n',
    )
    const binderPath = await write('collections/binder.md', COLLECTION)
    const destPath = await write('collections/dest.md', '# Dest\n')

    const { cards } = await index()
    expect(new Set(keysOf(cards)).size).toBe(cards.length)
    expect(cards).toHaveLength(7)

    const side = cards.find((c) => c.listType === 'deck' && c.section === 'Sideboard')
    expect((await moveOne(side!)).moved).toBe(1)
    const deck = await read(deckPath)
    expect(deck.slice(deck.indexOf('## Main'))).toContain('Island')
    expect(deck.slice(deck.indexOf('## Sideboard'))).not.toContain('Island')

    const island = cards.find((c) => c.listSlug === 'binder' && c.cardId === 3)
    expect((await moveOne(island!)).moved).toBe(1)
    // One of the three copies the line stood for, not the whole line.
    expect((await read(binderPath)).match(/Island/g)).toHaveLength(2)
    expect((await read(destPath)).match(/Island/g)).toHaveLength(2)
  })

  test('a card on an unnumbered line is left alone once its file has changed', async () => {
    const binderPath = await write(
      'collections/binder.md',
      '# Binder\n\n- Sol Ring (LEA:270) &1\n- Island (LEA:288) [foil]\n- Island (LEA:288)\n',
    )
    await write('collections/dest.md', '# Dest\n')
    const { cards } = await index()
    const [numbered, foil] = cards
    expect(numbered).not.toHaveProperty('contentHash')
    expect(foil).toMatchObject({ cardId: 2, finish: 'foil', contentHash: await hashOf(binderPath) })

    // The foil goes, so its number now means the other Island.
    const edited = '# Binder\n\n- Sol Ring (LEA:270) &1\n- Island (LEA:288)\n'
    await write('collections/binder.md', edited)
    const moved = await moveOne(foil!)
    expect(moved).toMatchObject({ moved: 0, skipped: 1 })
    expect(moved.warnings.join('\n')).toContain('Island')

    const remove = async (contentHash?: string): Promise<RemoveCommitResponse> => {
      const { body } = await callJson<RemoveCommitResponse>(
        handleRemoveCommit,
        'POST',
        '/api/remove/commit',
        {
          removes: [
            { listType: 'collection', listSlug: 'binder', name: 'Island', cardId: 2, contentHash },
          ],
        },
      )
      return body
    }
    expect(await remove(foil!.contentHash)).toMatchObject({ removed: 0, skipped: 1 })
    expect(await remove()).toMatchObject({ removed: 0, skipped: 1 })
    expect(await read(binderPath)).toBe(edited)

    // Nor once a save has written the number for the other copy.
    await saveList('collection', 'binder', binderPath, [
      { action: 'set-note', cardName: 'Sol Ring', cardId: 1, note: 'x' },
    ])
    const numberedFile = await read(binderPath)
    expect(numberedFile).toContain('Island (LEA:288) &2')
    expect(await remove(foil!.contentHash)).toMatchObject({ removed: 0, skipped: 1 })
    expect(await read(binderPath)).toBe(numberedFile)

    const select = (contentHash: unknown): Promise<JsonCall<MoveCommitResponse>> =>
      callJson<MoveCommitResponse>(handleSelectedMove, 'POST', '/api/move/selected', {
        moves: [
          {
            listType: 'collection',
            listSlug: 'binder',
            name: 'Island',
            cardId: 2,
            contentHash,
            toListType: 'collection',
            toSlug: 'dest',
          },
        ],
      })
    expect((await select(foil!.contentHash)).body).toMatchObject({ moved: 0, skipped: 1 })
    expect((await select(7)).status).toBe(400)

    // A card the file numbers itself needs no version.
    expect((await moveOne(numbered!)).moved).toBe(1)
    expect((await remove()).removed).toBe(1)
  })

  test('every view and list type names its unnumbered lines, a narrowed one only its own', async () => {
    const binderPath = await write('collections/binder.md', COLLECTION)
    await write('wanted/wants.md', WANTED)
    const contentHash = await hashOf(binderPath)
    const binder = async (query: string): Promise<FlatCardsLoadResult<FlatLoadEntry>> =>
      (
        await callJson<FlatCardsLoadResult<FlatLoadEntry>>(
          handleCollectionLoad,
          'GET',
          `/api/collection/binder${query}`,
        )
      ).body
    // Three Islands without an id, and the Forest repeating the Sol Ring's.
    expect((await binder('?view=cards')).unnumbered).toEqual({
      contentHash,
      cardIds: [1, 3, 4, 5],
    })
    const narrowed = await binder('?view=cards&nameContains=forest')
    expect(narrowed.unnumbered).toEqual({ contentHash, cardIds: [5] })
    expect(narrowed.contentHash).toBeUndefined()
    const { body: wants } = await callJson<FlatCardsLoadResult<FlatLoadEntry>>(
      handleWantedListLoad,
      'GET',
      '/api/wanted/wants?view=cards',
    )
    expect(wants.unnumbered?.cardIds).toEqual([2])
  })

  test('a load names its unnumbered lines, and a move with that version takes one', async () => {
    await write('decks/burn.md', DECK)
    await write('collections/dest.md', '# Dest\n')
    const loaded = await loadDeck()
    // The Island has no id and the Forest repeats the Sol Ring's.
    expect(loaded.unnumbered).toEqual({ contentHash: loaded.contentHash!, cardIds: [1, 2] })
    const { body } = await callJson<MoveCommitResponse>(
      handleSelectedMove,
      'POST',
      '/api/move/selected',
      {
        moves: [
          {
            listType: 'deck',
            listSlug: 'burn',
            name: 'Forest',
            cardId: 2,
            copyIndex: 0,
            contentHash: loaded.unnumbered?.contentHash,
            toListType: 'collection',
            toSlug: 'dest',
            set: 'lea',
            collectorNumber: '294',
          },
        ],
      },
    )
    expect(body).toMatchObject({ moved: 1, skipped: 0 })
    expect((await loadDeck()).unnumbered).toBeUndefined()
  })

  test('a quantity line whose labels cannot be read gives up no copy, and no other line in its place', async () => {
    const content =
      '# Binder\n\n- 3 Island (LEA:288) [sale,keep]\n- Island (LEA:288) [foil] {signed} &4\n'
    await write('collections/binder.md', content)
    await write('collections/dest.md', '# Dest\n')
    const before = await snapshotTree(ws.dir)

    const { cards } = await index()
    expect(new Set(keysOf(cards)).size).toBe(4)
    for (const card of cards.filter((c) => c.cardId !== 4)) {
      expect(await moveOne(card)).toMatchObject({ moved: 0, skipped: 1 })
    }
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a line whose labels cannot be read takes no part in a removal either', async () => {
    const filePath = await write(
      'collections/binder.md',
      '# Binder\n\n- 3 Island (LEA:288) [sale,keep]\n',
    )
    const contentHash = await hashOf(filePath)
    const before = await snapshotTree(ws.dir)
    const { body } = await callJson<RemoveCommitResponse>(
      handleRemoveCommit,
      'POST',
      '/api/remove/commit',
      {
        removes: [
          { listType: 'collection', listSlug: 'binder', name: 'Island', cardId: 1, contentHash },
        ],
      },
    )
    expect(body).toMatchObject({ removed: 0, skipped: 1 })
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('a repeated id before labels that cannot be read is replaced, and a moved card avoids it', async () => {
    const destPath = await write(
      'collections/dest.md',
      '# Dest\n\n- Sol Ring (LEA:270) &1\n- Forest (LEA:294) &1 [sale,keep]\n',
    )
    await write('collections/binder.md', '# Binder\n\n- Mox Ruby (LEA:265) &1\n')
    const { cards } = await index()
    const inDest = cards.filter((c) => c.listSlug === 'dest')
    expect(inDest.map((c) => [c.name, c.cardId])).toEqual([
      ['Sol Ring', 1],
      ['Forest', 2],
    ])

    const mox = cards.find((c) => c.name === 'Mox Ruby')
    expect((await moveOne(mox!)).moved).toBe(1)
    expect(await read(destPath)).toContain('- Mox Ruby (LEA:265) &3')
  })

  test('an id written before labels that cannot be read is not handed to another line', async () => {
    await write(
      'decks/burn.md',
      '---\nname: Burn\n---\n\n## Main\n\n1 Forest &1 [sale,keep]\n1 Sol Ring\n',
    )
    const { cards } = await index()
    expect(new Set(keysOf(cards)).size).toBe(2)
  })
})

describe('filing something under a number only the load gave', () => {
  const ART = { url: 'https://example.com/island.png' }

  function putArt(cardId: number, contentHash?: string): Promise<JsonCall<CardArtSaveResponse>> {
    return callJson(handleArtSave, 'PUT', '/api/art/deck/burn', { cardId, art: ART, contentHash })
  }

  function putCover(card: number, contentHash?: string): Promise<JsonCall<MetadataResponse>> {
    const body = { image: { card }, contentHash }
    return callJson(handleMetadataSave, 'PUT', '/api/metadata/deck/burn', body)
  }

  test('custom art writes the number first, once, and reports the new hash', async () => {
    const deckPath = await write('decks/burn.md', DECK)
    const previousContentHash = await hashOf(deckPath)

    const { status, body } = await putArt(1, previousContentHash)

    expect(status).toBe(200)
    expect(await read(deckPath)).toContain('2 Island &1')
    expect(JSON.parse(await read(artSidecarPath(deckPath)))).toEqual({ '1': ART })
    expect(body.listNumbered).toEqual({ previousContentHash, contentHash: await hashOf(deckPath) })
    // The hand edit is still unrecorded, so `detect-changes` must still find it.
    expect(await Bun.file(hashPath(deckPath)).exists()).toBeFalse()

    // Written by now, so neither the hash nor another write is needed.
    expect((await putArt(2)).body).toMatchObject({ success: true })
    expect((await putArt(2)).body.listNumbered).toBeUndefined()
  })

  test('a file Ritual had recorded stays recorded', async () => {
    const deckPath = await write('decks/burn.md', DECK)
    await fs.writeFile(hashPath(deckPath), `${await hashOf(deckPath)}\n`)
    expect((await putArt(1, await hashOf(deckPath))).status).toBe(200)
    expect((await read(hashPath(deckPath))).trim()).toBe(await hashOf(deckPath))
  })

  test('a file changed since the load is refused, and so is a request that names no load', async () => {
    const deckPath = await write('decks/burn.md', '---\nname: Burn\n---\n\n## Main\n\n1 Island\n')
    const loaded = await hashOf(deckPath)
    // Card 1 was the Island. In the file as it is now, it would be the Mox.
    await write('decks/burn.md', '---\nname: Burn\n---\n\n## Main\n\n1 Mox Ruby\n1 Island\n')
    const before = await snapshotTree(ws.dir)

    expect((await putArt(1, loaded)).status).toBe(409)
    expect((await putCover(1, loaded)).status).toBe(409)
    for (const { status, body } of [await putArt(1), await putCover(1)]) {
      expect(status).toBe(400)
      expect(body).toMatchObject({ messageKey: 'admin.api.list.cardNotNumbered' })
    }
    expect(await snapshotTree(ws.dir)).toEqual(before)
  })

  test('art is refused over a changed file even once its lines are numbered', async () => {
    const deckPath = await write('decks/burn.md', '---\nname: Burn\n---\n\n## Main\n\n1 Island\n')
    const loaded = await hashOf(deckPath)
    await write('decks/burn.md', '---\nname: Burn\n---\n\n## Main\n\n1 Mox Ruby &1\n1 Island &2\n')
    expect((await putArt(1, loaded)).status).toBe(409)
    expect(await Bun.file(artSidecarPath(deckPath)).exists()).toBeFalse()
  })

  test('an id only an unreadable line carries names no card', async () => {
    const deckPath = await write('decks/burn.md', `${DECK}\nprose &9\n`)
    expect((await putArt(9, await hashOf(deckPath))).status).toBe(400)
  })

  test('a cover image writes the number with it', async () => {
    const deckPath = await write('decks/burn.md', DECK)
    const { status, body } = await putCover(1, await hashOf(deckPath))
    expect(status).toBe(200)
    const saved = await read(deckPath)
    expect(saved).toContain('2 Island &1')
    expect(saved).toContain('card: 1')
    expect(body).toMatchObject({ contentHash: await hashOf(deckPath) })
  })
})

describe('price and sell inputs', () => {
  test('name each line by the id the load does, art included', async () => {
    const binderPath = await write('collections/binder.md', COLLECTION)
    await fs.writeFile(
      artSidecarPath(binderPath),
      JSON.stringify({ '2': { url: 'https://example.com/ring.png' } }),
    )
    const { inputs } = await loadPriceListInputs('collection')
    expect(inputs[0]?.entries.map((e) => [e.name, e.cardId, e.hasCustomArt === true])).toEqual([
      ['Sol Ring', 2, true],
      ['Island', 1, false],
      ['Island', 3, false],
      ['Island', 4, false],
      ['Forest', 5, false],
    ])
  })
})
