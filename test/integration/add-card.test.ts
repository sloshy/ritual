import { saveCardArt } from '../../src/list/card-art'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runCli } from './helpers/cli'
import {
  createWorkspace,
  removeWorkspace,
  seedCardCache,
  snapshotTree,
  withWorkspace,
  writeCollectionFile,
  writeConfig,
  writeDeckFile,
  writeWantedFile,
} from '../helpers/workspace'
import type { ScryfallCard } from '../../src/scryfall/types'
import { directFiles } from '../helpers/direct-files'

// ── Synthetic card cache ──────────────────────────────────────────────────────
// add-card resolves card names and printings from the local Scryfall cache, so
// the workspace gets a small synthetic cache.json: fake-but-well-formed cards,
// stamped freshly refreshed so no update prompt (or network call) can trigger.

type SeedPrinting = { set: string; setName: string; collectorNumber: string; finishes: string[] }

function seedPrintings(name: string, printings: SeedPrinting[]): ScryfallCard[] {
  return printings.map((p, i): ScryfallCard => ({
    id: `it-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${i}`,
    name,
    cmc: 1,
    type_line: 'Artifact',
    prices: {
      usd: '1.00',
      usd_foil: null,
      usd_etched: null,
      eur: null,
      eur_foil: null,
      tix: null,
    },
    finishes: p.finishes,
    games: ['paper'],
    set: p.set,
    set_name: p.setName,
    collector_number: p.collectorNumber,
    rarity: 'rare',
    color_identity: [],
    released_at: '2020-01-01',
  }))
}

const SEED_CARDS: Record<string, ScryfallCard[]> = {
  'Sol Ring': seedPrintings('Sol Ring', [
    { set: 'lea', setName: 'Limited Edition Alpha', collectorNumber: '270', finishes: ['nonfoil'] },
    {
      set: 'c21',
      setName: 'Commander 2021',
      collectorNumber: '263',
      finishes: ['nonfoil', 'foil'],
    },
  ]),
  'Lightning Bolt': seedPrintings('Lightning Bolt', [
    { set: 'lea', setName: 'Limited Edition Alpha', collectorNumber: '161', finishes: ['nonfoil'] },
    {
      set: 'sta',
      setName: 'Strixhaven Mystical Archive',
      collectorNumber: '42',
      finishes: ['nonfoil', 'foil', 'etched'],
    },
  ]),
  'Demonic Tutor': seedPrintings('Demonic Tutor', [
    { set: 'lea', setName: 'Limited Edition Alpha', collectorNumber: '105', finishes: ['nonfoil'] },
  ]),
}

// ── Error payload shapes ──────────────────────────────────────────────────────

type CliErrorPayload = {
  error: { code: string; message: string; details?: Record<string, unknown> }
}

type AddCardPayload = {
  listType: string
  slug: string
  name: string
  cardName: string
  set?: string
  collectorNumber?: string
  finish?: string
  condition?: string
  quantity?: number
  cardId: number
  section?: string
  dryRun?: boolean
}

let dir: string

beforeEach(async () => {
  dir = await createWorkspace()
  await seedCardCache(dir, SEED_CARDS)
  await writeDeckFile(dir, 'test', {
    name: 'Test Deck',
    cards: [{ quantity: 1, name: 'Demonic Tutor', cardId: 1 }],
  })
  await writeCollectionFile(dir, 'main', {
    entries: [{ name: 'Underground Sea', set: 'leb', collectorNumber: '286', cardId: 1 }],
  })
  await writeWantedFile(dir, 'needs', {
    entries: [{ name: 'Underground Sea', set: 'leb', collectorNumber: '286', cardId: 1 }],
  })
})

afterEach(async () => {
  await removeWorkspace(dir)
})

describe('add-card CLI (Integration)', () => {
  test('an empty cache under a declining policy fails once, with the preload advice', async () => {
    // `--no-input` makes the `ask` policy decline the bulk download; the run
    // then fails with the remedy rather than asking again on the way out.
    await withWorkspace(async (emptyDir) => {
      await writeDeckFile(emptyDir, 'test', { name: 'Test Deck', cards: [] })
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol Ring', '--no-input'],
        emptyDir,
      )

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('Card cache is not available.')
      expect(result.stderr).toContain('ritual cache preload-all')
      expect(result.stderr).not.toContain('Would you like to download')
      expect(result.stdout).not.toContain('Would you like to download')
    })
  })

  describe('flag validation', () => {
    test('rejects an invalid --finish at parse time', async () => {
      const result = await runCli(
        ['add-card', '--collection', 'main', 'Sol', 'Ring', '--finish', 'glossy'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('Invalid --finish')
      expect(result.stderr).toContain('nonfoil, foil, etched')
    })

    test('rejects an invalid --condition at parse time', async () => {
      const result = await runCli(
        ['add-card', '--collection', 'main', 'Sol', 'Ring', '--condition', 'MINT'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('Invalid condition')
      expect(result.stderr).toContain('NONE')
    })

    test('rejects a non-positive --quantity at parse time', async () => {
      const result = await runCli(['add-card', '--deck', 'test', 'Sol', 'Ring', '-q', '0'], dir)
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('positive integer')
    })

    test('rejects --quantity on a non-deck target', async () => {
      const result = await runCli(
        ['add-card', '--collection', 'main', 'Sol', 'Ring', '-q', '2'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--quantity applies only to deck targets')
    })

    test('rejects --name-only combined with --specific', async () => {
      const result = await runCli(
        ['add-card', '--wanted', 'needs', 'Sol', 'Ring', '--name-only', '--specific'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--name-only')
      expect(result.stderr).toContain('--specific')
    })

    test('rejects --set without --collector-number', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--set', 'lea', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('together')
    })

    test('a type prefix supplies the type when no type flag is passed', async () => {
      // The deck add path needs no printing prompt.
      const result = await runCli(
        ['add-card', 'deck:test', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const payload = JSON.parse(result.stdout) as { listType: string; slug: string }
      expect(payload.listType).toBe('deck')
    })

    test('a type prefix contradicting the type flag is a usage error, writing nothing', async () => {
      const before = await snapshotTree(dir)
      const result = await runCli(
        ['add-card', '--wanted', 'deck:test', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('--wanted')
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('rejects --name-only on a deck target', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--name-only', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('wanted list targets')
    })

    test('rejects --condition on a wanted target', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Sol',
          'Ring',
          '--name-only',
          '--condition',
          'NM',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('decks and collections only')
    })

    test('wanted add without a specificity flag fails when stdin is not a terminal', async () => {
      const result = await runCli(
        ['add-card', '--wanted', 'needs', 'Sol', 'Ring', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('--name-only')
    })
  })

  describe('deck adds', () => {
    test('the text result names the list, not its file', async () => {
      const result = await runCli(['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact'], dir)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain("Added '1 Sol Ring' to Test Deck (Main)")
    })

    test('adds a card and records the allocated card ID in the changelog', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.listType).toBe('deck')
      expect(json.cardName).toBe('Sol Ring')
      expect(json.quantity).toBe(1)
      expect(json.cardId).toBe(2)

      const deckContent = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deckContent).toContain('1 Sol Ring &2')

      const changelog = await fs.readFile(path.join(dir, 'decks', 'test.changes.md'), 'utf-8')
      expect(changelog).toContain('Sol Ring')
      expect(changelog).toContain('&2')
    })

    test('pins a printing onto the deck line with --set/--collector-number', async () => {
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Sol',
          'Ring',
          '--exact',
          '-q',
          '3',
          '--set',
          'C21',
          '--collector-number',
          '263',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.set).toBe('c21')
      expect(json.collectorNumber).toBe('263')
      expect(json.quantity).toBe(3)

      const deckContent = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deckContent).toContain('3 Sol Ring (C21:263) &2')
    })

    test('rejects a nonexistent printing pin, listing available printings', async () => {
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '999',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('LEA:161')
      expect(err.error.message).toContain('STA:42')
      expect(err.error.details?.available).toEqual([
        { set: 'lea', collectorNumber: '161' },
        { set: 'sta', collectorNumber: '42' },
      ])
    })

    test('returns not_found when the deck does not exist', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'nonexistent', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(3)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('not_found')
    })
  })

  describe('collection adds', () => {
    test('adds a fully pinned card with finish and condition', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'sta',
          '--collector-number',
          '42',
          '--finish',
          'etched',
          '--condition',
          'LP',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json).toMatchObject({
        listType: 'collection',
        slug: 'main',
        cardName: 'Lightning Bolt',
        set: 'sta',
        collectorNumber: '42',
        finish: 'etched',
        condition: 'LP',
        cardId: 2,
      })

      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).toContain('- Lightning Bolt (STA:42) [etched] [LP] &2')
    })

    test('--condition NONE records no condition and skips the prompt', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--condition',
          'NONE',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.condition).toBeUndefined()

      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).toContain('- Sol Ring (LEA:270) &2')
    })

    test('without a pin, non-interactive adds only accept a single-printing card', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Demonic',
          'Tutor',
          '--exact',
          '--condition',
          'NONE',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).toContain('- Demonic Tutor (LEA:105) &2')
    })

    test('without a pin, a multi-printing card fails non-interactively instead of guessing', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Sol',
          'Ring',
          '--exact',
          '--condition',
          'NONE',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(1)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('runtime_error')
      expect(err.error.message).toContain('--set')
      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).not.toContain('Sol Ring')
    })

    test('a multi-finish pin without --finish fails instead of leaving the prompt unanswered', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'sta',
          '--collector-number',
          '42',
          '--condition',
          'NONE',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('--finish')
      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).not.toContain('Lightning Bolt (STA:42)')
    })

    test('a missing --condition fails instead of leaving the prompt unanswered', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('--condition')
      const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
      expect(content).not.toContain('Sol Ring')
    })

    test('rejects a valid --finish the printing is not offered in', async () => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--finish',
          'foil',
          '--condition',
          'NM',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('not available in Foil')
      expect(err.error.details?.availableFinishes).toEqual(['nonfoil'])
    })
  })

  describe('wanted adds', () => {
    test('--name-only appends a name-only entry with a finish preference', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Sol',
          'Ring',
          '--exact',
          '--name-only',
          '--finish',
          'foil',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json).toMatchObject({
        listType: 'wanted',
        cardName: 'Sol Ring',
        finish: 'foil',
        cardId: 2,
      })
      expect(json.set).toBeUndefined()

      const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
      expect(content).toContain('- Sol Ring [foil] &2')
    })

    test('a printing pin implies the specific flow', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'sta',
          '--collector-number',
          '42',
          '--finish',
          'foil',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
      expect(content).toContain('- Lightning Bolt (STA:42) [foil] &2')
    })

    test('a wanted multi-finish pin without --finish fails instead of leaving the prompt unanswered', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'sta',
          '--collector-number',
          '42',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('--finish')
      const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
      expect(content).not.toContain('- Lightning Bolt (STA:42)')
    })

    test('--specific auto-accepts a single printing without prompting', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Demonic',
          'Tutor',
          '--exact',
          '--specific',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
      expect(content).toContain('- Demonic Tutor (LEA:105) &2')
    })

    test('--specific with multiple printings fails without a pin when non-interactive', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'needs',
          'Sol',
          'Ring',
          '--exact',
          '--specific',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(1)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('runtime_error')
      expect(err.error.message).toContain('--set')
      // The specific flow must NOT degrade to a name-only entry.
      const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
      expect(content).not.toContain('- Sol Ring')
    })

    test('--create makes a missing wanted list beside existing ones', async () => {
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          '--create',
          'fresh',
          'Sol',
          'Ring',
          '--exact',
          '--name-only',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.slug).toBe('fresh')
      expect(json.cardId).toBe(1)
      const content = await fs.readFile(path.join(dir, 'wanted', 'fresh.md'), 'utf-8')
      expect(content).toContain('- Sol Ring &1')
    })
  })

  describe('deck adds through the shared change engine', () => {
    test('merges copies onto an existing line and records one event per copy', async () => {
      await runCli(['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact'], dir)
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '-q', '3', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.cardId).toBe(2)
      expect(json.section).toBe('Main')

      const deck = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      // One line, not two: the copies merged onto the existing &2 entry.
      expect(deck).toContain('4 Sol Ring &2')
      expect(deck.match(/Sol Ring/g)).toHaveLength(1)

      const changelog = await fs.readFile(path.join(dir, 'decks', 'test.changes.md'), 'utf-8')
      // 1 event from the first add + 3 from `-q 3`.
      expect(changelog.match(/Added "Sol Ring"/g)).toHaveLength(4)
    })

    test("a deck organized as '## Mainboard' gains no second '## Main' section", async () => {
      await writeDeckFile(dir, 'custom', {
        name: 'Custom Sections',
        sections: [
          { name: 'Mainboard', cards: [{ quantity: 1, name: 'Demonic Tutor', cardId: 1 }] },
        ],
      })
      const result = await runCli(
        ['add-card', '--deck', 'custom', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      // Section resolution itself is pinned in test/unit/line-mutate.test.ts;
      // what this layer adds is that the resolved section reaches the payload.
      expect(result.exitCode).toBe(0)
      expect((JSON.parse(result.stdout) as AddCardPayload).section).toBe('Mainboard')
    })

    test('--finish and --section land the card annotated in the right section', async () => {
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Lightning',
          'Bolt',
          '--exact',
          '--set',
          'sta',
          '--collector-number',
          '42',
          '--finish',
          'foil',
          '--section',
          'Sideboard',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json).toMatchObject({ finish: 'foil', section: 'Sideboard' })
      const deck = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deck).toContain('## Sideboard')
      expect(deck).toContain('1 Lightning Bolt (STA:42) [foil] &2')
    })

    test('--commander lands the card in the Commander section', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '--commander', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      expect((JSON.parse(result.stdout) as AddCardPayload).section).toBe('Commander')
      const deck = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deck.indexOf('## Commander')).toBeLessThan(deck.indexOf('## Main'))
      // The add emits the add event *and* a set-commander event.
      const changelog = await fs.readFile(path.join(dir, 'decks', 'test.changes.md'), 'utf-8')
      expect(changelog).toContain('Added "Sol Ring"')
      expect(changelog).toContain('Set "Sol Ring" as commander')
    })

    test('--condition writes the grade, and NONE writes an ungraded line', async () => {
      const graded = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '--condition', 'LP'],
        dir,
      )
      expect(graded.exitCode).toBe(0)
      let deck = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deck).toContain('1 Sol Ring [LP] &2')

      const ungraded = await runCli(
        ['add-card', '--deck', 'test', 'Lightning', 'Bolt', '--exact', '--condition', 'NONE'],
        dir,
      )
      expect(ungraded.exitCode).toBe(0)
      deck = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deck).toContain('1 Lightning Bolt &3')
      expect(deck).not.toContain('Lightning Bolt [')
    })

    test('a line wearing custom art is another card, so the copy starts its own line', async () => {
      const file = await writeDeckFile(dir, 'worn', {
        name: 'Worn Deck',
        cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
      })
      await saveCardArt(directFiles, file, new Map([[1, { file: 'ring.png' }]]))
      const result = await runCli(['add-card', '--deck', 'worn', 'Sol', 'Ring', '--exact'], dir)
      expect(result.exitCode).toBe(0)
      const deck = await fs.readFile(file, 'utf-8')
      expect(deck).toContain('- 1 Sol Ring &1\n- 1 Sol Ring &2')
    })

    test('rejects a --finish the pinned printing is not offered in', async () => {
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--finish',
          'foil',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.message).toContain('not available in Foil')
    })

    test.each([
      { flags: ['--section', 'Nope'], label: '--section' },
      { flags: ['--commander'], label: '--commander' },
    ])('rejects $label on a collection target', async ({ flags }) => {
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'main',
          'Sol',
          'Ring',
          '--exact',
          ...flags,
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.message).toContain('deck targets')
    })

    test('rejects --commander on a wanted target too', async () => {
      const result = await runCli(
        ['add-card', '--wanted', 'needs', 'Sol', 'Ring', '--exact', '--name-only', '--commander'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('deck targets')
    })
  })

  describe('auto-creation and failure debris', () => {
    test('creates the first-ever wanted list in an empty workspace', async () => {
      const empty = await createWorkspace({ dirs: [] })
      await seedCardCache(empty, SEED_CARDS)
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          'My Wants',
          'Sol',
          'Ring',
          '--exact',
          '--name-only',
          '--output',
          'json',
        ],
        empty,
      )
      expect(result.exitCode).toBe(0)
      const content = await fs.readFile(path.join(empty, 'wanted', 'My Wants.md'), 'utf-8')
      expect(content).toContain('- Sol Ring &1')
      await removeWorkspace(empty)
    })

    test('creates the first-ever collection in an empty workspace', async () => {
      const empty = await createWorkspace({ dirs: [] })
      await seedCardCache(empty, SEED_CARDS)
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'Main Binder',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--condition',
          'NONE',
          '--output',
          'json',
        ],
        empty,
      )
      expect(result.exitCode).toBe(0)
      const content = await fs.readFile(path.join(empty, 'collections', 'Main Binder.md'), 'utf-8')
      expect(content).toContain('- Sol Ring (LEA:270) &1')
      await removeWorkspace(empty)
    })

    test('a name that folds onto an existing collection resolves to it, never a twin', async () => {
      // The resolver folds names the same way `ritual new` does, so the
      // auto-create path is never reached for a colliding name: the card lands
      // in `Atraxa Binder.md` and no `atraxa binder.md` appears beside it.
      await writeCollectionFile(dir, 'Atraxa Binder', { entries: [] })
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'atraxa binder',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--condition',
          'NONE',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const files = await fs.readdir(path.join(dir, 'collections'))
      expect(files).not.toContain('atraxa binder.md')
      const content = await fs.readFile(path.join(dir, 'collections', 'Atraxa Binder.md'), 'utf-8')
      expect(content).toContain('- Sol Ring (LEA:270) &1')
    })

    test('a near-miss name beside existing lists is refused with a suggestion, writing nothing', async () => {
      const before = await snapshotTree(dir)
      const result = await runCli(
        [
          'add-card',
          '--collection',
          'mian',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--condition',
          'NONE',
        ],
        dir,
      )
      expect(result.exitCode).toBe(3)
      expect(result.stderr).toContain("Did you mean 'main'?")
      expect(result.stderr).toContain('--create')
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('a near-miss reports its suggestion in the --output json envelope', async () => {
      const result = await runCli(
        ['add-card', 'mian', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(3)
      const err = JSON.parse(result.stderr) as CliErrorPayload & {
        error: { messageKey?: string; messageParams?: Record<string, string> }
      }
      expect(err.error.messageKey).toBe('errors.resolveList.didYouMean')
      expect(err.error.messageParams?.names).toBe("'main'")
    })

    test('a near-miss deck name is suggested beside the new-deck advice', async () => {
      const result = await runCli(['add-card', '--deck', 'tset', 'Sol', 'Ring', '--exact'], dir)
      expect(result.exitCode).toBe(3)
      expect(result.stderr).toContain("Did you mean 'test'?")
      expect(result.stderr).toContain('ritual new deck')
    })

    test.each([[['--create']], [['--deck', '--create']]])(
      '%p without a collection or wanted type is a usage error, writing nothing',
      async (flags) => {
        const before = await snapshotTree(dir)
        const result = await runCli(['add-card', ...flags, 'fresh', 'Sol', 'Ring', '--exact'], dir)
        expect(result.exitCode).toBe(2)
        expect(result.stderr).toContain('--create')
        expect(await snapshotTree(dir)).toEqual(before)
      },
    )

    test('--create naming an existing list adds to it, never a twin', async () => {
      const result = await runCli(
        ['add-card', '--wanted', '--create', 'needs', 'Sol', 'Ring', '--exact', '--name-only'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      expect(await fs.readdir(path.join(dir, 'wanted'))).not.toContain('needs 2.md')
      expect(await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')).toContain(
        '- Sol Ring &2',
      )
    })

    test('a missing deck is still an error in an empty workspace', async () => {
      const empty = await createWorkspace({ dirs: [] })
      await seedCardCache(empty, SEED_CARDS)
      const result = await runCli(
        ['add-card', '--deck', 'nope', 'Sol', 'Ring', '--exact', '--output', 'json'],
        empty,
      )
      expect(result.exitCode).toBe(3)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.message).toContain('ritual new deck')
      await removeWorkspace(empty)
    })

    test('an add that fails validation after resolving the target creates no list file', async () => {
      // The cache-gate test below fails before the target is ever resolved; this
      // one reaches printing validation with a list that would have to be
      // created, which is what deferring ensureTargetFile to write time protects.
      const before = await snapshotTree(dir)
      const result = await runCli(
        [
          'add-card',
          '--collection',
          '--create',
          'Brand New',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '999',
          '--condition',
          'NONE',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('an add that fails on the empty card cache creates no list file', async () => {
      const noCache = await createWorkspace()
      const before = await snapshotTree(noCache)
      const result = await runCli(
        ['add-card', '--wanted', 'Brand New', 'Sol', 'Ring', '--exact', '--name-only'],
        noCache,
      )
      expect(result.exitCode).toBe(1)
      expect(await snapshotTree(noCache)).toEqual(before)
      await removeWorkspace(noCache)
    })
  })

  describe('--dry-run', () => {
    test('a deck dry run reports the add and writes nothing', async () => {
      const before = await snapshotTree(dir)
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Sol',
          'Ring',
          '--exact',
          '-q',
          '2',
          '--dry-run',
          '--output',
          'json',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload & { dryRun?: boolean }
      expect(json).toMatchObject({ dryRun: true, cardId: 2, quantity: 2, section: 'Main' })
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('a dry run does not backfill a missing &N onto an existing line', async () => {
      // The backfill is what would otherwise rewrite this file: without the
      // dry-run opt-out, `1 Mana Crypt` gains an `&N` and a `.sha256` sidecar.
      await fs.writeFile(
        path.join(dir, 'decks', 'raw.md'),
        '---\nname: Raw Deck\n---\n\n## Main\n1 Mana Crypt\n',
        'utf-8',
      )
      const before = await snapshotTree(dir)
      const result = await runCli(
        ['add-card', '--deck', 'raw', 'Sol', 'Ring', '--exact', '--dry-run', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('a dry run against a missing list creates neither the file nor its sidecar', async () => {
      const before = await snapshotTree(dir)
      const result = await runCli(
        [
          'add-card',
          '--wanted',
          '--create',
          'Brand New',
          'Sol',
          'Ring',
          '--exact',
          '--name-only',
          '--dry-run',
        ],
        dir,
      )
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('[dry-run] Would add to Brand New: - Sol Ring &1')
      expect(await snapshotTree(dir)).toEqual(before)
    })

    test('a dry run still validates: an unavailable finish is refused', async () => {
      const before = await snapshotTree(dir)
      const result = await runCli(
        [
          'add-card',
          '--deck',
          'test',
          'Sol',
          'Ring',
          '--exact',
          '--set',
          'lea',
          '--collector-number',
          '270',
          '--finish',
          'foil',
          '--dry-run',
        ],
        dir,
      )
      expect(result.exitCode).toBe(2)
      expect(await snapshotTree(dir)).toEqual(before)
    })
  })

  describe('card name resolution', () => {
    test('--exact with no matching card returns not_found', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Blightsteel', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(3)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('not_found')
      expect(err.error.message).toContain('No exact match')
    })

    test('a search matching no cached card returns not_found without --exact', async () => {
      const result = await runCli(['add-card', '--deck', 'test', 'Zzzzz', '--output', 'json'], dir)
      expect(result.exitCode).toBe(3)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('not_found')
      expect(err.error.message).toContain('No cards found')
    })

    test('a partial name without a terminal is rejected instead of auto-picking', async () => {
      const result = await runCli(['add-card', '--deck', 'test', 'Sol', '--output', 'json'], dir)
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.code).toBe('usage_error')
      expect(err.error.message).toContain('pass the full card name')
      // Nothing may have been written from a silent first-suggestion pick.
      const deckContent = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deckContent).not.toContain('Sol Ring')
    })

    test('a multi-term partial name counts as a match, not a miss', async () => {
      // "lig bol" is nowhere in "Lightning Bolt" contiguously — each term is
      // matched on its own, so the picker has something to offer and the run
      // fails for want of a terminal rather than for want of a card.
      const result = await runCli(
        ['add-card', '--deck', 'test', 'lig', 'bol', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(2)
      const err = JSON.parse(result.stderr) as CliErrorPayload
      expect(err.error.message).toContain('pass the full card name')
    })

    test('a full card name without --exact still resolves when non-interactive', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.cardName).toBe('Sol Ring')
    })
  })

  describe('output discipline', () => {
    test('json output keeps stdout to exactly the payload', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '--output', 'json'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      // JSON.parse over the whole stream fails if any chatter leaks onto stdout.
      const json = JSON.parse(result.stdout) as AddCardPayload
      expect(json.cardName).toBe('Sol Ring')
      expect(result.stdout.trim().startsWith('{')).toBe(true)
    })

    test('--quiet suppresses all text output on success', async () => {
      const result = await runCli(
        ['add-card', '--deck', 'test', 'Sol', 'Ring', '--exact', '--quiet'],
        dir,
      )
      expect(result.exitCode).toBe(0)
      expect(result.stdout.trim()).toBe('')
      const deckContent = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
      expect(deckContent).toContain('1 Sol Ring &2')
    })
  })
})

describe('add-card language (Integration)', () => {
  test('per-language objects of one printing still count as a single printing for non-interactive adds', async () => {
    // Under an all_cards cache a single printing appears once per language; a
    // pick-free add must recognize it as one printing, not two candidates.
    const base = seedPrintings('Demonic Tutor', [
      {
        set: 'lea',
        setName: 'Limited Edition Alpha',
        collectorNumber: '105',
        finishes: ['nonfoil'],
      },
    ])[0]!
    // `replace` overwrites the whole cache, as an `all_cards` bulk (per-language
    // objects) would populate it.
    await seedCardCache(
      dir,
      { 'Demonic Tutor': [base, { ...base, id: 'dt-lea-ja', lang: 'ja' }] },
      { replace: true },
    )
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Demonic',
        'Tutor',
        '--exact',
        '--condition',
        'NONE',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { language?: string }
    // The printing exists in the default language (en), so no token is stamped.
    expect(json.language).toBeUndefined()
    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Demonic Tutor (LEA:105) &2')
  })

  test('a printing that only exists in another language stamps that language on a silent add', async () => {
    const base = seedPrintings('Demonic Tutor', [
      { set: 'sta', setName: 'Mystical Archive JP', collectorNumber: '999', finishes: ['nonfoil'] },
    ])[0]!
    await seedCardCache(
      dir,
      { 'Demonic Tutor': [{ ...base, id: 'dt-sta-ja', lang: 'ja' }] },
      { replace: true },
    )
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Demonic',
        'Tutor',
        '--exact',
        '--condition',
        'NONE',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { language?: string }
    expect(json.language).toBe('ja')
    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Demonic Tutor (STA:999) [ja] &2')
  })

  test('a non-en defaultLanguage stamps the new entry with its token', async () => {
    await writeConfig(dir, { defaultLanguage: 'ja' })
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Sol',
        'Ring',
        '--exact',
        '--set',
        'lea',
        '--collector-number',
        '270',
        '--condition',
        'NONE',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { language?: string }
    expect(json.language).toBe('ja')

    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Sol Ring (LEA:270) [ja] &2')
  })

  test('--language overrides the configured default, and en means a bare line', async () => {
    await writeConfig(dir, { defaultLanguage: 'ja' })
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Sol',
        'Ring',
        '--exact',
        '--set',
        'lea',
        '--collector-number',
        '270',
        '--condition',
        'NONE',
        '--language',
        'en',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Sol Ring (LEA:270) &2')
    expect(content).not.toContain('[ja]')
  })

  test('--language accepts an alias (jp) and records the canonical code', async () => {
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Sol',
        'Ring',
        '--exact',
        '--set',
        'lea',
        '--collector-number',
        '270',
        '--condition',
        'NONE',
        '--language',
        'jp',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { language?: string }
    expect(json.language).toBe('ja')
    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Sol Ring (LEA:270) [ja] &2')
  })

  test('rejects an unknown --language at parse time', async () => {
    const result = await runCli(
      ['add-card', '--collection', 'main', 'Sol', 'Ring', '--language', 'klingon'],
      dir,
    )
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('Invalid language "klingon"')
  })

  test('a [ja] deck add never merges onto the existing English line', async () => {
    // The deck already holds a bare (English) Demonic Tutor &1: the Japanese
    // copy is a different physical variant and must get its own line and id.
    const result = await runCli(
      ['add-card', '--deck', 'test', 'Demonic', 'Tutor', '--exact', '--language', 'ja'],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const deckContent = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
    expect(deckContent).toContain('1 Demonic Tutor &1')
    expect(deckContent).toContain('1 Demonic Tutor [ja] &2')
  })

  test('a name-only wanted add records the configured default language', async () => {
    await writeConfig(dir, { defaultLanguage: 'ja' })
    const result = await runCli(
      ['add-card', '--wanted', 'needs', 'Sol', 'Ring', '--exact', '--name-only'],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
    expect(content).toContain('- Sol Ring [ja] &2')
  })
})

describe('add-card --tag (Integration)', () => {
  test('a tagged collection add writes the tokens and rides the changelog add', async () => {
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Lightning',
        'Bolt',
        '--exact',
        '--set',
        'sta',
        '--collector-number',
        '42',
        '--finish',
        'etched',
        '--condition',
        'NONE',
        '--tag',
        'Staple, Card Draw',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { tags?: string[] }
    expect(json.tags).toEqual(['Card Draw', 'Staple'])

    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Lightning Bolt (STA:42) [etched] #Card Draw, Staple &2')

    // Tags ride the add event (its JSON line), not its rendered prose line,
    // which still parses as a plain add.
    const changelog = await fs.readFile(path.join(dir, 'collections', 'main.changes.md'), 'utf-8')
    expect(changelog).toContain('- Added "Lightning Bolt" (STA:42) [etched] &2')
    expect(changelog).toContain('"tags":["Card Draw","Staple"]')
  })

  test('a deck add carries the tags onto the new line', async () => {
    const result = await runCli(
      ['add-card', '--deck', 'test', 'Sol', 'Ring', '--tag', 'edh', '--output', 'json'],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { tags?: string[] }
    expect(json.tags).toEqual(['edh'])

    const content = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
    expect(content).toContain('1 Sol Ring #edh &2')
  })

  test('a name-only wanted add takes tags too', async () => {
    const result = await runCli(
      [
        'add-card',
        '--wanted',
        'needs',
        'Demonic',
        'Tutor',
        '--exact',
        '--name-only',
        '--tag',
        'budget',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { tags?: string[] }
    expect(json.tags).toEqual(['budget'])

    const content = await fs.readFile(path.join(dir, 'wanted', 'needs.md'), 'utf-8')
    expect(content).toContain('- Demonic Tutor #budget &2')
  })

  test('an empty --tag value is rejected at parse time', async () => {
    const result = await runCli(['add-card', '--deck', 'test', 'Sol', 'Ring', '--tag', ', ,'], dir)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('--tag needs at least one tag')
  })
})

describe('add-card --label (Integration)', () => {
  test('a labeled collection add writes the token and rides the changelog add', async () => {
    const result = await runCli(
      [
        'add-card',
        '--collection',
        'main',
        'Lightning',
        'Bolt',
        '--exact',
        '--set',
        'sta',
        '--collector-number',
        '42',
        '--finish',
        'etched',
        '--condition',
        'NONE',
        '--label',
        'trade,sale',
        '--output',
        'json',
      ],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { labels?: string[] }
    expect(json.labels).toEqual(['sale', 'trade'])

    const content = await fs.readFile(path.join(dir, 'collections', 'main.md'), 'utf-8')
    expect(content).toContain('- Lightning Bolt (STA:42) [etched] [sale,trade] &2')

    // The changelog text line stays label-free (labels ride the add event, not
    // its rendered line), so it must still parse as a plain add.
    const changelog = await fs.readFile(path.join(dir, 'collections', 'main.changes.md'), 'utf-8')
    expect(changelog).toContain('- Added "Lightning Bolt" (STA:42) [etched] &2')
  })

  test('a deck add takes an inherited proxy away with no-proxy', async () => {
    // The plain Sol Ring line inherits the deck's `proxy` default, so a real
    // copy (`--label no-proxy`) must start its own line rather than merge.
    const deckPath = await writeDeckFile(dir, 'test', {
      name: 'Test Deck',
      frontMatter: { labels: ['proxy'] },
      cards: [
        { quantity: 1, name: 'Demonic Tutor', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', cardId: 2 },
      ],
    })
    const result = await runCli(
      ['add-card', '--deck', 'test', 'Sol', 'Ring', '--label', 'no-proxy', '--output', 'json'],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { labels?: string[] }
    expect(json.labels).toEqual(['no-proxy'])

    const content = await fs.readFile(deckPath, 'utf-8')
    expect(content).toContain('- 1 Sol Ring &2')
    expect(content).toMatch(/- 1 Sol Ring.*\[no-proxy\] &3/)
  })

  test('a deck add carries a proxy label onto the new line', async () => {
    const result = await runCli(
      ['add-card', '--deck', 'test', 'Sol', 'Ring', '--label', 'proxy', '--output', 'json'],
      dir,
    )
    expect(result.exitCode).toBe(0)
    const json = JSON.parse(result.stdout) as AddCardPayload & { labels?: string[] }
    expect(json.labels).toEqual(['proxy'])

    const content = await fs.readFile(path.join(dir, 'decks', 'test.md'), 'utf-8')
    expect(content).toMatch(/1 Sol Ring.*\[proxy\] &\d+/)
  })

  test('rejects a collection-only label on a deck target', async () => {
    const result = await runCli(
      ['add-card', '--deck', 'test', 'Sol', 'Ring', '--label', 'sale', '--output', 'json'],
      dir,
    )
    expect(result.exitCode).toBe(2)
    const err = JSON.parse(result.stderr) as CliErrorPayload
    expect(err.error.code).toBe('usage_error')
    expect(err.error.message).toContain('Decks only carry these labels: proxy')
  })

  test('rejects an illegal combination at parse time', async () => {
    const result = await runCli(
      ['add-card', '--collection', 'main', 'Sol', 'Ring', '--label', 'keep,sale'],
      dir,
    )
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain("'keep' cannot be combined")
  })
})
