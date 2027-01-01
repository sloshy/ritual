import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execSync } from 'node:child_process'
import { getBaseDir, setBaseDir } from '../../src/config/base-dir'
// Before the cache: `src/cache` reaches back into `src/scryfall` at load.
import { scryfallClient } from '../../src/scryfall'
import { cardCache } from '../../src/cache/instances'
import { refreshRitualConfig, resetRitualConfigCache } from '../../src/config/ritual-config'
import { serializeDeckToMarkdown, type DeckFrontMatter } from '../../src/list/deck-file'
import { serializeSectionedList } from '../../src/list/section-format'
import { formatCollectionLine, formatWantedListLine } from '../../src/card/card-line'
import type { CardLabel, LabelOverride } from '../../src/card/card-labels'
import type { CardTag } from '../../src/card/card-tags'
import type { CardLanguage } from '../../src/card/card-language'
import { frontMatterFor, withFrontMatter } from '../../src/list/list-export'
import { DEFAULT_SECTION, type DeckSection } from '../../src/list/deck'
import type { Card } from '../../src/card/card'
import type { Condition, Finish } from '../../src/card/finish-condition'
import type { ScryfallCard } from '../../src/scryfall/types'
import { ensureLoginsDir, LOGINS_DIR } from '../../src/auth/logins-dir'

/**
 * Shared temp-workspace setup and list-file fixture builders for the
 * integration suite. The fixture builders serialize through the real
 * serializers in src (deck-file / section-format / card-line), so a change to
 * the canonical card-line format can never leave test fixtures behind. Tests
 * that pin the *parsing* of specific raw markdown should keep their literals
 * inline instead of using these builders.
 */

/** The standard list subdirectories, matching the default ritual.config.json. */
const STANDARD_DIRS = ['decks', 'collections', 'wanted']

const STANDARD_CONFIG = {
  decksDir: './decks',
  collectionsDir: './collections',
  wantedDir: './wanted',
}

export type WorkspaceOptions = {
  /** Subdirectories to create. Defaults to decks/collections/wanted; pass [] to create none. */
  dirs?: string[]
  /**
   * Keys merged over the standard ritual.config.json before writing it, or
   * `false` to not write a config file at all. Defaults to the standard config.
   */
  config?: Record<string, unknown> | false
}

/** Write `dir`'s ritual.config.json: the standard list dirs plus `extra` keys merged over them. */
export async function writeConfig(dir: string, extra: Record<string, unknown> = {}): Promise<void> {
  await fs.writeFile(
    path.join(dir, 'ritual.config.json'),
    JSON.stringify({ ...STANDARD_CONFIG, ...extra }),
  )
}

/** Options for {@link seedCardCache}. */
export type SeedCardCacheOptions = {
  /**
   * Overwrite the whole cache file with exactly `cards` instead of merging the
   * given names over what it already holds — the way a fresh bulk download
   * (e.g. an `all_cards` ingest with per-language objects) replaces the cache.
   */
  replace?: boolean
}

/** One cached name's entry, as `cache.json` stores it. */
type SeedCacheEntry = { timestamp: number; data: ScryfallCard[]; lowercaseName: string }

/** The slice of the on-disk cache schema the seeder reads and writes. */
type SeedCacheFile = {
  prices: Record<string, unknown>
  cards: Record<string, SeedCacheEntry>
  cardNameIndex: Record<string, string>
  metadata: { cards: { lastRefreshedAt: number } }
}

/**
 * Seed the workspace's on-disk Scryfall card cache with synthetic printings so
 * printing/name resolution runs fully offline. The metadata stamp is what a
 * completed bulk download leaves behind — it marks each entry as the card's
 * *complete* printing list and keeps every refresh prompt (and network call)
 * from triggering. Merges over an existing cache file by default; see
 * {@link SeedCardCacheOptions.replace}.
 */
export async function seedCardCache(
  dir: string,
  cards: Record<string, ScryfallCard[]>,
  options: SeedCardCacheOptions = {},
): Promise<void> {
  const cachePath = path.join(dir, 'cache', 'cache.json')
  const now = Date.now()
  let file: SeedCacheFile = {
    prices: {},
    cards: {},
    cardNameIndex: {},
    metadata: { cards: { lastRefreshedAt: now } },
  }
  if (options.replace !== true) {
    try {
      file = { ...file, ...(JSON.parse(await fs.readFile(cachePath, 'utf-8')) as SeedCacheFile) }
    } catch {
      // No existing cache — merging over nothing is the fresh-file case.
    }
  }
  for (const [name, printings] of Object.entries(cards)) {
    file.cards[name] = { timestamp: now, data: printings, lowercaseName: name.toLowerCase() }
    file.cardNameIndex[name.toLowerCase()] = name
  }
  file.metadata = { cards: { lastRefreshedAt: now } }
  await fs.mkdir(path.dirname(cachePath), { recursive: true })
  await fs.writeFile(cachePath, JSON.stringify(file))
}

/** Stamp the cache's bulk provenance sidecar, as a bulk ingest would. */
export async function writeBulkProvenance(dir: string, bulkType: string): Promise<void> {
  await fs.mkdir(path.join(dir, 'cache'), { recursive: true })
  await fs.writeFile(
    path.join(dir, 'cache', 'card-bulk.json'),
    JSON.stringify({ bulkType, recordedAt: new Date().toISOString() }),
  )
}

/** Create a fresh temp workspace: list subdirectories plus a ritual.config.json. */
export async function createWorkspace(options: WorkspaceOptions = {}): Promise<string> {
  // Real path: macOS's tmpdir sits behind the /var → /private/var symlink, and
  // the CLI reports resolved paths (the base dir, the cache dir).
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'ritual-it-')))
  for (const sub of options.dirs ?? STANDARD_DIRS) {
    await fs.mkdir(path.join(dir, sub), { recursive: true })
  }
  if (options.config !== false) await writeConfig(dir, options.config)
  return dir
}

export async function removeWorkspace(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true })
}

/** Create a workspace scoped to `run`, removing it afterwards. */
export async function withWorkspace(
  run: (dir: string) => Promise<void>,
  options: WorkspaceOptions = {},
): Promise<void> {
  const dir = await createWorkspace(options)
  try {
    await run(dir)
  } finally {
    await removeWorkspace(dir)
  }
}

export type BoundWorkspaceOptions = WorkspaceOptions & {
  /** Also refreshRitualConfig() after switching, for code that reads the sync config getters. */
  init?: boolean
  /**
   * Clear the `cardCache` singleton on bind and again on dispose. `cardCache`
   * has an in-memory layer shared by every test file in the process, so a
   * neighbour's cards would otherwise make a fresh workspace look populated —
   * and this workspace's cards would leak into the next one.
   */
  clearCardCache?: boolean
}

export type BoundWorkspace = {
  dir: string
  /** Restore the previous base dir, reset the config cache, and delete the workspace. */
  dispose: () => Promise<void>
}

/**
 * Create a workspace and point the in-process base dir at it, for tests that
 * drive admin handlers or command helpers directly instead of spawning the CLI.
 */
export async function bindWorkspace(options: BoundWorkspaceOptions = {}): Promise<BoundWorkspace> {
  const originalBase = getBaseDir()
  const dir = await createWorkspace(options)
  setBaseDir(dir)
  resetRitualConfigCache()
  // The shared Scryfall client memoizes facts about the cache it last read
  // (bulk backed, its tag index), and `cardCache` keeps the last cache file it
  // loaded in memory whatever its path; both belong to another workspace.
  scryfallClient.forgetCacheMemos()
  cardCache.invalidate()
  if (options.init) await refreshRitualConfig()
  if (options.clearCardCache) await cardCache.clear()
  return {
    dir,
    dispose: async (): Promise<void> => {
      // Cleared before the base dir moves: the cache resolves its file path at
      // call time, so clearing after the switch would target the wrong workspace.
      if (options.clearCardCache) await cardCache.clear()
      setBaseDir(originalBase)
      resetRitualConfigCache()
      scryfallClient.forgetCacheMemos()
      cardCache.invalidate()
      await removeWorkspace(dir)
    },
  }
}

/** Initialize `dir` as a git repo with a test identity (for auto-commit tests). */
export function initGitRepo(dir: string): void {
  execSync('git init -q', { cwd: dir })
  execSync('git config user.email test@example.com', { cwd: dir })
  execSync('git config user.name "Ritual Test"', { cwd: dir })
  execSync('git config commit.gpgsign false', { cwd: dir })
}

/**
 * Seed `name` in the workspace's `.logins/` folder with `content`, as Ritual
 * leaves the folder: private, with its own `.gitignore`. Returns the file's
 * path.
 */
export async function writeLoginFile(dir: string, name: string, content: string): Promise<string> {
  await ensureLoginsDir(dir)
  const file = path.join(dir, LOGINS_DIR, name)
  await fs.writeFile(file, content, { mode: 0o600 })
  return file
}

// ── List-file fixtures ─────────────────────────────────────────────────────────

/**
 * A deck fixture: front matter plus either full sections or a single-`Main` card
 * list. Card `set` codes must be lowercase (the internal representation).
 */
export type DeckFixture = {
  /** The `# Title` heading; `writeDeckFile` defaults it to the file name. */
  name?: string
  frontMatter?: DeckFrontMatter
  sections?: DeckSection[]
  /** Shorthand for a lone `## Main` section. Ignored when `sections` is given. */
  cards?: Card[]
}

/** The canonical markdown for a deck fixture, via the real deck serializer. */
export function deckMarkdown(fixture: DeckFixture): string {
  const sections = fixture.sections ?? [{ name: DEFAULT_SECTION, cards: fixture.cards ?? [] }]
  return serializeDeckToMarkdown(
    { name: fixture.name ?? 'Deck', sections },
    fixture.frontMatter ?? {},
  )
}

/** Write `<dir>/decks/<fileName>.md` from a deck fixture; returns the file path. */
export async function writeDeckFile(
  dir: string,
  fileName: string,
  fixture: DeckFixture,
): Promise<string> {
  const markdown = deckMarkdown({ ...fixture, name: fixture.name ?? fileName })
  return writeListFile(path.join(dir, 'decks', `${fileName}.md`), markdown)
}

/** One collection card line; finish defaults to nonfoil and section to Main. */
export type CollectionFixtureEntry = {
  name: string
  /** Set code, lowercase (e.g. `lea`) — the internal representation. */
  set: string
  collectorNumber: string
  finish?: Finish
  condition?: Condition
  /** The line's `[ja]`-style language token; omit for English. */
  language?: CardLanguage
  /** Per-card label override (`[keep]`, `[sale,trade]`, `[trade,no-sale]`). */
  labels?: LabelOverride
  /** Per-card `#tag` tokens. */
  tags?: CardTag[]
  note?: string
  cardId?: number
  section?: string
}

export type CollectionFixture = {
  /** The `# Title` heading; defaults to the file name. */
  title?: string
  entries: CollectionFixtureEntry[]
  sectionOrder?: string[]
  /** The list's default labels, written as `labels: [...]` front matter. */
  labels?: CardLabel[]
}

/** The canonical markdown for a collection fixture, via the real line serializer. */
export function collectionMarkdown(fixture: CollectionFixture & { title: string }): string {
  const body = serializeSectionedList(
    fixture.title,
    fixture.entries.map(sectioned),
    fixture.sectionOrder ?? [],
    (entry) =>
      formatCollectionLine({
        cardName: entry.name,
        set: entry.set,
        collectorNumber: entry.collectorNumber,
        finish: entry.finish ?? 'nonfoil',
        condition: entry.condition,
        language: entry.language,
        labels: entry.labels,
        tags: entry.tags,
        note: entry.note,
        cardId: entry.cardId,
      }),
  )
  return withFrontMatter(frontMatterFor({ labels: fixture.labels }), body)
}

/** Write `<dir>/collections/<fileName>.md` from a collection fixture; returns the file path. */
export async function writeCollectionFile(
  dir: string,
  fileName: string,
  fixture: CollectionFixture,
): Promise<string> {
  const filePath = path.join(dir, 'collections', `${fileName}.md`)
  return writeListFile(
    filePath,
    collectionMarkdown({ ...fixture, title: fixture.title ?? fileName }),
  )
}

/** One wanted-list card line; may be name-only, and never carries a condition. */
export type WantedFixtureEntry = {
  name: string
  /** Set code, lowercase (e.g. `lea`) — the internal representation. */
  set?: string
  collectorNumber?: string
  finish?: Finish
  /** The line's `[ja]`-style language token; omit for English. */
  language?: CardLanguage
  /** Per-card `#tag` tokens. */
  tags?: CardTag[]
  note?: string
  cardId?: number
  section?: string
}

export type WantedFixture = {
  /** The `# Title` heading; defaults to the file name. */
  title?: string
  entries: WantedFixtureEntry[]
  sectionOrder?: string[]
}

/** The canonical markdown for a wanted-list fixture, via the real line serializer. */
export function wantedMarkdown(fixture: WantedFixture & { title: string }): string {
  return serializeSectionedList(
    fixture.title,
    fixture.entries.map(sectioned),
    fixture.sectionOrder ?? [],
    (entry) =>
      formatWantedListLine({
        name: entry.name,
        printing:
          entry.set && entry.collectorNumber
            ? { set: entry.set, collectorNumber: entry.collectorNumber }
            : undefined,
        finish: entry.finish,
        language: entry.language,
        tags: entry.tags,
        note: entry.note,
        cardId: entry.cardId,
      }),
  )
}

/** Write `<dir>/wanted/<fileName>.md` from a wanted-list fixture; returns the file path. */
export async function writeWantedFile(
  dir: string,
  fileName: string,
  fixture: WantedFixture,
): Promise<string> {
  const filePath = path.join(dir, 'wanted', `${fileName}.md`)
  return writeListFile(filePath, wantedMarkdown({ ...fixture, title: fixture.title ?? fileName }))
}

/** Options for {@link seedCardTargetWorkspace}: the small deltas between the card-command suites. */
export type CardTargetWorkspaceOptions = {
  /** Attach the note fixtures the `note` suite reads and clears (deck 'reprint', collection 'first edition', wanted 'old shtick'). */
  withNotes?: boolean
  /** Finish for the LEA:161 Lightning Bolt deck entry (the `set-card` suite pins a foil to test finish preservation). */
  leaBoltFinish?: Finish
}

/**
 * Seed the shared fixture used by the one-shot card-command suites (`note`,
 * `remove-card`, `set-card`): deck `test` with an ambiguous Lightning Bolt
 * printing pair, collection `main`, and wanted list `needs`.
 */
export async function seedCardTargetWorkspace(
  dir: string,
  options: CardTargetWorkspaceOptions = {},
): Promise<void> {
  await writeDeckFile(dir, 'test', {
    name: 'Test Deck',
    cards: [
      { quantity: 2, name: 'Sol Ring', cardId: 1 },
      {
        quantity: 1,
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        ...(options.leaBoltFinish ? { finish: options.leaBoltFinish } : {}),
        cardId: 2,
      },
      {
        quantity: 1,
        name: 'Lightning Bolt',
        set: '2xm',
        collectorNumber: '157',
        ...(options.withNotes ? { note: 'reprint' } : {}),
        cardId: 3,
      },
    ],
  })
  await writeCollectionFile(dir, 'main', {
    entries: [
      {
        name: 'Sol Ring',
        set: 'c21',
        collectorNumber: '240',
        ...(options.withNotes ? { note: 'first edition' } : {}),
        cardId: 1,
      },
      { name: 'Mana Crypt', set: '2xm', collectorNumber: '1', finish: 'foil', cardId: 2 },
    ],
  })
  await writeWantedFile(dir, 'needs', {
    entries: [
      { name: 'Demonic Tutor', ...(options.withNotes ? { note: 'old shtick' } : {}), cardId: 1 },
      { name: 'Underground Sea', set: 'leb', collectorNumber: '286', cardId: 2 },
    ],
  })
}

/** An entry with its section defaulted, ready for the sectioned-list serializer. */
type SectionedEntry<E> = E & { section: string }

function sectioned<E extends { section?: string }>(entry: E): SectionedEntry<E> {
  return { ...entry, section: entry.section ?? DEFAULT_SECTION }
}

async function writeListFile(filePath: string, content: string): Promise<string> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content)
  return filePath
}

/**
 * Every file under `dir` (excluding the git metadata directory) as a
 * path → contents map. A dry-run assertion compares two snapshots: a run that
 * "writes nothing" must leave the tree byte-for-byte identical, which no
 * per-file check can prove — a stray auto-created list or `.sha256` sidecar
 * only shows up in the whole-tree comparison.
 */
export async function snapshotTree(dir: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {}
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        // Recorded too: a run that created an empty `collections/` and wrote no
        // file in it still changed the tree, and a file-only snapshot would
        // compare equal.
        snapshot[`${path.relative(dir, full)}/`] = ''
        await walk(full)
      } else snapshot[path.relative(dir, full)] = await fs.readFile(full, 'utf-8')
    }
  }
  await walk(dir)
  return snapshot
}

/** Make every commit in `dir`'s git repo fail, its pre-commit hook printing `words`. */
export async function refuseCommits(dir: string, words = 'hook says no'): Promise<void> {
  const hook = path.join(dir, '.git', 'hooks', 'pre-commit')
  await fs.mkdir(path.dirname(hook), { recursive: true })
  await fs.writeFile(hook, `#!/bin/sh\necho "${words}" >&2\nexit 1\n`, { mode: 0o755 })
}
