/**
 * Saving an imported list to disk: deck and flat-list writers sharing one
 * name/ID conflict protocol (overwrite / rename / cancel). Used by the CLI
 * importers (`import`, `import-account`) and the admin import handler.
 */
import { combineNewDeck, lineCombines, linesCombinedMessage } from '../changes/deck-combine'
import path from 'node:path'
import * as fs from 'node:fs/promises'
import { findFoldedListFile, listFileName } from '../list/list-file-name'
import { replacementTitle } from '../list/list-display-name'
import { unusableFileNameMessage } from '../list/list-lifecycle'
import { listDeckFiles, parseDeckText } from './text-file'
import {
  applyCsvImport,
  type CsvImportMode,
  type FlatListType,
  type ImportCardEntry,
} from './csv-apply'
import type { DeckData } from '../list/deck'
import { arrivalLabels, carriedLabels, type CardLabel } from '../card/card-labels'
import { serializeDeckToMarkdown, type DeckFrontMatter } from '../list/deck-file'
import { keptDeckFrontMatter } from './kept-front-matter'
import { parseMoxfieldPrimer } from '../list/primer-parser'
import { getLogger } from '../util/logger'
import { writeFileWithHash } from '../changes/content-hash'
import { isPathWithinDir } from '../util/path-validation'
import { dirForType, listFilePath } from '../list/resolve-list'
import { findCollidingList } from '../list/list-lifecycle'
import { reconcileListRefs } from '../list/list-refs'
import { collectDeckCardIds } from '../card/card-id'
import { listTypeNoun, type ListType } from '../list/list-type'
import {
  CardCommandError,
  ExitCode,
  hasErrorCode,
  localizedCommandError,
  messageCommandError,
} from '../util/errors'
import { syncMessage, type SyncMessage } from '../sync/message'
import { t } from '../i18n/t'
import type { MessageKey } from '../i18n/messages/en'
import { foldCategoryCardName } from '../card/card-categories'
import { createSetCategoriesChange, createSetCategoryOrderChange } from '../changes/change-event'
import {
  categoriesSidecarPath,
  commitCategoryChanges,
  type CardCategoryEntry,
  type CommitCategoryChangesResult,
} from '../list/card-categories-sidecar'
import { loadDefaultCategories } from '../config/ritual-config'
import { deckCardNames, deckCardNameSet } from '../list/card-names'
import { primerSidecarPath } from '../list/list-sidecars'
import { COMMAND, FLAG, commandLine, shellQuote } from '../util/cli-tokens'
import { expectUnchanged, saveDraft } from '../save/draft'
import type { ListFiles } from '../save/files'

/**
 * An existing list an import would replace, and how it was matched. Only a
 * deck carries a `sourceId`, so an id match is a deck match by construction.
 */
/** The existing list an import would replace: its file (basename and path) and why. */
export type SaveConflict =
  | { file: string; filePath: string; reason: 'id'; listType: 'deck' }
  | { file: string; filePath: string; reason: 'name'; listType: ListType }

export type ConflictResolution =
  { action: 'overwrite' } | { action: 'rename'; newName: string } | { action: 'cancel' }

/**
 * Settles a conflict neither `forceOverwrite` nor `assumeYes` covers. May throw
 * a `CardCommandError` to refuse outright — the CLI resolver does so when
 * prompts are unavailable — which the writers propagate untouched.
 */
export type ConflictResolver = (conflict: SaveConflict) => Promise<ConflictResolution>

export interface SaveListOptions {
  forceOverwrite?: boolean
  /** Auto-answer the overwrite confirmation with yes when a conflict comes up. */
  assumeYes?: boolean
  dryRun?: boolean
  /**
   * Suppress progress and confirmation chatter ("Successfully imported … to …"),
   * matching the repo-wide `--quiet` convention. Errors, the interactive
   * conflict messages, and the `Overwriting …` notice are never suppressed —
   * silence must not hide that a file is about to be replaced, so that notice
   * goes to stderr through `warn` on every source kind (matching the CSV path).
   */
  quiet?: boolean
  /**
   * How to settle a name/ID conflict the flags above do not. Absent — the admin
   * import handler, any headless caller — the conflict is the actionable usage
   * error rather than a prompt firing deep inside the save; the CLI passes its
   * interactive resolver (`cliConflictResolver` in `src/cli/import-prompts.ts`).
   */
  resolveConflict?: ConflictResolver
  /**
   * The source's card categories, for a deck import from a service that has
   * them (Archidekt categories, Moxfield tags). Present — even empty — means
   * the source *speaks* for categories: the saved deck's categories file holds
   * exactly these, clearing any the replaced deck had. Absent means the source
   * has no notion of them, and the categories file is left alone.
   */
  categories?: readonly CardCategoryEntry[]
  /**
   * The source file's own default labels (`DeckParseResult.defaultLabels`), for
   * a text-file import: each line's labels are carried as that file states them
   * and landed against the destination's default (`arrivalLabels`, as a move
   * lands them), so a `[no-sale]` line from a `sale,trade` binder keeps "for
   * trade" wherever it arrives. Absent: the lines' own tokens are all it says.
   */
  sourceLabels?: readonly CardLabel[]
}

type ResolvedSaveOptions = Required<
  Omit<SaveListOptions, 'resolveConflict' | 'categories' | 'sourceLabels'>
> &
  Pick<SaveListOptions, 'resolveConflict' | 'categories' | 'sourceLabels'>

/** What saving the imported list did — or would do, under `--dry-run`. */
export type SaveListAction = 'created' | 'overwritten' | 'renamed'

/** Where a save lands once any conflict is settled. */
type SaveTarget = { filePath: string; name: string; action: SaveListAction }

/**
 * A completed save. `writtenFiles` holds the files it wrote **besides** the list
 * file and its `.sha256` — the primer and categories sidecars — for the caller's
 * auto-commit set, as `CsvImportSuccess.writtenFiles` does. Empty on a dry run.
 * `categoryError` says why the categories file could not be read; the list
 * itself was, so it is news for the caller's advisories, not a failure.
 */
type SavedList = {
  status: 'saved'
  writtenFiles: string[]
  /**
   * News about the save that is not a loss: a replaced deck that kept its own
   * title over the source's (`domain.import.titleKept`). Always present.
   */
  advisories: SyncMessage[]
  /** English plus its key, like every engine message. */
  categoryError?: SyncMessage
} & SaveTarget

/** Result of {@link saveDeck} / {@link saveFlatList}: where the list went, or a prompt cancel. */
export type SaveListOutcome = SavedList | { status: 'cancelled' }

function normalizeSaveListOptions(options?: SaveListOptions): ResolvedSaveOptions {
  return {
    forceOverwrite: options?.forceOverwrite ?? false,
    assumeYes: options?.assumeYes ?? false,
    dryRun: options?.dryRun ?? false,
    quiet: options?.quiet ?? false,
    resolveConflict: options?.resolveConflict,
    categories: options?.categories,
    sourceLabels: options?.sourceLabels,
  }
}

/** `getLogger().info` gated on a save's `quiet` option. */
function saveInfo(resolvedOptions: ResolvedSaveOptions, message: string): void {
  if (resolvedOptions.quiet) return
  getLogger().info(message)
}

/**
 * The one refusal for an import that would replace an existing list without
 * being told to. Shared by the deck and flat-list saves (and matched by the CSV
 * path's own wording) so the advice and the usage exit code never diverge.
 */
export function importConflictError(target: string): CardCommandError {
  return localizedCommandError('usage_error', ExitCode.UsageError, 'cli.import.conflict', {
    target,
    overwriteFlag: FLAG.overwrite,
    yesFlag: FLAG.yes,
  })
}

/** A list name with nothing usable left is the caller's mistake, not a crash. */
function unusableNameError(name: string): CardCommandError {
  return messageCommandError('usage_error', ExitCode.UsageError, unusableFileNameMessage(name))
}

/** The stderr notice naming why an import conflicts, by how it was matched. */
const CONFLICT_NOTICE = {
  id: 'cli.import.deckExistsId',
  name: 'cli.import.fileExistsName',
} as const satisfies Record<SaveConflict['reason'], MessageKey>

type ConflictInput = {
  conflict: SaveConflict
  /** The import's own name, kept when the existing file is exactly its slug. */
  name: string
  /** The directory the list lives in; a rename may not escape it. */
  dir: string
  /** The path a typed-in rename would save to; null when the name is unusable. */
  pathFor: (name: string) => string | null
  options: ResolvedSaveOptions
}

/**
 * Settle a name/ID conflict: the flags decide, else the injected resolver, else
 * the usage error. Returns null when the resolver cancelled the import.
 */
async function resolveSaveConflict(input: ConflictInput): Promise<SaveTarget | null> {
  const { conflict, dir, options } = input
  // A fold collision (`trade binder` vs `Trade Binder.md`) must replace the
  // existing file, not write a twin the writers would name from the import. The
  // title the replaced file keeps is the writer's to settle (`replacementTitle`).
  const overwrite = (): SaveTarget => ({
    filePath: conflict.filePath,
    name: input.name,
    action: 'overwritten',
  })

  if (options.forceOverwrite || options.assumeYes) {
    if (!options.dryRun) getLogger().warn(t('cli.import.overwritingFile', { file: conflict.file }))
    return overwrite()
  }
  if (options.resolveConflict === undefined) throw importConflictError(conflict.file)

  getLogger().warn(`\n${t(CONFLICT_NOTICE[conflict.reason], { file: conflict.file })}`)
  const resolution = await options.resolveConflict(conflict)
  if (resolution.action === 'cancel') {
    getLogger().warn(t('cli.import.cancelledSave'))
    return null
  }
  if (resolution.action === 'overwrite') {
    getLogger().warn(t('cli.import.overwritingFile', { file: conflict.file }))
    return overwrite()
  }
  // The typed-in name goes through the same naming rule as any other list, so
  // a prompt answer can neither escape the list directory nor name a file `.md`.
  const newName = resolution.newName.replace(/\.md$/i, '')
  const filePath = input.pathFor(newName)
  if (filePath === null || !isPathWithinDir(filePath, dir)) {
    throw unusableNameError(resolution.newName)
  }
  if (await Bun.file(filePath).exists()) throw importConflictError(path.basename(filePath))
  // A typed-in name that folds onto another list would give the two one title.
  const twin = await foldedTwin(dir, newName)
  if (twin !== null) throw importConflictError(twin)
  return { filePath, name: newName, action: 'renamed' }
}

/**
 * The list file in `dir` whose name folds onto `name`, if any. Read off the
 * directory (`listDeckFiles` keeps every list file, whatever the type), since a
 * deck import may write outside the configured decks folder.
 */
async function foldedTwin(dir: string, name: string): Promise<string | null> {
  let files: string[]
  try {
    files = await listDeckFiles(dir)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return null
    throw error
  }
  return findFoldedListFile(files, name) ?? null
}

/** A file's content, or null when there is no such file. */
async function readIfExists(filePath: string): Promise<string | null> {
  const file = Bun.file(filePath)
  return (await file.exists()) ? file.text() : null
}

/**
 * Where a save lands: the fresh `created` target when nothing conflicts, else
 * whatever {@link resolveSaveConflict} settles on — or null for a cancel.
 */
async function settleTarget(
  created: Omit<SaveTarget, 'action'>,
  conflict: SaveConflict | null,
  input: Omit<ConflictInput, 'conflict'>,
): Promise<SaveTarget | null> {
  if (conflict === null) return { ...created, action: 'created' }
  return resolveSaveConflict({ conflict, ...input })
}

/**
 * The `sourceId` a deck file's leading front-matter block declares, read with
 * a regex rather than a YAML parse: a neighbour's malformed front matter must
 * never fail an unrelated import. An unquoted numeric scalar is a YAML number,
 * which `validateDeckFrontMatter` does not read as a source id either.
 */
async function readSourceId(filePath: string): Promise<string | undefined> {
  const content = await Bun.file(filePath).text()
  const frontMatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
  const match = frontMatter.match(/^sourceId:\s*(?:"([^"]*)"|'([^']*)'|(\S+))/m)
  if (!match) return undefined
  if (match[3] !== undefined && /^\d+$/.test(match[3])) return undefined
  return match[1] ?? match[2] ?? match[3]
}

/** The existing deck an import would replace: same source id first, then a folded name. */
async function scanDeckConflict(
  deckData: DeckData,
  decksDir: string,
  fileName: string,
): Promise<SaveConflict | null> {
  let existingFiles: string[]
  try {
    existingFiles = await listDeckFiles(decksDir)
  } catch (error) {
    // A dry run (or a first import) legitimately finds no decks dir; any other
    // read failure must not be mistaken for "no conflicts".
    if (!hasErrorCode(error, 'ENOENT')) throw error
    existingFiles = []
  }
  if (deckData.sourceId) {
    for (const file of existingFiles) {
      const filePath = path.join(decksDir, file)
      if ((await readSourceId(filePath)) === deckData.sourceId) {
        return { file, filePath, reason: 'id', listType: 'deck' }
      }
    }
  }
  // By the resolver's folding, not a byte-exact file name: importing `atraxa
  // superfriends` beside `Atraxa Superfriends.md` would otherwise create a pair
  // every name-resolving command reports as ambiguous, which `new` and `rename` refuse.
  const folded = findFoldedListFile(existingFiles, path.basename(fileName, '.md'))
  return folded === undefined
    ? null
    : { file: folded, filePath: path.join(decksDir, folded), reason: 'name', listType: 'deck' }
}

/**
 * The existing list of this type an import's name folds onto, if any — the same
 * fold `new` and `rename` refuse. Exported for the CSV import path, whose
 * `--overwrite` must land on the folded file too.
 */
export async function scanNameConflict(
  listType: ListType,
  filePath: string,
): Promise<SaveConflict | null> {
  const existing = await findCollidingList(listType, path.basename(filePath, '.md'))
  return existing === null
    ? null
    : {
        file: path.basename(existing.filePath),
        filePath: existing.filePath,
        reason: 'name',
        listType,
      }
}

/** The `&N` ids a deck file holds, so an overwrite can retire what it replaces. */
function deckCardIds(content: string, fallbackName: string): number[] {
  return collectDeckCardIds(parseDeckText(content, fallbackName).deck)
}

export async function saveDeck(
  deckData: DeckData,
  decksDir: string,
  options?: SaveListOptions,
): Promise<SaveListOutcome> {
  const resolvedOptions = normalizeSaveListOptions(options)
  // An imported deck's name comes from the source service, so it can be
  // anything — a name with nothing usable left is an error, not a file called `.md`.
  const fileName = listFileName(deckData.name)
  if (fileName === null) throw unusableNameError(deckData.name)
  const pathFor = (name: string): string | null => {
    const file = listFileName(name)
    return file === null ? null : path.join(decksDir, file)
  }

  // A dry run must leave a pristine directory byte-for-byte untouched, so the
  // decks dir is only created on the path that actually writes into it; the
  // conflict scan tolerates a missing directory.
  if (!resolvedOptions.dryRun) {
    await fs.mkdir(decksDir, { recursive: true })
  }

  const target = await settleTarget(
    { filePath: path.join(decksDir, fileName), name: deckData.name },
    await scanDeckConflict(deckData, decksDir, fileName),
    { name: deckData.name, dir: decksDir, pathFor, options: resolvedOptions },
  )
  if (target === null) return { status: 'cancelled' }
  const { filePath, action } = target
  // An overwrite replaces the deck's cards, not what makes it this deck: the
  // file keeps its name, so the deck keeps the title that names it
  // (`replacementTitle`), and the front matter the user set on it survives.
  const replaced = action === 'overwritten' ? await readIfExists(filePath) : null
  const name =
    action === 'overwritten' ? replacementTitle(target.name, filePath, replaced) : target.name
  // A replaced deck whose front matter does not parse is refused: replacing it
  // as if it had none would drop what the user set on it without a word.
  const keptRead = keptDeckFrontMatter(replaced)
  if (!keptRead.ok) throw messageCommandError('usage_error', ExitCode.UsageError, keptRead.message)
  const kept = keptRead.frontMatter
  const advisories: SyncMessage[] =
    action === 'overwritten' && name !== deckData.name
      ? [
          // The source names the deck differently now (renamed there since it
          // was imported): the local title stands, as a sync keeps it, and the
          // user can adopt the source's name on purpose.
          syncMessage('domain.import.titleKept', {
            name,
            sourceName: deckData.name,
            command: commandLine(
              COMMAND.rename,
              shellQuote(`deck:${name}`),
              shellQuote(deckData.name),
            ),
          }),
        ]
      : []

  // Written through the shared serializer, so an imported deck comes out with the
  // same front matter (including a canonical `format:`, resolved from the source
  // service or the deck's sections) and the same `&N` card ids as a deck saved by
  // any other surface.
  // The replaced deck's front matter stands (`keptDeckFrontMatter`); what the
  // source states — its link — wins where it states it, and the local
  // description wins over the source's, as the local title does.
  // Sync stamps describe the link they were made over: a source naming another
  // deck than the one kept retires them, so a later sync judges divergence
  // against no baseline rather than another deck's.
  const relinked =
    (deckData.sourceId !== undefined && deckData.sourceId !== kept.sourceId) ||
    (deckData.sourceUrl !== undefined && deckData.sourceUrl !== kept.sourceUrl)
  const { lastSynced: _lastSynced, sourceUpdatedAt: _sourceUpdatedAt, ...unstamped } = kept
  const frontMatter: DeckFrontMatter = {
    ...(relinked ? unstamped : kept),
    format: deckData.format,
    ...(deckData.sourceId === undefined ? {} : { sourceId: deckData.sourceId }),
    ...(deckData.sourceUrl === undefined ? {} : { sourceUrl: deckData.sourceUrl }),
    description: kept.description ?? deckData.description,
    tags: kept.tags ?? [],
  }
  // A source may list one card on several lines; the deck holds it on one.
  const { deck, combines } = combineNewDeck(
    { ...withLandedLabels(deckData, resolvedOptions.sourceLabels, kept.labels), name },
    kept.labels,
  )
  if (combines.length > 0) advisories.push(linesCombinedMessage(lineCombines(combines)))
  const fileContent = serializeDeckToMarkdown(deck, frontMatter)

  // Derive primer sidecar path from the deck file path
  const primerPath = primerSidecarPath(filePath)
  const primerMarkdown = deckData.primer ? parseMoxfieldPrimer(deckData.primer).markdown : undefined

  const outcome: SavedList = {
    status: 'saved',
    filePath,
    name,
    action,
    writtenFiles: [],
    advisories,
  }
  const categories = resolvedOptions.categories

  if (resolvedOptions.dryRun) {
    // A preview of a destructive import must show the destruction: the
    // `Overwriting …` notice is suppressed under --dry-run, so the verb here
    // carries it instead of reading like a fresh create.
    saveInfo(
      resolvedOptions,
      action === 'overwritten'
        ? t('cli.import.dryRunOverwriteDeck', { path: filePath })
        : t('cli.import.dryRunSaveDeck', { path: filePath }),
    )
    if (primerMarkdown) {
      saveInfo(resolvedOptions, t('cli.import.dryRunSavePrimer', { path: primerPath }))
    }
    if (categories !== undefined && categories.length > 0) {
      saveInfo(
        resolvedOptions,
        t('cli.import.dryRunSaveCategories', {
          count: categories.length,
          path: categoriesSidecarPath(filePath),
        }),
      )
    }
    return outcome
  }

  // The replaced deck's `&N` ids are retired: the new lines are numbered from
  // scratch, so custom art or a cover filed under an old id would otherwise
  // reappear on whichever card takes the number next.
  const retired = replaced === null ? [] : deckCardIds(replaced, deckData.name)
  const committed = await saveDraft(async (files) => {
    await expectUnchanged(files, filePath, replaced)
    await writeFileWithHash(files, filePath, fileContent)
    if (retired.length > 0) await reconcileListRefs(files, filePath, { removed: retired })
    if (primerMarkdown) await files.write(primerPath, primerMarkdown + '\n')
    return categories === undefined
      ? undefined
      : commitImportedDeckCategories(files, filePath, deckData, categories)
  })
  saveInfo(resolvedOptions, t('cli.import.savedDeck', { path: filePath }))
  if (primerMarkdown) {
    outcome.writtenFiles.push(primerPath)
    saveInfo(resolvedOptions, t('cli.import.savedPrimer', { path: primerPath }))
  }

  if (categories !== undefined && committed !== undefined) {
    outcome.writtenFiles.push(...committed.writtenFiles)
    if (committed.error !== undefined) {
      outcome.categoryError = committed.error
    } else if (categories.length > 0) {
      saveInfo(
        resolvedOptions,
        t('cli.import.savedCategories', {
          count: categories.length,
          path: categoriesSidecarPath(filePath),
        }),
      )
    }
  }

  return outcome
}

/**
 * Make an imported deck's categories file hold exactly the source's
 * categories: the replaced deck's declared order is cleared (the next write
 * re-derives one from the categories in use), one `set-categories` per card the
 * deck holds (empty clears what a replaced deck had), and the entries of cards
 * it no longer holds are pruned. A current file that
 * cannot be read is left alone and reported, never thrown.
 */
async function commitImportedDeckCategories(
  files: ListFiles,
  filePath: string,
  deck: DeckData,
  categories: readonly CardCategoryEntry[],
): Promise<CommitCategoryChangesResult> {
  const byName = new Map(
    categories.map((entry) => [foldCategoryCardName(entry.name), entry.categories]),
  )
  const changes = [
    createSetCategoryOrderChange([]),
    ...deckCardNames(deck).map((name) =>
      createSetCategoriesChange(name, byName.get(foldCategoryCardName(name)) ?? []),
    ),
  ]
  return commitCategoryChanges(files, filePath, changes, {
    knownCardNames: deckCardNameSet(deck),
    defaultCategories: await loadDefaultCategories(),
  })
}

/**
 * The deck an import writes: each line's labels carried as the source states
 * them (its own token over `sourceLabels`) and landed against `destDefault`,
 * the default an overwrite kept (none for a new deck) — the rule every move
 * follows (`arrivalLabels`). `proxy` is a physical fact: a source that speaks
 * labels (a Ritual list file, `sourceLabels` given) states it for every line,
 * so a plain line stays a real card under a kept `proxy` default; a source that
 * says nothing (a service) leaves its lines to that default.
 */
function withLandedLabels(
  deckData: DeckData,
  sourceLabels: readonly CardLabel[] | undefined,
  destDefault: readonly CardLabel[] | undefined,
): DeckData {
  return {
    ...deckData,
    sections: deckData.sections.map((section) => ({
      ...section,
      cards: section.cards.map((card) => {
        const labels = arrivalLabels(
          'deck',
          carriedLabels(card.labels, sourceLabels),
          destDefault,
          sourceLabels === undefined ? undefined : 'deck',
        )
        const { labels: _old, ...rest } = card
        return labels === undefined ? rest : { ...rest, labels }
      }),
    })),
  }
}

/**
 * Flatten parsed deck-style sections into flat-list entries, one per card
 * line, each carrying its labels as the source states them
 * (`ImportCardEntry.labels`).
 */
function flattenToEntries(
  deckData: DeckData,
  listType: FlatListType,
  sourceLabels: readonly CardLabel[] | undefined,
): ImportCardEntry[] {
  const entries: ImportCardEntry[] = []
  for (const section of deckData.sections) {
    for (const card of section.cards) {
      entries.push({
        name: card.name,
        quantity: card.quantity,
        set: card.set,
        collectorNumber: card.collectorNumber,
        finish: card.finish,
        condition: card.condition,
        language: card.language,
        labels: carriedLabels(card.labels, sourceLabels),
        tags: card.tags,
        note: card.note,
        section: section.name,
        // A Ritual file states each line's `proxy` fact (see `landedEntries`).
        ...(sourceLabels === undefined ? {} : { sourceType: listType }),
      })
    }
  }
  return entries
}

/**
 * Save parsed text-file cards as a new collection or wanted list. Mirrors the
 * deck flow's conflict handling (overwrite/rename/cancel), then applies the
 * entries through the same writer the CSV import uses, so list files come out
 * identical regardless of the import source.
 */
export async function saveFlatList(
  deckData: DeckData,
  listType: FlatListType,
  options?: SaveListOptions,
): Promise<SaveListOutcome> {
  const resolvedOptions = normalizeSaveListOptions(options)
  const label = listTypeNoun(listType)
  const entries = flattenToEntries(deckData, listType, resolvedOptions.sourceLabels)

  // Collection lines always carry a printing; reject up front rather than
  // writing malformed `(:)` lines or silently dropping cards.
  if (listType === 'collection') {
    const missing = entries.filter((entry) => !entry.set || !entry.collectorNumber)
    if (missing.length > 0) {
      const preview = missing.slice(0, 5).map((entry) => entry.name)
      const rest = missing.length - preview.length
      throw localizedCommandError(
        'usage_error',
        ExitCode.UsageError,
        'cli.import.collectionNeedsPrinting',
        {
          count: missing.length,
          names: preview.join(', '),
          more: rest > 0 ? t('cli.import.andMore', { count: rest }) : '',
        },
      )
    }
  }

  // The list's path, rejecting a name with nothing usable left rather than naming a file `.md`.
  const filePath = listFilePath(listType, deckData.name)
  if (filePath === null) throw unusableNameError(deckData.name)

  const target = await settleTarget(
    { filePath, name: deckData.name },
    await scanNameConflict(listType, filePath),
    {
      name: deckData.name,
      dir: dirForType(listType),
      pathFor: (name) => listFilePath(listType, name),
      options: resolvedOptions,
    },
  )
  if (target === null) return { status: 'cancelled' }
  const { name, action } = target
  const mode: CsvImportMode = action === 'overwritten' ? 'overwrite' : 'create'

  if (resolvedOptions.dryRun) {
    saveInfo(
      resolvedOptions,
      action === 'overwritten'
        ? t('cli.import.dryRunOverwriteList', { label, path: target.filePath })
        : t('cli.import.dryRunSaveList', { label, path: target.filePath }),
    )
    return {
      status: 'saved',
      filePath: target.filePath,
      name,
      action,
      writtenFiles: [],
      advisories: [],
    }
  }

  // The settled path is handed down so an overwrite replaces the file the
  // notice named, never a folded twin the writer would name from the import.
  const result = await applyCsvImport({ listType, name, mode, filePath: target.filePath }, entries)
  if ('error' in result) throw messageCommandError('usage_error', ExitCode.UsageError, result.error)

  saveInfo(resolvedOptions, t('cli.import.savedList', { label, path: result.filePath }))
  return {
    status: 'saved',
    filePath: result.filePath,
    // The title the writer settled on (an overwrite keeps the replaced list's).
    name: result.title ?? name,
    action,
    writtenFiles: result.writtenFiles,
    advisories: [],
  }
}
