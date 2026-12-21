/**
 * The shared commander option registrations and argParsers: every flag that
 * more than one command spells (`--output`, `--quiet`, `--dry-run`, `--fields`,
 * `--refresh`, `--sell-mode`, `--sync-printings`, the `--deck`/`--collection`/
 * `--wanted` type flags and the one-shot card commands' `--card-id`/`--language`)
 * is declared exactly once here so its spelling, help text and parse rule
 * cannot drift between commands.
 */

import type { LineCombine } from '../changes/deck-combine'
import { InvalidArgumentError, type Command } from 'commander'
import { setSiteSellModeOverride } from '../config/ritual-config'
import { parsePositiveInteger } from '../util/parse-number'
import {
  isCondition,
  isFinish,
  normalizeFinishValue,
  VALID_CONDITIONS,
  type ConditionUpdate,
  type Finish,
} from '../card/finish-condition'
import { parseSetCode } from '../card/set-codes'
import { REFRESH_MODES, type RefreshMode } from '../cache/refresh'
import { t, type MessageParams } from '../i18n/t'
import { parseEnumField } from '../util/parse-enum'
import { ExitCode, localizedCommandError } from '../util/errors'
import { checkLabelsForListType, LIST_TYPE_LABELS, type SignedCardLabel } from '../card/card-labels'
import { normalizeCardTags, parseCardTagsInput, type CardTag } from '../card/card-tags'
import {
  normalizeCardCategories,
  parseCardCategoriesInput,
  type CardCategory,
} from '../card/card-categories'
import { CARD_LANGUAGES, normalizeLanguageValue, type CardLanguage } from '../card/card-language'
import {
  isMessageParseError,
  isSyncMessage,
  renderSyncMessage,
  renderSyncParam,
  syncList,
  type MessageParseError,
  type NoErrorImpostor,
  type SyncMessage,
} from '../sync/message'
import type { NotAMessage } from '../api/result'
import type { ListType } from '../list/list-type'
import type { ListInfo } from '../list/list-identity'
import { VALID_PRICE_SOURCES, type PriceSource } from '../pricing/price-source'
import { listTypeFromFlags, type ListTypeFlags } from '../list/resolve-list'
import { fail } from './action'
import {
  OUTPUT_FORMATS,
  parseFields,
  type CsvOutputFormat,
  type OutputFormat,
  type ScriptingOptions,
} from './output'
import { type ArgumentToken, FLAG, type FlagToken } from '../util/cli-tokens'

/**
 * Commander argParser body for an enum-valued flag: match the value against
 * `values` case-insensitively and reject anything else with the shared
 * `Invalid <label> '<value>'. Use one of: ...` message.
 *
 * The rule itself lives in `src/util/parse-enum.ts` so the HTTP handlers accept
 * exactly the same spellings; this wrapper only converts the refusal into the
 * exception commander expects from an argParser.
 */
export function parseEnumFlag<T extends string>(
  value: string,
  values: readonly T[],
  label: FlagToken | ArgumentToken,
): T {
  const parsed = parseEnumField(value, values, label)
  if (!parsed.ok) throw new InvalidArgumentError(parsed.message)
  return parsed.value
}

/**
 * `never` when a member of `T` is a string — {@link parsedFlag} reads a string
 * as a plain-text refusal, so a parser whose value is a string cannot use it.
 */
type NotAString<T> = [Extract<T, string>] extends [never] ? unknown : never

/**
 * Adapt a parser whose refusal is a {@link MessageParseError} into a commander
 * argParser: the refusal is worded in the CLI's language and exits `2` through
 * commander's invalid-argument path, like any other bad flag value.
 */
export function messageArgParser<T extends NoErrorImpostor<T>>(
  parse: (raw: string) => T | MessageParseError,
): (value: string) => T {
  return (value) => {
    const parsed = parse(value)
    // `T` is held to `NoErrorImpostor` above, which the generic call cannot re-prove.
    if (isMessageParseError<unknown>(parsed)) {
      throw new InvalidArgumentError(renderSyncMessage(parsed.error))
    }
    return parsed
  }
}

/**
 * Adapt an engine parser — the value, or its refusal — into a commander
 * argParser, so a flag refuses exactly what the engine's parser refuses, with
 * the engine's own wording (exit `2` via commander's invalid-argument path). A
 * refusal is text already worded, or a message (English plus its key) worded
 * here in the CLI's language.
 */
export function parsedFlag<T extends NotAMessage<T> & NotAString<T>>(
  parse: (raw: string) => T | string | SyncMessage,
): (value: string) => T {
  return (value) => {
    const parsed = parse(value)
    if (typeof parsed === 'string') throw new InvalidArgumentError(parsed)
    // `T` is held to `NotAMessage` above, which the generic call cannot re-prove.
    if (isSyncMessage<unknown>(parsed)) throw new InvalidArgumentError(renderSyncMessage(parsed))
    return parsed
  }
}

/**
 * Commander argParser for a price-store flag (`price --source`, `init-site
 * --price-source`), refusing an unknown store under the flag's own spelling.
 */
export function priceSourceFlagParser(flag: FlagToken): (value: string) => PriceSource {
  return (value) => parseEnumFlag(value.trim(), VALID_PRICE_SOURCES, flag)
}

/** Commander argParser for port options: reject non-numeric and out-of-range values at parse time. */
export function parsePort(value: string): number {
  const port = parsePositiveInteger(value)
  if (port === undefined || port > 65535) {
    throw new InvalidArgumentError(t('errors.scripting.portRange'))
  }
  return port
}

/** Register the shared `--output` and `--quiet` pair. */
export function addScriptingOptions(
  command: Command,
  defaultOutput: OutputFormat = 'text',
): Command {
  return addQuietOption(addOutputOption(command, OUTPUT_FORMATS, defaultOutput))
}

/**
 * Register `--output` alone, for a command whose entire output *is* its payload
 * (plus warnings that must survive anyway) and therefore has no non-essential
 * chatter for `--quiet` to suppress — `card`, `diff`, `scry`, `skills list`,
 * `cache status`, `dep-license`, `history`. Registering an inert `--quiet`
 * there would advertise a behavior the command does not have.
 *
 * The overloads keep the widened vocabulary honest: a command with an extra
 * `--output` value (`scry --output csv`) passes its own value list and default,
 * and everything else gets the shared `text|json|ndjson` set.
 */
export function addOutputOption(command: Command): Command
export function addOutputOption<T extends string>(
  command: Command,
  formats: readonly T[],
  defaultOutput: T,
): Command
export function addOutputOption(
  command: Command,
  formats: readonly string[] = OUTPUT_FORMATS,
  defaultOutput: string = 'text',
): Command {
  return command.option(
    '--output <format>',
    t('help.global.output', { formats: formats.join(', ') }),
    (value) => parseEnumFlag(value, formats, FLAG.output),
    defaultOutput,
  )
}

/** Register the shared `--quiet` flag with the repo-wide convention's wording. */
export function addQuietOption(command: Command): Command {
  return command.option('--quiet', t('help.global.quiet'), false)
}

/** The option attribute {@link addDryRunOption} registers. */
export type DryRunOptions = { dryRun?: boolean }

/** How {@link addDryRunOption} spells the flag. */
export type DryRunFlagOptions = {
  /** Also register the `-n` short form (the default); `false` registers `--dry-run` alone. */
  short?: boolean
}

/** Register the shared `--dry-run` flag (`-n, --dry-run` by default) with a command-specific description. */
export function addDryRunOption(
  command: Command,
  description: string,
  { short = true }: DryRunFlagOptions = {},
): Command {
  return command.option(short ? '-n, --dry-run' : '--dry-run', description)
}

/** Register the shared `--fields <list>` projection flag for json/ndjson output. */
export function addFieldsOption(command: Command): Command {
  return command.option('--fields <list>', t('help.global.fields'), parseFields)
}

// ── --refresh <mode> ───────────────────────────────────────────────────────

/**
 * The flag's commander attribute name. Exported so `serve`'s build-only-flags
 * guard can exempt it without restating the string.
 */
export const REFRESH_OPTION_NAME = 'refresh'

/** Parse a `--refresh <mode>` value, rejecting anything but the four modes. */
export function parseRefreshFlag(value: string): RefreshMode {
  return parseEnumFlag(value, REFRESH_MODES, FLAG.refresh)
}

/**
 * Register the shared `--refresh <mode>` option (default `ask`). Every command
 * that touches card-cache freshness uses this so the vocabulary never drifts.
 * (The `cache feed` subcommands' unrelated `--refresh <interval>` is not this.)
 *
 * `description` overrides the help text for commands where `ask` does not mean
 * "skip when prompts are unavailable" — `collection-sync`'s CSV-upload gate
 * fails the run instead. A command whose help describes the wrong behavior is
 * worse than no help.
 */
export function addRefreshOption(command: Command, description?: string): Command {
  return command.option(
    '--refresh <mode>',
    description ?? t('help.option.refresh'),
    parseRefreshFlag,
    'ask' satisfies RefreshMode,
  )
}

/**
 * Structured output must stay parseable, so never mix prompts into it: an
 * unanswerable `ask` refresh downgrades to `never`. `output` is the command's
 * `--output` value — anything but `text` is structured (json, ndjson, csv).
 */
export function resolveRefreshMode(refresh: RefreshMode, output: CsvOutputFormat): RefreshMode {
  return output !== 'text' && refresh === 'ask' ? 'never' : refresh
}

// ── --sell-mode ────────────────────────────────────────────────────────────
//
// One registration, one application rule, for every command that can turn sell
// mode on for its own run. The flag exists on `build-site`, `serve`, `admin`
// and `mcp`, and the rule it applies (enable-only, set before *anything* reads
// sell mode) is subtle enough that four hand-written copies were already
// drifting. The help text stays a per-command `t()` key: the commands describe
// genuinely different consequences of the same switch.

/**
 * The flag's commander attribute name. Exported so `serve`'s build-only-flags
 * guard can exempt it without restating the string.
 */
export const SELL_MODE_OPTION_NAME = 'sellMode'

/** The parsed shape every command that registers the flag receives. */
export type SellModeOptions = {
  sellMode?: boolean
}

/**
 * Register `--sell-mode` on a command. `helpText` is the command's own already
 * translated description of what enabling it does there.
 */
export function addSellModeOption(command: Command, helpText: string): Command {
  return command.option('--sell-mode', helpText)
}

/**
 * Apply a run's `--sell-mode` to the session.
 *
 * Enable-only: an absent flag leaves whatever the config (or an outer
 * `serve`/`admin` run) decided, so this can never turn sell mode *off*. Call it
 * as the first thing in the action body — the buylist warm, the build, and
 * every request's `getSiteSellMode` read all follow the override.
 */
export function applySellModeOverride(options: SellModeOptions): void {
  if (options.sellMode === true) setSiteSellModeOverride(true)
}

// ── --sync-printings / --no-sync-printings ─────────────────────────────────

/**
 * The negatable `--sync-printings` / `--no-sync-printings` pair every
 * URL-importing command registers (`import`, `import-account`), declared once
 * so the spellings, help text, and — above all — the tri-state read cannot
 * drift. (`deck-sync --sync-printings` is deliberately not this pair: it is a
 * positive-only flag with a `false` default and no prompt.)
 */
export type SyncPrintingsOptions = {
  /**
   * `--sync-printings` (true) / `--no-sync-printings` (false); absent when
   * neither flag was given — commander only defaults a `--no-x` flag to true
   * when the positive flag is NOT also declared, and here it is. Read the
   * answer through {@link readSyncPrintingsFlag} rather than off this field,
   * so a `.default()` added to the pair later cannot silently swallow the
   * prompt path.
   */
  syncPrintings?: boolean
}

/** Register the pair on a command; the option key is `syncPrintings`. */
export function addSyncPrintingsOptions(command: Command): Command {
  return command
    .option('--sync-printings', t('help.import.syncPrintings'))
    .option('--no-sync-printings', t('help.import.noSyncPrintings'))
}

/**
 * The tri-state the pair encodes: `true`/`false` when a flag was given on the
 * command line, `undefined` when neither was — which is what sends
 * `resolveImportPrintings` down its prompt path. With both flags declared the
 * pair currently has no default, so the field alone would do — the
 * `getOptionValueSource` check is what keeps this correct should the pair
 * ever gain one.
 */
export function readSyncPrintingsFlag(
  command: Command,
  options: SyncPrintingsOptions,
): boolean | undefined {
  return command.getOptionValueSource('syncPrintings') === 'cli' ? options.syncPrintings : undefined
}

/**
 * Fields every one-shot card command's JSON success payload shares: the list
 * as a {@link ListInfo} (`listType`, `slug`, display `name`) — the identity
 * every single-list command's result names its list by — plus the card.
 */
export type CardCommandResultBase = ListInfo & {
  cardName: string
  cardId: number | undefined
  /**
   * Identical deck lines the write combined; absent when none. When the edited
   * line itself was folded, `cardId` is its old, released id and the entry's
   * `survivorId` is the line that now holds the copies.
   */
  linesCombined?: LineCombine[]
}

/**
 * Parse a `--card-id` flag value into a positive integer. Rejects floats,
 * negatives, zero, and non-digit input.
 */
export function parseCardIdFlag(raw: string): number {
  const parsed = parsePositiveInteger(raw)
  if (parsed === undefined) {
    throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.cardOps.cardIdPositive', {
      value: raw,
      flag: FLAG.cardId,
    })
  }
  return parsed
}

/** Commander argParser for `--finish`: one of the valid finishes (case-insensitive). */
export function parseFinishFlag(value: string): Finish {
  const result = normalizeFinishValue(value)
  if (!isFinish(result)) {
    throw new InvalidArgumentError(result)
  }
  return result
}

/** Commander argParser for `--set`: a normalized (lowercase alphanumeric) set code. */
export function parseSetFlag(value: string): string {
  const result = parseSetCode(value)
  if (!result.ok) {
    throw new InvalidArgumentError(renderSyncMessage(result.error))
  }
  return result.code
}

/**
 * Commander argParser for `--condition`: one of the valid conditions
 * (case-insensitive), or `NONE` to record no condition (clearing any grade an
 * existing entry holds). Shared by `add-card` and `set-card`.
 */
export function parseConditionFlag(value: string): ConditionUpdate {
  const normalized = value.toUpperCase()
  if (normalized === 'NONE') return 'NONE'
  if (!isCondition(normalized)) {
    throw new InvalidArgumentError(
      t('cli.cardOps.invalidCondition', { value, choices: VALID_CONDITIONS.join(', ') }),
    )
  }
  return normalized
}

/** Commander argParser for `-q/--quantity`: positive integers only. */
export function parseQuantityFlag(value: string): number {
  const parsed = parsePositiveInteger(value.trim())
  if (parsed === undefined) {
    throw new InvalidArgumentError(
      t('cli.cardOps.quantityPositive', { value, flag: FLAG.quantity }),
    )
  }
  return parsed
}

/**
 * Refuse a `--label` value the resolved list type cannot carry. The decision is
 * {@link checkLabelsForListType}'s — shared with the admin routes, the bundle
 * importer, and the MCP schemas — and only the wording is the CLI's own, since
 * this is the one surface of the five whose refusal a human reads.
 * Shared by `set-card` and `add-card` so the two refuse alike.
 */
export function ensureLabelsSupported(type: ListType, labels: readonly SignedCardLabel[]): void {
  const check = checkLabelsForListType(type, labels)
  if (check.ok) return
  throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.cardOps.labelsUnsupported', {
    type,
    labels: check.unsupported.join(', '),
    supported: LIST_TYPE_LABELS[type].join(', '),
    flag: FLAG.label,
  })
}

/** A Commander argParser for a tag-set flag; `previous` is the earlier parse when the flag repeats. */
export type TagsFlagParser = (value: string, previous?: readonly CardTag[]) => CardTag[]

/**
 * The argParser for a `--tag` / `--untag` flag: one or more tags separated by
 * commas (`"Ramp, Card Draw"`) — the same input grammar as the
 * editors' tag prompt ({@link parseCardTagsInput}), so a flag and a prompt
 * never disagree about what a typed list means. An empty list is refused: a
 * tag flag with nothing to add or remove is a mistake, not a no-op (the prompt,
 * by contrast, reads empty as "clear"). Repeating the flag accumulates —
 * Commander hands the previous parse in as the second argument, which is why
 * the flag name is bound here rather than taken as a parameter.
 *
 * Structurally a twin of {@link categoriesFlagParser} — parse, refuse malformed,
 * refuse empty, normalize over `previous`. The two are deliberately left as two
 * functions: the shape rule they each state belongs to their own vocabulary
 * module, and unifying them is tracked with the wider "extract an
 * `open-vocabulary` leaf module" item rather than being papered over at the flag
 * layer.
 */
export function tagsFlagParser(flag: FlagToken): TagsFlagParser {
  return (value, previous) => {
    const parsed = parseCardTagsInput(value)
    if (!parsed.ok) {
      throw new InvalidArgumentError(
        t('cli.cardOps.tagFlagInvalid', { flag, reason: renderSyncMessage(parsed.error) }),
      )
    }
    if (parsed.tags.length === 0) {
      throw new InvalidArgumentError(t('cli.cardOps.tagFlagEmpty', { flag }))
    }
    return normalizeCardTags([...(previous ?? []), ...parsed.tags])
  }
}

/** A Commander argParser for a category-list flag; `previous` is the earlier parse when the flag repeats. */
export type CategoriesFlagParser = (
  value: string,
  previous?: readonly CardCategory[],
) => CardCategory[]

/**
 * The argParser for a `--categories` flag: one or more categories separated by
 * commas (`"Ramp, Artifacts"`) — the same input grammar as the editors'
 * categories prompt ({@link parseCardCategoriesInput}), so a flag and a prompt
 * never disagree about what a typed list means. Three things differ from
 * {@link tagsFlagParser}:
 *
 * - **Order is meaning.** The first category is the card's primary one, so a
 *   repeat of the flag *appends* rather than merging into a set.
 * - **Empty is refused here, not by the vocabulary.**
 *   `parseCardCategoriesInput('')` deliberately succeeds with `[]` because an
 *   empty answer is a meaningful *clear* at the prompt; on the command line the
 *   clear is spelled `--no-categories`, so an empty value is a mistake.
 * - Spaces and case inside a name are kept — a category is display text.
 *
 * The shape it shares with {@link tagsFlagParser} is left duplicated on purpose;
 * see that function's note.
 */
export function categoriesFlagParser(flag: FlagToken): CategoriesFlagParser {
  return (value, previous) => {
    const parsed = parseCardCategoriesInput(value)
    if (!parsed.ok) {
      throw new InvalidArgumentError(
        t('cli.cardOps.categoriesFlagInvalid', {
          flag,
          reason: renderSyncMessage(parsed.error),
        }),
      )
    }
    if (parsed.categories.length === 0) {
      throw new InvalidArgumentError(
        t('cli.cardOps.categoriesFlagEmpty', { flag, noCategoriesFlag: FLAG.noCategories }),
      )
    }
    return normalizeCardCategories([...(previous ?? []), ...parsed.categories])
  }
}

/**
 * Which `--language` refusal a command words: the plain one, or `set-card`'s,
 * which adds that `en` clears the token.
 */
export type LanguageFlagContext = 'add' | 'set'

/**
 * Parse a `--language` flag value: a Scryfall language code or one of the
 * usual aliases (e.g. `jp`), refused in the CLI's language. `context` picks
 * the refusal's wording (`set` adds that `en` clears the token). Wrap in an
 * arrow when handing to Commander — an argParser's second argument is the
 * previous value, which must not land here as the context.
 */
export function parseLanguageFlag(
  value: string,
  context: LanguageFlagContext = 'add',
): CardLanguage {
  const result = normalizeLanguageValue(value)
  if (result === null) {
    const params: MessageParams<'cli.cardOps.languageFlagInvalid'> = {
      value: JSON.stringify(value),
      languages: renderSyncParam(syncList(CARD_LANGUAGES, 'unit')),
      flag: FLAG.language,
    }
    throw new InvalidArgumentError(
      context === 'set'
        ? t('cli.setCard.languageFlagInvalid', params)
        : t('cli.cardOps.languageFlagInvalid', params),
    )
  }
  return result
}

/** A located list and the type it was resolved to. */
export type ResolvedList = { type: ListType; filePath: string }

/**
 * Register the shared `--deck`/`--collection`/`--wanted` type flags every
 * list-resolving command offers, with the standard help text.
 */
export function addListTypeFlags(command: Command): Command {
  return command
    .option('--deck', t('help.listFlags.deck'))
    .option('--collection', t('help.listFlags.collection'))
    .option('--wanted', t('help.listFlags.wanted'))
}

/**
 * Register the same three flags where they *scope* a multi-list run (`export`,
 * `price`, `sell`) rather than resolving one name — same spelling and conflict
 * rule, different help text.
 */
export function addListScopeFlags(command: Command): Command {
  return command
    .option('--deck', t('help.listScope.deck'))
    .option('--collection', t('help.listScope.collection'))
    .option('--wanted', t('help.listScope.wanted'))
}

/**
 * Resolve the mutually-exclusive `--deck`/`--collection`/`--wanted` flags for
 * any command that takes them. A conflict is reported through the
 * scripting error channel and sets the usage-error exit code — the caller only
 * has to check for `'conflict'` and return.
 */
export function resolveListTypeFlag(
  flags: ListTypeFlags,
  scripting: ScriptingOptions,
): ListType | undefined | 'conflict' {
  const type = listTypeFromFlags(flags)
  if (type === 'conflict') {
    fail(scripting, 'usage_error', 'cli.cardOps.oneTypeFlag', {
      deckFlag: FLAG.deck,
      collectionFlag: FLAG.collection,
      wantedFlag: FLAG.wanted,
    })
  }
  return type
}

/**
 * A list type's name as the one-shot commands' pickers show it. Deliberately a
 * `$select` message rather than the lowercase file-format vocabulary in
 * `src/list-type.ts`: this one is display text, and nothing may case-fold it —
 * a sentence that needs the lowercase form gets its own whole-sentence message.
 */
export function listTypeLabel(type: ListType): string {
  return t('cli.cardOps.typeLabel', { type })
}

/** What {@link resolveBuildLocale} reads off the command tree. */
export type GlobalLocaleOption = {
  locale?: string
}

/**
 * The `--locale <tag>` a site build was given, from either flag position.
 *
 * `--locale` is declared twice: on the root program (the language Ritual's own
 * output speaks) and on the build surface (the locale baked into the generated
 * site). Commander resolves a flag against the *root* command while it scans
 * for the subcommand's operands, so the root consumes `build-site --locale de`
 * before the subcommand ever sees it and `options.locale` here is always
 * undefined. `optsWithGlobals()` is where the value actually lands.
 *
 * Read it rather than renaming the flag, so both documented spellings —
 * `ritual build-site --locale de` and `ritual --locale de build-site` — bake the
 * locale they name. The root's `argParser` has already rejected a malformed tag
 * with exit 2 by this point.
 */
export function resolveBuildLocale(
  command: Command,
  options: GlobalLocaleOption,
): string | undefined {
  return options.locale ?? command.optsWithGlobals<GlobalLocaleOption>().locale
}
