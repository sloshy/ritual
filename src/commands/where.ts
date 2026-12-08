import { Command } from 'commander'
import {
  filterCardIndex,
  queryCardIndex,
  type CardIndexFilters,
  type CardIndexRows,
} from '../admin/api/card-index'
import type { MovePhysicalCard } from '../card/card-index-types'
import { formatTokenTail, printingLabel } from '../card/card-line-tail'
import { findMatchKey } from '../card/find-search'
import { rankNameMatches, splitNameTerms } from '../card/term-match'
import { listTypeNoun, type ListType } from '../list/list-type'
import { sectionDisplayName } from '../list/deck-format'
import type { ListTypeFlags } from '../list/resolve-list'
import { addOutputOption, parseSetFlag, resolveListTypeFlag } from '../cli/options'
import { fail, failWith, runCommandAction } from '../cli/action'
import {
  emitOutput,
  emitWarnings,
  normalizeScriptingOptions,
  writeStderr,
  type ScriptingOptions,
} from '../cli/output'
import { padTable } from '../cli/table'
import { FLAG } from '../util/cli-tokens'
import { cappedCandidateLines } from '../util/capped-list'
import { formatNumber } from '../ui/format'
import { t, type MessageParams } from '../i18n/t'

/** The flags `where` registers itself. */
type WhereFlags = { fuzzy?: boolean; set?: string }

/** What `where` reads off commander. */
type WhereOptions = ListTypeFlags & Pick<Partial<ScriptingOptions>, 'output'> & WhereFlags

/**
 * The structured `details` of `where`'s not-found envelope: the names a term
 * search found among the lists searched, closest first. Present only after an
 * exact miss that has some.
 */
export type WhereNotFoundDetails = { suggestions: string[] }

/** One row of the text table: physical copies folded by card, list, section and printing. */
export type WhereRow = {
  quantity: number
  name: string
  listType: ListType
  listName: string
  /** The section as the file names it; the table shows it through `sectionDisplayName`. */
  section: string
  /**
   * The printing in card-line token syntax (`LEA:161 [foil] [sale,trade] #Ramp {note}`),
   * or the no-printing marker. Its labels are the copy's effective labels (the
   * list default adjusted by the line), not the line's own override token.
   */
  printing: string
}

/** A card name's copies, in index order: the unit {@link rankWhereCards} ranks. */
type NameGroup = { name: string; cards: MovePhysicalCard[] }

/**
 * The printing cell: `SET:CN` (uppercase set) and the line's own tokens —
 * finish, condition, language, the labels the copy ends up with, tags and
 * note — written as a card line writes them; the no-printing marker when the
 * line pins none.
 */
function printingCell(card: MovePhysicalCard): string {
  const base =
    card.set !== undefined && card.collectorNumber !== undefined
      ? printingLabel(card.set, card.collectorNumber)
      : t('cli.where.noPrinting')
  const tail = formatTokenTail({
    finish: card.finish,
    condition: card.condition,
    language: card.language,
    labels: card.effectiveLabels,
    tags: card.tags,
    note: card.note,
  })
  return `${base}${tail}`
}

/**
 * The order every `where` output shares: copies grouped by card (front face,
 * case- and accent-folded) in first-seen index order, the groups ranked by how
 * directly their name answers `query` — so the card typed comes first when
 * `--fuzzy` matched several — and index order kept inside each group.
 */
export function rankWhereCards(
  cards: readonly MovePhysicalCard[],
  query: string,
): MovePhysicalCard[] {
  const groups = new Map<string, NameGroup>()
  for (const card of cards) {
    const groupKey = findMatchKey(card.name)
    const group = groups.get(groupKey)
    if (group) group.cards.push(card)
    else groups.set(groupKey, { name: card.name, cards: [card] })
  }
  return rankNameMatches([...groups.values()], query, (group) => group.name).flatMap(
    (group) => group.cards,
  )
}

/**
 * Fold the index's physical copies into table rows, in {@link rankWhereCards}
 * order: copies with the same card name, list, section and printing cell
 * become one row with their count.
 */
export function whereRows(cards: readonly MovePhysicalCard[], query: string): WhereRow[] {
  // Keyed by everything that sets a row apart from its neighbours.
  const rowsByKey = new Map<string, WhereRow>()
  for (const card of rankWhereCards(cards, query)) {
    const printing = printingCell(card)
    const key = JSON.stringify([card.name, card.listType, card.listSlug, card.section, printing])
    const existing = rowsByKey.get(key)
    if (existing) {
      existing.quantity += 1
      continue
    }
    rowsByKey.set(key, {
      quantity: 1,
      name: card.name,
      listType: card.listType,
      listName: card.listName,
      section: card.section,
      printing,
    })
  }
  return [...rowsByKey.values()]
}

/** The text table: a heading row, then one row per {@link WhereRow}, the count right-aligned. */
export function formatWhereTable(rows: readonly WhereRow[]): string[] {
  return padTable(
    [
      [
        t('cli.where.columnQuantity'),
        t('cli.where.columnCard'),
        t('cli.where.columnType'),
        t('cli.where.columnList'),
        t('cli.where.columnSection'),
        t('cli.where.columnPrinting'),
      ],
      ...rows.map((row) => [
        formatNumber(row.quantity),
        row.name,
        listTypeNoun(row.listType),
        row.listName,
        sectionDisplayName(row.section),
        row.printing,
      ]),
    ],
    new Set([0]),
  )
}

/**
 * The distinct card names held among `cards`, ranked by how directly they
 * answer `query` — what an exact miss suggests from a term search.
 */
export function whereSuggestions(cards: readonly MovePhysicalCard[], query: string): string[] {
  const names = [...new Set(cards.map((card) => card.name))]
  return rankNameMatches(names, query, (name) => name)
}

/**
 * The not-found failure. The envelope's key is always `cli.where.notFound`;
 * the names a term search found ride in its `details` for a script, and a
 * person reading text gets them listed with the `--fuzzy` hint.
 */
function failNotFound(query: string, suggestions: string[], scripting: ScriptingOptions): void {
  const params: MessageParams<'cli.where.notFound'> = { name: query }
  const details: WhereNotFoundDetails | undefined =
    suggestions.length > 0 ? { suggestions } : undefined
  failWith(
    scripting,
    'not_found',
    t('cli.where.notFound', params),
    { key: 'cli.where.notFound', params },
    details,
  )
  if (scripting.output !== 'text' || details === undefined) return
  const lines = [
    t('cli.where.suggestionsHeading'),
    ...cappedCandidateLines(details.suggestions, (name) => t('cli.where.suggestionLine', { name })),
    t('cli.where.fuzzyHint', { flag: FLAG.fuzzy }),
  ]
  writeStderr(`${lines.join('\n')}\n`)
}

async function runWhere(
  query: string,
  options: WhereOptions,
  scripting: ScriptingOptions,
): Promise<void> {
  const listType = resolveListTypeFlag(options, scripting)
  if (listType === 'conflict') return

  const nameTerms = splitNameTerms(query)
  // A blank name is "no filter" to the index, which would list every card.
  if (nameTerms.length === 0) {
    fail(scripting, 'usage_error', 'cli.where.nameEmpty', { name: query })
    return
  }

  const scope: CardIndexFilters = {}
  if (listType !== undefined) scope.listType = listType
  if (options.set !== undefined) scope.set = options.set
  // One read of the index, narrowed to the type and set asked for, serves both
  // the match and, on an exact miss, the term search its suggestions come from.
  const scoped = await queryCardIndex(scope)
  const fuzzy = options.fuzzy === true
  const matched = filterCardIndex(scoped.cards, {
    nameTerms,
    match: fuzzy ? 'terms' : 'exact',
  })

  // A list that could not be read means the answer may be incomplete, so the
  // warnings reach stderr in every output mode.
  emitWarnings(
    scoped.warnings.map((warning) => t('cli.output.warningLine', { warning })),
    scripting,
    { essential: true },
  )

  if (scripting.output === 'text') {
    if (matched.length > 0) {
      for (const line of formatWhereTable(whereRows(matched, query))) emitOutput(line, scripting)
    }
  } else {
    // The table's order, copy by copy.
    const cards = rankWhereCards(matched, query)
    if (scripting.output === 'json') {
      const payload: CardIndexRows = { cards, warnings: scoped.warnings }
      emitOutput(payload, scripting)
    } else {
      emitOutput(cards, scripting)
    }
  }

  if (matched.length > 0) return
  const suggestions = fuzzy
    ? []
    : whereSuggestions(filterCardIndex(scoped.cards, { nameTerms, match: 'terms' }), query)
  failNotFound(query, suggestions, scripting)
}

export function registerWhereCommand(program: Command): void {
  // `--output` only: the whole output is the payload plus the essential read
  // warnings, so there is nothing for `--quiet` to suppress.
  addOutputOption(
    program
      .command('where')
      .description(t('help.where.description'))
      .argument('<card>', t('help.where.card', { flag: FLAG.fuzzy }))
      .option('--fuzzy', t('help.where.fuzzy'))
      .option('--deck', t('help.where.deck'))
      .option('--collection', t('help.where.collection'))
      .option('--wanted', t('help.where.wanted'))
      .option('--set <code>', t('help.where.set'), parseSetFlag),
  ).action(async (card: string, options: WhereOptions) => {
    const scripting = normalizeScriptingOptions(options, 'text')
    await runCommandAction(scripting, () => runWhere(card, options, scripting))
  })
}
