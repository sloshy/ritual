import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { ListLocation } from '../../src/list/resolve-list'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  cleanupAllLists,
  cleanupList,
  hasCleanupActions,
  type CleanupResult,
} from '../../src/commands/cleanup'
import { parseDeckFrontMatter } from '../../src/list/deck-file'
import type { DeckFormatSignal } from '../../src/list/deck-format'
import { computeHash, hashPath, writeFileWithHash } from '../../src/changes/content-hash'
import { runCli } from './helpers/cli'
import { CASE_INSENSITIVE_FS } from '../helpers/fs-case'
import { fileExistsExactly } from '../../src/util/fs'
import { pseudoString } from '../helpers/sync-text'
import { readCategoriesSidecar, writeCategoriesSidecar } from '../helpers/card-categories'
import { artSidecarPath, loadCardArt, serializeCardArtSidecar } from '../../src/list/card-art'
import { parseChangelog } from '../../src/changes/changelog-parser'
import {
  bindWorkspace,
  snapshotTree,
  withWorkspace,
  writeCollectionFile,
  writeDeckFile,
  writeWantedFile,
  type BoundWorkspace,
} from '../helpers/workspace'
import { diskFiles } from '../../src/save/files'
import { directFiles } from '../helpers/direct-files'

/** A result's warnings as the English a script reads off `--output json`. */
function warningText(result: CleanupResult, separator = '\n'): string {
  return result.warnings.map((warning) => warning.message).join(separator)
}

function resultFor(results: CleanupResult[], fileName: string): CleanupResult {
  const match = results.find((r) => path.basename(r.filePath) === fileName)
  if (!match) throw new Error(`no cleanup result for ${fileName}`)
  return match
}

describe('cleanup (Integration)', () => {
  let workspace: BoundWorkspace

  beforeEach(async () => {
    workspace = await bindWorkspace({ init: true })
  })

  afterEach(async () => {
    await workspace.dispose()
  })

  const dir = (): string => workspace.dir

  test('rewrites a non-canonical collection in canonical form', async () => {
    // Hand-written: no H1, lowercase set code, explicit default finish/condition.
    const filePath = path.join(dir(), 'collections', 'Binder.md')
    await fs.writeFile(filePath, '- Sol Ring (ltc:284) [nonfoil] [NM] &1\n')

    const results = await cleanupAllLists()

    expect(resultFor(results, 'Binder.md')).toMatchObject({ rewritten: true, warnings: [] })
    const content = await fs.readFile(filePath, 'utf-8')
    // Title from the file name, uppercase set code, default finish/condition omitted.
    expect(content).toBe('# Binder\n\n## Main\n- Sol Ring (LTC:284) &1\n')
    // The file was hand-written, so it had no matching sidecar and gets none:
    // stamping one would make detect-changes call the hand-added card recorded.
    expect(await Bun.file(hashPath(filePath)).exists()).toBeFalse()
  })

  test('refreshes the hash sidecar of a file that was already Ritual-clean', async () => {
    const filePath = path.join(dir(), 'collections', 'Binder.md')
    const original = '# Binder\n\n## Main\n- Sol Ring (ltc:284) [nonfoil] &1\n'
    await writeFileWithHash(directFiles, filePath, original)

    const results = await cleanupAllLists()

    expect(resultFor(results, 'Binder.md')).toMatchObject({ rewritten: true })
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toBe('# Binder\n\n## Main\n- Sol Ring (LTC:284) &1\n')
    expect(await Bun.file(hashPath(filePath)).text()).toBe(computeHash(content) + '\n')
  })

  test('reports a quantity-expanded line without refusing to rewrite the file', async () => {
    // An advisory, not a warning: a flat list holds one line per copy, so the
    // copies are read and the re-emit writes them out — nothing is lost, and
    // cleanup names it *and* still rewrites. `cleanup` is the one command that
    // reads every list file, so it is where a wanted list's advisory reliably
    // surfaces — nothing else touches wanted lists in bulk.
    const filePath = path.join(dir(), 'wanted', 'Wants.md')
    await fs.writeFile(filePath, '- 2 Sol Ring (ltc:284) &1\n')

    const result = resultFor(await cleanupAllLists(), 'Wants.md')

    expect(result.rewriteBlocked).toBeUndefined()
    expect(result.rewritten).toBeTrue()
    expect(warningText(result)).toContain('Read 2 copies')
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toContain('- Sol Ring (LTC:284) &1')
    expect(content.match(/- Sol Ring \(LTC:284\)/g)).toHaveLength(2)
  })

  test("clears a deck's empty extras section and says so", async () => {
    // The one advisory that names content the canonical re-emit *removes*. It
    // must not block the rewrite (an empty `## Maybeboard` holds nothing to
    // lose) and must not be silent either — cleanup is where a deck's advisories
    // reach the user.
    const filePath = path.join(dir(), 'decks', 'Winota Stax.md')
    await writeDeckFile(dir(), 'Winota Stax', {
      name: 'Winota Stax',
      frontMatter: { format: 'commander' },
      cards: [{ quantity: 1, name: 'Winota, Joiner of Forces', cardId: 1 }],
    })
    await fs.writeFile(filePath, `${await fs.readFile(filePath, 'utf-8')}\n## Maybeboard\n`)

    const result = resultFor(await cleanupAllLists(), 'Winota Stax.md')

    expect(result.rewriteBlocked).toBeUndefined()
    expect(result.rewritten).toBeTrue()
    expect(result.warnings.map((warning) => warning.message)).toContain(
      'Dropped empty section: Maybeboard',
    )
    expect(await fs.readFile(filePath, 'utf-8')).not.toContain('Maybeboard')
  })

  describe('identical deck lines', () => {
    const LTC = { set: 'ltc', collectorNumber: '284', finish: 'foil' as const }
    const ART = { url: 'https://example.com/sol-ring.png' }

    /** A deck holding Sol Ring twice in Main, both with the same note and art. */
    async function writeDoubledDeck(stamped: boolean): Promise<string> {
      const filePath = await writeDeckFile(dir(), 'Burn', {
        frontMatter: { format: 'commander' },
        cards: [
          { quantity: 1, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 1 },
          { quantity: 1, name: 'Lightning Bolt', cardId: 2 },
          { quantity: 2, name: 'Sol Ring', ...LTC, note: 'signed', cardId: 3 },
        ],
      })
      if (stamped)
        await writeFileWithHash(directFiles, filePath, await fs.readFile(filePath, 'utf-8'))
      await fs.writeFile(
        artSidecarPath(filePath),
        serializeCardArtSidecar(
          new Map([
            [1, ART],
            [3, ART],
          ]),
        ),
      )
      return filePath
    }

    async function loggedEvents(filePath: string): Promise<[string, number | undefined][]> {
      const changelog = Bun.file(filePath.replace(/\.md$/, '.changes.md'))
      if (!(await changelog.exists())) return []
      return parseChangelog(await changelog.text()).pages.flatMap((page) =>
        page.changes.map((c): [string, number | undefined] => [
          c.action,
          'cardId' in c ? c.cardId : undefined,
        ]),
      )
    }

    test('combines them into the first, logging the events and retiring the folded art', async () => {
      const filePath = await writeDoubledDeck(true)

      const result = resultFor(await cleanupAllLists(), 'Burn.md')

      expect(result.linesCombined).toEqual([
        { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 3, quantity: 2 },
      ])
      expect(await fs.readFile(filePath, 'utf-8')).toContain(
        '## Main\n- 3 Sol Ring (LTC:284) [foil] {signed} &1\n- 1 Lightning Bolt &2\n',
      )
      expect(await loggedEvents(filePath)).toEqual([
        ['remove', 3],
        ['remove', 3],
        ['add', 1],
        ['add', 1],
      ])
      const art = await loadCardArt(diskFiles, filePath)
      expect(art.ok && [...art.art]).toEqual([[1, ART]])
      // Logged here, so the refreshed hash keeps detect-changes from logging it again.
      const content = await fs.readFile(filePath, 'utf-8')
      expect(await Bun.file(hashPath(filePath)).text()).toBe(computeHash(content) + '\n')
    })

    test('a hand-edited deck is combined but leaves the logging to detect-changes', async () => {
      const filePath = await writeDoubledDeck(false)

      const result = resultFor(await cleanupAllLists(), 'Burn.md')

      expect(result.linesCombined).toHaveLength(1)
      expect(await fs.readFile(filePath, 'utf-8')).toContain(
        '- 3 Sol Ring (LTC:284) [foil] {signed} &1',
      )
      expect(await loggedEvents(filePath)).toEqual([])
      // No hash either, so detect-changes still sees, and records, the combine.
      expect(await Bun.file(hashPath(filePath)).exists()).toBeFalse()
      const art = await loadCardArt(diskFiles, filePath)
      expect(art.ok && [...art.art]).toEqual([[1, ART]])
    })

    test("hand-written lines without ids, compared against the deck's default labels", async () => {
      const filePath = path.join(dir(), 'decks', 'Burn.md')
      await fs.writeFile(
        filePath,
        '---\nformat: commander\nlabels: [proxy]\n---\n\n# Burn\n\n## Main\n' +
          '- 1 Sol Ring (LTC:284) [foil] [proxy]\n- 1 Sol Ring (LTC:284) [foil]\n',
      )

      const result = resultFor(await cleanupAllLists(), 'Burn.md')

      expect(result.linesCombined).toEqual([
        { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 2, quantity: 1 },
      ])
      const content = await fs.readFile(filePath, 'utf-8')
      expect(content).toContain('## Main\n- 2 Sol Ring (LTC:284) [foil]')
      expect(content).not.toContain('&2')
    })

    test('the CLI reports each combine, as a line and in --output json', async () => {
      await writeDoubledDeck(true)

      const text = await runCli(['cleanup', '--dry-run'], dir())
      expect(text.stdout).toContain(
        'combined 1 identical deck line into the line above it: Sol Ring',
      )

      const json = await runCli(['cleanup', '--dry-run', '--output', 'json'], dir())
      const report = JSON.parse(json.stdout) as { files: CleanupResult[] }
      expect(report.files[0]!.linesCombined).toEqual([
        { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 3, quantity: 2 },
      ])
    })

    test('a cover filed under the folded line follows it, and a second run is clean', async () => {
      const filePath = await writeDeckFile(dir(), 'Burn', {
        frontMatter: { format: 'commander', image: { card: 3 } },
        cards: [
          { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 1 },
          { quantity: 1, name: 'Sol Ring', ...LTC, cardId: 3 },
        ],
      })

      await cleanupAllLists()

      expect((await parseDeckFrontMatter(diskFiles, filePath)).image).toEqual({ card: 1 })
      expect(resultFor(await cleanupAllLists({ dryRun: true }), 'Burn.md').rewritten).toBeFalse()
    })

    test('--dry-run reports the combine and writes nothing', async () => {
      const filePath = await writeDoubledDeck(true)
      const before = await snapshotTree(dir())

      const result = resultFor(await cleanupAllLists({ dryRun: true }), 'Burn.md')

      expect(result.linesCombined).toHaveLength(1)
      expect(await snapshotTree(dir())).toEqual(before)
      expect(await loggedEvents(filePath)).toEqual([])
    })

    test('an unreadable art sidecar leaves the lines apart and says why', async () => {
      const filePath = await writeDoubledDeck(true)
      await fs.writeFile(artSidecarPath(filePath), '{ not json')

      const result = resultFor(await cleanupAllLists(), 'Burn.md')

      expect(result.linesCombined).toBeUndefined()
      expect(result.warnings.map((warning) => warning.messageKey)).toContain(
        'cli.cleanup.linesNotCombined',
      )
      expect(result.rewritten).toBeFalse()
      expect(await fs.readFile(artSidecarPath(filePath), 'utf-8')).toBe('{ not json')
    })
  })

  test('renames a deck file to its `# Title` H1, moving sidecars', async () => {
    const oldPath = await writeDeckFile(dir(), 'winota-stax', {
      name: 'Winota Stax',
      frontMatter: { format: 'commander' },
      cards: [{ quantity: 1, name: 'Winota, Joiner of Forces', cardId: 1 }],
    })
    const changesPath = oldPath.replace(/\.md$/, '.changes.md')
    const primerPath = oldPath.replace(/\.md$/, '.primer.md')
    await fs.writeFile(changesPath, '# Changelog\n')
    await fs.writeFile(primerPath, 'How to pilot.\n')

    const results = await cleanupAllLists()

    expect(resultFor(results, 'winota-stax.md')).toMatchObject({
      renamedTo: 'Winota Stax.md',
      rewritten: false,
      warnings: [],
    })
    const newPath = path.join(dir(), 'decks', 'Winota Stax.md')
    expect(await Bun.file(newPath).exists()).toBeTrue()
    expect(await Bun.file(oldPath).exists()).toBeFalse()
    expect(await Bun.file(newPath.replace(/\.md$/, '.changes.md')).exists()).toBeTrue()
    expect(await Bun.file(newPath.replace(/\.md$/, '.primer.md')).exists()).toBeTrue()
    expect(await Bun.file(changesPath).exists()).toBeFalse()
    expect(await Bun.file(primerPath).exists()).toBeFalse()
  })

  test('rewrites a non-canonical wanted list in canonical form', async () => {
    // Hand-written: no H1, no section header, lowercase set code.
    const filePath = path.join(dir(), 'wanted', 'Wants.md')
    await fs.writeFile(filePath, '- Sol Ring (ltc:284) &1\n- Mox Emerald &2\n')

    const results = await cleanupAllLists()

    expect(resultFor(results, 'Wants.md')).toMatchObject({ rewritten: true, warnings: [] })
    expect(await fs.readFile(filePath, 'utf-8')).toBe(
      '# Wants\n\n## Main\n- Sol Ring (LTC:284) &1\n- Mox Emerald &2\n',
    )
  })

  test('renames a collection to its H1 title', async () => {
    await writeCollectionFile(dir(), 'trade-binder', {
      title: 'Trade Binder',
      entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
    })

    const results = await cleanupAllLists()

    expect(resultFor(results, 'trade-binder.md')).toMatchObject({
      renamedTo: 'Trade Binder.md',
    })
    expect(await Bun.file(path.join(dir(), 'collections', 'Trade Binder.md')).exists()).toBeTrue()
  })

  // Two files differing only in case: one file on a case-insensitive file system.
  test.skipIf(CASE_INSENSITIVE_FS)(
    'refuses a name-derived rename that would fold onto another list',
    async () => {
      // Renaming `trade binder.md` to `Trade-Binder.md` would leave the two lists
      // mutually unaddressable, so cleanup reports it instead.
      await writeCollectionFile(dir(), 'trade binder', { title: 'Trade-Binder', entries: [] })
      await writeCollectionFile(dir(), 'Trade Binder', { title: 'Trade Binder', entries: [] })

      const results = await cleanupAllLists()

      const result = resultFor(results, 'trade binder.md')
      expect(result.renamedTo).toBeUndefined()
      expect(result.renameBlockedBy?.slug).toBe('Trade Binder')
      expect(await Bun.file(path.join(dir(), 'collections', 'trade binder.md')).exists()).toBeTrue()
    },
  )

  test('lists whose titles fold together are each reported, naming the other, and left alone', async () => {
    // Neither file drifted from its title, so there is nothing to rename — but
    // the two titles are one name, and which list gives it up is the user's call.
    const first = await writeCollectionFile(dir(), 'trade-binder', {
      title: 'trade-binder',
      entries: [],
    })
    const second = await writeCollectionFile(dir(), 'Trade Binder', {
      title: 'Trade Binder',
      entries: [],
    })
    const before = [await fs.readFile(first, 'utf-8'), await fs.readFile(second, 'utf-8')]

    const results = await cleanupAllLists()

    expect(resultFor(results, 'trade-binder.md').sharesTitleWith).toEqual([
      { listType: 'collection', slug: 'Trade Binder', name: 'Trade Binder' },
    ])
    const other = resultFor(results, 'Trade Binder.md')
    expect(other.sharesTitleWith).toEqual([
      { listType: 'collection', slug: 'trade-binder', name: 'trade-binder' },
    ])
    expect(warningText(other)).toContain(
      "shares the title 'Trade Binder' with 'trade-binder.md'; give all but one of them a new title",
    )
    expect([await fs.readFile(first, 'utf-8'), await fs.readFile(second, 'utf-8')]).toEqual(before)
  })

  test('two drifted lists titled alike: the first takes the name, the second is reported', async () => {
    const write = (slug: string): Promise<string> =>
      writeCollectionFile(dir(), slug, { title: 'Burn', entries: [] })
    await write('a')
    await write('b')

    // The preview says what the run will do: one rename, one refusal.
    const preview = await cleanupAllLists({ dryRun: true })
    const results = await cleanupAllLists()

    // Which takes the name follows the directory's order; the run agrees with
    // its preview on which one it is.
    const takerOf = (run: CleanupResult[]): CleanupResult => {
      const taker = run.find((result) => result.renamedTo === 'Burn.md')
      if (taker === undefined) throw new Error('no list took Burn.md')
      return taker
    }
    const taker = path.basename(takerOf(preview).filePath)
    const left = taker === 'a.md' ? 'b.md' : 'a.md'
    for (const run of [preview, results]) {
      expect(path.basename(takerOf(run).filePath)).toBe(taker)
      const blocked = resultFor(run, left)
      expect(blocked.renamedTo).toBeUndefined()
      expect(blocked.renameBlockedBy).toEqual({
        listType: 'collection',
        slug: 'Burn',
        name: 'Burn',
      })
      // The list that took the name is told it shares its title with the other.
      expect(takerOf(run).sharesTitleWith).toEqual([
        { listType: 'collection', slug: path.basename(left, '.md'), name: 'Burn' },
      ])
    }
    const listed = await fs.readdir(path.join(dir(), 'collections'))
    expect(listed).toContain('Burn.md')
    expect(listed).toContain(left)
    expect(listed).not.toContain(taker)
  })

  /** The collections at `slugs`, as pass-order locations for the `locations` seam. */
  const collections = (...slugs: string[]): ListLocation[] =>
    slugs.map((slug) => ({
      type: 'collection',
      name: slug,
      filePath: path.join(dir(), 'collections', `${slug}.md`),
    }))
  const listed = async (): Promise<string[]> =>
    (await fs.readdir(path.join(dir(), 'collections'))).filter((f) => f.endsWith('.md')).sort()

  test.each([
    ['the blocked list first', ['b', 'Burn']],
    ['the vacating list first', ['Burn', 'b']],
  ])('a name a list vacates later in the pass is taken after all: %s', async (_label, order) => {
    // `Burn.md` is titled Red, so it moves to `Red.md`, freeing `Burn.md` for
    // `b.md`, titled Burn — whichever of the two the pass reaches first.
    await writeCollectionFile(dir(), 'Burn', { title: 'Red', entries: [] })
    await writeCollectionFile(dir(), 'b', { title: 'Burn', entries: [] })
    const locations = collections(...order)

    const preview = await cleanupAllLists({ dryRun: true, locations })
    const results = await cleanupAllLists({ locations })

    for (const run of [preview, results]) {
      expect(resultFor(run, 'Burn.md')).toMatchObject({ renamedTo: 'Red.md' })
      const b = resultFor(run, 'b.md')
      expect(b.renamedTo).toBe('Burn.md')
      expect(b.renameBlockedBy).toBeUndefined()
      expect(warningText(b)).not.toContain('not renamed')
    }
    expect(await listed()).toEqual(['Burn.md', 'Red.md'])
  })

  test('two lists swapping names stay put, each blocked by the other', async () => {
    await writeCollectionFile(dir(), 'Red', { title: 'Blue', entries: [] })
    await writeCollectionFile(dir(), 'Blue', { title: 'Red', entries: [] })
    const locations = collections('Red', 'Blue')

    const preview = await cleanupAllLists({ dryRun: true, locations })
    const results = await cleanupAllLists({ locations })

    for (const run of [preview, results]) {
      expect(resultFor(run, 'Red.md').renameBlockedBy).toEqual({
        listType: 'collection',
        slug: 'Blue',
        name: 'Red',
      })
      expect(resultFor(run, 'Blue.md').renameBlockedBy).toEqual({
        listType: 'collection',
        slug: 'Red',
        name: 'Blue',
      })
    }
    expect(await listed()).toEqual(['Blue.md', 'Red.md'])
  })

  test('an indented heading is renamed after once, never doubled', async () => {
    // The deck parser reads `  # Foo` as the title; the re-emit writes it at
    // column zero, and the file is named after the title it now has.
    const filePath = path.join(dir(), 'decks', 'x.md')
    await fs.writeFile(
      filePath,
      '---\nformat: modern\n---\n\n  # Foo\n\n## Main\n- 1 Sol Ring &1\n',
    )

    const results = await cleanupAllLists()

    expect(resultFor(results, 'x.md').renamedTo).toBe('Foo.md')
    const written = await fs.readFile(path.join(dir(), 'decks', 'Foo.md'), 'utf-8')
    expect(written.match(/^# /gm)).toHaveLength(1)
    expect(written).toContain('# Foo\n')
    // A second pass finds nothing to do: no stray heading blocks a rewrite.
    expect((await cleanupAllLists()).filter((r) => r.warnings.length > 0)).toEqual([])
  })

  test('a title no file can be named after fails the run, flagged', async () => {
    await fs.writeFile(path.join(dir(), 'collections', 'Odd.md'), '# ???\n')
    const result = resultFor(await cleanupAllLists(), 'Odd.md')
    expect(result.titleUnusable).toBe(true)
    expect(result.renamedTo).toBeUndefined()
  })

  test.each(['Burn.changes', 'X.Changes'])(
    'a title ending like a companion file (%s) is unusable',
    async (title) => {
      await fs.writeFile(path.join(dir(), 'collections', 'odd.md'), `# ${title}\n`)
      const result = resultFor(await cleanupAllLists(), 'odd.md')
      expect(result.titleUnusable).toBe(true)
      expect(result.renamedTo).toBeUndefined()
      // Its own reason: the fix is a new title, not a usable character.
      expect(result.warnings.map((warning) => warning.messageKey)).toContain(
        'domain.list.name.reservedEnding',
      )
      expect(await listed()).toEqual(['odd.md'])
    },
  )

  test('a name two folded files both hold stays taken after one of them moves', async () => {
    // `Cafe.md` and `Café.md` are two files whose names fold together. Cafe
    // moves away (titled Red); Café still holds the name, so `q.md` titled Cafe
    // is blocked by it — in the preview exactly as on disk.
    await writeCollectionFile(dir(), 'Cafe', { title: 'Red', entries: [] })
    await writeCollectionFile(dir(), 'Caf\u00e9', { title: 'Caf\u00e9', entries: [] })
    if ((await listed()).length < 2) return // a file system folding the two into one
    await writeCollectionFile(dir(), 'q', { title: 'Cafe', entries: [] })
    const locations = collections('Cafe', 'q', 'Caf\u00e9')

    const preview = await cleanupAllLists({ dryRun: true, locations })
    const results = await cleanupAllLists({ locations })

    for (const run of [preview, results]) {
      expect(resultFor(run, 'Cafe.md').renamedTo).toBe('Red.md')
      const q = resultFor(run, 'q.md')
      expect(q.renamedTo).toBeUndefined()
      expect(q.renameBlockedBy?.name).toBe('Caf\u00e9')
    }
  })

  test('a name that folds to nothing is held by no one: preview and run agree', async () => {
    // `-` and `_` both fold to nothing, so `_.md` does not stand in the way of
    // `x.md` (titled `-`) becoming `-.md` — on disk, or in the preview.
    await writeCollectionFile(dir(), '_', { title: '_', entries: [] })
    await writeCollectionFile(dir(), 'x', { title: '-', entries: [] })

    const preview = await cleanupAllLists({ dryRun: true })
    const results = await cleanupAllLists()

    for (const run of [preview, results]) {
      expect(resultFor(run, 'x.md').renamedTo).toBe('-.md')
      expect(resultFor(run, 'x.md').renameBlockedBy).toBeUndefined()
    }
    expect(await listed()).toEqual(['-.md', '_.md'])
  })

  test('a preview of only some lists still sees the others holding their names', async () => {
    await writeCollectionFile(dir(), 'Burn', { title: 'Burn', entries: [] })
    await writeCollectionFile(dir(), 'b', { title: 'Burn', entries: [] })
    const result = resultFor(
      await cleanupAllLists({ dryRun: true, locations: collections('b') }),
      'b.md',
    )
    expect(result.renameBlockedBy).toEqual({ listType: 'collection', slug: 'Burn', name: 'Burn' })
  })

  test('a companion file left at the destination is never clobbered', async () => {
    await writeCollectionFile(dir(), 'b', { title: 'Burn', entries: [] })
    const orphan = path.join(dir(), 'collections', 'Burn.changes.md')
    await fs.writeFile(orphan, 'someone else’s history\n')

    const result = resultFor(await cleanupAllLists(), 'b.md')

    expect(result.renamedTo).toBeUndefined()
    expect(result.renameFailed).toBe(true)
    expect(warningText(result)).toContain("'Burn.changes.md' is already there")
    expect(await fs.readFile(orphan, 'utf-8')).toBe('someone else’s history\n')
  })

  test('a rename that fails on the file system is that file’s failure, not the pass’s', async () => {
    await writeCollectionFile(dir(), 'b', { title: 'Burn', entries: [] })
    await writeCollectionFile(dir(), 'c', { title: 'Coal', entries: [] })
    // The identity check the rename engine runs throws, as a dying disk would.
    const isSameFile = (): Promise<boolean> => Promise.reject(new Error('EIO: disk gone'))

    const results = await cleanupAllLists({ isSameFile, locations: collections('b', 'c') })

    for (const file of ['b.md', 'c.md']) {
      const result = resultFor(results, file)
      expect(result.renameFailed).toBe(true)
      expect(warningText(result)).toContain('EIO: disk gone')
    }
  })

  test('a title folding onto another list by its separators is refused, naming it', async () => {
    // `trade-binder` and `Trade Binder` are one name once hyphens fold to spaces
    // — distinct files on any file system, so this runs on macOS too.
    await writeCollectionFile(dir(), 'x', { title: 'trade-binder', entries: [] })
    await writeCollectionFile(dir(), 'Trade Binder', { title: 'Trade Binder', entries: [] })

    const result = resultFor(await cleanupAllLists(), 'x.md')

    expect(result.renamedTo).toBeUndefined()
    expect(result.renameBlockedBy).toEqual({
      listType: 'collection',
      slug: 'Trade Binder',
      name: 'Trade Binder',
    })
  })

  test('prompts for a commander deck instead of silently inferring its format', async () => {
    const filePath = path.join(dir(), 'decks', 'Kenrith.md')
    await fs.writeFile(
      filePath,
      '## Commander\n1 Kenrith, the Returned King &1\n\n## Main\n1 Sol Ring &2\n',
    )

    const signals: DeckFormatSignal[] = []
    const results = await cleanupAllLists({
      chooseFormat: async (_deckName, signal) => {
        signals.push(signal)
        return 'commander'
      },
    })

    // The real detector ran (signal boundary math is pinned by unit tests).
    expect(signals.map((s) => s.kind)).toEqual(['command-zone'])
    expect(resultFor(results, 'Kenrith.md')).toMatchObject({
      formatSet: 'commander',
      rewritten: true,
    })
    expect((await parseDeckFrontMatter(diskFiles, filePath)).format).toBe('commander')
  })

  test('each deck in one pass gets its own signal', async () => {
    await fs.writeFile(path.join(dir(), 'decks', 'Big.md'), '## Main\n75 Island &1\n')
    await fs.writeFile(path.join(dir(), 'decks', 'Small.md'), '## Main\n45 Island &1\n')

    const signals = new Map<string, DeckFormatSignal['kind']>()
    await cleanupAllLists({
      chooseFormat: async (deckName, signal) => {
        signals.set(deckName, signal.kind)
        return null
      },
    })

    expect(signals.get('Big')).toBe('constructed-60')
    expect(signals.get('Small')).toBe('limited')
  })

  test('asks for a format when none is declared, and persists the answer', async () => {
    const filePath = path.join(dir(), 'decks', 'Jank.md')
    await fs.writeFile(filePath, '# Jank\n\n## Main\n1 Sol Ring &1\n')

    const asked: string[] = []
    const results = await cleanupAllLists({
      chooseFormat: async (deckName, signal) => {
        asked.push(deckName)
        expect(signal.kind).toBe('none')
        return 'modern'
      },
    })

    expect(asked).toEqual(['Jank'])
    expect(resultFor(results, 'Jank.md')).toMatchObject({ formatSet: 'modern', rewritten: true })
    expect((await parseDeckFrontMatter(diskFiles, filePath)).format).toBe('modern')
  })

  test('a declined prompt leaves the deck file untouched — no inferred format stamped', async () => {
    // Re-emitting this deck would stamp `format: commander` (section inference
    // runs on every serialize), so a declined prompt must skip the rewrite.
    const filePath = path.join(dir(), 'decks', 'Kenrith.md')
    const content = '## Commander\n1 Kenrith, the Returned King &1\n\n## Main\n1 Sol Ring &2\n'
    await fs.writeFile(filePath, content)

    const results = await cleanupAllLists({ chooseFormat: async () => null })

    expect(resultFor(results, 'Kenrith.md')).toMatchObject({
      missingFormat: true,
      rewritten: false,
    })
    expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
  })

  test('dry-run reports everything but writes nothing', async () => {
    const deckPath = path.join(dir(), 'decks', 'winota-stax.md')
    const deckContent = '# Winota Stax\n\n## Main\n1 Sol Ring &1\n'
    await fs.writeFile(deckPath, deckContent)

    const results = await cleanupAllLists({ dryRun: true })

    expect(resultFor(results, 'winota-stax.md')).toMatchObject({
      renamedTo: 'Winota Stax.md',
      missingFormat: true,
    })
    expect(await Bun.file(deckPath).exists()).toBeTrue()
    expect(await Bun.file(path.join(dir(), 'decks', 'Winota Stax.md')).exists()).toBeFalse()
    expect(await fs.readFile(deckPath, 'utf-8')).toBe(deckContent)
  })

  test('refuses a rename that would overwrite another list', async () => {
    await writeDeckFile(dir(), 'winota-stax', {
      name: 'Winota Stax',
      frontMatter: { format: 'commander' },
      cards: [{ quantity: 1, name: 'Winota, Joiner of Forces', cardId: 1 }],
    })
    const occupiedPath = await writeDeckFile(dir(), 'Winota Stax', {
      name: 'Winota Stax',
      frontMatter: { format: 'commander' },
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })
    const occupiedContent = await fs.readFile(occupiedPath, 'utf-8')

    const results = await cleanupAllLists()

    const result = resultFor(results, 'winota-stax.md')
    expect(result.renamedTo).toBeUndefined()
    // Not guessed around: the warning names the list that already goes by the
    // title, and the occupant is told it shares its title with this one.
    expect(result.renameBlockedBy).toEqual({
      listType: 'deck',
      slug: 'Winota Stax',
      name: 'Winota Stax',
    })
    expect(warningText(result)).toContain(
      "not renamed to 'Winota Stax.md': 'Winota Stax' ('Winota Stax.md') already goes by",
    )
    const occupant = resultFor(results, 'Winota Stax.md')
    expect(occupant.sharesTitleWith).toEqual([
      { listType: 'deck', slug: 'winota-stax', name: 'Winota Stax' },
    ])
    expect(warningText(occupant)).toContain("shares the title 'Winota Stax' with 'winota-stax.md'")
    // Both files survive, the occupied one untouched.
    const keptPath = path.join(dir(), 'decks', 'winota-stax.md')
    expect(await Bun.file(keptPath).exists()).toBeTrue()
    expect(await fs.readFile(keptPath, 'utf-8')).toContain('Winota, Joiner of Forces')
    expect(await fs.readFile(occupiedPath, 'utf-8')).toBe(occupiedContent)
  })

  test('a case-only rename onto the same file actually changes the spelling on disk', async () => {
    // What a case-insensitive file system produces: the destination path names
    // the source file. The seam makes the branch reachable on a case-sensitive
    // one — where the outcome is indistinguishable from a direct rename, so
    // this pins that cleanup takes the two-step path and leaves no temp file,
    // not that the two paths differ here.
    const filePath = await writeDeckFile(dir(), 'winota stax', {
      name: 'Winota Stax',
      frontMatter: { format: 'commander' },
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    })
    const originalContent = await fs.readFile(filePath, 'utf-8')

    const result = await cleanupList(
      { type: 'deck', name: 'winota stax', filePath },
      { isSameFile: async () => true },
    )

    expect(result.renamedTo).toBe('Winota Stax.md')
    const newPath = path.join(dir(), 'decks', 'Winota Stax.md')
    expect(await fs.readFile(newPath, 'utf-8')).toBe(originalContent)
    const listed = await fs.readdir(path.join(dir(), 'decks'))
    expect(listed).toContain('Winota Stax.md')
    expect(listed).not.toContain('winota stax.md')
    expect(
      (await fs.readdir(path.join(dir(), 'decks'))).filter((f) => f.startsWith('.ritual-rename')),
    ).toEqual([])
  })

  // Two files differing only in case: one file on a case-insensitive file system.
  test.skipIf(CASE_INSENSITIVE_FS)(
    'refuses a rename onto a distinct list whose name differs only in case',
    async () => {
      // On a case-sensitive file system these are two different files; the rename
      // must be treated as a conflict, not as a case-only rename of the same file.
      const lowerPath = await writeDeckFile(dir(), 'jank', {
        name: 'Jank',
        frontMatter: { format: 'modern' },
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
      })
      const occupiedPath = await writeDeckFile(dir(), 'Jank', {
        name: 'Jank',
        frontMatter: { format: 'modern' },
        cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
      })
      const occupiedContent = await fs.readFile(occupiedPath, 'utf-8')

      const results = await cleanupAllLists()

      const result = resultFor(results, 'jank.md')
      expect(result.renamedTo).toBeUndefined()
      expect(result.renameBlockedBy?.slug).toBe('Jank')
      expect(await fs.readFile(lowerPath, 'utf-8')).toContain('Lightning Bolt')
      expect(await fs.readFile(occupiedPath, 'utf-8')).toBe(occupiedContent)
    },
  )

  test('warns instead of renaming when the list name has no usable characters', async () => {
    const filePath = path.join(dir(), 'collections', 'Weird.md')
    await fs.writeFile(filePath, '# ???\n\n## Main\n- Sol Ring (LTC:284) &1\n')

    const results = await cleanupAllLists()

    const result = resultFor(results, 'Weird.md')
    expect(result.renamedTo).toBeUndefined()
    expect(warningText(result)).toContain('no characters usable in a file name')
    expect(await Bun.file(filePath).exists()).toBeTrue()
  })

  test('does not rewrite a deck whose parse skipped lines', async () => {
    const filePath = path.join(dir(), 'decks', 'Scraps.md')
    const content =
      '---\nformat: modern\n---\n\n## Main\n1 Sol Ring &1\nsideboard ideas: maybe a counterspell\n'
    await fs.writeFile(filePath, content)

    const results = await cleanupAllLists()

    const result = resultFor(results, 'Scraps.md')
    expect(result.rewritten).toBeFalse()
    expect(warningText(result)).toContain(
      'Skipped malformed line: sideboard ideas: maybe a counterspell',
    )
    expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
  })

  test('does not rewrite a file whose parse skipped lines', async () => {
    // A name-only collection line is skipped by the parser (collections require a
    // printing); rewriting the file would silently drop it.
    const filePath = path.join(dir(), 'collections', 'Binder.md')
    const content = '# Binder\n\n## Main\n- Sol Ring (LTC:284) &1\n- Mox Emerald\n'
    await fs.writeFile(filePath, content)

    const results = await cleanupAllLists()

    const result = resultFor(results, 'Binder.md')
    expect(result.rewritten).toBeFalse()
    expect(warningText(result)).toContain('not rewritten')
    expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
  })

  test('a file that cannot be parsed is reported by name and its siblings still clean up', async () => {
    // Broken YAML front matter used to abort the whole pass with a fileless
    // js-yaml error — in exactly the hand-edited workspaces cleanup exists for.
    const brokenPath = path.join(dir(), 'decks', 'Broken.md')
    await fs.writeFile(brokenPath, '---\nname: [broken\n---\n\n## Main\n1 Sol Ring &1\n')
    const collectionPath = path.join(dir(), 'collections', 'Binder.md')
    await fs.writeFile(collectionPath, '- Sol Ring (ltc:284) &1\n')

    const results = await cleanupAllLists()

    const broken = resultFor(results, 'Broken.md')
    expect(broken.unreadable).toBeTrue()
    expect(broken.rewritten).toBeFalse()
    expect(broken.renamedTo).toBeUndefined()
    expect(warningText(broken)).toContain('could not be read')
    // The file itself is untouched, and every other list was still cleaned up.
    expect(await fs.readFile(brokenPath, 'utf-8')).toContain('name: [broken')
    expect(resultFor(results, 'Binder.md').rewritten).toBeTrue()
    expect(await fs.readFile(collectionPath, 'utf-8')).toBe(
      '# Binder\n\n## Main\n- Sol Ring (LTC:284) &1\n',
    )
  })
})

describe('cleanup CLI (Integration)', () => {
  /** A workspace with one unparseable deck and one collection needing cleanup. */
  async function writeBrokenWorkspace(dir: string): Promise<void> {
    await fs.writeFile(
      path.join(dir, 'decks', 'Broken.md'),
      '---\nname: [broken\n---\n\n## Main\n1 Sol Ring &1\n',
    )
    await fs.writeFile(path.join(dir, 'collections', 'Binder.md'), '- Sol Ring (ltc:284) &1\n')
  }

  test('a format prompt that cannot run under --no-input is a usage error, not a bad file', async () => {
    await withWorkspace(async (dir) => {
      // A file the pre-flight format check cannot classify still reaches the
      // prompt. That prompt used to sit inside `cleanupList`'s per-file read
      // guard, so its `--no-input` failure was relabelled "Broken.md could not
      // be read" and exited 1 — blaming a file for the command's own usage
      // error, and hiding the exit code the docs promise.
      await writeBrokenWorkspace(dir)
      // The deck the prompt is *for*: readable, but declaring no format.
      await fs.writeFile(path.join(dir, 'decks', 'Jank.md'), '# Jank\n\n## Main\n1 Sol Ring &1\n')

      const result = await runCli(['--no-input', 'cleanup'], dir)

      expect(result.exitCode).toBe(2)
      const output = `${result.stdout}\n${result.stderr}`
      expect(output).toContain('no format and prompts are unavailable')
      expect(output).not.toContain('could not be read')
    })
  })

  test.each([['--dry-run'], ['--check'], ['']])(
    'a broken file names itself, exits 1, and does not stop the pass (%s)',
    async (flag: string) => {
      const flags = flag === '' ? [] : [flag]
      await withWorkspace(async (dir) => {
        await writeBrokenWorkspace(dir)

        const result = await runCli(['cleanup', '--skip-formats', ...flags], dir)

        expect(result.exitCode).toBe(1)
        const output = `${result.stdout}\n${result.stderr}`
        expect(output).toContain('Broken.md')
        expect(output).toContain('could not be read')
        // Distinct from "needs cleanup": the file was skipped, not rewritten.
        // Pinned in full — a bare 'skipped' also matches the unrelated 'format
        // skipped' action phrase that --skip-formats emits for every deck.
        expect(output).toContain('skipped: fix the file and rerun cleanup')
        // The sibling collection is still reported (and, in a real run, written).
        expect(output).toContain('Binder.md')
        if (flags.length === 0) {
          expect(await fs.readFile(path.join(dir, 'collections', 'Binder.md'), 'utf-8')).toContain(
            '(LTC:284)',
          )
        }
      })
    },
  )

  test('cleans a workspace and reports what changed', async () => {
    await withWorkspace(async (dir) => {
      await writeWantedFile(dir, 'binder', {
        title: 'Binder',
        entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
      })

      const dryRun = await runCli(['cleanup', '--dry-run'], dir)
      expect(dryRun.exitCode).toBe(0)
      expect(dryRun.stdout).toContain("renamed to 'Binder.md'")
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'binder.md'))).toBeTrue()

      const result = await runCli(['cleanup'], dir)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain("renamed to 'Binder.md'")
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'Binder.md'))).toBeTrue()
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'binder.md'))).toBeFalse()

      const clean = await runCli(['cleanup'], dir)
      expect(clean.exitCode).toBe(0)
      expect(clean.stdout).toContain('already clean')
    })
  })

  test('--skip-formats leaves formatless decks untouched and cleans everything else', async () => {
    await withWorkspace(async (dir) => {
      const deckPath = path.join(dir, 'decks', 'Jank.md')
      const deckContent = '## Main\n1 Sol Ring &1\n'
      await fs.writeFile(deckPath, deckContent)
      await writeWantedFile(dir, 'binder', {
        title: 'Binder',
        entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
      })

      const result = await runCli(['cleanup', '--skip-formats'], dir)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('format skipped')
      // The formatless deck is untouched — no inferred format stamped.
      expect(await fs.readFile(deckPath, 'utf-8')).toBe(deckContent)
      // The rest of the workspace is still cleaned.
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'Binder.md'))).toBeTrue()
    })
  })

  test('a headless real run over a formatless deck is a usage error naming --skip-formats', async () => {
    await withWorkspace(async (dir) => {
      const deckPath = path.join(dir, 'decks', 'Jank.md')
      await fs.writeFile(deckPath, '## Main\n1 Sol Ring &1\n')
      // A second dirty file that a partial pass would have renamed.
      await writeWantedFile(dir, 'binder', {
        title: 'Binder',
        entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
      })

      // runCli's stdin is not a TTY, so prompts are unavailable.
      const result = await runCli(['cleanup'], dir)

      expect(result.exitCode).toBe(2)
      expect(result.stderr).toContain('--skip-formats')
      // The refusal happens before any file is touched — no partial cleanup.
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'binder.md'))).toBeTrue()
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'Binder.md'))).toBeFalse()
    })
  })

  test('--check exits 1 when a file would change and writes nothing', async () => {
    await withWorkspace(async (dir) => {
      // No card IDs: --check must not even trigger the global ID backfill.
      const filePath = path.join(dir, 'wanted', 'binder.md')
      const content = '# Binder\n\n- Sol Ring (ltc:284)\n'
      await fs.writeFile(filePath, content)

      const check = await runCli(['cleanup', '--check'], dir)

      expect(check.exitCode).toBe(1)
      expect(check.stdout).toContain('[check] wanted/binder.md: ')
      expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
      expect(await fileExistsExactly(path.join(dir, 'wanted', 'Binder.md'))).toBeFalse()

      // The marker is the catalog's, like every other command's dry-run marker.
      const pseudo = await runCli(['cleanup', '--check'], dir, { RITUAL_LOCALE: 'en-XA' })
      expect(pseudo.exitCode).toBe(1)
      const [marker = ''] = pseudoString('cli.cleanup.checkLine').split('{line}')
      expect(pseudo.stdout).toContain(marker)
      expect(pseudo.stdout).not.toContain('[check]')
    })
  })

  test('lists sharing a title fail --check and a real run, which renames nothing', async () => {
    await withWorkspace(async (dir) => {
      await writeWantedFile(dir, 'Binder', { title: 'Binder', entries: [] })
      await writeWantedFile(dir, 'binder-', { title: 'binder-', entries: [] })

      const check = await runCli(['cleanup', '--check'], dir)
      expect(check.exitCode).toBe(1)
      expect(check.stderr).toContain("shares the title 'Binder' with 'binder-.md'")

      const files = ['Binder.md', 'binder-.md'].map((file) => path.join(dir, 'wanted', file))
      const before = await Promise.all(files.map((file) => fs.readFile(file, 'utf-8')))
      const run = await runCli(['cleanup'], dir)
      expect(run.exitCode).toBe(1)
      expect(await Promise.all(files.map((file) => fs.readFile(file, 'utf-8')))).toEqual(before)
    })
  })

  test('--check exits 0 on a clean workspace, even with a formatless deck', async () => {
    await withWorkspace(async (dir) => {
      await writeWantedFile(dir, 'Binder', {
        title: 'Binder',
        entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
      })
      // A formatless deck needs attention, but --check only fails on files a
      // real run would change — and a real run never changes it without an answer.
      await fs.writeFile(path.join(dir, 'decks', 'Jank.md'), '## Main\n1 Sol Ring &1\n')

      const check = await runCli(['cleanup', '--check'], dir)

      expect(check.exitCode).toBe(0)
    })
  })

  test('a stale categories sidecar fails --check and is named on a real run', async () => {
    await withWorkspace(async (dir) => {
      // The list itself is already canonical: the only pending work is the
      // sidecar's stale entry, which a real run would write.
      await writeCollectionFile(dir, 'Binder', {
        entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 }],
      })
      const sidecarPath = path.join(dir, 'collections', 'Binder.categories.json')
      await fs.writeFile(
        sidecarPath,
        JSON.stringify({ cards: { 'Sol Ring': ['Ramp'], 'Rhystic Study': ['Draw'] } }),
      )

      const check = await runCli(['cleanup', '--check', '--skip-formats'], dir)
      expect(check.exitCode).toBe(1)
      expect(check.stdout).toContain('Rhystic Study')

      const real = await runCli(['cleanup', '--skip-formats'], dir)
      expect(real.exitCode).toBe(0)
      expect(real.stdout).toContain('Rhystic Study')
      expect(real.stdout).toContain('categories sidecar rewritten in canonical form')
      // A second run has nothing left to do.
      expect((await runCli(['cleanup', '--check', '--skip-formats'], dir)).exitCode).toBe(0)
    })
  })

  test('a collection with hand-written prose is rewrite-blocked, not silently stripped', async () => {
    await withWorkspace(async (dir) => {
      // Non-bullet lines now warn in the flat parsers, arming the same
      // rewrite-block guard that already protected decks.
      const filePath = path.join(dir, 'collections', 'Bad.md')
      const content = '# Bad\n\n- Opt (XLN:65) &1\nthis is not a card line\n'
      await fs.writeFile(filePath, content)

      const result = await runCli(['cleanup', '--skip-formats'], dir)

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('Skipped malformed line: this is not a card line')
      expect(result.stderr).toContain('not rewritten')
      expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
    })
  })

  test('--dry-run marks every line, warnings included, with the catalog’s marker', async () => {
    await withWorkspace(async (dir) => {
      // A rename to report, and a malformed line to warn about.
      await fs.writeFile(
        path.join(dir, 'collections', 'bad.md'),
        '# Bad\n\n- Opt (XLN:65) &1\nthis is not a card line\n',
      )

      const english = await runCli(['cleanup', '--dry-run', '--skip-formats'], dir)
      expect(english.stdout).toContain('[dry-run] collections/bad.md: ')
      expect(english.stderr).toContain('[dry-run] collections/bad.md: warning: ')

      const pseudo = await runCli(['cleanup', '--dry-run', '--skip-formats'], dir, {
        RITUAL_LOCALE: 'en-XA',
      })
      const [marker = ''] = pseudoString('cli.cardOps.dryRunLine').split('{line}')
      const [warningFrame = ''] = pseudoString('cli.cleanup.fileWarning').split('{file}')
      expect(pseudo.stdout).toContain(marker)
      expect(pseudo.stderr).toContain(`${marker}${warningFrame}collections/bad.md`)
      expect(`${pseudo.stdout}${pseudo.stderr}`).not.toContain('[dry-run]')
    })
  })

  test('--output json carries each warning as English plus its key, whatever the CLI speaks', async () => {
    await withWorkspace(async (dir) => {
      const filePath = path.join(dir, 'collections', 'Bad.md')
      await fs.writeFile(filePath, '# Bad\n\n- Opt (XLN:65) &1\nthis is not a card line\n')

      // The pseudo-locale changes every catalog message, so a warning rendered in
      // the CLI's language could not hide in the payload.
      const result = await runCli(['cleanup', '--dry-run', '--output', 'json'], dir, {
        RITUAL_LOCALE: 'en-XA',
      })

      const report = JSON.parse(result.stdout) as { warnings: unknown[] }
      expect(report.warnings).toEqual([
        {
          file: path.join('collections', 'Bad.md'),
          message: 'Skipped malformed line: this is not a card line',
          messageKey: 'domain.import.text.malformedLine',
          messageParams: { line: 'this is not a card line' },
        },
        {
          file: path.join('collections', 'Bad.md'),
          message: 'not rewritten: fix the lines above and rerun cleanup',
          messageKey: 'cli.cleanup.notRewritten',
        },
        {
          file: path.join('collections', 'Bad.md'),
          message:
            'categories not pruned: the parse skipped lines, so a card still in the file could look gone',
          messageKey: 'cli.cleanup.categoriesNotPruned',
        },
      ])
    })
  })

  test('a real run blocked by parse warnings exits 1', async () => {
    await withWorkspace(async (dir) => {
      // The malformed line is not a card line, so the CLI-wide card-ID
      // backfill leaves the file byte-identical before cleanup sees it.
      const filePath = path.join(dir, 'decks', 'Scraps.md')
      const content =
        '---\nformat: modern\n---\n\n## Main\n1 Sol Ring &1\nsideboard ideas: maybe a counterspell\n'
      await fs.writeFile(filePath, content)

      const result = await runCli(['cleanup'], dir)

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('not rewritten')
      expect(await fs.readFile(filePath, 'utf-8')).toBe(content)

      // --check reports the blocked file as a failure too.
      const check = await runCli(['cleanup', '--check'], dir)
      expect(check.exitCode).toBe(1)
    })
  })

  test('--output json emits the per-file results and flattened warnings', async () => {
    await withWorkspace(async (dir) => {
      await writeWantedFile(dir, 'binder', {
        title: 'Binder',
        entries: [{ name: 'Sol Ring', set: 'ltc', collectorNumber: '284', cardId: 1 }],
      })

      const result = await runCli(['cleanup', '--dry-run', '--output', 'json'], dir)

      expect(result.exitCode).toBe(0)
      const report = JSON.parse(result.stdout) as {
        files: CleanupResult[]
        warnings: string[]
      }
      expect(report.warnings).toEqual([])
      expect(report.files).toHaveLength(1)
      expect(report.files[0]).toMatchObject({ listType: 'wanted', renamedTo: 'Binder.md' })
    })
  })
})

describe('cleanup — categories', () => {
  let workspace: BoundWorkspace

  beforeEach(async () => {
    workspace = await bindWorkspace({ init: true })
  })

  afterEach(async () => {
    await workspace.dispose()
  })

  /** A collection holding only Sol Ring, plus a sidecar that also names a card it lost. */
  async function seed(sidecar: string): Promise<{ filePath: string; sidecarPath: string }> {
    const filePath = await writeCollectionFile(workspace.dir, 'Binder', {
      entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 }],
    })
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')
    await fs.writeFile(sidecarPath, sidecar)
    return { filePath, sidecarPath }
  }

  const STALE = JSON.stringify({
    cards: { 'Sol Ring': ['Ramp'], 'Rhystic Study': ['Draw'] },
  })

  test('prunes a stale name, re-serializes canonically, and leaves a stale hash alone', async () => {
    const { filePath, sidecarPath } = await seed(STALE)
    await fs.writeFile(hashPath(sidecarPath), 'stalehash\n')

    const result = await cleanupList({ type: 'collection', filePath, name: 'Binder' })
    expect(result.categoriesPruned).toEqual(['Rhystic Study'])
    expect(result.categoriesRewritten).toBe(true)
    expect(hasCleanupActions(result)).toBe(true)

    const written = JSON.parse(await fs.readFile(sidecarPath, 'utf-8')) as {
      order: string[]
      cards: Record<string, string[]>
    }
    expect(written.cards).toEqual({ 'Sol Ring': ['Ramp'] })
    // The resolved order is persisted, so the file describes itself.
    expect(written.order).toEqual(['Ramp'])
    // A hand-edited sidecar keeps its stale hash so detect-changes still sees it.
    expect(await fs.readFile(hashPath(sidecarPath), 'utf-8')).toBe('stalehash\n')
  })

  test('--dry-run previews the same prune and rewrite without touching a byte', async () => {
    const { filePath, sidecarPath } = await seed(STALE)
    await fs.writeFile(hashPath(sidecarPath), 'stalehash\n')
    const before = await fs.readFile(sidecarPath, 'utf-8')

    const result = await cleanupList(
      { type: 'collection', filePath, name: 'Binder' },
      { dryRun: true },
    )
    expect(result.categoriesPruned).toEqual(['Rhystic Study'])
    expect(result.categoriesRewritten).toBe(true)
    expect(await fs.readFile(sidecarPath, 'utf-8')).toBe(before)
    expect(await fs.readFile(hashPath(sidecarPath), 'utf-8')).toBe('stalehash\n')
  })

  test('a lossy parse blocks the prune: the sidecar is canonicalized, never emptied', async () => {
    // The list holds a line the parser cannot read, so the surviving-name set is
    // incomplete — pruning against it would drop a card that is still there.
    const filePath = path.join(workspace.dir, 'collections', 'Bad.md')
    await fs.writeFile(filePath, '# Bad\n\n- Sol Ring (C21:263) &1\nthis is not a card line\n')
    const sidecarPath = filePath.replace(/\.md$/, '.categories.json')
    await fs.writeFile(sidecarPath, STALE)

    const result = await cleanupList({ type: 'collection', filePath, name: 'Bad' })
    expect(result.rewriteBlocked).toBe(true)
    expect(result.categoriesPruned).toBeUndefined()
    expect(warningText(result, ' ')).toContain('categories not pruned')

    const written = JSON.parse(await fs.readFile(sidecarPath, 'utf-8')) as {
      cards: Record<string, string[]>
    }
    // Every assignment survives; only the serialization is canonicalized.
    expect(written.cards).toEqual({ 'Rhystic Study': ['Draw'], 'Sol Ring': ['Ramp'] })
  })

  test('a repeat run on an already-canonical sidecar reports nothing', async () => {
    const { filePath, sidecarPath } = await seed(STALE)
    await cleanupList({ type: 'collection', filePath, name: 'Binder' })

    const again = await cleanupList({ type: 'collection', filePath, name: 'Binder' })
    expect(again.categoriesPruned).toBeUndefined()
    expect(again.categoriesRewritten).toBe(false)
    // The seeded sidecar carried no `.sha256`, so Ritual never claimed it as
    // recorded — cleanup canonicalizes the bytes but stamps nothing.
    expect(await Bun.file(hashPath(sidecarPath)).exists()).toBe(false)
  })
})

describe('cleanup — repeated-face card names', () => {
  let workspace: BoundWorkspace

  beforeEach(async () => {
    workspace = await bindWorkspace({ init: true })
  })

  afterEach(async () => {
    await workspace.dispose()
  })

  const DOUBLED = 'Steam Vents // Steam Vents'

  /** A collection whose only line spells a reversible printing's doubled name, categorized under it. */
  async function seedDoubled(): Promise<string> {
    const filePath = await writeCollectionFile(workspace.dir, 'Binder', {
      entries: [{ name: DOUBLED, set: 'ecl', collectorNumber: '348', cardId: 1 }],
    })
    await writeCategoriesSidecar(filePath, ['Lands'], { [DOUBLED]: ['Lands'] })
    return filePath
  }

  test('--dry-run previews the fold and the categories move without writing', async () => {
    const filePath = await seedDoubled()
    const before = await snapshotTree(workspace.dir)

    const result = await cleanupList(
      { type: 'collection', filePath, name: 'Binder' },
      { dryRun: true },
    )

    expect(result).toMatchObject({
      cardNamesFolded: [DOUBLED],
      rewritten: true,
      categoriesRewritten: true,
    })
    // Previewed as a move, never as a card the list lost.
    expect(result.categoriesPruned).toBeUndefined()
    expect(await snapshotTree(workspace.dir)).toEqual(before)
  })

  test('folds the line onto its card and moves its categories along', async () => {
    const filePath = await seedDoubled()

    const result = await cleanupList({ type: 'collection', filePath, name: 'Binder' })

    expect(result.cardNamesFolded).toEqual([DOUBLED])
    expect(result.categoriesPruned).toBeUndefined()
    const content = await fs.readFile(filePath, 'utf-8')
    expect(content).toContain('- Steam Vents (ECL:348) &1')
    expect(content).not.toContain('//')
    expect(await readCategoriesSidecar(filePath)).toEqual({ 'Steam Vents': ['Lands'] })

    // A second pass has nothing left to fold.
    const again = await cleanupList({ type: 'collection', filePath, name: 'Binder' })
    expect(hasCleanupActions(again)).toBe(false)
  })

  test('a deck left without a format keeps its doubled line and its categories', async () => {
    const filePath = await writeDeckFile(workspace.dir, 'Jank', {
      cards: [{ quantity: 1, name: DOUBLED, cardId: 1 }],
    })
    await writeCategoriesSidecar(filePath, ['Lands'], { [DOUBLED]: ['Lands'] })
    const content = await fs.readFile(filePath, 'utf-8')

    // No chooseFormat: what --skip-formats and a declined prompt both amount to.
    const result = await cleanupList({ type: 'deck', filePath, name: 'Jank' })

    expect(result.missingFormat).toBe(true)
    expect(result.cardNamesFolded).toBeUndefined()
    expect(result.categoriesPruned).toBeUndefined()
    expect(await fs.readFile(filePath, 'utf-8')).toBe(content)
    expect(await readCategoriesSidecar(filePath)).toEqual({ [DOUBLED]: ['Lands'] })
  })
})

describe('cleanup — labels and front matter', () => {
  let workspace: BoundWorkspace

  beforeEach(async () => {
    workspace = await bindWorkspace({ init: true })
  })

  afterEach(async () => {
    await workspace.dispose()
  })

  test('a canonical labeled, front-mattered collection is left alone', async () => {
    const filePath = path.join(workspace.dir, 'collections', 'Binder.md')
    const canonical =
      '---\nlabels: [sale, trade]\n---\n\n# Binder\n\n## Main\n- Sol Ring (LTC:284) [keep] &1\n'
    await fs.writeFile(filePath, canonical)

    const results = await cleanupAllLists()

    expect(resultFor(results, 'Binder.md')).toMatchObject({ rewritten: false, warnings: [] })
    expect(await fs.readFile(filePath, 'utf-8')).toBe(canonical)
  })

  test('a non-canonical labels token is normalized with the front matter preserved', async () => {
    const filePath = path.join(workspace.dir, 'collections', 'Binder.md')
    await fs.writeFile(
      filePath,
      '---\nlabels: [keep]\n---\n\n# Binder\n\n## Main\n- Sol Ring (ltc:284) [trade,sale] &1\n',
    )

    const results = await cleanupAllLists()

    expect(resultFor(results, 'Binder.md')).toMatchObject({ rewritten: true, warnings: [] })
    expect(await fs.readFile(filePath, 'utf-8')).toBe(
      '---\nlabels: [keep]\n---\n\n# Binder\n\n## Main\n- Sol Ring (LTC:284) [sale,trade] &1\n',
    )
  })

  test('a conflicting labels token blocks the rewrite and leaves the file untouched', async () => {
    const filePath = path.join(workspace.dir, 'collections', 'Binder.md')
    // Non-canonical (lowercase set code) so a rewrite WOULD happen — but the
    // `[sale,keep]` token is a warning, and warnings block whole-file rewrites
    // (a re-serialize would silently drop the token).
    const original = '# Binder\n\n## Main\n- Sol Ring (ltc:284) [sale,keep] &1\n'
    await fs.writeFile(filePath, original)

    const results = await cleanupAllLists()

    const result = resultFor(results, 'Binder.md')
    expect(result.rewritten).toBe(false)
    expect(warningText(result)).toContain('Conflicting labels')
    expect(await fs.readFile(filePath, 'utf-8')).toBe(original)
  })
})

/**
 * The list-format migration: one `ritual cleanup` brings every older shape —
 * bulletless deck lines, a file name that is not the list's title,
 * quantity-prefixed flat-list lines — to the canonical form, carries a
 * prose-only changelog along unchanged, and a second run writes nothing.
 */
describe('cleanup — list-format migration', () => {
  let workspace: BoundWorkspace

  beforeEach(async () => {
    workspace = await bindWorkspace({ init: true })
  })

  afterEach(async () => {
    await workspace.dispose()
  })

  const dir = (): string => workspace.dir

  /** A deck in an older shape: flow-style tags, bulletless lines, a kebab-case file name. */
  const OLDER_SHAPE_DECK =
    '---\nformat: commander\ntags: [stax]\nsourceId: abc123\n---\n\n# Winota Stax\n\n' +
    '## Commander\n1 Winota, Joiner of Forces &1\n\n## Main\n4 Lightning Bolt (lea:161) &2\n// scratch note\n1 Plains &3\n2x Mountain (LEA) 292 *F*\n'

  const CANONICAL_DECK =
    '---\nformat: commander\ntags:\n  - stax\nsourceId: abc123\n---\n\n# Winota Stax\n\n' +
    '## Commander\n- 1 Winota, Joiner of Forces &1\n\n## Main\n- 4 Lightning Bolt (LEA:161) &2\n- 1 Plains &3\n- 2 Mountain (LEA:292) [foil] &4\n'

  /** A prose-only changelog entry from before the `ritual-changes` block existed. */
  const PROSE_ONLY_CHANGELOG =
    '# Changelog for Winota Stax\n\n## 2026-03-07T22:01:21.452Z\n\n' +
    '- Added "Lightning Bolt" (LEA:161) &2\n- Removed "Mox Emerald" &9\n'

  test('an older-shape deck is bulleted and renamed after its H1', async () => {
    // The old kebab-case slug file name, so the rename axis is exercised too.
    const oldPath = path.join(dir(), 'decks', 'winota-stax.md')
    await fs.writeFile(oldPath, OLDER_SHAPE_DECK)

    const result = resultFor(await cleanupAllLists(), 'winota-stax.md')

    expect(result).toMatchObject({
      renamedTo: 'Winota Stax.md',
      rewritten: true,
      warnings: [],
    })
    const newPath = path.join(dir(), 'decks', 'Winota Stax.md')
    // `tags:` and `sourceId:` survive; every line is bulleted; the `//` comment
    // is dropped.
    expect(await fs.readFile(newPath, 'utf-8')).toBe(CANONICAL_DECK)
    expect(await Bun.file(oldPath).exists()).toBeFalse()
  })

  test('a stray name: key is an unknown key: kept, and never the title or the file name', async () => {
    const filePath = path.join(dir(), 'decks', 'Winota Stax.md')
    await fs.writeFile(
      filePath,
      '---\nname: Old Name\nformat: commander\ntags: [stax]\n---\n\n# Winota Stax\n\n## Main\n- 1 Plains &1\n',
    )

    const result = resultFor(await cleanupAllLists(), 'Winota Stax.md')

    expect(result).toMatchObject({ rewritten: true, warnings: [] })
    expect(result.renamedTo).toBeUndefined()
    expect(await fs.readFile(filePath, 'utf-8')).toBe(
      '---\nname: Old Name\nformat: commander\ntags:\n  - stax\n---\n\n# Winota Stax\n\n## Main\n- 1 Plains &1\n',
    )
  })

  test('a flat-list quantity prefix expands to one line per copy; the first copy keeps its id', async () => {
    const filePath = path.join(dir(), 'collections', 'Binder.md')
    await fs.writeFile(
      filePath,
      '# Binder\n\n## Main\n- 3 Sol Ring (ltc:284) &1\n- Mox Emerald (lea:262) &2\n',
    )

    const result = resultFor(await cleanupAllLists(), 'Binder.md')

    expect(result.rewritten).toBeTrue()
    expect(await fs.readFile(filePath, 'utf-8')).toBe(
      '# Binder\n\n## Main\n- Sol Ring (LTC:284) &1\n- Sol Ring (LTC:284) &3\n- Sol Ring (LTC:284) &4\n- Mox Emerald (LEA:262) &2\n',
    )
  })

  test('a block-less changelog beside a canonical list is never touched', async () => {
    await fs.writeFile(path.join(dir(), 'decks', 'Winota Stax.md'), CANONICAL_DECK)
    const changesPath = path.join(dir(), 'decks', 'Winota Stax.changes.md')
    await fs.writeFile(changesPath, PROSE_ONLY_CHANGELOG)

    const result = resultFor(await cleanupAllLists(), 'Winota Stax.md')

    expect(hasCleanupActions(result)).toBeFalse()
    expect(result.warnings).toEqual([])
    expect(await fs.readFile(changesPath, 'utf-8')).toBe(PROSE_ONLY_CHANGELOG)
  })

  test('a block-less changelog travels with a rename verbatim', async () => {
    const oldPath = path.join(dir(), 'decks', 'winota-stax.md')
    await fs.writeFile(oldPath, OLDER_SHAPE_DECK)
    await fs.writeFile(path.join(dir(), 'decks', 'winota-stax.changes.md'), PROSE_ONLY_CHANGELOG)

    const result = resultFor(await cleanupAllLists(), 'winota-stax.md')

    expect(result).toMatchObject({ renamedTo: 'Winota Stax.md', rewritten: true, warnings: [] })
    const newChanges = path.join(dir(), 'decks', 'Winota Stax.changes.md')
    expect(await fs.readFile(newChanges, 'utf-8')).toBe(PROSE_ONLY_CHANGELOG)
    expect(await Bun.file(path.join(dir(), 'decks', 'winota-stax.changes.md')).exists()).toBeFalse()
    // The changelog never gets a hash sidecar of its own.
    expect(await Bun.file(hashPath(newChanges)).exists()).toBeFalse()
  })

  test('the sidecar of a file holding unrecorded hand edits is left stale, never stamped', async () => {
    const filePath = path.join(dir(), 'decks', 'Winota Stax.md')
    // Ritual's last write, hashed — then a hand edit (an added Plains) on top of it.
    await writeFileWithHash(directFiles, filePath, OLDER_SHAPE_DECK.replace('1 Plains &3\n', ''))
    const staleHash = await Bun.file(hashPath(filePath)).text()
    await fs.writeFile(filePath, OLDER_SHAPE_DECK)

    const result = resultFor(await cleanupAllLists(), 'Winota Stax.md')

    expect(result.rewritten).toBeTrue()
    expect(await fs.readFile(filePath, 'utf-8')).toBe(CANONICAL_DECK)
    // The sidecar still holds the pre-edit hash: cleanup does not get to declare
    // the hand edit recorded, so detect-changes still sees it as diverged.
    expect(await Bun.file(hashPath(filePath)).text()).toBe(staleHash)
    // Falsifiability guard: an always-stamp implementation would write this instead.
    expect(staleHash).not.toBe(computeHash(CANONICAL_DECK) + '\n')
  })

  test('the sidecar of a Ritual-clean older-shape file is refreshed to the canonical content', async () => {
    const filePath = path.join(dir(), 'decks', 'Winota Stax.md')
    await writeFileWithHash(directFiles, filePath, OLDER_SHAPE_DECK)

    await cleanupAllLists()

    expect(await Bun.file(hashPath(filePath)).text()).toBe(computeHash(CANONICAL_DECK) + '\n')
  })

  test('dry-run reports the list migration without writing it', async () => {
    await fs.writeFile(path.join(dir(), 'decks', 'winota-stax.md'), OLDER_SHAPE_DECK)

    const result = resultFor(await cleanupAllLists({ dryRun: true }), 'winota-stax.md')

    expect(result).toMatchObject({ renamedTo: 'Winota Stax.md', rewritten: true })
    expect(await fs.readFile(path.join(dir(), 'decks', 'winota-stax.md'), 'utf-8')).toBe(
      OLDER_SHAPE_DECK,
    )
  })

  test('one run migrates every older shape; a second run writes nothing', async () => {
    await fs.writeFile(path.join(dir(), 'decks', 'winota-stax.md'), OLDER_SHAPE_DECK)
    await fs.writeFile(
      path.join(dir(), 'collections', 'binder.md'),
      '---\nlabels: [sale]\n---\n\n# Binder\n\n- 2 Sol Ring (ltc:284) [foil] &1\n',
    )
    await fs.writeFile(path.join(dir(), 'wanted', 'Wants.md'), '- 2 Mox Emerald &1\n- Sol Ring\n')

    const first = await cleanupAllLists()
    // The quantity advisories are the only thing said; nothing blocked.
    const said = first.flatMap((result) => result.warnings)
    expect(said.length).toBeGreaterThan(0)
    expect(said.every((warning) => warning.message.includes('copies'))).toBeTrue()
    expect(first).toHaveLength(3)
    expect(first.every((result) => result.rewritten)).toBeTrue()
    const after = await snapshotTree(dir())

    const second = await cleanupAllLists()

    expect(second.filter(hasCleanupActions)).toEqual([])
    expect(await snapshotTree(dir())).toEqual(after)
    expect(await fs.readFile(path.join(dir(), 'collections', 'Binder.md'), 'utf-8')).toBe(
      '---\nlabels: [sale]\n---\n\n# Binder\n\n## Main\n- Sol Ring (LTC:284) [foil] &1\n- Sol Ring (LTC:284) [foil] &2\n',
    )
    expect(await fs.readFile(path.join(dir(), 'wanted', 'Wants.md'), 'utf-8')).toBe(
      '# Wants\n\n## Main\n- Mox Emerald &1\n- Mox Emerald &2\n- Sol Ring &3\n',
    )
  })
})

describe('cleanup CLI — list-format migration', () => {
  test('detect-changes --verify is clean after cleanup of a Ritual-clean workspace', async () => {
    await withWorkspace(async (dir) => {
      // Every file is Ritual's own last write (hashed), in an older shape.
      await writeFileWithHash(
        directFiles,
        path.join(dir, 'decks', 'Winota Stax.md'),
        '---\nformat: commander\n---\n\n## Main\n1 Plains &1\n',
      )
      await writeFileWithHash(
        directFiles,
        path.join(dir, 'collections', 'Binder.md'),
        '# Binder\n\n## Main\n- 2 Sol Ring (ltc:284) &1\n',
      )

      const cleanup = await runCli(['cleanup'], dir)
      expect(cleanup.exitCode).toBe(0)
      expect(cleanup.stdout).toContain('rewritten in canonical form')

      const verify = await runCli(['detect-changes', '--verify'], dir)
      expect(verify.exitCode).toBe(0)
      expect(verify.stdout).toContain('2 clean, 0 diverged, 0 without a sidecar')
    })
  })
})
