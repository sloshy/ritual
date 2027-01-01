/**
 * A list file read with an `&N` on every card line.
 *
 * The backfill (`ensure-card-ids.ts`) writes missing ids when a command that
 * needs them starts. A line added by hand after that has none until the next
 * save, so a reader that hands lines to a client numbers them here, in memory:
 * the file is left as the user wrote it, and the number is the one the next
 * save of that same content gives the line.
 *
 * Free of any i18n import, and not for a reader that must see the file exactly
 * as written (`detect-changes`, through `loadListEntries`).
 */
import { computeHash, isRitualClean, writeListFile } from '../changes/content-hash'
import { allocateId, createIdPool, parseCardIdsFromContent } from '../card/card-id'
import { matchAnyCardId } from '../card/card-line-id'
import { QUANTITY_PATTERN } from '../card/card-line-quantity'
import { readCardLine } from '../card/card-line-read'
import { formatCanonicalCardLine, type FlatCardLineFields } from '../card/card-line-tail'
import { parseDeckFileContent, parseDeckText, type DeckParseResult } from '../importers/text-file'
import { readExisting, type ListFiles, type ReadFiles } from '../save/files'
import type { ListType } from './list-type'
import { createFenceTracker, frontMatterBodyStart } from './markdown-fence'

const LINE_QUANTITY_RE = new RegExp(`^(?<lead>\\s*-\\s+)${QUANTITY_PATTERN}(?=\\s)`)

/** A flat-list quantity `line`, rid of its `&N`, as written but for one copy. */
const singleCopy = (line: string): string => line.replace(LINE_QUANTITY_RE, '$<lead>1')

export type EnsureIdsResult = { content: string; added: number }

/**
 * `line` with its `&N` cut out, trailing whitespace and all. The id may stand
 * before a labels token the grammar refuses (`&1 [sale,keep]`), and everything
 * after it stays. Its exact position comes from `card-line-id.ts`, the only
 * module that spells the pattern.
 */
function withoutCardId(line: string): string {
  const id = matchAnyCardId(line)
  if (id === undefined) return line.trimEnd()
  const before = line.slice(0, id.index).trimEnd()
  return (before + line.slice(id.index + id.text.length)).trimEnd()
}

/**
 * `content` with an `&N` on every card line: a line without one, or repeating
 * one an earlier line holds, takes the smallest free number, and a flat-list
 * line with a quantity becomes one line per copy. The answer depends on the
 * content alone, so every reader of one version of a file numbers it alike.
 * A quantity line whose labels token the grammar refuses is split as text, so
 * every copy keeps the token for the user to repair.
 */
export function ensureIds(content: string, type: ListType): EnsureIdsResult {
  const lines = content.split('\n')
  const pool = createIdPool(parseCardIdsFromContent(content))
  const seenIds = new Set<number>()

  // Front matter is opaque YAML — a value that happens to look like a card
  // line must never be stamped. One detector (frontMatterBodyStart) for the
  // whole codebase, so this scanner can't disagree with the parsers.
  const bodyStart = frontMatterBodyStart(lines)
  let added = 0
  /** Take the next id from the pool, counting it as one this pass added. */
  const nextId = (): number => {
    const id = allocateId(pool)
    added++
    seenIds.add(id)
    return id
  }
  // A card-looking line inside a fenced code block is prose the user wrote —
  // stamping an `&N` into it would edit their example and burn an id.
  const fence = createFenceTracker()
  const newLines: string[] = []
  for (const [index, line] of lines.entries()) {
    if (index < bodyStart) {
      newLines.push(line)
      continue
    }
    if (fence.feed(line).opaque) {
      newLines.push(line)
      continue
    }
    // The same reader every mutation path uses, so the backfill cannot stamp a
    // line the parsers do not read as a card — or skip one they do.
    const read = readCardLine(type, line.trim())
    if (read === undefined) {
      newLines.push(line)
      continue
    }
    const { tokens } = read
    const indent = line.slice(0, line.length - line.trimStart().length)

    // One line per copy on a flat list. The first copy keeps the line's own
    // `&N` (ids are never renumbered); the extra copies allocate from the pool,
    // exactly as a fresh card would.
    if (type !== 'deck' && tokens.quantity > 1) {
      const fields: FlatCardLineFields = {
        name: tokens.name,
        printing: tokens.printing,
        finish: tokens.finish,
        condition: tokens.condition,
        language: tokens.language,
        labels: tokens.labels,
        tags: tokens.tags,
        note: tokens.note,
      }
      const keptId =
        tokens.cardId !== undefined && !seenIds.has(tokens.cardId) ? tokens.cardId : undefined
      if (keptId !== undefined) seenIds.add(keptId)
      // Only an id is cut: a note may hold text that looks like one.
      const bare = tokens.cardId === undefined ? line.trimEnd() : withoutCardId(line)
      for (let copy = 0; copy < tokens.quantity; copy++) {
        const cardId = copy === 0 && keptId !== undefined ? keptId : nextId()
        newLines.push(
          read.invalidLabels === undefined
            ? indent + formatCanonicalCardLine(type, { ...fields, cardId })
            : `${singleCopy(bare)} &${cardId}`,
        )
      }
      continue
    }

    if (tokens.cardId !== undefined) {
      if (!seenIds.has(tokens.cardId)) {
        seenIds.add(tokens.cardId)
        newLines.push(line) // First occurrence — keep as-is
        continue
      }
      // Duplicate ID — strip and reassign to the next available slot
      newLines.push(withoutCardId(line) + ` &${nextId()}`)
      continue
    }
    newLines.push(line.replace(/\s+$/, '') + ` &${nextId()}`)
  }

  return { content: newLines.join('\n'), added }
}

/** The `&N`s of the card lines in `content`, in file order: the ids a parse of it reports. */
function lineCardIds(content: string, type: ListType): number[] {
  const lines = content.split('\n')
  const fence = createFenceTracker()
  const ids: number[] = []
  for (let i = frontMatterBodyStart(lines); i < lines.length; i++) {
    const line = lines[i]!
    if (fence.feed(line).opaque) continue
    const cardId = readCardLine(type, line.trim())?.tokens.cardId
    if (cardId !== undefined) ids.push(cardId)
  }
  return ids
}

/**
 * The `&N`s {@link ensureIds} gives lines of `content` that the file does not
 * hold: each names a card only together with this version of the file.
 */
export function unwrittenCardIds(content: string, type: ListType): ReadonlySet<number> {
  const { content: numbered, added } = ensureIds(content, type)
  if (added === 0) return new Set()
  const written = new Set(lineCardIds(content, type))
  return new Set(lineCardIds(numbered, type).filter((id) => !written.has(id)))
}

/**
 * The lines of a load that have no `&N` in the file yet, and the version of the
 * file the numbers they were answered with belong to. Whatever names one of them
 * outside a save (which carries that hash anyway) must send it back.
 */
export type UnnumberedLines = { contentHash: string; cardIds: readonly number[] }

/** Those of `cardIds` that `content` does not hold, or `undefined` when it holds them all. */
export function unnumberedLines(
  content: string,
  type: ListType,
  cardIds: readonly (number | undefined)[],
): UnnumberedLines | undefined {
  const unwritten = unwrittenCardIds(content, type)
  const unnumbered = cardIds.filter((id) => id !== undefined && unwritten.has(id)) as number[]
  return unnumbered.length === 0
    ? undefined
    : { contentHash: computeHash(content), cardIds: unnumbered }
}

/** What a parse reports about the file, beside what it read from it. */
export type ListParseReport = Pick<
  DeckParseResult,
  'warnings' | 'advisories' | 'diagnostics' | 'fencedLines'
> & { notices: readonly unknown[] }

/** `numbered`, reporting on the file as written: its own lines and line numbers. */
function withReportOf<T extends ListParseReport>(numbered: T, written: T): T {
  const { warnings, advisories, diagnostics, fencedLines, notices } = written
  return { ...numbered, warnings, advisories, diagnostics, fencedLines, notices }
}

/**
 * Parse a flat list's `content` with every line numbered ({@link ensureIds}).
 * What the parse reports (its warnings) is about the content as written.
 */
export function parseNumbered<T extends ListParseReport>(
  type: Exclude<ListType, 'deck'>,
  content: string,
  parse: (content: string) => T,
): T {
  const written = parse(content)
  const { content: numbered, added } = ensureIds(content, type)
  return added === 0 ? written : withReportOf(parse(numbered), written)
}

/** {@link parseNumbered} for a deck's content. */
export function parseNumberedDeckText(
  content: string,
  fallbackName: string,
  primer?: string,
): DeckParseResult {
  const written = parseDeckText(content, fallbackName, primer)
  const { content: numbered, added } = ensureIds(content, 'deck')
  return added === 0
    ? written
    : withReportOf(parseDeckText(numbered, fallbackName, primer), written)
}

/** {@link parseNumbered} for a deck's content, its primer sidecar read from `files`. */
export async function parseNumberedDeck(
  files: ReadFiles,
  filePath: string,
  content: string,
): Promise<DeckParseResult> {
  const written = await parseDeckFileContent(files, filePath, content)
  const { content: numbered, added } = ensureIds(content, 'deck')
  return added === 0
    ? written
    : withReportOf(await parseDeckFileContent(files, filePath, numbered), written)
}

/** Read a deck file with every line numbered ({@link parseNumberedDeck}). */
export async function loadNumberedDeck(
  files: ReadFiles,
  filePath: string,
): Promise<DeckParseResult> {
  return parseNumberedDeck(files, filePath, await readExisting(files, filePath))
}

/**
 * Where a list stands with the line a client knows as `&cardId`: `written` in
 * the file, `unwritten` when only a load of this same content gives a line that
 * number, or `absent`. An unwritten number depends on every line above it, so it
 * names a card only together with the content hash of that load.
 */
export type CardIdState = 'written' | 'unwritten' | 'absent'

export function cardIdState(content: string, type: ListType, cardId: number): CardIdState {
  if (lineCardIds(content, type).includes(cardId)) return 'written'
  return lineCardIds(ensureIds(content, type).content, type).includes(cardId)
    ? 'unwritten'
    : 'absent'
}

/** A list file written only to give its lines the numbers a load answered them with. */
export type NumberedList = {
  /** The file's hash before, so a client adopts the new one only over the version it loaded. */
  previousContentHash: string
  contentHash: string
}

/** Write a list's ids into its file, for something about to be filed under one of them. */
export async function writeCardIds(
  files: ListFiles,
  type: ListType,
  filePath: string,
): Promise<NumberedList> {
  const content = await readExisting(files, filePath)
  const { content: numbered } = ensureIds(content, type)
  await writeListFile(files, filePath, numbered, await isRitualClean(files, filePath, content))
  return { previousContentHash: computeHash(content), contentHash: computeHash(numbered) }
}
