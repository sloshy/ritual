import { describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ExitCode } from '../../src/util/errors'
import { runCli } from './helpers/cli'
import { withWorkspace } from '../helpers/workspace'
import { keyedMessage } from '../helpers/api-message'
import type { SyncMessage } from '../../src/sync/message'
import { readCategoriesSidecar } from '../helpers/card-categories'

/**
 * The scripted (`--columns`) CSV path of `ritual import`, from the CLI in.
 * The conversion engine's semantics are pinned in test/unit and
 * `csv-apply.test.ts`; these cover what the command itself decides and says:
 * the header-row assumption, the column-width check, and the disclosure that a
 * run replaced an existing list.
 */
describe('import CSV scripted path (Integration)', () => {
  const headerless = 'Lightning Bolt,lea,161,4\nShock,m20,160,2\n'
  const columns = 'name=1,set=2,collector-number=3,quantity=4'

  test('names the row it dropped and warns when that row looks like data', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'headerless.csv')
      await fs.writeFile(source, headerless)

      const result = await runCli(
        ['import', source, '--type', 'collection', '--name', 'Binder', '--columns', columns],
        dir,
      )

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Skipping header row: Lightning Bolt,lea,161,4')
      expect(result.stderr).toContain('does not look like a header')
      expect(result.stderr).toContain('--no-header')
      // The default is still deterministic: the row really was dropped.
      const list = await fs.readFile(path.join(dir, 'collections', 'Binder.md'), 'utf-8')
      expect(list).not.toContain('Lightning Bolt')
    })
  })

  test('--no-header wins outright: the row is imported and neither line is printed', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'headerless.csv')
      await fs.writeFile(source, headerless)

      const result = await runCli(
        [
          'import',
          source,
          '--type',
          'collection',
          '--name',
          'Binder',
          '--columns',
          columns,
          '--no-header',
        ],
        dir,
      )

      expect(result.exitCode).toBe(0)
      expect(result.stdout).not.toContain('Skipping header row')
      expect(result.stderr).not.toContain('does not look like a header')
      const list = await fs.readFile(path.join(dir, 'collections', 'Binder.md'), 'utf-8')
      expect(list).toContain('Lightning Bolt (LEA:161)')
    })
  })

  test('a real header row is dropped quietly, with no data warning', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, `Name,Set,Collector Number,Quantity\n${headerless}`)

      const result = await runCli(
        ['import', source, '--type', 'collection', '--name', 'Binder', '--columns', columns],
        dir,
      )

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Skipping header row: Name,Set,Collector Number,Quantity')
      expect(result.stderr).not.toContain('does not look like a header')
    })
  })

  test('a missing source file is a not-found naming the file', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'absent.csv')

      const result = await runCli(
        ['import', source, '--type', 'collection', '--name', 'binder'],
        dir,
      )

      expect(result.exitCode).toBe(ExitCode.NotFound)
      expect(result.stderr.trim()).toBe(`Could not read CSV file: ${source}`)
    })
  })

  test('an out-of-range column is one usage error naming the index and the width', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, headerless)

      const result = await runCli(
        [
          'import',
          source,
          '--type',
          'wanted',
          '--name',
          'OOR',
          '--columns',
          'name=99',
          '--no-header',
        ],
        dir,
      )

      expect(result.exitCode).toBe(ExitCode.UsageError)
      expect(result.stderr).toContain("Column 99 (mapped to 'name') does not exist")
      expect(result.stderr).toContain('the file has 4 columns')
      // Not a single per-row complaint about the data.
      expect(result.stderr).not.toContain('Missing card name')
    })
  })

  test('replacing an existing list says so, and --dry-run previews the replacement', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, headerless)
      const args = [
        'import',
        source,
        '--type',
        'wanted',
        '--name',
        'ToBuy',
        '--columns',
        columns,
        '--no-header',
      ]
      const created = await runCli(args, dir)
      // The counts are rendered nouns: a literal `{cards}` or `card(s)` would show here.
      expect(created.stdout).toContain("Imported 6 cards into wanted 'ToBuy': ")

      const preview = await runCli([...args, '--yes', '--dry-run', '--output', 'json'], dir)
      expect(preview.exitCode).toBe(0)
      type Payload = { mode: string; dryRun: boolean; replacesExisting: boolean }
      const payload = JSON.parse(preview.stdout) as Payload
      expect(payload).toMatchObject({ mode: 'overwrite', dryRun: true, replacesExisting: true })

      const previewText = await runCli([...args, '--yes', '--dry-run'], dir)
      expect(previewText.stdout).toContain(
        "[dry-run] Would overwrite wanted 'ToBuy' with 6 cards: ",
      )
      const otherArgs = args.map((arg) => (arg === 'ToBuy' ? 'Other' : arg))
      const previewCreate = await runCli([...otherArgs, '--dry-run'], dir)
      expect(previewCreate.stdout).toContain("[dry-run] Would import 6 cards into wanted 'Other': ")

      const overwrite = await runCli([...args, '--yes'], dir)
      expect(overwrite.exitCode).toBe(0)
      // Essential, so it survives --quiet and lands on stderr.
      expect(overwrite.stderr).toContain('Overwriting ToBuy.md...')

      const quiet = await runCli([...args, '--yes', '--quiet'], dir)
      expect(quiet.stdout).toBe('')
      expect(quiet.stderr).toContain('Overwriting ToBuy.md...')
    })
    // Six CLI runs: close to the default 5 seconds beside the rest of the suite.
  }, 20_000)

  test('--overwrite of a name that only folds onto an existing list replaces that file', async () => {
    // Like the URL/text paths: `trade binder` beside `Trade Binder.md` is the
    // existing list, not a twin every name-resolving command would call ambiguous.
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, headerless)
      const args = [source, '--type', 'wanted', '--columns', columns, '--no-header']
      await runCli(['import', ...args, '--name', 'Trade Binder'], dir)

      const result = await runCli(
        ['import', ...args, '--name', 'trade binder', '--overwrite', '--output', 'json'],
        dir,
      )

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toContain('Overwriting Trade Binder.md...')
      type Payload = { filePath: string; replacesExisting: boolean }
      const payload = JSON.parse(result.stdout) as Payload
      expect(payload.replacesExisting).toBe(true)
      expect(path.basename(payload.filePath)).toBe('Trade Binder.md')
      const files = (await fs.readdir(path.join(dir, 'wanted'))).filter((f) => f.endsWith('.md'))
      expect(files).toEqual(['Trade Binder.md'])
    })
  })

  test('a failed row is reported in the CLI’s words and keyed in the payload', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, 'Lightning Bolt,lea,161,4\nShock,m20,160,x\n')
      const args = ['import', source, '--type', 'wanted', '--name', 'Rows', '--columns', columns]
      const text = await runCli([...args, '--no-header'], dir)
      expect(text.exitCode).toBe(1)
      expect(text.stderr).toContain('1 row failed to import:')
      expect(text.stderr).toContain("Invalid quantity 'x'")

      const json = await runCli(
        [
          ...args.map((arg) => (arg === 'Rows' ? 'Rows 2' : arg)),
          '--no-header',
          '--output',
          'json',
        ],
        dir,
      )
      type Payload = { failures: unknown[] }
      expect((JSON.parse(json.stdout) as Payload).failures).toEqual([
        {
          line: 2,
          reason: "Invalid quantity 'x'",
          reasonKey: 'domain.import.csv.invalidQuantity',
          reasonParams: { value: 'x' },
        },
      ])
    })
  })

  test('a fresh create reports no replacement', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'cards.csv')
      await fs.writeFile(source, headerless)

      const result = await runCli(
        [
          'import',
          source,
          '--type',
          'wanted',
          '--name',
          'Fresh',
          '--columns',
          columns,
          '--no-header',
          '--output',
          'json',
        ],
        dir,
      )

      type Payload = { mode: string; replacesExisting: boolean }
      expect(JSON.parse(result.stdout) as Payload).toMatchObject({
        mode: 'create',
        replacesExisting: false,
      })
      expect(result.stderr).not.toContain('Overwriting')
    })
  })

  test('a categories cell routes its board value to the section and writes the sidecar', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'deck.csv')
      await fs.writeFile(source, 'Sol Ring,"Ramp,Sideboard"\n')

      const result = await runCli(
        [
          'import',
          source,
          '--type',
          'deck',
          '--name',
          'Ramp Deck',
          '--deck-format',
          'commander',
          '--columns',
          'name=1,categories=2',
          '--no-header',
        ],
        dir,
      )

      expect(result.exitCode).toBe(ExitCode.Success)
      const list = await fs.readFile(path.join(dir, 'decks', 'Ramp Deck.md'), 'utf-8')
      expect(list).toContain('## Sideboard')
      expect(await readCategoriesSidecar(path.join(dir, 'decks', 'Ramp Deck.md'))).toEqual({
        'Sol Ring': ['Ramp'],
      })
    })
  })

  test('a refused category value is warned about and the card still imports', async () => {
    await withWorkspace(async (dir) => {
      const source = path.join(dir, 'deck.csv')
      await fs.writeFile(source, 'Sol Ring,Ramp\tRocks\n')

      const result = await runCli(
        [
          'import',
          source,
          '--type',
          'wanted',
          '--name',
          'Wants',
          '--columns',
          'name=1,categories=2',
          '--no-header',
        ],
        dir,
      )

      expect(result.exitCode).toBe(ExitCode.Success)
      expect(result.stderr).toContain('ignored category "Ramp\\tRocks"')
      const list = await fs.readFile(path.join(dir, 'wanted', 'Wants.md'), 'utf-8')
      expect(list).toContain('Sol Ring')

      // The same refusal on the machine channel: it is an advisory (never
      // `warnings`, which on this command means content was lost) and it does
      // not count as a failed row.
      const json = await runCli(
        [
          'import',
          source,
          '--type',
          'wanted',
          '--name',
          'Wants 2',
          '--columns',
          'name=1,categories=2',
          '--no-header',
          '--output',
          'json',
        ],
        dir,
      )
      const payload = JSON.parse(json.stdout) as { advisories: SyncMessage[]; failed: number }
      expect(payload.advisories.map(keyedMessage)).toEqual([
        'Line 1: ignored category "Ramp\\tRocks" on "Sol Ring"',
      ])
      expect(payload.failed).toBe(0)
    })
  })
})
