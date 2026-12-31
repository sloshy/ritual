import prompts from 'prompts'
import { stubTty } from '../test-utils'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { registerDeckSyncCommand } from '../../src/commands/deck-sync'
import { MemoryLogger, resetLogger, setLogger } from '../../src/util/logger'
import {
  SEARCH_URL,
  signIn,
  stubArchidekt,
  TEST_ACCOUNT,
  type StubbedRequest,
  type StubRoute,
} from './helpers/archidekt'
import {
  bindWorkspace,
  writeDeckFile,
  writeLoginFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { captureStream } from '../helpers/capture'
import { runInProcess } from '../helpers/cli'
import type { Card } from '../../src/card/card'
import type { DeckSection } from '../../src/list/deck'
import type { ArchidektCardModifier } from '../../src/importers/archidekt-types'
import { loadCardArt, saveCardArt, type CardArtRef } from '../../src/list/card-art'
import { parseChangelog } from '../../src/changes/changelog-parser'
import type { ChangeEvent } from '../../src/changes/change-event'
import { runDeckSync as runEngine, type DeckSyncReport } from '../../src/deck-sync/engine'
import type { SyncMessage } from '../../src/sync/message'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/**
 * End-to-end coverage for the `deck-sync` behaviors only the command and engine
 * together can be wrong about: linking a deck, the read-only status view, the
 * push-side divergence guard, and which decks get a fresh `lastSynced`. The
 * diffing and the divergence comparison itself are unit-tested
 * (`test/unit/deck-sync.test.ts`, `test/unit/deck-sync-link.test.ts`).
 *
 * Nothing here touches the network: every Archidekt endpoint is served by a
 * stubbed `fetch` that rejects any URL a test did not route.
 */

const DECK_ID = '123456'
const VERBOSE_HINT = 'Run with --verbose to list the cards being synced.'
const DECK_URL = `https://archidekt.com/api/decks/${DECK_ID}/`
const OWN_DECKS_URL = 'https://archidekt.com/api/decks/curated/self/'
const MODIFY_URL = `https://archidekt.com/api/decks/${DECK_ID}/modifyCards/v2/`

let ws: BoundWorkspace
let dir: string
let restoreFetch: (() => void) | undefined
let logger: MemoryLogger
let sent: StubbedRequest[]

function stubFetch(routes: Record<string, StubRoute>): void {
  const stubbed = stubArchidekt(routes)
  sent = stubbed.sent
  // Only the first install's restore puts the real `fetch` back; a later
  // re-stub in the same test captured this stub, not the original.
  restoreFetch ??= stubbed.restore
}

// A pull may ask where new copies of a noted card go, which needs a terminal.
stubTty({ stdin: true, stdout: true })

/** Run the command in-process and return the exit code it set. */
async function runDeckSync(args: string[]): Promise<number> {
  return runInProcess(registerDeckSyncCommand, ['deck-sync', ...args])
}

function logged(): string {
  return logger.entries.map((entry) => entry.args.map((arg) => String(arg)).join(' ')).join('\n')
}

/** The modifyCards bodies a run sent, flattened to their card entries. */
function pushedEntries(): unknown[] {
  return sent
    .filter((request) => request.url.startsWith(MODIFY_URL))
    .flatMap((request) => (request.body as { cards: unknown[] }).cards)
}

/** Whether the run sent any modifyCards request at all. */
function pushedToArchidekt(): boolean {
  return sent.some((request) => request.url.startsWith(MODIFY_URL))
}

/** What the remote Sol Ring entry may vary in, for the printing-sync tests. */
type RemoteSolRing = {
  modifier?: ArchidektCardModifier
  options?: ArchidektCardModifier[]
}

/** One raw deck-card entry of the stubbed remote deck. */
function remoteEntry(
  relationId: number,
  name: string,
  quantity: number,
  printing: { set: string; collectorNumber: string; cardId: number },
  solRing: RemoteSolRing = {},
): unknown {
  return {
    id: relationId,
    quantity,
    modifier: solRing.modifier ?? 'Normal',
    categories: ['Artifact'],
    companion: false,
    flippedDefault: false,
    label: ',#656565',
    customCmc: null,
    card: {
      id: printing.cardId,
      uid: `uid-${relationId}`,
      collectorNumber: printing.collectorNumber,
      options: solRing.options ?? ['Normal'],
      oracleCard: { id: relationId * 100, name, defaultCategory: 'Artifact' },
      edition: { editioncode: printing.set },
    },
  }
}

const SOL_RING_PRINTING = { set: 'c21', collectorNumber: '240', cardId: 501 }

/**
 * A local body that differs from {@link remoteDeck} by one copy — something to
 * push that empties nothing (an empty local deck is refused, see the
 * remove-everything tests).
 */
const TWO_SOL_RINGS: Card[] = [{ quantity: 2, name: 'Sol Ring' }]

/** The raw deck payload a push reads, holding one Sol Ring (C21:240) plus `extraCards`. */
function remoteDeck(
  updatedAt: string,
  solRing: RemoteSolRing = {},
  extraCards: unknown[] = [],
): unknown {
  return {
    id: Number(DECK_ID),
    name: 'Winota Stax',
    owner: { id: TEST_ACCOUNT.id, username: TEST_ACCOUNT.username },
    categories: [],
    updatedAt,
    cards: [remoteEntry(11, 'Sol Ring', 1, SOL_RING_PRINTING, solRing), ...extraCards],
  }
}

/** Routes for a push against a remote deck last updated at `updatedAt`. */
function pushRoutes(
  updatedAt: string,
  solRing: RemoteSolRing = {},
  extraCards: unknown[] = [],
): Record<string, StubRoute> {
  return {
    [OWN_DECKS_URL]: () =>
      Response.json({ results: [{ id: Number(DECK_ID), name: 'Winota Stax' }], next: null }),
    [MODIFY_URL]: () => Response.json({ success: true }),
    [DECK_URL]: () => Response.json(remoteDeck(updatedAt, solRing, extraCards)),
  }
}

/** The two stamps a deck's sync state is written with; see {@link writeLinkedDeck}. */
type SyncedStamps = { lastSynced?: string; sourceUpdatedAt?: string }

/**
 * A deck file linked to Archidekt, holding the given cards — either a lone
 * `## Main` (an array) or explicit sections.
 *
 * `synced` stamps both sync keys: `lastSynced` (the local clock, for display)
 * and `sourceUpdatedAt` (the remote's own `updatedAt`, which is the only thing
 * the divergence guard compares). Omitted, the deck has never synced.
 */
async function writeLinkedDeck(
  body: Card[] | DeckSection[],
  synced?: SyncedStamps,
): Promise<string> {
  const sectioned = body.length > 0 && 'cards' in body[0]!
  return writeDeckFile(dir, 'winota-stax', {
    name: 'Winota Stax',
    frontMatter: {
      sourceId: DECK_ID,
      sourceUrl: `https://archidekt.com/decks/${DECK_ID}`,
      ...(synced?.lastSynced === undefined ? {} : { lastSynced: synced.lastSynced }),
      ...(synced?.sourceUpdatedAt === undefined ? {} : { sourceUpdatedAt: synced.sourceUpdatedAt }),
    },
    ...(sectioned
      ? { sections: body as DeckSection[] }
      : { cards: (body as Card[]).map((card) => ({ ...card })) }),
  })
}

async function readDeck(): Promise<string> {
  return fs.readFile(path.join(dir, 'decks', 'winota-stax.md'), 'utf-8')
}

beforeEach(async () => {
  ws = await bindWorkspace({ init: true })
  dir = ws.dir
  stubFetch({})
  logger = new MemoryLogger()
  setLogger(logger)
  await signIn(dir, { ...TEST_ACCOUNT })
})

afterEach(async () => {
  restoreFetch?.()
  restoreFetch = undefined
  resetLogger()
  await ws.dispose()
})

describe('deck-sync link (Integration)', () => {
  test('writes the Archidekt link and leaves the deck body byte-identical', async () => {
    // A hand-written body with prose and a fenced block: linking touches front
    // matter only, so every one of those bytes must survive.
    const filePath = path.join(dir, 'decks', 'alpha-deck.md')
    const original = [
      '# Alpha Deck',
      '',
      'Some prose about the deck.',
      '',
      '```',
      '4 Not A Card Line',
      '```',
      '',
      '## Main',
      '1 Sol Ring &1',
      '',
    ].join('\n')
    await fs.mkdir(path.join(dir, 'decks'), { recursive: true })
    await fs.writeFile(filePath, original)

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['link', 'Alpha Deck', 'https://archidekt.com/decks/777/x'])
    })

    expect(exitCode).toBe(0)
    const updated = await fs.readFile(filePath, 'utf-8')
    expect(updated).toContain("sourceId: '777'")
    expect(updated).toContain("sourceUrl: 'https://archidekt.com/decks/777'")
    // Everything after the front matter is untouched, fenced block included.
    expect(updated.slice(updated.indexOf('\nSome prose'))).toBe(
      original.slice(original.indexOf('\nSome prose')),
    )
    expect(stdout).toContain('Linked "Alpha Deck" to https://archidekt.com/decks/777')
  })

  test('a dry run reports the link without writing the file', async () => {
    const filePath = await writeDeckFile(dir, 'alpha-deck', {
      name: 'Alpha Deck',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })
    const before = await fs.readFile(filePath, 'utf-8')

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync([
        'link',
        'Alpha Deck',
        'https://archidekt.com/decks/777',
        '--dry-run',
      ])
    })

    expect(exitCode).toBe(0)
    expect(await fs.readFile(filePath, 'utf-8')).toBe(before)
    expect(stdout).toContain('[dry-run] Would link')
  })

  test('a non-Archidekt URL is a usage error and writes nothing', async () => {
    const filePath = await writeDeckFile(dir, 'alpha-deck', {
      name: 'Alpha Deck',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })
    const before = await fs.readFile(filePath, 'utf-8')

    expect(await runDeckSync(['link', 'Alpha Deck', 'https://moxfield.com/decks/abc'])).toBe(2)
    expect(await fs.readFile(filePath, 'utf-8')).toBe(before)
  })

  test('an unknown deck is a not-found', async () => {
    expect(await runDeckSync(['link', 'No Such Deck', 'https://archidekt.com/decks/1'])).toBe(3)
  })

  test('a name two decks answer to is a usage error, not a guess', async () => {
    await writeDeckFile(dir, 'twin-alpha', {
      name: 'Twin Alpha',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })
    await writeDeckFile(dir, 'twin-beta', {
      name: 'Twin Beta',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })

    expect(await runDeckSync(['link', 'Twin', 'https://archidekt.com/decks/1'])).toBe(2)
  })

  test('re-linking reports the link it replaced', async () => {
    await writeDeckFile(dir, 'alpha-deck', {
      name: 'Alpha Deck',
      frontMatter: {
        sourceId: '111',
        sourceUrl: 'https://archidekt.com/decks/111',
      },
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })

    const stdout = await captureStream('stdout', async () => {
      expect(await runDeckSync(['link', 'Alpha Deck', 'https://archidekt.com/decks/222'])).toBe(0)
    })

    expect(stdout).toContain('It was linked to https://archidekt.com/decks/111.')
    const updated = await fs.readFile(path.join(dir, 'decks', 'alpha-deck.md'), 'utf-8')
    expect(updated).toContain("sourceId: '222'")
    expect(updated).not.toContain('111')
  })

  test('--output json emits the result, and --quiet says nothing', async () => {
    await writeDeckFile(dir, 'alpha-deck', {
      name: 'Alpha Deck',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })

    const json = await captureStream('stdout', async () => {
      expect(
        await runDeckSync([
          'link',
          'Alpha Deck',
          'https://archidekt.com/decks/333',
          '--output',
          'json',
        ]),
      ).toBe(0)
    })
    expect(JSON.parse(json)).toMatchObject({
      slug: 'alpha-deck',
      name: 'Alpha Deck',
      sourceId: '333',
      previous: null,
      dryRun: false,
    })

    const quiet = await captureStream('stdout', async () => {
      expect(
        await runDeckSync(['link', 'Alpha Deck', 'https://archidekt.com/decks/444', '--quiet']),
      ).toBe(0)
    })
    expect(quiet).toBe('')
  })

  test('linking an unrecorded hand edit keeps its stale sidecar', async () => {
    // Linking writes front matter only; stamping the sidecar would make
    // `detect-changes` treat the hand-added card line as already recorded.
    const filePath = path.join(dir, 'decks', 'alpha-deck.md')
    await fs.mkdir(path.join(dir, 'decks'), { recursive: true })
    await fs.writeFile(filePath, '---\nname: Alpha Deck\n---\n\n## Main\n1 Sol Ring &1\n')

    expect(await runDeckSync(['link', 'Alpha Deck', 'https://archidekt.com/decks/555'])).toBe(0)

    expect(await Bun.file(`${filePath}.sha256`).exists()).toBe(false)
  })
})

describe('deck-sync status (Integration)', () => {
  test('reports linked decks and their last sync as JSON, touching no network', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], {
      lastSynced: '2026-08-01T00:00:00.000Z',
    })
    await writeDeckFile(dir, 'local-only', {
      name: 'Local Only',
      cards: [{ quantity: 1, name: 'Sol Ring' }],
    })

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['status', '--output', 'json'])
    })
    expect(exitCode).toBe(0)

    const payload = JSON.parse(stdout) as {
      decks: { name: string; sourceUrl: string; lastSynced: string | null }[]
      collection: unknown
    }
    // Only the Archidekt-linked deck appears; the local-only deck is not
    // syncable and the collection has never synced in this workspace.
    expect(payload.decks).toHaveLength(1)
    expect(payload.decks[0]!.name).toBe('Winota Stax')
    expect(payload.decks[0]!.lastSynced).toBe('2026-08-01T00:00:00.000Z')
    expect(payload.collection).toBeNull()
    expect(sent).toEqual([])
  })

  test('--output ndjson emits one tagged row per thing', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], {
      lastSynced: '2026-08-01T00:00:00.000Z',
    })
    await writeLoginFile(
      dir,
      'collection-sync.json',
      JSON.stringify({ lastSynced: '2026-07-30T00:00:00.000Z', userId: 42, username: 'tester' }),
    )

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['status', '--output', 'ndjson'])
    })
    expect(exitCode).toBe(0)

    const rows = stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(rows).toEqual([
      {
        kind: 'deck',
        slug: 'winota-stax',
        name: 'Winota Stax',
        sourceId: DECK_ID,
        sourceUrl: `https://archidekt.com/decks/${DECK_ID}`,
        lastSynced: '2026-08-01T00:00:00.000Z',
      },
      {
        kind: 'collection',
        lastSynced: '2026-07-30T00:00:00.000Z',
        userId: 42,
        username: 'tester',
      },
    ])
  })

  test('an unreadable state file is reported as such, not as "never synced"', async () => {
    await writeLoginFile(dir, 'collection-sync.json', '{ truncated')

    const stdout = await captureStream('stdout', async () => {
      expect(await runDeckSync(['status'])).toBe(0)
    })
    expect(stdout).toContain('Collection: sync state unreadable')
  })
})

describe('deck-sync push divergence (Integration)', () => {
  test('fails a deck whose remote changed since the last sync, pushing nothing', async () => {
    // Local holds a second copy of the remote's only card, so there *is*
    // something to push.
    await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' })
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['push'])).toBe(1)

    expect(logged()).toContain('Remote deck changed since last sync')
    expect(logged()).toContain('--force')
    expect(pushedToArchidekt()).toBe(false)
    // A failed deck keeps its old baseline and says nothing about updating it.
    expect(await readDeck()).toContain('2026-08-01T00:00:00.000Z')
    expect(logged()).not.toContain('Updated lastSynced.')
  })

  test('a dry run reports the divergence without needing --force', async () => {
    await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' })
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['push', '--dry-run'])).toBe(1)
    expect(logged()).toContain('Remote deck changed since last sync')
  })

  test('--force pushes anyway and records the remote it overwrote', async () => {
    await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' })
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['push', '--force'])).toBe(0)

    expect(pushedToArchidekt()).toBe(true)
    expect(logged()).toContain('Updated lastSynced.')
    // The baseline moves to the remote's own post-push timestamp, so the next
    // push is not refused over the change this one made.
    expect(await readDeck()).toContain("sourceUpdatedAt: '2026-08-02T00:00:00.000Z'")
  })

  test('a deck that never synced has nothing to diverge from', async () => {
    await writeLinkedDeck(TWO_SOL_RINGS)
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['push'])).toBe(0)
    expect(pushedToArchidekt()).toBe(true)
  })

  test('an unusable remote timestamp pushes anyway, but says the guard did not run', async () => {
    // Fails open on purpose — but silently failing open is how a response-shape
    // change would disable the guard without anyone noticing.
    await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' })
    stubFetch(pushRoutes('not a timestamp'))

    expect(await runDeckSync(['push'])).toBe(0)
    expect(logged()).toContain('pushing without the divergence check')
    expect(pushedToArchidekt()).toBe(true)
  })

  test('the local clock cannot manufacture a divergence', async () => {
    // The machine's clock trails Archidekt's by a day, so `lastSynced` is older
    // than the remote `updatedAt` of the very sync that wrote it. Only the
    // remote-sourced baseline is compared, so the push goes through.
    await writeLinkedDeck(TWO_SOL_RINGS, {
      lastSynced: '2026-08-01T00:00:00.000Z',
      sourceUpdatedAt: '2026-08-02T00:00:00.000Z',
    })
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['push'])).toBe(0)
    expect(logged()).not.toContain('Remote deck changed since last sync')
  })

  test('a pull that finds no card changes still clears a divergence', async () => {
    // The regression this guard used to create: a remote edit that touches no
    // card (a rename, a category shuffle) moves `updatedAt` without giving a
    // pull anything to apply. If the pull records nothing, the documented
    // remedy — "pull first" — can never clear the refusal and `--force` is the
    // only way out.
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], {
      sourceUpdatedAt: '2026-08-01T00:00:00.000Z',
    })
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull'])).toBe(0)
    expect(logged()).toContain('No changes detected.')
    expect(await readDeck()).toContain("sourceUpdatedAt: '2026-08-02T00:00:00.000Z'")

    // …and the push the user was told to retry now goes through.
    await fs.writeFile(
      path.join(dir, 'decks', 'winota-stax.md'),
      (await readDeck()).replace('1 Sol Ring', '2 Sol Ring'),
    )
    expect(await runDeckSync(['push'])).toBe(0)
    expect(pushedToArchidekt()).toBe(true)
  })

  test('a no-op pull leaves the deck body alone', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], {
      sourceUpdatedAt: '2026-08-01T00:00:00.000Z',
    })
    const before = await readDeck()
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull'])).toBe(0)

    const after = await readDeck()
    // Front matter gained the new baseline; everything below it is untouched.
    expect(after.slice(after.indexOf('\n## '))).toBe(before.slice(before.indexOf('\n## ')))
  })

  test.each([
    ['by default a new plain line', undefined, ['- 1 Sol Ring {signed} &1', '- 2 Sol Ring &2'], 2],
    ['the noted line when chosen', 0, ['- 3 Sol Ring {signed} &1'], 1],
  ])(
    'new copies of a noted card land on %s, and the changelog says so',
    async (_, answer, expected, id) => {
      await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', note: 'signed', cardId: 1 }])
      stubFetch(
        pushRoutes('2026-08-02T00:00:00.000Z', {}, [
          remoteEntry(12, 'Sol Ring', 2, SOL_RING_PRINTING),
        ]),
      )
      const asked: string[] = []

      const { report } = await runEngine({
        direction: 'pull',
        token: 'token',
        ...(answer === undefined
          ? {}
          : {
              decideGrowth: (growth, deckName) => {
                asked.push(`${deckName}: ${growth.copies} ${growth.name}`)
                return Promise.resolve(answer)
              },
            }),
      })

      expect(report.failedCount).toBe(0)
      expect((await readDeck()).split('\n').filter((line) => line.startsWith('- '))).toEqual(
        expected,
      )
      if (answer !== undefined) expect(asked).toEqual(['Winota Stax: 2 Sol Ring'])
      const log = await fs.readFile(path.join(dir, 'decks', 'winota-stax.changes.md'), 'utf-8')
      expect(parseChangelog(log).pages[0]?.changes).toMatchObject([
        { action: 'add', cardId: id },
        { action: 'add', cardId: id },
      ])
    },
  )

  test.each([
    ['asks in a terminal', [], ['- 3 Sol Ring {signed} &1']],
    ['takes the new line under --yes', ['--yes'], ['- 1 Sol Ring {signed} &1', '- 2 Sol Ring &2']],
  ])('the command %s', async (_, flags, expected) => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', note: 'signed', cardId: 1 }])
    stubFetch(
      pushRoutes('2026-08-02T00:00:00.000Z', {}, [
        remoteEntry(12, 'Sol Ring', 2, SOL_RING_PRINTING),
      ]),
    )
    // Unanswered, a prompt under `--yes` would hang the test.
    if (flags.length === 0) prompts.inject([0])
    expect(await runDeckSync(['pull', ...flags])).toBe(0)
    expect((await readDeck()).split('\n').filter((line) => line.startsWith('- '))).toEqual(expected)
  })

  test('each noted card is asked about on its own, and a dry run asks nothing', async () => {
    const noted = { quantity: 1, note: 'signed' }
    await writeLinkedDeck([
      { ...noted, name: 'Sol Ring', cardId: 1 },
      { ...noted, name: 'Opt', cardId: 2 },
    ])
    stubFetch(
      pushRoutes('2026-08-02T00:00:00.000Z', {}, [
        remoteEntry(12, 'Sol Ring', 2, SOL_RING_PRINTING),
        remoteEntry(13, 'Opt', 2, { set: 'dom', collectorNumber: '60', cardId: 700 }),
      ]),
    )
    const before = await readDeck()
    const pull = { direction: 'pull', token: 'token' } as const
    await runEngine({
      ...pull,
      dryRun: true,
      decideGrowth: () => Promise.reject(new Error('a dry run asks nothing')),
    })
    expect(await readDeck()).toBe(before)

    await runEngine({
      ...pull,
      decideGrowth: ({ name }) => Promise.resolve(name === 'Opt' ? 0 : 'new-line'),
    })
    expect((await readDeck()).split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- 1 Sol Ring {signed} &1',
      '- 2 Opt {signed} &2',
      '- 2 Sol Ring &3',
    ])
  })

  test('a pull that rewrites the deck combines its identical lines, and says so', async () => {
    const opt = { set: 'dom', collectorNumber: '60' }
    await writeLinkedDeck([
      { quantity: 1, name: 'Sol Ring', cardId: 1 },
      { quantity: 1, name: 'Opt', ...opt, cardId: 2 },
      { quantity: 1, name: 'Opt', ...opt, cardId: 3 },
    ])
    // The remote holds the two Opts as one entry, and a card the deck lacks.
    stubFetch(
      pushRoutes('2026-08-02T00:00:00.000Z', {}, [
        remoteEntry(12, 'Opt', 2, { ...opt, cardId: 700 }),
        remoteEntry(13, 'Ponder', 1, { set: 'm12', collectorNumber: '73', cardId: 701 }),
      ]),
    )

    expect(await runDeckSync(['pull'])).toBe(0)

    const deck = await readDeck()
    expect(deck).toContain('- 2 Opt (DOM:60) &2\n')
    expect(deck).not.toContain('&3')
    expect(deck).toContain('Ponder')
    expect(logged()).toContain('Combined 1 identical line into the line above it: Opt')
  })

  test('a dry-run pull records nothing', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], {
      sourceUpdatedAt: '2026-08-01T00:00:00.000Z',
    })
    const before = await readDeck()
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull', '--dry-run'])).toBe(0)
    expect(await readDeck()).toBe(before)
  })

  // `--force` is push-only: pinned through the built binary (exit code and
  // stderr) in `deck-sync-cli.test.ts`, where commander's parse failure is
  // observable rather than thrown into the test process.
})

describe('deck-sync --verbose (Integration)', () => {
  const BOLT = remoteEntry(22, 'Lightning Bolt', 1, {
    set: '2xm',
    collectorNumber: '117',
    cardId: 601,
  })

  test('lists the cards only under --verbose, and otherwise says how to see them', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }])
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z', {}, [BOLT]))

    expect(await runDeckSync(['pull', '--dry-run'])).toBe(0)
    expect(logged()).toContain('Changes: +1 added')
    expect(logged()).not.toContain('Lightning Bolt')
    expect(logged()).toContain(VERBOSE_HINT)

    logger.clear()
    expect(await runDeckSync(['pull', '--dry-run', '-v'])).toBe(0)
    expect(logged()).toContain('  + 1 Lightning Bolt to Main')
    expect(logged()).not.toContain(VERBOSE_HINT)
  })

  test('a pull lists its cards once the deck is saved', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }])
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z', {}, [BOLT]))

    expect(await runDeckSync(['pull', '-v'])).toBe(0)

    const lines = logged().split('\n')
    const at = (text: string): number => lines.findIndex((line) => line.includes(text))
    expect(at('Changes: +1 added')).toBeGreaterThan(-1)
    expect(at('+ 1 Lightning Bolt to Main')).toBe(at('Changes: +1 added') + 1)
    expect(at('Saved.')).toBe(at('+ 1 Lightning Bolt to Main') + 1)
  })

  test('a run with nothing to list prints no hint', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }])
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull', '--dry-run'])).toBe(0)
    expect(logged()).toContain('No changes detected.')
    expect(logged()).not.toContain(VERBOSE_HINT)
  })

  test('the JSON report carries each deck’s card changes, whatever --verbose says', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }])
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z', {}, [BOLT]))

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['pull', '--dry-run', '--output', 'json'])
    })
    expect(exitCode).toBe(0)
    const report = JSON.parse(stdout) as DeckSyncReport
    expect(report.decks[0]?.changes).toEqual([
      { kind: 'added', name: 'Lightning Bolt', quantity: 1, board: 'Main' },
    ])
  })
})

describe('deck-sync empty extras sections (Integration)', () => {
  const SYNCED = { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' }

  test('a pull that empties the maybeboard leaves no bare header behind', async () => {
    // The remote holds only Sol Ring, so the pull removes the local maybeboard's
    // last card. `applyDownloadDiff` filters cards, never sections, so the
    // emptied section reaches the serializer — which is what must drop it.
    await writeLinkedDeck(
      [
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
        { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Cavern-Hoard Dragon', cardId: 2 }] },
      ],
      SYNCED,
    )
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull'])).toBe(0)

    const after = await readDeck()
    expect(after).not.toContain('Maybeboard')
    expect(after).toContain('1 Sol Ring &1')
    // The card's removal is still recorded — only the empty header is silent.
    const changelog = await fs.readFile(path.join(dir, 'decks', 'winota-stax.changes.md'), 'utf-8')
    expect(changelog).toContain('Removed "Cavern-Hoard Dragon" from Maybeboard &2')
  })

  test('a leftover empty maybeboard does not block a pull', async () => {
    // Files written by an older sync (or by a line-preserving `remove-card`)
    // still carry one, and it used to read as content a rewrite would delete —
    // which failed the whole deck. The exit code is what pins the
    // reclassification; the parser then drops the section on read, so the
    // rewrite simply never re-emits the header.
    await writeLinkedDeck([{ quantity: 2, name: 'Sol Ring', cardId: 1 }], SYNCED)
    // Written by hand rather than through the fixture builder on purpose: that
    // builder serializes through `serializeDeckToMarkdown`, which now drops an
    // empty extras section, so it cannot produce the file this test needs.
    await fs.writeFile(
      path.join(dir, 'decks', 'winota-stax.md'),
      `${await readDeck()}\n## Maybeboard\n`,
    )
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull'])).toBe(0)
    expect(logged()).not.toContain('would be dropped by a sync')

    const after = await readDeck()
    expect(after).not.toContain('Maybeboard')
    // The remote's single copy landed, so the deck really was rewritten.
    expect(after).toContain('1 Sol Ring &1')
  })
})

describe('deck-sync push lastSynced (Integration)', () => {
  test('a deck whose plan has errors is not stamped', async () => {
    // The local file adds a card Archidekt cannot resolve, so the plan carries
    // an error and the deck is reported failed — its lastSynced must not move.
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring' },
        { quantity: 1, name: 'Nonexistent Card' },
      ],
      { lastSynced: '2026-08-01T00:00:00.000Z', sourceUpdatedAt: '2026-07-01T00:00:00.000Z' },
    )
    stubFetch({
      ...pushRoutes('2026-07-01T00:00:00.000Z'),
      [SEARCH_URL]: () => Response.json({ results: [], next: null }),
    })

    expect(await runDeckSync(['push'])).toBe(1)

    expect(await readDeck()).toContain('2026-08-01T00:00:00.000Z')
    expect(logged()).not.toContain('Updated lastSynced.')
    // Its one addition never reached the plan, so there is nothing to count.
    expect(logged()).not.toContain('Changes:')
  })

  test('a clean push stamps lastSynced and says so', async () => {
    await writeLinkedDeck(TWO_SOL_RINGS, {
      lastSynced: '2026-07-01T00:00:00.000Z',
      sourceUpdatedAt: '2026-06-01T00:00:00.000Z',
    })
    stubFetch(pushRoutes('2026-06-01T00:00:00.000Z'))

    expect(await runDeckSync(['push'])).toBe(0)

    expect(logged()).toContain('Updated lastSynced.')
    expect(logged()).toContain('Synced 1 deck (1 with changes).')
    expect(await readDeck()).not.toContain('2026-07-01T00:00:00.000Z')
  })
})

describe('deck-sync --sync-printings (Integration)', () => {
  const UPDATED_AT = '2026-08-01T00:00:00.000Z'
  const synced = { sourceUpdatedAt: UPDATED_AT }

  test('a pull without the flag ignores printing differences', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }], synced)
    stubFetch(pushRoutes(UPDATED_AT))

    expect(await runDeckSync(['pull'])).toBe(0)
    expect(logged()).toContain('No changes detected.')
    expect(await readDeck()).not.toContain('C21:240')
    // A bare local line states no printing, so it cannot disagree with the
    // remote's. Warning here would mean one warning per card on every pull of
    // any deck imported without printings.
    expect(logged()).not.toContain('Printings not synced')
  })

  test('a pull with the flag stamps the remote printing and finish onto the line', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
    stubFetch(pushRoutes(UPDATED_AT, { modifier: 'Foil', options: ['Normal', 'Foil'] }))

    expect(await runDeckSync(['pull', '--sync-printings'])).toBe(0)

    expect(logged()).toContain(
      'Changes: +0 added, -0 removed, ~0 quantity changed, 1 printing changed',
    )
    // The line keeps its &N and gains the printing; the changelog records it.
    expect(await readDeck()).toContain('1 Sol Ring (C21:240) [foil] &1')
    const changelog = await fs.readFile(path.join(dir, 'decks', 'winota-stax.changes.md'), 'utf-8')
    expect(changelog).toContain('Set "Sol Ring" printing to C21:240 [foil] &1')
  })

  test('a printing change that resolves to what Archidekt holds sends nothing, and is unchanged', async () => {
    // A bare line wants nonfoil; this printing is offered in foil only, so the
    // finish falls back to the one Archidekt already records.
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, { modifier: 'Foil', options: ['Foil'] }))

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['push', '--sync-printings', '--output', 'json'])
    })
    expect(exitCode).toBe(0)
    expect(pushedToArchidekt()).toBe(false)
    // The diff was not empty — the run planned it, had nothing to send, and
    // stamped the sync (an empty diff stops before that, writing nothing).
    expect(await readDeck()).toContain('lastSynced:')
    const report = JSON.parse(stdout) as DeckSyncReport
    // Nothing reached Archidekt, so the deck does not claim a change — nor list one.
    expect(report.decks[0]).toMatchObject({
      status: 'synced',
      outcome: 'unchanged',
      reason: 'no changes',
    })
    expect(report.decks[0]?.changes).toBeUndefined()
  })

  test('previewing that push says the same — unchanged — and stamps nothing', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, { modifier: 'Foil', options: ['Foil'] }))

    let exitCode = 1
    const stdout = await captureStream('stdout', async () => {
      exitCode = await runDeckSync(['push', '--sync-printings', '--dry-run', '--output', 'json'])
    })
    expect(exitCode).toBe(0)
    expect(pushedToArchidekt()).toBe(false)
    const report = JSON.parse(stdout) as DeckSyncReport
    // A preview and a real run agree: nothing would be sent, so nothing would change.
    expect(report.decks[0]).toMatchObject({
      status: 'synced',
      outcome: 'unchanged',
      reason: 'no changes',
    })
    expect(report.decks[0]?.changes).toBeUndefined()
    // Only the real run records the sync.
    expect(await readDeck()).not.toContain('lastSynced:')
  })

  test('a push without the flag reports nothing to upload', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284', finish: 'foil' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT))

    expect(await runDeckSync(['push'])).toBe(0)
    expect(logged()).toContain('No changes to upload.')
    expect(pushedEntries()).toEqual([])
  })

  test('a push with the flag moves the remote entry to the local printing and finish', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284', finish: 'foil' }],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT),
      [SEARCH_URL]: () =>
        Response.json({
          results: [
            {
              id: 777,
              collectorNumber: '284',
              options: ['Normal', 'Foil'],
              oracleCard: { name: 'Sol Ring', defaultCategory: 'Artifact' },
            },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    // The target edition is resolved through the printing search, pinned by
    // set and collector number.
    const search = sent.find((request) => request.url.startsWith(SEARCH_URL))
    expect(search?.url).toContain('editionSearch=ltc')
    expect(search?.url).toContain('collectorNumber=284')
    expect(logged()).toContain('1 printing to change')
    expect(pushedEntries()).toEqual([
      {
        action: 'modify',
        cardid: 777,
        customCardId: null,
        categories: ['Artifact'],
        patchId: 'ritual-1',
        modifications: {
          quantity: 1,
          modifier: 'Foil',
          customCmc: null,
          companion: false,
          flippedDefault: false,
          label: ',#656565',
        },
        deckRelationId: 11,
      },
    ])
    expect(logged()).toContain('Updated lastSynced.')
  })

  test('a push changing only the finish reuses the remote edition without searching', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240', finish: 'foil' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, { options: ['Normal', 'Foil'] }))

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    // Same edition, so no printing search happens — only the modifier moves.
    expect(sent.some((request) => request.url.startsWith(SEARCH_URL))).toBe(false)
    const [entry] = pushedEntries() as { cardid: number; modifications: { modifier: string } }[]
    expect(entry!.cardid).toBe(501)
    expect(entry!.modifications.modifier).toBe('Foil')
  })

  test('a stated finish the printing does not offer fails the deck', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240', finish: 'etched' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, { options: ['Normal', 'Foil'] }))

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(1)
    expect(logged()).toContain('Finish "etched" is not offered for Sol Ring (C21:240)')
    expect(pushedEntries()).toEqual([])
    expect(logged()).not.toContain('Updated lastSynced.')
  })

  test('an unstated finish on a foil-only printing pushes nothing', async () => {
    // The bare line "wants" nonfoil, but the printing only exists in foil — the
    // fallback resolves to what the remote already records, so nothing is sent
    // and the run does not churn on every sync.
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, { modifier: 'Foil', options: ['Foil'] }))

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)
    expect(pushedEntries()).toEqual([])
  })

  test('a card split across printings re-pins one remote entry and adds the other', async () => {
    // The case a name-keyed plan cannot express: two local copies at different
    // printings against a single remote entry. The remote entry moves to the
    // first printing and the second becomes a new entry, so both the printings
    // and the total end up right.
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' },
        { quantity: 1, name: 'Sol Ring', set: 'lea', collectorNumber: '270' },
      ],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT),
      [SEARCH_URL]: (request) =>
        Response.json({
          results: [
            request.url.includes('editionSearch=lea')
              ? {
                  id: 888,
                  collectorNumber: '270',
                  options: ['Normal'],
                  oracleCard: { name: 'Sol Ring', defaultCategory: 'Artifact' },
                }
              : {
                  id: 777,
                  collectorNumber: '284',
                  options: ['Normal'],
                  oracleCard: { name: 'Sol Ring', defaultCategory: 'Artifact' },
                },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    expect(pushedEntries()).toEqual([
      {
        // The existing relation is re-used rather than dropped, so it keeps its
        // Archidekt categories and relation id.
        action: 'modify',
        cardid: 777,
        customCardId: null,
        categories: ['Artifact'],
        patchId: 'ritual-1',
        modifications: {
          quantity: 1,
          modifier: 'Normal',
          customCmc: null,
          companion: false,
          flippedDefault: false,
          label: ',#656565',
        },
        deckRelationId: 11,
      },
      {
        action: 'add',
        cardid: 888,
        customCardId: null,
        categories: ['Artifact'],
        patchId: 'ritual-2',
        modifications: {
          quantity: 1,
          modifier: 'Normal',
          customCmc: null,
          companion: false,
          flippedDefault: false,
          label: ',#656565',
        },
      },
    ])
  })

  test('a split add lands in the categories the card’s existing entries use', async () => {
    // Splitting copies across printings must leave the new entry wherever the
    // existing ones are — not in Archidekt's default category for the card.
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' },
        { quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' },
      ],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT),
      [SEARCH_URL]: () =>
        Response.json({
          results: [
            {
              id: 777,
              collectorNumber: '284',
              options: ['Normal'],
              // Archidekt would file a fresh copy under "Ramp"; the deck already
              // holds this card in "Artifact", which has to win.
              oracleCard: { name: 'Sol Ring', defaultCategory: 'Ramp' },
            },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    const add = (pushedEntries() as { action: string; categories: string[] }[]).find(
      (entry) => entry.action === 'add',
    )
    expect(add?.categories).toEqual(['Artifact'])
  })

  test('a card Archidekt files under no default category is added with none', async () => {
    // Basic lands come back with `defaultCategory: null`, and a null inside
    // `categories` makes modifyCards reject the whole batch ("This field may not
    // be null."). The card is new to the deck, so there are no siblings to
    // inherit from either.
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' },
        { quantity: 2, name: 'Mountain', set: 'fdn', collectorNumber: '279' },
      ],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT),
      [SEARCH_URL]: () =>
        Response.json({
          results: [
            {
              id: 888,
              collectorNumber: '279',
              options: ['Normal'],
              oracleCard: { name: 'Mountain', defaultCategory: null },
            },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    const add = (pushedEntries() as { action: string; categories: unknown[] }[]).find(
      (entry) => entry.action === 'add',
    )
    expect(add?.categories).toEqual([])
  })

  test('dropping one of two printings zeroes exactly that remote entry', async () => {
    // The local file keeps only the C21 copies, so the LTC relation must go —
    // and the C21 one must be left entirely alone.
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240' }],
      synced,
    )
    stubFetch(
      pushRoutes(UPDATED_AT, {}, [
        remoteEntry(12, 'Sol Ring', 1, { set: 'ltc', collectorNumber: '284', cardId: 777 }),
      ]),
    )

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    const entries = pushedEntries() as {
      action: string
      deckRelationId: number
      modifications: { quantity: number }
    }[]
    expect(entries).toHaveLength(1)
    expect(entries[0]!.deckRelationId).toBe(12)
    expect(entries[0]!.action).toBe('remove')
    expect(entries[0]!.modifications.quantity).toBe(0)
  })

  test('a re-pin whose printing Archidekt cannot find fails the deck', async () => {
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' }],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT),
      [SEARCH_URL]: () => Response.json({ results: [], next: null }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(1)
    expect(pushedEntries()).toEqual([])
    expect(logged()).not.toContain('Updated lastSynced.')
  })

  test('without the flag, mismatched printings are reported and only the quantity moves', async () => {
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' },
        { quantity: 1, name: 'Sol Ring', set: 'lea', collectorNumber: '270' },
      ],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT))

    expect(await runDeckSync(['push'])).toBe(0)

    expect(logged()).toContain(
      'Printings not synced for "Sol Ring": the local file and Archidekt hold different printings of it. Re-run with --sync-printings to reconcile them.',
    )
    // The remote entry's edition is untouched; only its quantity catches up.
    const [entry] = pushedEntries() as {
      cardid: number
      modifications: { quantity: number }
    }[]
    expect(entry!.cardid).toBe(501)
    expect(entry!.modifications.quantity).toBe(2)
  })

  test('a quantity and printing change on one card folds into a single modify entry', async () => {
    // Two entries naming the same deckRelationId would race each other, so the
    // printing target rides the quantity change's entry.
    await writeLinkedDeck(
      [{ quantity: 2, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' }],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT, { options: ['Normal', 'Foil'] }),
      [SEARCH_URL]: () =>
        Response.json({
          results: [
            {
              id: 777,
              collectorNumber: '284',
              options: ['Normal', 'Foil'],
              oracleCard: { name: 'Sol Ring', defaultCategory: 'Artifact' },
            },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    const entries = pushedEntries() as {
      action: string
      cardid: number
      deckRelationId?: number
      modifications: { quantity: number }
    }[]
    expect(entries).toHaveLength(1)
    expect(entries[0]!.action).toBe('modify')
    expect(entries[0]!.cardid).toBe(777)
    expect(entries[0]!.deckRelationId).toBe(11)
    expect(entries[0]!.modifications.quantity).toBe(2)
  })

  test('a printing change moves every remote relation of the card', async () => {
    // The remote splits Sol Ring across two deck relations (1 + 2 copies) of
    // the same printing; the local file holds all three at a different one.
    // Both relations must move, each keeping its own quantity.
    const second = remoteEntry(12, 'Sol Ring', 2, SOL_RING_PRINTING)
    await writeLinkedDeck(
      [{ quantity: 3, name: 'Sol Ring', set: 'ltc', collectorNumber: '284' }],
      synced,
    )
    stubFetch({
      ...pushRoutes(UPDATED_AT, {}, [second]),
      [SEARCH_URL]: () =>
        Response.json({
          results: [
            {
              id: 777,
              collectorNumber: '284',
              options: ['Normal'],
              oracleCard: { name: 'Sol Ring', defaultCategory: 'Artifact' },
            },
          ],
          next: null,
        }),
    })

    expect(await runDeckSync(['push', '--sync-printings'])).toBe(0)

    const entries = pushedEntries() as {
      cardid: number
      deckRelationId?: number
      modifications: { quantity: number }
    }[]
    expect(entries.map((entry) => entry.deckRelationId)).toEqual([11, 12])
    expect(entries.every((entry) => entry.cardid === 777)).toBe(true)
    expect(entries.map((entry) => entry.modifications.quantity)).toEqual([1, 2])
  })

  test('a pull adds a new card with its remote printing and finish', async () => {
    const foilBolt = remoteEntry(
      22,
      'Lightning Bolt',
      1,
      { set: '2xm', collectorNumber: '117', cardId: 601 },
      { modifier: 'Foil', options: ['Normal', 'Foil'] },
    )
    await writeLinkedDeck(
      [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '240', cardId: 1 }],
      synced,
    )
    stubFetch(pushRoutes(UPDATED_AT, {}, [foilBolt]))

    expect(await runDeckSync(['pull', '--sync-printings'])).toBe(0)

    expect(await readDeck()).toContain('1 Lightning Bolt (2XM:117) [foil] &2')
    const changelog = await fs.readFile(path.join(dir, 'decks', 'winota-stax.changes.md'), 'utf-8')
    expect(changelog).toContain('Added "Lightning Bolt" (2XM:117) [foil] &2')
  })
})

describe('deck-sync custom art (Integration)', () => {
  const SYNCED = { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' }

  test('a pull drops the custom art of the cards it removed', async () => {
    // The sidecar is keyed by `&N`, and a pull hands the ids it frees straight
    // to the cards it adds — so art left behind would resurface on a different
    // card. The remote holds only Sol Ring, so &2 goes.
    await writeLinkedDeck(
      [
        { name: 'Main', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] },
        { name: 'Maybeboard', cards: [{ quantity: 1, name: 'Cavern-Hoard Dragon', cardId: 2 }] },
      ],
      SYNCED,
    )
    const deckPath = path.join(dir, 'decks', 'winota-stax.md')
    await saveCardArt(
      directFiles,
      deckPath,
      new Map<number, CardArtRef>([
        [1, { file: 'proxies/ring.png' }],
        [2, { url: 'https://example.test/dragon.png' }],
      ]),
    )
    stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))

    expect(await runDeckSync(['pull'])).toBe(0)

    // The pull really removed the card whose art must go with it.
    expect(await readDeck()).not.toContain('Cavern-Hoard Dragon')
    const art = await loadCardArt(diskFiles, deckPath)
    expect(art.ok && [...art.art.entries()]).toEqual([[1, { file: 'proxies/ring.png' }]])
  })
})

describe('deck-sync --sync-categories (Integration)', () => {
  const UPDATED_AT = '2026-08-01T00:00:00.000Z'
  const synced = { sourceUpdatedAt: UPDATED_AT }
  const deckPath = (): string => path.join(dir, 'decks', 'winota-stax.md')
  const sidecarPath = (): string => path.join(dir, 'decks', 'winota-stax.categories.json')
  const changelogPath = (): string => path.join(dir, 'decks', 'winota-stax.changes.md')
  const readSidecar = async (): Promise<unknown> =>
    JSON.parse(await fs.readFile(sidecarPath(), 'utf-8')) as unknown
  const writeSidecar = async (cards: Record<string, string[]>): Promise<void> =>
    fs.writeFile(sidecarPath(), JSON.stringify({ order: [], cards }))

  /**
   * A remote Sol Ring filed under `categories`, plus `extraCards`, beside the
   * deck's own category definitions — the flags are what make `Commander` a
   * board and `Artifact` a role.
   */
  function categorizedRoutes(
    categories: string[],
    extraCards: unknown[] = [],
  ): Record<string, StubRoute> {
    const deck = remoteDeck(UPDATED_AT, {}, extraCards) as { cards: { categories: string[] }[] }
    deck.cards[0]!.categories = categories
    return {
      ...pushRoutes(UPDATED_AT),
      [DECK_URL]: () =>
        Response.json({
          ...deck,
          categories: [
            { id: 1, name: 'Commander', isPremier: true, includedInDeck: true },
            { id: 2, name: 'Artifact', isPremier: false, includedInDeck: true },
            { id: 3, name: 'Ramp', isPremier: false, includedInDeck: true },
          ],
        }),
    }
  }

  test('a pull without the flag writes no categories file', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
    stubFetch(categorizedRoutes(['Ramp', 'Artifact']))

    expect(await runDeckSync(['pull'])).toBe(0)
    expect(await Bun.file(sidecarPath()).exists()).toBe(false)
  })

  test('a categories-only pull writes the remote roles and leaves the card lines as written', async () => {
    // A bulletless line is read but never written: a full re-serialize would add
    // the `- `, so an unchanged body proves only the front matter was stamped.
    const body = '# Winota Stax\n\n## Main\n1 Sol Ring &1\n'
    await fs.mkdir(path.dirname(deckPath()), { recursive: true })
    await fs.writeFile(
      deckPath(),
      `---\nsourceId: '${DECK_ID}'\nsourceUrl: 'https://archidekt.com/decks/${DECK_ID}'\n` +
        `sourceUpdatedAt: '${UPDATED_AT}'\n---\n\n${body}`,
    )
    stubFetch(categorizedRoutes(['Ramp', 'Artifact']))

    expect(await runDeckSync(['pull', '--sync-categories', '--verbose'])).toBe(0)

    expect(logged()).toContain("1 card's categories changed")
    expect(logged()).toContain('  = Sol Ring categories: Ramp, Artifact')
    expect(await readSidecar()).toEqual({
      order: ['Ramp', 'Artifact'],
      cards: { 'Sol Ring': ['Ramp', 'Artifact'] },
    })
    expect(await readDeck()).toEndWith(`\n${body}`)
    const changelog = await fs.readFile(changelogPath(), 'utf-8')
    expect(changelog).toContain('Set categories of "Sol Ring" to Ramp, Artifact')
  })

  test('a dry-run pull reports the category changes and writes nothing', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
    const before = await readDeck()
    stubFetch(categorizedRoutes(['Ramp']))

    expect(await runDeckSync(['pull', '--sync-categories', '--dry-run'])).toBe(0)

    expect(logged()).toContain("1 card's categories changed")
    expect(await Bun.file(sidecarPath()).exists()).toBe(false)
    expect(await Bun.file(changelogPath()).exists()).toBe(false)
    expect(await readDeck()).toBe(before)
  })

  test('a pull prunes the categories of the cards it removed', async () => {
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', cardId: 1 },
        { quantity: 1, name: 'Cavern-Hoard Dragon', cardId: 2 },
      ],
      synced,
    )
    await writeSidecar({ 'Sol Ring': ['Ramp'], 'Cavern-Hoard Dragon': ['Finishers'] })
    stubFetch(categorizedRoutes(['Ramp']))

    expect(await runDeckSync(['pull', '--sync-categories'])).toBe(0)

    expect(await readDeck()).not.toContain('Cavern-Hoard Dragon')
    expect(await readSidecar()).toMatchObject({ cards: { 'Sol Ring': ['Ramp'] } })
    expect(JSON.stringify(await readSidecar())).not.toContain('Cavern-Hoard Dragon')
  })

  test('a pull that keeps a card Archidekt lacks leaves its categories alone', async () => {
    await writeLinkedDeck(
      [
        { quantity: 1, name: 'Sol Ring', cardId: 1 },
        { quantity: 1, name: 'Cavern-Hoard Dragon', cardId: 2 },
      ],
      synced,
    )
    await writeSidecar({ 'Sol Ring': ['Ramp'], 'Cavern-Hoard Dragon': ['Finishers'] })
    stubFetch(categorizedRoutes(['Ramp']))

    expect(await runDeckSync(['pull', '--sync-categories', '--only', 'additions'])).toBe(0)

    expect(await readSidecar()).toMatchObject({
      cards: { 'Sol Ring': ['Ramp'], 'Cavern-Hoard Dragon': ['Finishers'] },
    })
  })

  test('a push sends the local roles and keeps the remote board category', async () => {
    await writeLinkedDeck(
      [{ name: 'Commander', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] }],
      synced,
    )
    await writeSidecar({ 'Sol Ring': ['Draw'] })
    stubFetch(categorizedRoutes(['Commander', 'Ramp']))

    expect(await runDeckSync(['push', '--sync-categories'])).toBe(0)

    expect(pushedEntries()).toMatchObject([
      { action: 'modify', deckRelationId: 11, categories: ['Commander', 'Draw'] },
    ])
    expect(logged()).toContain("1 card's categories to change")
  })

  test('a push leaves the categories of a card the local deck lacks alone', async () => {
    // `--only additions` skips the removal, so Lightning Bolt stays on Archidekt;
    // the local file says nothing about it, so its categories are not touched.
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
    await writeSidecar({ 'Sol Ring': ['Draw'] })
    const bolt = remoteEntry(12, 'Lightning Bolt', 1, {
      set: 'lea',
      collectorNumber: '161',
      cardId: 502,
    }) as { categories: string[] }
    bolt.categories = ['Removal']
    stubFetch(categorizedRoutes(['Ramp'], [bolt]))

    expect(await runDeckSync(['push', '--sync-categories', '--only', 'additions', '-v'])).toBe(0)

    expect(pushedEntries()).toMatchObject([{ deckRelationId: 11, categories: ['Draw'] }])
    expect(pushedEntries()).toHaveLength(1)
    // The listing names what the run applies: the skipped removal is not in it.
    expect(logged()).toContain('  = Sol Ring categories: Draw')
    expect(logged()).not.toContain('Lightning Bolt from')
  })

  test('a push from a deck with no local categories leaves Archidekt’s alone', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
    stubFetch(categorizedRoutes(['Ramp']))

    expect(await runDeckSync(['push', '--sync-categories'])).toBe(0)

    expect(logged()).toContain('The local deck has no categories')
    expect(pushedToArchidekt()).toBe(false)
  })

  test.each(['pull', 'push'])(
    'a %s with an unreadable categories file fails the deck before writing or sending',
    async (direction) => {
      await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 1 }], synced)
      await fs.writeFile(sidecarPath(), '{ not json')
      const before = await readDeck()
      stubFetch(categorizedRoutes(['Ramp']))

      expect(await runDeckSync([direction, '--sync-categories'])).toBe(1)

      expect(logged()).toContain('Could not read the categories file')
      expect(await readDeck()).toBe(before)
      expect(await fs.readFile(sidecarPath(), 'utf-8')).toBe('{ not json')
      expect(pushedToArchidekt()).toBe(false)
    },
  )
})

describe('deck-sync board moves (Integration)', () => {
  const UPDATED_AT = '2026-08-01T00:00:00.000Z'
  const synced = { sourceUpdatedAt: UPDATED_AT }

  /** The stubbed remote with its Sol Ring filed under `categories`. */
  function routesWithSolRingIn(categories: string[]): Record<string, StubRoute> {
    const deck = remoteDeck(UPDATED_AT) as { cards: { categories: string[] }[] }
    deck.cards[0]!.categories = categories
    return { ...pushRoutes(UPDATED_AT), [DECK_URL]: () => Response.json(deck) }
  }

  test('a push re-boards the existing relation onto the local board', async () => {
    await writeLinkedDeck(
      [{ name: 'Sideboard', cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }] }],
      synced,
    )
    stubFetch(routesWithSolRingIn(['Artifact']))

    expect(await runDeckSync(['push', '-v'])).toBe(0)

    expect(pushedEntries()).toEqual([
      expect.objectContaining({
        action: 'modify',
        deckRelationId: 11,
        categories: ['Sideboard', 'Artifact'],
      }),
    ])
    expect(logged()).toContain('1 board move')
    expect(logged()).toContain('  > 1 Sol Ring: Main → Sideboard')
  })

  /** The events the deck's changelog records, oldest page first. */
  async function changelogEvents(): Promise<ChangeEvent[]> {
    const content = await fs.readFile(path.join(dir, 'decks', 'winota-stax.changes.md'), 'utf-8')
    return parseChangelog(content)
      .pages.toReversed()
      .flatMap((page) => page.changes)
  }

  test('a pull moves the line into the remote board, keeping its ID, and records the move', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 4 }], synced)
    stubFetch(routesWithSolRingIn(['Sideboard']))

    expect(await runDeckSync(['pull'])).toBe(0)

    expect(await readDeck()).toMatch(/## Sideboard\n+- 1 Sol Ring &4\n/)
    expect(logged()).toContain('1 board move')
    expect(await changelogEvents()).toMatchObject([
      { action: 'set-section', cardName: 'Sol Ring', cardId: 4, section: 'Sideboard' },
    ])
  })

  test('a pull moving part of a line splits it, recording the copies taken off and put on', async () => {
    await writeLinkedDeck([{ quantity: 3, name: 'Island', cardId: 2 }], synced)
    const island = (relationId: number, quantity: number, categories: string[]): unknown => {
      const entry = remoteEntry(relationId, 'Island', quantity, {
        set: 'tst',
        collectorNumber: '1',
        cardId: 600,
      }) as { categories: string[] }
      entry.categories = categories
      return entry
    }
    const deck = remoteDeck(UPDATED_AT) as { cards: unknown[] }
    deck.cards = [island(21, 2, []), island(22, 1, ['Sideboard'])]
    stubFetch({ ...pushRoutes(UPDATED_AT), [DECK_URL]: () => Response.json(deck) })

    expect(await runDeckSync(['pull'])).toBe(0)

    expect(await readDeck()).toMatch(/## Main\n+- 2 Island &2\n+## Sideboard\n+- 1 Island &1\n/)
    expect(await changelogEvents()).toMatchObject([
      { action: 'remove', cardName: 'Island', cardId: 2, board: 'Main' },
      { action: 'add', cardName: 'Island', cardId: 1, board: 'Sideboard', section: 'Sideboard' },
    ])
  })

  test('a dry-run pull whose only change is a move writes nothing', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring', cardId: 4 }], synced)
    const before = await readDeck()
    stubFetch(routesWithSolRingIn(['Sideboard']))

    expect(await runDeckSync(['pull', '--dry-run'])).toBe(0)

    expect(logged()).toContain('1 board move')
    expect(await readDeck()).toBe(before)
    expect(await Bun.file(path.join(dir, 'decks', 'winota-stax.changes.md')).exists()).toBe(false)
  })
})

describe('deck-sync and Archidekt’s failures (Integration)', () => {
  /** The owned-deck list served with a next-page link Ritual will not follow. */
  const CUT_SHORT_OWN_DECKS: StubRoute = () =>
    Response.json({
      results: [{ id: 999, name: 'Someone Else' }],
      next: 'https://elsewhere.example/api/decks/curated/self/?page=2',
    })

  const CUT_SHORT: SyncMessage = {
    message:
      'Archidekt served a next-page link to another site (elsewhere.example), so it was not followed: https://elsewhere.example/api/decks/curated/self/?page=2. The list may be incomplete.',
    messageKey: 'domain.sync.archidekt.nextLinkForeign',
    messageParams: {
      host: 'elsewhere.example',
      url: 'https://elsewhere.example/api/decks/curated/self/?page=2',
    },
  }

  /** The JSON report of one run. */
  async function jsonReport(args: string[]): Promise<DeckSyncReport> {
    const stdout = await captureStream('stdout', async () => {
      await runDeckSync([...args, '--output', 'json'])
    })
    return JSON.parse(stdout) as DeckSyncReport
  }

  test('a cut-short owned-deck list leaves a missing deck’s ownership unknown', async () => {
    await writeLinkedDeck([{ quantity: 2, name: 'Sol Ring' }])
    stubFetch({ ...pushRoutes('2026-08-02T00:00:00.000Z'), [OWN_DECKS_URL]: CUT_SHORT_OWN_DECKS })

    const report = await jsonReport(['push'])

    expect(report.ownedDecksIncomplete).toEqual(CUT_SHORT)
    expect(report.decks).toEqual([
      {
        name: 'Winota Stax',
        status: 'skipped',
        reason: `could not tell whether you own Archidekt deck ${DECK_ID}: ${CUT_SHORT.message}`,
        reasonKey: 'domain.sync.ownershipUnknown',
        reasonParams: {
          deckId: DECK_ID,
          reason: {
            messageKey: 'domain.sync.archidekt.nextLinkForeign',
            messageParams: CUT_SHORT.messageParams,
          },
        },
      },
    ])
    expect(pushedToArchidekt()).toBe(false)
  })

  test('the cut-short list is a run-level warning in the run log', async () => {
    await writeLinkedDeck([{ quantity: 2, name: 'Sol Ring' }])
    stubFetch({ ...pushRoutes('2026-08-02T00:00:00.000Z'), [OWN_DECKS_URL]: CUT_SHORT_OWN_DECKS })

    await runDeckSync(['push'])

    expect(
      logger.entries.filter((entry) => entry.level === 'warn').map((entry) => entry.args[0]),
    ).toContain(CUT_SHORT.message)
  })

  test('the post-push read-back needs only updatedAt, whatever the relations hold', async () => {
    await writeLinkedDeck([{ quantity: 2, name: 'Sol Ring' }])
    let reads = 0
    stubFetch({
      ...pushRoutes('2026-08-02T00:00:00.000Z'),
      [DECK_URL]: () => {
        reads += 1
        // The read-back answers with a relation a push could not plan against
        // (no relation id); the pull-side read still finds its timestamp.
        return reads === 1
          ? Response.json(remoteDeck('2026-08-02T00:00:00.000Z'))
          : Response.json({
              updatedAt: '2026-08-03T00:00:00.000Z',
              cards: [{ quantity: 2, card: { oracleCard: { name: 'Sol Ring' } } }],
            })
      },
    })

    expect(await runDeckSync(['push'])).toBe(0)

    expect(pushedToArchidekt()).toBe(true)
    expect(await readDeck()).toContain("sourceUpdatedAt: '2026-08-03T00:00:00.000Z'")
  })

  test('a deck Archidekt fails to serve fails, keyed, with Archidekt’s reason', async () => {
    await writeLinkedDeck([{ quantity: 1, name: 'Sol Ring' }])
    stubFetch({ [DECK_URL]: () => new Response('{"detail":"Not found."}', { status: 404 }) })

    const report = await jsonReport(['pull'])

    expect(report.decks).toEqual([
      {
        name: 'Winota Stax',
        status: 'failed',
        reason: `Failed to fetch Archidekt deck ${DECK_ID} (HTTP 404): Not found.`,
        reasonKey: 'domain.sync.archidekt.deckFailedWithReason',
        reasonParams: { deckId: DECK_ID, status: 404, reason: 'Not found.' },
      },
    ])
  })
})

describe('deck-sync remove-everything guard (Integration)', () => {
  const SYNCED = { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' }
  const ONE_SOL_RING: Card[] = [{ quantity: 1, name: 'Sol Ring', cardId: 1 }]

  /** Routes serving the linked deck with no cards on any board. */
  function emptyRemoteRoutes(): Record<string, StubRoute> {
    const empty = { ...(remoteDeck(SYNCED.sourceUpdatedAt) as object), cards: [] }
    return { ...pushRoutes(SYNCED.sourceUpdatedAt), [DECK_URL]: () => Response.json(empty) }
  }

  test('a pull of an empty Archidekt deck fails the deck and leaves the file alone', async () => {
    await writeLinkedDeck(ONE_SOL_RING, SYNCED)
    const before = await readDeck()
    stubFetch(emptyRemoteRoutes())

    expect(await runDeckSync(['pull'])).toBe(1)

    expect(logged()).toContain('The Archidekt deck holds no cards')
    expect(logged()).toContain('--allow-remove-all')
    expect(await readDeck()).toBe(before)
  })

  test('a dry run reports the same refusal', async () => {
    await writeLinkedDeck(ONE_SOL_RING, SYNCED)
    stubFetch(emptyRemoteRoutes())

    expect(await runDeckSync(['pull', '--dry-run'])).toBe(1)
    expect(logged()).toContain('The Archidekt deck holds no cards')
  })

  test('an additions-only pull removes nothing, so it is not refused', async () => {
    await writeLinkedDeck(ONE_SOL_RING, SYNCED)
    stubFetch(emptyRemoteRoutes())

    expect(await runDeckSync(['pull', '--only', 'additions'])).toBe(0)
    expect(logged()).not.toContain('The Archidekt deck holds no cards')
    expect(await readDeck()).toContain('1 Sol Ring &1')
  })

  test('--allow-remove-all pulls the empty deck', async () => {
    await writeLinkedDeck(ONE_SOL_RING, SYNCED)
    stubFetch(emptyRemoteRoutes())

    expect(await runDeckSync(['pull', '--allow-remove-all'])).toBe(0)
    expect(await readDeck()).not.toContain('Sol Ring')
  })

  test('a push of an empty local deck fails the deck and sends nothing', async () => {
    await writeLinkedDeck([], SYNCED)
    stubFetch(pushRoutes(SYNCED.sourceUpdatedAt))

    expect(await runDeckSync(['push'])).toBe(1)

    expect(logged()).toContain('The local deck holds no cards')
    expect(pushedToArchidekt()).toBe(false)
  })

  test('--force does not empty a deck; --allow-remove-all does', async () => {
    await writeLinkedDeck([], SYNCED)
    stubFetch(pushRoutes(SYNCED.sourceUpdatedAt))

    expect(await runDeckSync(['push', '--force'])).toBe(1)
    expect(logged()).toContain('The local deck holds no cards')
    expect(pushedToArchidekt()).toBe(false)

    expect(await runDeckSync(['push', '--allow-remove-all'])).toBe(0)
    expect(pushedEntries()).toEqual([
      expect.objectContaining({ action: 'remove', deckRelationId: 11 }),
    ])
  })
})

describe('a deck edited while the sync is on the network', () => {
  const REMOTE = '2026-08-01T00:00:00.000Z'

  /** Run a sync during whose first deck fetch a line is added to the local deck. */
  async function syncWithEdit(direction: 'pull' | 'push'): Promise<number> {
    const file = await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: REMOTE })
    const routes = pushRoutes(REMOTE)
    let edited = false
    stubFetch({
      ...routes,
      [DECK_URL]: () => {
        if (!edited) appendFileSync(file, '1 Black Lotus &9\n')
        edited = true
        return Response.json(remoteDeck(REMOTE))
      },
    })
    return runDeckSync([direction])
  }

  test('a pull fails that deck and keeps the edit', async () => {
    expect(await syncWithEdit('pull')).toBe(1)
    expect(logged()).toContain('changed on disk')
    expect(await readDeck()).toContain('Black Lotus')
  })

  test('a push records the sync and keeps the edit', async () => {
    expect(await syncWithEdit('push')).toBe(0)
    expect(pushedToArchidekt()).toBe(true)
    const deck = await readDeck()
    expect(deck).toContain('Black Lotus')
    expect(deck).toContain('lastSynced:')
  })
})

test('a push whose deck file cannot be saved says the changes were sent', async () => {
  await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-08-01T00:00:00.000Z' })
  stubFetch(pushRoutes('2026-08-01T00:00:00.000Z'))
  const { rename } = fs
  const locked = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('winota-stax.md')) throw new Error('locked')
    await rename(from, to)
  })
  try {
    expect(await runDeckSync(['push'])).toBe(1)
  } finally {
    locked.mockRestore()
  }
  expect(pushedToArchidekt()).toBe(true)
  expect(logged()).toContain('Archidekt has the changes')
  // The next push would be judged against the old stamp, so a pull has to clear it.
  stubFetch(pushRoutes('2026-08-02T00:00:00.000Z'))
  expect(await runDeckSync(['push'])).toBe(1)
})

test('a deck named twice is pulled once', async () => {
  await writeLinkedDeck(TWO_SOL_RINGS, { sourceUpdatedAt: '2026-07-01T00:00:00.000Z' })
  stubFetch(pushRoutes('2026-08-01T00:00:00.000Z'))
  expect(await runDeckSync(['pull', 'winota-stax', 'Winota-Stax'])).toBe(0)
  expect(logged()).not.toContain('changed on disk')
})
