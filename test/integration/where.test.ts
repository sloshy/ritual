import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { runCli, withTempDir } from './helpers/cli'
import {
  createWorkspace,
  removeWorkspace,
  writeCollectionFile,
  writeDeckFile,
  writeWantedFile,
} from '../helpers/workspace'
import type { MovePhysicalCard } from '../../src/card/card-index-types'
import type { CardIndexRows } from '../../src/admin/api/card-index'
import type { WhereNotFoundDetails } from '../../src/commands/where'
import { ExitCode } from '../../src/util/errors'

/** The `--output json` error envelope `where` writes to stderr. */
type WhereErrorEnvelope = {
  error: { code: string; messageKey: string; details?: WhereNotFoundDetails }
}

const FUZZY_HINT = 'Re-run with --fuzzy to list every one of them.'

/**
 * A deck (Main and Sideboard), a sectioned collection with a `trade` default,
 * and a wanted list, sharing Lightning Bolt and two Ajanis whose names share a
 * prefix. `where` is read-only and never touches the card cache, so nothing
 * else is seeded. Row folding, ranking and the printing cell are pinned on
 * `whereRows` in test/unit/commands/where.test.ts; this covers the command.
 */
async function seedWorkspace(dir: string): Promise<void> {
  await writeDeckFile(dir, 'burn', {
    name: 'Burn',
    sections: [
      {
        name: 'Main',
        cards: [
          { quantity: 2, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
          { quantity: 1, name: 'Ajani Goldmane', cardId: 2 },
        ],
      },
      {
        name: 'Sideboard',
        cards: [
          {
            quantity: 1,
            name: 'Lightning Bolt',
            set: '2xm',
            collectorNumber: '141',
            finish: 'foil',
            cardId: 3,
          },
        ],
      },
    ],
  })
  await writeCollectionFile(dir, 'binder', {
    title: 'Binder',
    labels: ['trade'],
    entries: [
      { name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 1, section: 'Red' },
      { name: 'Ajani, Nacatl Pariah', set: 'mh3', collectorNumber: '237', cardId: 2 },
    ],
  })
  await writeWantedFile(dir, 'needs', {
    title: 'Needs',
    entries: [{ name: 'Lightning Bolt', cardId: 1 }],
  })
}

/** The seeded workspace every read-only test shares. */
let dir: string

beforeAll(async () => {
  dir = await createWorkspace()
  await seedWorkspace(dir)
})

afterAll(async () => {
  await removeWorkspace(dir)
})

function errorOf(stderr: string): WhereErrorEnvelope['error'] {
  return (JSON.parse(stderr) as WhereErrorEnvelope).error
}

describe('where command (Integration)', () => {
  test('tabulates every copy of the exact name across the three list types', async () => {
    const result = await runCli(['where', 'lightning bolt'], dir)

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe('')
    const lines = result.stdout.trimEnd().split('\n')
    expect(lines[0]).toMatch(/^Qty\s+Card\s+Type\s+List\s+Section\s+Printing$/)
    expect(lines.slice(1).map((line) => line.trim().split(/\s{2,}/))).toEqual([
      ['2', 'Lightning Bolt', 'deck', 'Burn', 'Main', 'LEA:161'],
      ['1', 'Lightning Bolt', 'deck', 'Burn', 'Sideboard', '2XM:141 [foil]'],
      ['1', 'Lightning Bolt', 'collection', 'Binder', 'Red', 'M10:146 [trade]'],
      ['1', 'Lightning Bolt', 'wanted list', 'Needs', 'Main', 'no printing'],
    ])
  }, 60_000)

  test('--output json returns one index row per physical copy', async () => {
    const result = await runCli(['where', 'Lightning Bolt', '--output', 'json'], dir)

    expect(result.exitCode).toBe(0)
    const body = JSON.parse(result.stdout) as CardIndexRows
    expect(Object.keys(body).sort()).toEqual(['cards', 'warnings'])
    expect(body.warnings).toEqual([])
    expect(body.cards).toHaveLength(5)
    expect(body.cards[2]).toMatchObject({
      listType: 'deck',
      listSlug: 'burn',
      listName: 'Burn',
      section: 'Sideboard',
      set: '2xm',
      collectorNumber: '141',
      finish: 'foil',
      cardId: 3,
    })
    expect(body.cards[3]).toMatchObject({
      listType: 'collection',
      listName: 'Binder',
      section: 'Red',
      effectiveLabels: ['trade'],
    })
  }, 60_000)

  test('--set narrows to copies of that set, in any casing', async () => {
    const result = await runCli(
      ['where', 'Lightning Bolt', '--set', 'LEA', '--output', 'json'],
      dir,
    )

    expect(result.exitCode).toBe(0)
    const body = JSON.parse(result.stdout) as CardIndexRows
    expect(body.cards.map((card) => `${card.listSlug}:${card.set}`)).toEqual([
      'burn:lea',
      'burn:lea',
    ])
  }, 60_000)

  test('an exact miss suggests the held names a term search finds, exiting 3', async () => {
    const text = await runCli(['where', 'ajani'], dir)
    expect(text.exitCode).toBe(ExitCode.NotFound)
    expect(text.stdout).toBe('')
    expect(text.stderr).toContain("No list holds a card named 'ajani'.")
    expect(text.stderr).toContain('  - Ajani Goldmane\n  - Ajani, Nacatl Pariah')
    expect(text.stderr).toContain(FUZZY_HINT)

    // stdout still carries the (empty) payload; the failure is on stderr.
    const json = await runCli(['where', 'ajani', '--output', 'json'], dir)
    expect(json.exitCode).toBe(ExitCode.NotFound)
    expect(JSON.parse(json.stdout)).toEqual({ cards: [], warnings: [] })
    const error = errorOf(json.stderr)
    expect(error.code).toBe('not_found')
    expect(error.messageKey).toBe('cli.where.notFound')
    expect(error.details?.suggestions).toEqual(['Ajani Goldmane', 'Ajani, Nacatl Pariah'])
  }, 60_000)

  test('suggestions come only from the lists searched', async () => {
    const result = await runCli(['where', 'ajani', '--collection', '--output', 'json'], dir)

    expect(result.exitCode).toBe(ExitCode.NotFound)
    expect(errorOf(result.stderr).details?.suggestions).toEqual(['Ajani, Nacatl Pariah'])
  }, 60_000)

  test('an exact miss with nothing to suggest is a plain not-found', async () => {
    const text = await runCli(['where', 'Mana Crypt'], dir)
    expect(text.exitCode).toBe(ExitCode.NotFound)
    expect(text.stderr).toBe("No list holds a card named 'Mana Crypt'.\n")

    const json = await runCli(['where', 'Mana Crypt', '--output', 'json'], dir)
    expect(json.exitCode).toBe(ExitCode.NotFound)
    expect(errorOf(json.stderr).details).toBeUndefined()
  }, 60_000)

  test('a --fuzzy miss suggests nothing', async () => {
    const text = await runCli(['where', 'zzyzx', '--fuzzy'], dir)
    expect(text.exitCode).toBe(ExitCode.NotFound)
    expect(text.stderr).not.toContain(FUZZY_HINT)

    const json = await runCli(['where', 'zzyzx', '--fuzzy', '--output', 'json'], dir)
    expect(json.exitCode).toBe(ExitCode.NotFound)
    expect(errorOf(json.stderr).details).toBeUndefined()
  }, 60_000)

  test('--fuzzy lists every card whose name holds the terms', async () => {
    const result = await runCli(['where', 'ajani', '--fuzzy', '--output', 'ndjson'], dir)

    expect(result.exitCode).toBe(0)
    const names = result.stdout
      .trimEnd()
      .split('\n')
      .map((line) => (JSON.parse(line) as MovePhysicalCard).name)
    expect(names).toEqual(['Ajani Goldmane', 'Ajani, Nacatl Pariah'])
  }, 60_000)

  test('--collection restricts the search to collections', async () => {
    const result = await runCli(
      ['where', 'Lightning Bolt', '--collection', '--output', 'json'],
      dir,
    )

    expect(result.exitCode).toBe(0)
    const body = JSON.parse(result.stdout) as CardIndexRows
    expect(body.cards.map((card) => card.listSlug)).toEqual(['binder'])
  }, 60_000)

  test('two list-type flags are a usage error', async () => {
    const result = await runCli(
      ['where', 'Lightning Bolt', '--deck', '--wanted', '--output', 'json'],
      dir,
    )

    expect(result.exitCode).toBe(ExitCode.UsageError)
    expect(result.stdout).toBe('')
    expect(errorOf(result.stderr).code).toBe('usage_error')
  }, 60_000)

  test('a name with no letters or digits is a usage error, not a search for everything', async () => {
    const text = await runCli(['where', '!!'], dir)
    expect(text.exitCode).toBe(ExitCode.UsageError)
    expect(text.stdout).toBe('')

    const json = await runCli(['where', '!!', '--output', 'json'], dir)
    expect(json.exitCode).toBe(ExitCode.UsageError)
    expect(json.stdout).toBe('')
    expect(errorOf(json.stderr).messageKey).toBe('cli.where.nameEmpty')
  }, 60_000)

  test('a list that cannot be read is warned about on stderr and in the payload', async () => {
    await withTempDir(async (brokenDir) => {
      await seedWorkspace(brokenDir)
      await Bun.write(
        `${brokenDir}/collections/broken.md`,
        '# Broken\n\n- this line is not a card entry at all\n',
      )

      const result = await runCli(['where', 'Lightning Bolt', '--output', 'json'], brokenDir)

      expect(result.exitCode).toBe(0)
      const body = JSON.parse(result.stdout) as CardIndexRows
      expect(body.warnings).toHaveLength(1)
      expect(body.warnings[0]).toContain('collections/broken.md')
      expect(result.stderr).toContain('collections/broken.md')
    })
  }, 60_000)
})
