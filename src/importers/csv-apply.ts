import { combineDeckFile } from '../list/deck-combine-file'
import { loadLandingArt } from '../list/landing-art'
import * as fs from 'node:fs/promises'
import matter from 'gray-matter'
import { BOARDS, type Board, type DeckData, type DeckSection } from '../list/deck'
import type { Card } from '../card/card'
import type { Condition, Finish } from '../card/finish-condition'
import type { ScryfallCard } from '../scryfall/types'
import type { ListType } from '../list/list-type'
import type { DeckFormatKey } from '../list/deck-format'
import type { CsvCardEntry } from './csv'
import { parseDeckText } from './text-file'
import { serializeDeckToMarkdown, type DeckFrontMatter } from '../list/deck-file'
import { keptDeckFrontMatter } from './kept-front-matter'
import { parseCollectionFile, type CollectionEntry } from '../list/collection-file'
import { parseWantedListFile, type WantedListEntry } from '../list/wanted-file'
import { formatCollectionLine, formatWantedListLine } from '../card/card-line'
import type { CardLanguage } from '../card/card-language'
import type { CardPrintingsLookup } from '../card/card-printing'
import { resolvePrintingLanguage } from '../card/printing-language'
import { getDefaultLanguage, loadDefaultCategories } from '../config/ritual-config'
import { getCachedCardPrintings } from '../scryfall'
import { withFrontMatter } from '../list/list-export'
import { parseFlatListFrontMatter } from '../list/flat-list-front-matter'
import {
  arrivalLabels,
  listDefaultLabels,
  type CardLabel,
  type LabelOverride,
} from '../card/card-labels'
import { findDeckMergeLine, NO_LANDING_ART, type LandingArt } from '../changes/deck-changes'
import type { CardTag } from '../card/card-tags'
import { parseTitleFromContent, serializeSectionedList } from '../list/section-format'
import {
  allocateId,
  collectDeckCardIds,
  collectExistingIds,
  createIdPool,
  type CardIdPool,
} from '../card/card-id'
import { writeFileWithHash } from '../changes/content-hash'
import { rewriteRefusal } from '../list/unreadable-content'
import {
  findCollidingList,
  listNameCollision,
  unusableFileNameMessage,
} from '../list/list-lifecycle'
import { replacementTitle } from '../list/list-display-name'
import { reconcileListRefs } from '../list/list-refs'
import {
  createAddChange,
  createSetCategoriesChange,
  createSetNoteChange,
  type AddRemoveOptions,
  type ChangeEvent,
} from '../changes/change-event'
import {
  commitCategoryChanges,
  type CardCategoriesWarning,
  type CommitCategoryChangesResult,
} from '../list/card-categories-sidecar'
import { foldCategoryCardName } from '../card/card-categories'
import { foldedCardNameSet } from '../list/card-names'
import { appendChangelog } from '../changes/changelog-writer'
import {
  dirForType,
  listFilePath,
  isResolveListError,
  resolveList,
  resolveListErrorMessage,
} from '../list/resolve-list'
import { nestSync, syncList, syncMessage, type SyncMessage } from '../sync/message'
import { directFiles, diskFiles } from '../save/files'

/**
 * Applies converted card entries to a list on disk: creating a new list file,
 * overwriting one, or appending to an existing one. Shared by the `import`
 * CLI command (both its CSV and text-file sources) and the admin
 * `/api/import-csv` route (and through it the MCP server), so every surface
 * applies imports identically.
 */

export type CsvImportMode = 'create' | 'overwrite' | 'append'

/** Behavior switches for {@link applyCsvImport}. */
export type CsvImportOptions = {
  /** Validate and resolve everything, but write neither the list file nor its changelog. */
  dryRun?: boolean
  /**
   * Whether the source explicitly said something about language — a CSV with a
   * mapped language column, even one whose every cell is blank or `en`. When
   * true, the default-language stamping is skipped entirely: the column's cells
   * are honored verbatim, and a blank cell means English. Without it an all-EN
   * column would be indistinguishable from no column at all.
   */
  sourceHadLanguageColumn?: boolean
  /**
   * Whether the source explicitly carried a categories column — a mapped
   * `category`/`categories` column, even one whose every cell is blank. Only then
   * does the import touch `<list>.categories.json` at all: a create/overwrite that
   * carried categories prunes the entries the replaced list left behind, and one
   * that carried none must not silently prune (or unlink) a sidecar it knows
   * nothing about. URL and text-file imports never set it.
   */
  sourceHadCategoriesColumn?: boolean
  /**
   * The language stamped on pinned entries when the source carried none;
   * defaults to the configured `defaultLanguage`. A test seam — production
   * callers omit it.
   */
  defaultLanguage?: CardLanguage
  /** Printings lookup for the language stamping; the Scryfall cache by default. */
  lookupPrintings?: CardPrintingsLookup
}

/**
 * A normalized card entry ready to apply to a list. CSV rows never produce a
 * `note` or `labels`; text-file imports carry both through to the written list line.
 * `labels` are the copy's labels **as its source states them** (`carriedLabels`
 * over the source file's own default): the writers land them against the
 * destination's default with `arrivalLabels`, as a move does, so a line keeps
 * its meaning in a list whose default differs.
 */
export type ImportCardEntry = CsvCardEntry & {
  note?: string
  labels?: LabelOverride
  tags?: CardTag[]
  /**
   * The list type whose grammar stated this line's labels, when the source is
   * one that speaks labels (a Ritual list file): its `proxy` fact is then the
   * source's, so a plain line stays a real card even against a `proxy` default.
   * Absent for a source that says nothing about labels (a CSV, a service), whose
   * lines take the destination's default.
   */
  sourceType?: ListType
}

/**
 * `entries` with each copy's carried labels landed in a list of `destType`
 * whose default is `destDefault` (`arrivalLabels`): what the written line's
 * token must be. `proxy` is a physical fact: a source that speaks labels
 * (`sourceType`) states it for every line, so a plain line lands real; a source
 * that says nothing leaves it to the destination's default.
 */
function landedEntries(
  entries: readonly ImportCardEntry[],
  destType: ListType,
  destDefault: readonly CardLabel[] | undefined,
): ImportCardEntry[] {
  return entries.map((entry) => {
    const labels = arrivalLabels(destType, entry.labels, destDefault, entry.sourceType)
    const { labels: _carried, sourceType: _source, ...rest } = entry
    return labels === undefined ? rest : { ...rest, labels }
  })
}

export type CsvImportTarget = {
  listType: ListType
  /** List name: the new list's name for create/overwrite, an existing list for append. */
  name: string
  mode: CsvImportMode
  /** Deck format. Required when creating or overwriting a deck; unused otherwise. */
  format?: DeckFormatKey
  /**
   * The file an overwrite replaces, when the caller has already settled it —
   * the folded twin (`Trade Binder.md` for `trade binder`) rather than the path
   * the import's own name would resolve to. Defaults to that path.
   */
  filePath?: string
}

export type CsvImportSuccess = {
  filePath: string
  /**
   * The title a create or overwrite wrote the list under: the import's name, or
   * the replaced list's own when the name does not name its file
   * (`replacementTitle`). Absent for an append, which keeps the list's title.
   */
  title?: string
  /** Total copies imported (sum of row quantities). */
  cardCount: number
  mode: CsvImportMode
  /** What an append combined in the deck, or why identical lines stayed apart. */
  combineNotice?: SyncMessage
  /** The changelog written for an append; absent for create/overwrite and dry runs. */
  changelogPath?: string
  /**
   * Files the import wrote **besides** the list file and its `.sha256` — today
   * the categories sidecar and its own `.sha256`, when the import carried
   * categories. Empty for a dry run and for any source with no categories column.
   * The caller's auto-commit set needs them, exactly as `SetCardResult.writtenFiles`
   * does.
   */
  writtenFiles: string[]
  /**
   * News about the categories sidecar the import wrote: entries pruned because
   * the replaced list no longer holds the card, and stale names the sidecar
   * already carried. Messages (English plus key), like `categoryError` — the
   * caller reports them on its own non-fatal channel. Empty when there is none.
   */
  categoryNotices: SyncMessage[]
  /**
   * Why the categories sidecar was not written, when it was not. The list file
   * itself imported fine — this is a warning channel, never a failure.
   */
  categoryError?: SyncMessage
}

/**
 * Why an import wrote nothing: English plus the catalog key, so the admin
 * route and MCP answer in English and the CLI renders it in its own language.
 */
export type CsvImportError = { error: SyncMessage }

export type CsvImportOutcome = CsvImportSuccess | CsvImportError

function totalCards(entries: ImportCardEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.quantity, 0)
}

/**
 * One `set-categories` event per distinct card name the import assigned
 * categories to, in first-appearance order. A name on several rows with
 * different cells keeps the **first** row's spelling and its categories: an
 * import states a name's role once, and a later row silently winning would make
 * the sidecar depend on row order in a way no one can see.
 */
function importedCategoryChanges(entries: ImportCardEntry[]): ChangeEvent[] {
  const seen = new Set<string>()
  const changes: ChangeEvent[] = []
  for (const entry of entries) {
    if (entry.categories === undefined || entry.categories.length === 0) continue
    const key = foldCategoryCardName(entry.name)
    if (seen.has(key)) continue
    seen.add(key)
    changes.push(createSetCategoriesChange(entry.name, entry.categories))
  }
  return changes
}

/**
 * Write the import's categories to `<list>.categories.json`. Runs after the
 * list file is written, so a failure is news rather than a save to undo — the
 * sidecar module never throws and reports an unreadable sidecar instead of
 * overwriting it.
 *
 * `knownCardNames` — and therefore pruning — is passed only when the source
 * actually carried a categories column AND the mode replaces the list's whole
 * body: `commitCategoryChanges` treats a non-`undefined` set as "reconcile this
 * sidecar", so passing it on a categories-less import would prune (or unlink) a
 * sidecar the import never spoke about. `append` cannot enumerate the surviving
 * names at all, which is the rule `applyTargetedChanges` states
 * (`src/list/line-mutate.ts`).
 */
async function commitImportedCategories(
  filePath: string,
  entries: ImportCardEntry[],
  mode: CsvImportMode,
  sourceHadCategoriesColumn: boolean,
): Promise<CommitCategoryChangesResult> {
  const changes = importedCategoryChanges(entries)
  const knownCardNames =
    sourceHadCategoriesColumn && mode !== 'append'
      ? foldedCardNameSet(entries.map((entry) => entry.name))
      : undefined
  // `commitCategoryChanges` short-circuits on exactly this condition; delegating
  // the empty case to it rather than re-spelling its result keeps one owner of
  // both the rule and the shape.
  if (changes.length === 0 && knownCardNames === undefined) {
    return commitCategoryChanges(directFiles, filePath, [], {})
  }
  return commitCategoryChanges(directFiles, filePath, changes, {
    knownCardNames,
    defaultCategories: await loadDefaultCategories(),
  })
}

/** A sidecar load warning as a message. A `switch` so a new kind is a compile error. */
function categoryWarningMessage(warning: CardCategoriesWarning): SyncMessage {
  switch (warning.kind) {
    case 'unknown-card-names':
      return syncMessage('domain.import.categoriesForMissingCards', {
        count: warning.names.length,
        names: syncList(warning.names, 'unit'),
      })
  }
}

/**
 * The categories half of a `CsvImportSuccess`, projected from the sidecar commit
 * so both write paths state the contract once. `categoryError` is attached by
 * conditional spread because the result is handed to `Response.json`, where an
 * explicit `undefined` key would differ from an absent one.
 */
function importedCategoryFields(
  result: CommitCategoryChangesResult,
): Pick<CsvImportSuccess, 'writtenFiles' | 'categoryNotices' | 'categoryError'> {
  // When the commit pruned, the load's stale-name warning named exactly the
  // entries it went on to drop — reporting both would say the same names twice,
  // once as news and once as an outcome. The outcome wins.
  const categoryNotices =
    result.pruned.length > 0
      ? [
          syncMessage('domain.import.categoriesPruned', {
            count: result.pruned.length,
            names: syncList(result.pruned, 'unit'),
          }),
        ]
      : result.warnings.map(categoryWarningMessage)
  return {
    writtenFiles: result.writtenFiles,
    categoryNotices,
    ...(result.error === undefined ? {} : { categoryError: result.error }),
  }
}

// ── Create / overwrite ──────────────────────────────────────────────

function buildDeckMarkdown(
  name: string,
  format: DeckFormatKey,
  entries: ImportCardEntry[],
  kept: DeckFrontMatter,
): string {
  const sectionsByName = new Map<string, Card[]>()
  for (const entry of entries) {
    let cards = sectionsByName.get(entry.section)
    if (!cards) {
      cards = []
      sectionsByName.set(entry.section, cards)
    }
    // Rows naming the same card merge into one deck line under the deck
    // engine's own rule (`findDeckMergeLine`: printing, effective labels, tags, note),
    // exactly as `appendToDeck` merges them into an existing one — real CSV
    // exports repeat a card across rows, and create/append must not disagree
    // about what the same file means. A different printing, or a `[proxy]`
    // copy beside a real one, stays its own line. The deck's default is the
    // one an overwrite kept, or none for a new deck.
    const existing = findDeckMergeLine([{ name: entry.section, cards }], entry.name, entry, {
      listLabels: kept.labels,
      art: NO_LANDING_ART,
    })?.card
    if (existing) {
      existing.quantity += entry.quantity
      continue
    }
    cards.push({
      quantity: entry.quantity,
      name: entry.name,
      set: entry.set,
      collectorNumber: entry.collectorNumber,
      finish: entry.finish,
      condition: entry.condition,
      language: entry.language,
      labels: entry.labels,
      tags: entry.tags,
      note: entry.note,
    })
  }
  const sections: DeckSection[] = [...sectionsByName.entries()].map(([sectionName, cards]) => ({
    name: sectionName,
    cards,
  }))
  const deck: DeckData = { name, format, sections }
  return serializeDeckToMarkdown(deck, { ...kept, format, tags: kept.tags ?? [] })
}

/** The list types that store flat per-copy bullet lines (everything but decks). */
export type FlatListType = Exclude<ListType, 'deck'>

type FlatCopy = ImportCardEntry & { cardId: number }

/** A pre-existing entry parsed from the target list during an append. */
type FlatEntry = (CollectionEntry | WantedListEntry) & { cardId?: number }

/** A re-serialized list body plus the change events describing what was added. */
type AppendResult = { content: string; changes: ChangeEvent[] }

/**
 * An append refused because the canonical re-serialize would delete content
 * of the existing file. Append rewrites the whole file from parsed entries, so
 * a skipped line or a fenced code block is content the write would drop — the
 * same gate the admin saves, `cleanup` and the sync engines apply.
 */
type AppendRefused = { refusal: SyncMessage }

type AppendOutcome = AppendResult | AppendRefused

/** Expand entries into per-copy lines (flat lists store one line per physical card). */
function expandCopies(entries: ImportCardEntry[], pool: CardIdPool): FlatCopy[] {
  const copies: FlatCopy[] = []
  for (const entry of entries) {
    for (let i = 0; i < entry.quantity; i++) {
      copies.push({ ...entry, quantity: 1, cardId: allocateId(pool) })
    }
  }
  return copies
}

/**
 * The fields a flat-list line is rendered from — the common shape of parsed
 * entries ({@link FlatEntry}) and freshly imported copies ({@link FlatCopy}).
 * Wanted lists never render a condition; the formatter drops it.
 */
type FlatLineEntry = {
  name: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** Language token — carried through from parsed entries so a re-serialize never drops `[ja]`. */
  language?: CardLanguage
  /** Label override — parsed collection entries and text-file imports; CSV rows never carry one. */
  labels?: LabelOverride
  /** `#tag` tokens — parsed entries and text-file imports carry them through. */
  tags?: CardTag[]
  note?: string
  cardId?: number
}

/** Render one flat-list bullet line in the target list type's canonical format. */
function formatFlatListLine(listType: FlatListType, entry: FlatLineEntry): string {
  if (listType === 'collection') {
    return formatCollectionLine({
      cardName: entry.name,
      set: entry.set ?? '',
      collectorNumber: entry.collectorNumber ?? '',
      finish: entry.finish ?? 'nonfoil',
      condition: entry.condition,
      language: entry.language,
      labels: entry.labels,
      tags: entry.tags,
      note: entry.note,
      cardId: entry.cardId,
    })
  }
  return formatWantedListLine({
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
  })
}

function buildFlatListMarkdown(
  listType: FlatListType,
  name: string,
  entries: ImportCardEntry[],
): string {
  const copies = expandCopies(entries, createIdPool([]))
  const sectionOrder: string[] = []
  for (const copy of copies) {
    if (!sectionOrder.includes(copy.section)) sectionOrder.push(copy.section)
  }
  return serializeSectionedList(name, copies, sectionOrder, (copy) =>
    formatFlatListLine(listType, copy),
  )
}

/**
 * Where a create or overwrite lands when the caller named no file: the file the
 * name makes — or, for an overwrite, the existing list the name folds onto
 * (`trade binder` replaces `Trade Binder.md`), so it never writes a twin.
 */
async function defaultCreatePath(target: CsvImportTarget): Promise<string | null> {
  if (target.mode === 'overwrite') {
    const existing = await findCollidingList(target.listType, target.name)
    if (existing !== null) return existing.filePath
  }
  return listFilePath(target.listType, target.name)
}

async function createList(
  target: CsvImportTarget,
  entries: ImportCardEntry[],
  dryRun: boolean,
  sourceHadCategoriesColumn: boolean,
): Promise<CsvImportOutcome> {
  const targetDir = dirForType(target.listType)
  const filePath = target.filePath ?? (await defaultCreatePath(target))
  if (filePath === null) {
    return { error: unusableFileNameMessage(target.name) }
  }

  if (target.mode === 'create') {
    if (await Bun.file(filePath).exists()) {
      return { error: syncMessage('domain.import.fileExists', { path: filePath }) }
    }
    // A name that merely *folds* onto an existing list would leave the two
    // mutually unaddressable by every name-resolving command — the same refusal
    // `new`, `rename`, and the editors give.
    const collision = await listNameCollision(target.listType, target.name)
    if (collision) {
      return {
        error: syncMessage('domain.import.nameTaken', { reason: nestSync(collision.message) }),
      }
    }
  }

  /** The file an overwrite replaces, when there is one. */
  const replaced =
    target.mode === 'overwrite' && (await Bun.file(filePath).exists())
      ? await fs.readFile(filePath, 'utf-8')
      : null

  // The list keeps the name of the file it lands in: an overwrite of the file
  // another spelling holds keeps that file's title (see `replacementTitle`).
  const title =
    target.mode === 'overwrite' ? replacementTitle(target.name, filePath, replaced) : target.name

  let content: string
  if (target.listType === 'deck') {
    if (target.format === undefined) {
      return { error: syncMessage('domain.import.deckNeedsFormat') }
    }
    // As for a flat list below: an overwrite replaces the cards, and the
    // replaced deck's front matter survives (all but `format`, restated here),
    // its labels default landing the new lines. A replaced deck whose front
    // matter does not parse is refused, not silently stripped.
    const kept = keptDeckFrontMatter(replaced)
    if (!kept.ok) return { error: kept.message }
    content = buildDeckMarkdown(
      title,
      target.format,
      landedEntries(entries, 'deck', kept.frontMatter.labels),
      kept.frontMatter,
    )
  } else {
    // Overwrite replaces the card lines, not the list's metadata — an existing
    // front-matter block (a collection's `labels:` default) survives verbatim,
    // and the lines land against the default it declares.
    const kept =
      replaced === null
        ? undefined
        : parseFlatListFrontMatter(replaced.split('\n'), { validateLabels: false }).frontMatter
    const destDefault = listDefaultLabels(target.listType, kept?.data)
    content = buildFlatListMarkdown(
      target.listType,
      title,
      landedEntries(entries, target.listType, destDefault),
    )
    if (kept !== undefined) content = withFrontMatter(kept, content)
  }

  if (dryRun) {
    return {
      filePath,
      title,
      cardCount: totalCards(entries),
      mode: target.mode,
      writtenFiles: [],
      categoryNotices: [],
    }
  }

  // The replaced lines' `&N` ids are retired: the new lines are numbered from
  // scratch, so custom art or a cover filed under an old id would otherwise
  // reappear on whichever card takes the number next. Read before the write, as
  // `saveDeck` does: once the file is replaced, its old ids are gone.
  const retired = replaced === null ? [] : existingCardIds(target.listType, replaced, target.name)
  await fs.mkdir(targetDir, { recursive: true })
  await writeFileWithHash(directFiles, filePath, content)
  if (retired.length > 0) await reconcileListRefs(directFiles, filePath, { removed: retired })
  const categories = await commitImportedCategories(
    filePath,
    entries,
    target.mode,
    sourceHadCategoriesColumn,
  )
  return {
    filePath,
    title,
    cardCount: totalCards(entries),
    mode: target.mode,
    ...importedCategoryFields(categories),
  }
}

/** The `&N` ids a list file's card lines hold. */
function existingCardIds(listType: ListType, content: string, fallbackName: string): number[] {
  if (listType === 'deck') return collectDeckCardIds(parseDeckText(content, fallbackName).deck)
  const parsed =
    listType === 'collection' ? parseCollectionFile(content) : parseWantedListFile(content)
  return collectExistingIds(parsed.entries)
}

// ── Append ──────────────────────────────────────────────────────────

/** The Board value for a section name, when it is one of the canonical boards. */
function boardForSection(section: string): Board | undefined {
  return BOARDS.find((board) => board === section)
}

function appendToDeck(
  filePath: string,
  content: string,
  fallbackName: string,
  entries: ImportCardEntry[],
  art: LandingArt,
): AppendOutcome {
  const parsedDeck = parseDeckText(content, fallbackName)
  const refusal = rewriteRefusal(filePath, parsedDeck, 'appending')
  if (refusal) return { refusal }
  const { deck } = parsedDeck
  const frontMatter = matter(content).data
  const listLabels = listDefaultLabels('deck', frontMatter)
  const pool = createIdPool(collectDeckCardIds(deck))
  const changes: ChangeEvent[] = []

  for (const entry of landedEntries(entries, 'deck', listLabels)) {
    let section = deck.sections.find((s) => s.name === entry.section)
    if (!section) {
      section = { name: entry.section, cards: [] }
      deck.sections.push(section)
    }
    // The deck engine's merge rule (printing, effective labels against the
    // deck's default, tags, note, and custom art, which no row has), within the row's section, so the line the file
    // gets and the add event recorded for it describe the same copies.
    const existing = findDeckMergeLine(deck.sections, entry.name, entry, {
      listLabels,
      art,
      section: entry.section,
    })?.card
    let cardId: number | undefined
    if (existing) {
      existing.quantity += entry.quantity
      cardId = existing.cardId
    } else {
      cardId = allocateId(pool)
      section.cards.push({
        quantity: entry.quantity,
        name: entry.name,
        set: entry.set,
        collectorNumber: entry.collectorNumber,
        finish: entry.finish,
        condition: entry.condition,
        language: entry.language,
        labels: entry.labels,
        tags: entry.tags,
        note: entry.note,
        cardId,
      })
    }
    // One event per copy, as everywhere (events carry no quantity), and the note
    // a new line starts with: replaying them has to give the line written.
    const copy: AddRemoveOptions = {
      set: entry.set,
      collectorNumber: entry.collectorNumber,
      finish: entry.finish,
      condition: entry.condition,
      language: entry.language,
      // Labels and tags are add-merge identity in the deck engine, so the
      // event must describe the line the import actually wrote.
      labels: entry.labels,
      tags: entry.tags,
      section: entry.section,
      board: boardForSection(entry.section),
      cardId,
    }
    for (let i = 0; i < entry.quantity; i++) changes.push(createAddChange(entry.name, copy))
    if (existing === undefined && entry.note !== undefined) {
      changes.push(createSetNoteChange(entry.name, { note: entry.note, cardId }))
    }
  }

  return { content: serializeDeckToMarkdown(deck, frontMatter), changes }
}

function appendToFlatList(
  filePath: string,
  listType: FlatListType,
  content: string,
  fallbackTitle: string,
  entries: ImportCardEntry[],
): AppendOutcome {
  const parsed =
    listType === 'collection' ? parseCollectionFile(content) : parseWantedListFile(content)
  const refusal = rewriteRefusal(filePath, parsed, 'appending')
  if (refusal) return { refusal }
  const existing: FlatEntry[] = parsed.entries
  const sectionOrder = parsed.sectionOrder

  const pool = createIdPool(collectExistingIds(existing))
  const destDefault =
    listType === 'collection' ? listDefaultLabels(listType, parsed.frontMatter?.data) : undefined
  const copies = expandCopies(landedEntries(entries, listType, destDefault), pool)
  const changes: ChangeEvent[] = copies.map((copy) =>
    createAddChange(copy.name, {
      set: copy.set,
      collectorNumber: copy.collectorNumber,
      finish: copy.finish,
      condition: listType === 'collection' ? copy.condition : undefined,
      language: copy.language,
      labels: copy.labels,
      tags: copy.tags,
      section: copy.section,
      cardId: copy.cardId,
    }),
  )

  const title = parseTitleFromContent(content) ?? fallbackTitle
  const all: (FlatEntry | FlatCopy)[] = [...existing, ...copies]
  return {
    // The append re-serializes the whole body, so the file's front-matter
    // block (a collection's `labels:` default, say) must be re-emitted too.
    content: withFrontMatter(
      parsed.frontMatter,
      serializeSectionedList(title, all, sectionOrder, (entry) =>
        formatFlatListLine(listType, entry),
      ),
    ),
    changes,
  }
}

async function appendToList(
  target: CsvImportTarget,
  entries: ImportCardEntry[],
  dryRun: boolean,
  sourceHadCategoriesColumn: boolean,
): Promise<CsvImportOutcome> {
  const location = await resolveList(target.name, target.listType)
  if (isResolveListError(location)) {
    return { error: resolveListErrorMessage(location, 'none') }
  }

  const content = await Bun.file(location.filePath).text()
  const result =
    target.listType === 'deck'
      ? appendToDeck(
          location.filePath,
          content,
          location.name,
          entries,
          await loadLandingArt(diskFiles, location.filePath, []),
        )
      : appendToFlatList(location.filePath, target.listType, content, location.name, entries)

  if ('refusal' in result) return { error: result.refusal }

  if (dryRun) {
    return {
      filePath: location.filePath,
      cardCount: totalCards(entries),
      mode: 'append',
      writtenFiles: [],
      categoryNotices: [],
    }
  }

  await writeFileWithHash(directFiles, location.filePath, result.content)
  // The sidecar is committed *before* the changelog is written so the two can
  // never disagree: a sidecar Ritual refuses to overwrite (hand-edited,
  // unparseable) must not leave `set-categories` prose in `.changes.md`
  // describing assignments that were never persisted.
  const categories = await commitImportedCategories(
    location.filePath,
    entries,
    'append',
    sourceHadCategoriesColumn,
  )
  // An append has a changelog, so the categories it states are recorded there
  // too — create/overwrite have none, and a first snapshot picks their sidecar
  // up through `buildDefaultChangeEvents`.
  const changelogPath = await appendChangelog(directFiles, location.filePath, location.name, [
    ...result.changes,
    ...(categories.error === undefined ? importedCategoryChanges(entries) : []),
  ])

  const combine =
    target.listType === 'deck'
      ? await combineDeckFile(directFiles, location.filePath, { joinLastEntry: true })
      : undefined
  const fields = importedCategoryFields(categories)

  return {
    filePath: location.filePath,
    cardCount: totalCards(entries),
    mode: 'append',
    changelogPath,
    ...fields,
    writtenFiles: [...new Set([...fields.writtenFiles, ...(combine?.writtenFiles ?? [])])],
    ...(combine?.notice === undefined ? {} : { combineNotice: combine.notice }),
  }
}

/**
 * Stamp the configured default language on pinned entries whose source said
 * nothing about language, per {@link resolvePrintingLanguage}: the language a
 * source is silent about is the user's primary one when the printing supports
 * it (or when the cache cannot say), else English, else the only available.
 *
 * Applies only when the source said nothing about language: a mapped language
 * column (`sourceHadLanguageColumn`) disables stamping outright — its cells,
 * including blank ones (which mean English), are honored verbatim even when
 * every one of them is empty or `en`. Sources without column info (text-file
 * imports) fall back to a batch heuristic: a language token anywhere in the
 * batch means the source was language-aware. Under an English
 * `defaultLanguage` a bare import stays bare, and unpinned entries (no
 * set + collector number) are never stamped: without a printing there is
 * nothing to check availability against, and the line stays self-describing.
 */
async function stampDefaultLanguage(
  entries: ImportCardEntry[],
  options: CsvImportOptions,
): Promise<ImportCardEntry[]> {
  const preferred = options.defaultLanguage ?? getDefaultLanguage()
  if (preferred === 'en') return entries
  if (options.sourceHadLanguageColumn) return entries
  if (entries.some((entry) => entry.language !== undefined)) return entries

  const lookup = options.lookupPrintings ?? getCachedCardPrintings
  // One lookup per distinct name: imports repeat names often, and the lookup is
  // a cache read.
  const printingsByName = new Map<string, ScryfallCard[]>()
  const stamped: ImportCardEntry[] = []
  for (const entry of entries) {
    if (!entry.set || !entry.collectorNumber) {
      stamped.push(entry)
      continue
    }
    const memoKey = entry.name.toLowerCase()
    let printings = printingsByName.get(memoKey)
    if (!printings) {
      printings = await lookup(entry.name)
      printingsByName.set(memoKey, printings)
    }
    const { language } = resolvePrintingLanguage(
      printings,
      entry.set,
      entry.collectorNumber,
      preferred,
    )
    // English is written bare, so an `en` choice leaves the entry untouched.
    stamped.push(language === 'en' ? entry : { ...entry, language })
  }
  return stamped
}

/**
 * Apply converted card entries to the target list. Create mode refuses to
 * replace an existing file; overwrite replaces it; append requires an existing
 * list (resolved like every other list-name lookup) and records the added
 * cards in the list's changelog. A dry run performs every validation and
 * resolution step but writes nothing (no list file, no changelog).
 *
 * Entries from a language-silent source are stamped with the configured
 * default language first — see {@link stampDefaultLanguage}.
 */
export async function applyCsvImport(
  target: CsvImportTarget,
  entries: ImportCardEntry[],
  options: CsvImportOptions = {},
): Promise<CsvImportOutcome> {
  const dryRun = options.dryRun === true
  const hadCategoriesColumn = options.sourceHadCategoriesColumn === true
  const withLanguage = await stampDefaultLanguage(entries, options)
  if (target.mode === 'append') {
    return appendToList(target, withLanguage, dryRun, hadCategoriesColumn)
  }
  return createList(target, withLanguage, dryRun, hadCategoriesColumn)
}
