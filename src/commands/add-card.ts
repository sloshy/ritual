import { loadLandingArt } from '../list/landing-art'
import { combineAfterEdit, NO_COMMAND_COMBINE } from './combine-lines'
import { Command, InvalidArgumentError, Option } from 'commander'
import { ask, type SuggestCallback } from '../cli/prompts'
import { cliRefreshPolicy } from '../cli/refresh-policy'
import path from 'node:path'
import * as fs from 'node:fs/promises'
import {
  getAllCardNames,
  getCardPrintings,
  getCardPrintingsResult,
  isDigitalOnlySet,
} from '../scryfall'
import { printingsAreComplete, dedupePrintingsByKey } from '../card/card-printing'
import {
  appendIntoOpenFence,
  applyDeckAdd,
  applyDeckAddToContent,
  type DeckAddOutcome,
  type DeckAddPlacement,
} from '../list/line-mutate'
import {
  resolveCardPrinting,
  promptFinishAndCondition,
  promptWantedFinish,
} from './session/prompts'
import { formatCollectionLine } from '../card/card-line'
import {
  resolveAddedLanguage,
  ensureFinishAvailable,
  resolvePinnedPrinting,
  type PrintingPin,
} from '../card/printing-pin'
import { resolvePrintingLanguage } from '../card/printing-language'
import type { CardLanguage } from '../card/card-language'
import { applyConditionUpdate, type Condition, type Finish } from '../card/finish-condition'
import { ensureCollectionFile, ensureWantedListFile } from '../list/ensure-list-file'
import { formatWantedListLine } from '../list/wanted-file'
import { isUsableFileName } from '../list/list-file-name'
import { singleLineText } from '../util/single-line'
import { listDisplayName, unusableFileNameMessage } from '../list/list-lifecycle'
import { emptyCacheAdvice, ensureFreshCardCache } from '../cache/freshness'
import {
  addRefreshOption,
  addDryRunOption,
  addScriptingOptions,
  type DryRunOptions,
  ensureLabelsSupported,
  parseConditionFlag,
  parseFinishFlag,
  parseLanguageFlag,
  parseQuantityFlag,
  parseSetFlag,
  tagsFlagParser,
  resolveListTypeFlag,
  type CardCommandResultBase,
} from '../cli/options'
import type { ListInfo } from '../list/list-identity'
import type { RefreshMode } from '../cache/refresh'
import { appendChangelog } from '../changes/changelog-writer'
import { createAddChange, type ConditionUpdate } from '../changes/change-event'
import { parseLabelOverrideToken, type LabelOverride } from '../card/card-labels'
import type { CardTag } from '../card/card-tags'
import { allocateNextIdFromContent } from '../card/card-id'
import { endsInsideOpenFence } from '../list/markdown-fence'
import { appendFileWithHash } from '../changes/content-hash'
import {
  findCheapestPrinting,
  formatSpecificPrintingPrice,
  formatCheapestPrintingDisplay,
} from '../pricing/price-currency'
import type { ScryfallCard } from '../scryfall/types'
import type { ListType } from '../list/list-type'
import {
  matchesAllNameTerms,
  matchesNameTerms,
  normalizeCardName,
  rankNameMatches,
  splitNameTerms,
} from '../card/term-match'
import {
  isListArgumentConflict,
  isResolveListError,
  resolveList,
  listFilePath,
  resolveListArgument,
  resolveListErrorMessage,
  type ListTypeFlags,
} from '../list/resolve-list'
import { nestSync, syncMessage } from '../sync/message'
import { cancelledError, listArgumentConflictError, runCommandAction } from '../cli/action'
import type { EntryRef } from '../list/entry-ref'
import { inputRequiredError, promptsUnavailable } from '../util/no-input'
import {
  emitCardResult,
  normalizeScriptingOptions,
  resolveListCommandError,
  type ScriptingOptions,
} from '../cli/output'
import {
  ExitCode,
  CardCommandError,
  localizedCommandError,
  messageCommandError,
} from '../util/errors'
import { divertConsoleLogToStderr } from '../util/stdout-guard'
import { getDefaultPriceCurrency, getDefaultLanguage } from '../config/ritual-config'
import { t } from '../i18n/t'
import { sectionDisplayName } from '../list/deck-format'
import { COMMAND, CONFIG_KEY, FLAG, commandLine } from '../util/cli-tokens'
import { directFiles, diskFiles } from '../save/files'

/**
 * Parse existing &N IDs from a file and allocate the next available ID.
 *
 * Also the gate on the append itself: flat-list adds append at end of file, and
 * an unclosed code fence runs to end of file, so appending into one would write
 * a card line — with an `&N` and a changelog entry — that no later parse can
 * see. Refuse instead.
 */
async function allocateNextIdFromFile(filePath: string): Promise<number> {
  let content = ''
  try {
    content = await fs.readFile(filePath, 'utf-8')
  } catch {
    // File may not exist yet
  }
  if (endsInsideOpenFence(content)) throw appendIntoOpenFence()
  const { nextId } = allocateNextIdFromContent(content)
  return nextId
}

type AddCardOptions = {
  quantity: number
  finish?: Finish
  condition?: ConditionUpdate
  /** Explicit `--language` override; otherwise the configured default applies. */
  language?: CardLanguage
  /** Label override the new card starts with, where the list type carries labels. */
  label?: LabelOverride
  /** The tags the new card starts with (every list type carries tags). */
  tag?: CardTag[]
  exact?: boolean
  set?: string
  collectorNumber?: string
  nameOnly?: boolean
  specific?: boolean
  section?: string
  commander?: boolean
  /** Create a missing collection or wanted list even beside existing ones. */
  create?: boolean
  refresh: RefreshMode
} & ListTypeFlags &
  DryRunOptions &
  Partial<ScriptingOptions>

/**
 * A resolved target list for `add-card`. A collection or wanted list that does
 * not exist yet resolves to its would-be path with `requestedName` set: the file
 * is created at write time (see {@link ensureTargetFile}), so a run that fails
 * validation — or never writes at all under `--dry-run` — leaves no debris.
 */
type AddCardTarget = {
  type: ListType
  filePath: string
  /** The file name without `.md`: the `list` the JSON payload and the changelog carry. */
  name: string
  /** The list's display name (its `# H1`), which the text result names. */
  displayName: string
  /** The name to create the list under, when it does not exist yet. */
  requestedName?: string
}

/** The list a payload names: its type, slug (file name) and display name. */
function listTargetInfo(target: AddCardTarget): ListInfo {
  return { listType: target.type, slug: target.name, name: target.displayName }
}

/** The JSON/NDJSON success payload. Set codes are lowercase (internal form). */
type AddCardSuccess = Omit<CardCommandResultBase, 'cardId'> & {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The recorded language; omitted for English (bare-line default). */
  language?: CardLanguage
  /** The label override the new line carries, where the list type carries labels. */
  labels?: LabelOverride
  /** The tags the new line carries, canonical; omitted when none. */
  tags?: CardTag[]
  quantity?: number
  /** Always assigned: an add allocates the new line's id. */
  cardId: number
  /** Deck adds only: the section the card's line ended up in. */
  section?: string
}

// ── Flag argParsers (reject invalid values at parse time, exit code 2) ────────

function parseCollectorNumberFlag(value: string): string {
  const normalized = value.trim()
  if (normalized === '') {
    throw new InvalidArgumentError(t('cli.addCard.collectorNumberEmpty'))
  }
  return normalized
}

/**
 * `--label` for a fresh add: a comma-separated signed label set (`trade`,
 * `no-proxy`) adjusting the list default. Unlike `set-card`'s flag there is no
 * `none` — absence already means "inherit the list default".
 */
function parseAddLabelFlag(value: string): LabelOverride {
  const parsed = parseLabelOverrideToken(value)
  if (!parsed.ok) throw new InvalidArgumentError(parsed.message)
  return parsed.labels
}

// ── Command registration ──────────────────────────────────────────────────────

export function registerAddCardCommand(program: Command): void {
  const command = program
    .command('add-card')
    .description(t('help.addCard.description'))
    .argument('<targetName>', t('help.listArg.crossType'))
    .argument('<cardName...>', t('help.addCard.cardName'))
    .option('--deck', t('help.listFlags.deck'))
    .option('--collection', t('help.addCard.collectionFlag'))
    .option('--wanted', t('help.addCard.wantedFlag'))
    .option(
      '--create',
      t('help.addCard.create', { collectionFlag: FLAG.collection, wantedFlag: FLAG.wanted }),
    )
    .option('-q, --quantity <number>', t('help.addCard.quantity'), parseQuantityFlag, 1)
    .option('-f, --finish <finish>', t('help.addCard.finish'), parseFinishFlag)
    .option('-c, --condition <condition>', t('help.addCard.condition'), parseConditionFlag)
    .option(
      '--language <code>',
      t('help.addCard.language', { configKey: CONFIG_KEY.defaultLanguage }),
      (value: string) => parseLanguageFlag(value),
    )
    .option('--label <labels>', t('help.addCard.label'), parseAddLabelFlag)
    .option('--tag <tags>', t('help.addCard.tag'), tagsFlagParser(FLAG.tag))
    .option('--section <name>', t('help.addCard.section'))
    .option('--commander', t('help.addCard.commander'))
    .option('-e, --exact', t('help.addCard.exact'), false)
    .option('--set <code>', t('help.addCard.set', { flag: FLAG.collectorNumber }), parseSetFlag)
    .option(
      '--collector-number <number>',
      t('help.addCard.collectorNumber', { flag: FLAG.set }),
      parseCollectorNumberFlag,
    )
  command.addOption(
    new Option('--name-only', t('help.addCard.nameOnly')).conflicts([
      'specific',
      'set',
      'collectorNumber',
    ]),
  )
  command.addOption(
    new Option(
      '--specific',
      t('help.addCard.specific', { setFlag: FLAG.set, collectorNumberFlag: FLAG.collectorNumber }),
    ),
  )
  addRefreshOption(command)
  addDryRunOption(command, t('help.addCard.dryRun'))
  addScriptingOptions(command).action(
    async (targetName: string, cardNameParts: string[], options: AddCardOptions) => {
      const scripting = normalizeScriptingOptions(options, 'text')
      if (scripting.output !== 'text') {
        // Machine output must stay clean: informational logging from shared
        // helpers (cache freshness prompts, Scryfall client) goes to stderr.
        divertConsoleLogToStderr()
      }
      const type = resolveListTypeFlag(options, scripting)
      if (type === 'conflict') return
      await runCommandAction(scripting, () =>
        runAddCard(
          { targetName, cardNameInput: cardNameParts.join(' '), type, options },
          scripting,
        ),
      )
    },
  )
}

type RunInput = {
  targetName: string
  cardNameInput: string
  type: ListType | undefined
  options: AddCardOptions
}

async function runAddCard(input: RunInput, scripting: ScriptingOptions): Promise<void> {
  const { options } = input
  const pin = resolvePrintingPinFlags(options.set, options.collectorNumber)

  // Same list-addressing convention as the sibling one-shot commands: an
  // optional `deck:`/`collection:`/`wanted:` prefix supplies the type, and
  // contradicting the type flag is a usage error rather than a silent override.
  const listArg = resolveListArgument(input.targetName, input.type)
  if (isListArgumentConflict(listArg)) throw listArgumentConflictError(listArg)
  const type = listArg.type

  // `--create` names a new collection or wanted list, so the type has to be
  // pinned: a deck is made with `ritual new deck`, and an unpinned name would
  // leave it to guess which kind to make.
  if (options.create && type !== 'collection' && type !== 'wanted') {
    throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.addCard.createNeedsType', {
      createFlag: FLAG.create,
      collectionFlag: FLAG.collection,
      wantedFlag: FLAG.wanted,
      command: commandLine(COMMAND.new, 'deck'),
    })
  }

  // Every check that can refuse the run happens before anything is written —
  // the target list is only *resolved* here, never created (see
  // `ensureTargetFile`), so a doomed add leaves the workspace as it found it.
  if (type !== undefined) validateTargetFlags(type, pin, options)

  const cacheResult = await ensureFreshCardCache(cliRefreshPolicy(options.refresh))
  if (!cacheResult.ready) {
    throw new CardCommandError(
      'runtime_error',
      emptyCacheAdvice(t('cli.addCard.cacheUnavailable')),
      ExitCode.RuntimeError,
      undefined,
      { key: 'cli.addCard.cacheUnavailable' },
    )
  }

  const target = await resolveAddCardTarget(listArg.name, type, options.create ?? false)
  if (type === undefined) validateTargetFlags(target.type, pin, options)

  const cardNames = await getAllCardNames()
  const selectedName = await resolveCardName(
    input.cardNameInput,
    options.exact ?? false,
    cardNames,
    scripting,
  )

  switch (target.type) {
    case 'deck':
      await addToDeck(target, selectedName, pin, options, scripting)
      break
    case 'collection':
      await addToCollection(target, selectedName, pin, options, scripting)
      break
    case 'wanted':
      await addToWanted(target, selectedName, pin, options, scripting)
      break
  }
}

// ── Flag validation ───────────────────────────────────────────────────────────

/** `--set` and `--collector-number` only pin a printing together. */
function resolvePrintingPinFlags(
  set: string | undefined,
  collectorNumber: string | undefined,
): PrintingPin | undefined {
  if (set === undefined && collectorNumber === undefined) return undefined
  if (set === undefined || collectorNumber === undefined) {
    throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.cardOps.pinNeedsBoth', {
      setFlag: FLAG.set,
      collectorNumberFlag: FLAG.collectorNumber,
    })
  }
  return { set, collectorNumber }
}

/**
 * Reject flags that don't apply to the resolved target type (instead of
 * silently ignoring them), and require an explicit specificity choice for
 * wanted-list adds when there is no terminal to ask on.
 */
function validateTargetFlags(
  type: ListType,
  pin: PrintingPin | undefined,
  options: AddCardOptions,
): void {
  if (type !== 'wanted' && (options.nameOnly || options.specific)) {
    throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.addCard.wantedOnlyFlags', {
      nameOnlyFlag: FLAG.nameOnly,
      specificFlag: FLAG.specific,
    })
  }
  if (type === 'wanted' && options.condition !== undefined) {
    throw localizedCommandError(
      'usage_error',
      ExitCode.UsageError,
      'cli.cardOps.wantedNoCondition',
      { flag: FLAG.condition },
    )
  }
  if (options.label !== undefined) ensureLabelsSupported(type, options.label)
  if (type !== 'deck' && (options.section !== undefined || options.commander)) {
    throw localizedCommandError('usage_error', ExitCode.UsageError, 'cli.addCard.deckOnlyFlags', {
      sectionFlag: FLAG.section,
      commanderFlag: FLAG.commander,
    })
  }
  if (type !== 'deck' && options.quantity !== 1) {
    throw localizedCommandError(
      'usage_error',
      ExitCode.UsageError,
      'cli.addCard.quantityDeckOnly',
      { flag: FLAG.quantity },
    )
  }
  if (
    type === 'wanted' &&
    !options.nameOnly &&
    !options.specific &&
    pin === undefined &&
    promptsUnavailable()
  ) {
    throw inputRequiredError('cli.prompt.subject.wantedAdd', {
      nameOnlyFlag: FLAG.nameOnly,
      specificFlag: FLAG.specific,
      setFlag: FLAG.set,
      collectorNumberFlag: FLAG.collectorNumber,
    })
  }
}

// ── Target list resolution ────────────────────────────────────────────────────

/**
 * Resolve `name` to an existing deck / collection / wanted list (via the shared
 * resolver), or — when a type flag (or `collection:`/`wanted:` prefix) pins the
 * type — to the path a missing collection or wanted list *would* have. Nothing
 * is created here: {@link ensureTargetFile} creates the file at write time, so a
 * run that fails afterwards (or never writes, under `--dry-run`) leaves no
 * half-made list behind.
 *
 * A workspace holding no lists of that type at all (`no-lists`) creates the
 * first one — auto-creation matters most on the first run. Beside existing
 * lists of the type, a missing name is refused (with the closest names) unless
 * `--create` asks for it. Decks are never auto-created; a missing deck is an
 * error on both paths.
 */
async function resolveAddCardTarget(
  name: string,
  type: ListType | undefined,
  create: boolean,
): Promise<AddCardTarget> {
  if (name.endsWith('.changes') || name.endsWith('.changes.md')) {
    throw localizedCommandError(
      'usage_error',
      ExitCode.UsageError,
      'cli.addCard.changelogNotAList',
      { name },
    )
  }

  const resolved = await resolveList(name, type)
  if (!isResolveListError(resolved)) {
    return {
      type: resolved.type,
      filePath: resolved.filePath,
      name: resolved.name,
      displayName: await listDisplayName(resolved.type, resolved.filePath).catch(
        () => resolved.name,
      ),
    }
  }

  // Auto-create only when the type is known and no such list exists yet: on
  // the first list of its type, or when `--create` asks for a new one beside
  // existing lists — a name that matches none of them is far more often a typo
  // than a request for a second binder, so it is refused with suggestions.
  if ((resolved.kind === 'not-found' || resolved.kind === 'no-lists') && type) {
    if (type === 'deck') {
      throw messageCommandError(
        'not_found',
        ExitCode.NotFound,
        syncMessage('cli.addCard.deckNotFound', {
          message: nestSync(resolveListErrorMessage(resolved, 'type-flags')),
          command: commandLine(COMMAND.new, 'deck'),
        }),
      )
    }
    if (resolved.kind === 'not-found' && !create) {
      throw messageCommandError(
        'not_found',
        ExitCode.NotFound,
        syncMessage('cli.addCard.createAdvice', {
          type,
          message: nestSync(resolveListErrorMessage(resolved, 'type-flags')),
          flag: FLAG.create,
        }),
      )
    }
    // The list is about to be created, so its name has to be usable as a file name.
    const filePath = isUsableFileName(name) ? listFilePath(type, name) : null
    if (filePath === null) {
      throw messageCommandError('usage_error', ExitCode.UsageError, unusableFileNameMessage(name))
    }
    return {
      type,
      filePath,
      name: path.basename(filePath, '.md'),
      displayName: singleLineText(name).trim(),
      requestedName: name,
    }
  }

  throw resolveListCommandError(resolved, 'type-flags')
}

/**
 * Create the target list file if the resolver found none. Called immediately
 * before the first write, so a failure anywhere earlier — and every `--dry-run`
 * — leaves the workspace untouched.
 */
async function ensureTargetFile(target: AddCardTarget): Promise<void> {
  if (target.requestedName === undefined) return
  if (target.type === 'collection') await ensureCollectionFile(target.requestedName)
  else if (target.type === 'wanted') await ensureWantedListFile(target.requestedName)
}

// ── Card name resolution ──────────────────────────────────────────────────────

/**
 * Attempt an exact match against cached card names.
 * Returns the canonical card name if exactly one match is found, null otherwise.
 */
function findExactMatch(inputName: string, cardNames: string[]): string | null {
  const normalized = normalizeCardName(inputName)
  const matches = cardNames.filter((name) => normalizeCardName(name) === normalized)
  if (matches.length === 1 && matches[0]) return matches[0]
  return null
}

/**
 * Count how many card names the input matches by term — the same rule the
 * autocomplete prompt filters by, so the count describes what selecting
 * interactively would have offered. Short-circuits at `limit` to avoid scanning
 * the full list unnecessarily.
 */
function countTermMatches(inputName: string, cardNames: string[], limit: number): number {
  const terms = splitNameTerms(inputName)
  let count = 0
  for (const name of cardNames) {
    if (matchesNameTerms(normalizeCardName(name), terms)) {
      count++
      if (count >= limit) return count
    }
  }
  return count
}

async function resolveCardName(
  cardNameInput: string,
  exact: boolean,
  cardNames: string[],
  scripting: ScriptingOptions,
): Promise<string> {
  if (exact) {
    const match = findExactMatch(cardNameInput, cardNames)
    if (!match) {
      const matchCount = countTermMatches(cardNameInput, cardNames, 100)
      const shown = matchCount >= 100 ? '100+' : String(matchCount)
      throw localizedCommandError('not_found', ExitCode.NotFound, 'cli.addCard.noExactMatch', {
        name: cardNameInput,
        matches: t('cli.addCard.matchCount', { count: matchCount, shown }),
      })
    }
    info(t('cli.addCard.exactMatchFound', { name: match }), scripting)
    return match
  }

  if (promptsUnavailable()) {
    // The autocomplete prompt would silently auto-answer with its first
    // suggestion when stdin is not a terminal (and must not open at all under
    // --no-input) — accept only an exact name.
    const match = findExactMatch(cardNameInput, cardNames)
    if (match) return match
    if (countTermMatches(cardNameInput, cardNames, 1) === 0) {
      throw localizedCommandError('not_found', ExitCode.NotFound, 'cli.addCard.noCardsMatching', {
        name: cardNameInput,
      })
    }
    throw inputRequiredError('cli.prompt.subject.fullCardName', { name: cardNameInput })
  }

  const selected = await selectCardAutocomplete(cardNames, cardNameInput)
  if (!selected) throw cancelledError()
  return selected
}

/**
 * Select a card name using an autocomplete prompt backed by the card cache.
 * When initialSearch is provided, pre-sorts matching cards to the top.
 */
async function selectCardAutocomplete(
  cardNames: string[],
  initialSearch: string,
): Promise<string | null> {
  // Pre-filter by term, matching what `suggest` does to what is typed next — a
  // substring pre-filter would drop names the prompt itself would have offered.
  let filteredNames = cardNames
  if (initialSearch) {
    filteredNames = cardNames.filter((name) => matchesAllNameTerms(name, initialSearch))

    if (filteredNames.length === 0) {
      throw localizedCommandError('not_found', ExitCode.NotFound, 'cli.addCard.noCardsMatching', {
        name: initialSearch,
      })
    }

    console.log(
      t('cli.addCard.foundMatching', {
        counted: t('domain.count.cards', { count: filteredNames.length }),
        name: initialSearch,
      }),
    )

    filteredNames = rankNameMatches(filteredNames, initialSearch, (name) => name)
  }

  const choices = filteredNames.map((name) => ({ title: name, value: name }))

  const suggestNames: SuggestCallback = async (rawInput, choices) => {
    const input = String(rawInput)
    if (!input) return choices.slice(0, 15)

    const matches = choices.filter((choice) => matchesAllNameTerms(choice.title, input))
    return rankNameMatches(matches, input, (choice) => choice.title)
  }

  const selected = await ask<string>({
    type: 'autocomplete',
    message: t('cli.cardOps.promptSelectCard'),
    choices,
    suggest: suggestNames,
  })

  return selected === undefined ? null : selected
}

// ── Per-type add flows ────────────────────────────────────────────────────────

/**
 * The language a fresh add records. Adding never prompts for language: the
 * `--language` flag wins, then a language the printing picker's availability
 * confirm resolved (a printing that does not exist in the configured default),
 * then the configured `defaultLanguage`. `en` collapses to undefined — the
 * serializers omit the token for English, and a bare line always means `en`.
 */
function resolveAddLanguage(
  flag: CardLanguage | undefined,
  resolved: CardLanguage | undefined,
): CardLanguage | undefined {
  return resolveAddedLanguage(flag ?? resolved)
}

async function addToDeck(
  target: AddCardTarget,
  selectedName: string,
  pin: PrintingPin | undefined,
  options: AddCardOptions,
  scripting: ScriptingOptions,
): Promise<void> {
  const pinned = pin ? await resolvePinnedPrinting(selectedName, pin) : undefined
  // A finish is validated against the pinned printing when the add pins one.
  // Without a pin the deck line records no printing, so there is nothing to
  // validate against — a deliberate gap, documented in add-card.md.
  if (options.finish !== undefined && pinned) {
    ensureFinishAvailable(selectedName, pinned, options.finish)
  }
  const card: EntryRef = {
    name: selectedName,
    set: pinned?.set.toLowerCase(),
    collectorNumber: pinned?.collector_number,
    finish: options.finish,
    condition: applyConditionUpdate(options.condition, undefined),
    language: resolveAddLanguage(options.language, undefined),
    labels: options.label,
    tags: options.tag,
  }
  const placement: DeckAddPlacement = {
    section: options.section,
    commander: options.commander === true,
  }

  // Same engine as the editors and the admin save: copies merge onto an
  // existing same-printing line, and a new line is appended at the end of the
  // target section — one add change event per copy.
  const outcome = options.dryRun
    ? await previewDeckAdd(target.filePath, card, options.quantity, placement)
    : await applyDeckAdd(target.filePath, card, options.quantity, placement)
  const combine = options.dryRun
    ? NO_COMMAND_COMBINE
    : await combineAfterEdit('deck', target.filePath, { joinLastEntry: true }, scripting)

  const printingLabel = pinned ? ` (${pinned.set.toUpperCase()}:${pinned.collector_number})` : ''
  const dryRun = options.dryRun ?? false
  emitSuccess(
    {
      ...listTargetInfo(target),
      cardName: selectedName,
      set: card.set,
      collectorNumber: card.collectorNumber,
      finish: card.finish,
      condition: card.condition,
      language: card.language,
      labels: card.labels,
      tags: card.tags,
      quantity: options.quantity,
      cardId: outcome.cardId,
      section: outcome.section,
      ...combine.fields,
    },
    combine.withNotice(
      t('cli.addCard.addedToDeck', {
        mode: addMode(dryRun),
        card: `${options.quantity} ${selectedName}${printingLabel}`,
        list: target.displayName,
        section: sectionDisplayName(outcome.section),
      }),
    ),
    scripting,
    dryRun,
  )
}

/** The outcome a deck add would have, computed without writing anything. */
async function previewDeckAdd(
  filePath: string,
  card: EntryRef,
  copies: number,
  placement: DeckAddPlacement,
): Promise<DeckAddOutcome> {
  const content = await fs.readFile(filePath, 'utf-8')
  const { onLine } = await loadLandingArt(diskFiles, filePath, [])
  return applyDeckAddToContent(content, card, copies, placement, onLine).outcome
}

async function addToCollection(
  target: AddCardTarget,
  selectedName: string,
  pin: PrintingPin | undefined,
  options: AddCardOptions,
  scripting: ScriptingOptions,
): Promise<void> {
  const resolved = pin
    ? { printing: await resolvePinnedPrinting(selectedName, pin) }
    : await promptCollectionPrinting(selectedName)
  const printing = resolved.printing

  if (options.finish !== undefined) ensureFinishAvailable(selectedName, printing, options.finish)

  const finishAndCondition = await promptFinishAndCondition(
    printing,
    { finish: options.finish, condition: options.condition },
    false,
  )
  if (!finishAndCondition) throw cancelledError()

  const language = resolveAddLanguage(options.language, resolved.language)
  const cardId = await allocateNextIdFromFile(target.filePath)
  const line = formatCollectionLine({
    cardName: selectedName,
    set: printing.set,
    collectorNumber: printing.collector_number,
    finish: finishAndCondition.finish,
    condition: finishAndCondition.condition,
    language,
    labels: options.label,
    tags: options.tag,
    cardId,
  })
  if (!options.dryRun) {
    await ensureTargetFile(target)
    await appendFileWithHash(directFiles, target.filePath, line)
    await appendChangelog(directFiles, target.filePath, target.name, [
      createAddChange(selectedName, {
        set: printing.set.toLowerCase(),
        collectorNumber: printing.collector_number,
        finish: finishAndCondition.finish,
        condition: finishAndCondition.condition,
        language,
        labels: options.label,
        tags: options.tag,
        cardId,
      }),
    ])
  }

  emitSuccess(
    {
      ...listTargetInfo(target),
      cardName: selectedName,
      set: printing.set.toLowerCase(),
      collectorNumber: printing.collector_number,
      finish: finishAndCondition.finish,
      condition: finishAndCondition.condition,
      language,
      labels: options.label,
      tags: options.tag,
      cardId,
    },
    t('cli.addCard.addedLine', {
      mode: addMode(options.dryRun ?? false),
      list: target.displayName,
      line: line.trim(),
    }),
    scripting,
    options.dryRun ?? false,
  )
  info(
    formatSpecificPrintingPrice(printing, finishAndCondition.finish, getDefaultPriceCurrency()),
    scripting,
  )
}

/**
 * A resolved add printing: the card object plus, when the printing does not
 * exist in the configured default language, the language the entry records
 * instead (see {@link PrintingResolution} in session/prompts).
 */
type AddPrintingResolution = {
  printing: ScryfallCard
  language?: CardLanguage
}

/**
 * Resolve a printing when no strict pin was given. Interactively this is the
 * shared printing picker; without a terminal the picker would silently
 * auto-answer with its first suggestion (and under `--no-input` it must not
 * open at all), so non-interactive runs only accept a card with a single
 * (paper) printing and otherwise fail with `makeFailure()`.
 */
async function resolveInteractivePrinting(
  cardName: string,
  makeFailure: () => CardCommandError,
): Promise<AddPrintingResolution> {
  if (promptsUnavailable()) {
    // Cache-only, and only when the cache holds the card's whole printing list:
    // a cache-miss `/cards/named` fallback always returns exactly one printing,
    // and accepting it would pin an arbitrary printing rather than the card's
    // only one. Without that list there is nothing to auto-accept.
    const result = await getCardPrintingsResult(cardName, { network: false })
    if (!printingsAreComplete(result)) throw makeFailure()
    const printings = result.printings.filter((p) => !isDigitalOnlySet(p.set))
    // One printing may span several language objects under an all_cards cache;
    // the dedupe keeps "single printing" meaning single set:cn, not single object.
    const distinct = dedupePrintingsByKey(printings)
    if (distinct.length !== 1) throw makeFailure()
    const printing = distinct[0]!
    // No terminal to confirm on: apply the silent-source rule (default if
    // available, else en, else the only available language).
    const resolved = resolvePrintingLanguage(
      printings,
      printing.set,
      printing.collector_number,
      getDefaultLanguage(),
    )
    return { printing, language: resolved.honoredPreferred ? undefined : resolved.language }
  }
  const result = await resolveCardPrinting(cardName, {}, true)
  if (result.kind === 'cancelled') throw cancelledError()
  if (result.kind === 'none') throw makeFailure()
  return { printing: result.printing, language: result.language }
}

/** Interactive printing selection for a collection add (no strict pin given). */
async function promptCollectionPrinting(cardName: string): Promise<AddPrintingResolution> {
  return resolveInteractivePrinting(cardName, () =>
    localizedCommandError(
      'runtime_error',
      ExitCode.RuntimeError,
      'cli.addCard.noPrintingSelected',
      { name: cardName, setFlag: FLAG.set, collectorNumberFlag: FLAG.collectorNumber },
    ),
  )
}

type WantedAddMode = 'name-only' | 'specific'

async function addToWanted(
  target: AddCardTarget,
  selectedName: string,
  pin: PrintingPin | undefined,
  options: AddCardOptions,
  scripting: ScriptingOptions,
): Promise<void> {
  const mode = await resolveWantedMode(selectedName, pin, options)

  if (mode === 'name-only') {
    const language = resolveAddLanguage(options.language, undefined)
    const cardId = await allocateNextIdFromFile(target.filePath)
    const line = formatWantedListLine({
      name: selectedName,
      finish: options.finish,
      language,
      tags: options.tag,
      cardId,
    })
    if (!options.dryRun) {
      await ensureTargetFile(target)
      await appendFileWithHash(directFiles, target.filePath, line)
      await appendChangelog(directFiles, target.filePath, target.name, [
        createAddChange(selectedName, {
          finish: options.finish,
          language,
          tags: options.tag,
          cardId,
        }),
      ])
    }
    emitSuccess(
      {
        ...listTargetInfo(target),
        cardName: selectedName,
        finish: options.finish,
        language,
        tags: options.tag,
        cardId,
      },
      t('cli.addCard.addedLine', {
        mode: addMode(options.dryRun ?? false),
        list: target.displayName,
        line: line.trim(),
      }),
      scripting,
      options.dryRun ?? false,
    )
    await printCheapestPrinting(selectedName, scripting)
    return
  }

  // Specific printing flow
  const resolved = pin
    ? { printing: await resolvePinnedPrinting(selectedName, pin) }
    : await resolveWantedPrinting(selectedName)
  const printing = resolved.printing

  if (options.finish !== undefined) ensureFinishAvailable(selectedName, printing, options.finish)

  const finishResult = await promptWantedFinish(printing, options.finish)
  if (finishResult === 'cancelled') throw cancelledError()
  const finish = finishResult === 'nopreference' ? undefined : finishResult

  const language = resolveAddLanguage(options.language, resolved.language)
  const cardId = await allocateNextIdFromFile(target.filePath)
  const line = formatWantedListLine({
    name: selectedName,
    printing: { set: printing.set, collectorNumber: printing.collector_number },
    finish,
    language,
    tags: options.tag,
    cardId,
  })
  if (!options.dryRun) {
    await ensureTargetFile(target)
    await appendFileWithHash(directFiles, target.filePath, line)
    await appendChangelog(directFiles, target.filePath, target.name, [
      createAddChange(selectedName, {
        set: printing.set.toLowerCase(),
        collectorNumber: printing.collector_number,
        finish,
        language,
        tags: options.tag,
        cardId,
      }),
    ])
  }

  emitSuccess(
    {
      ...listTargetInfo(target),
      cardName: selectedName,
      set: printing.set.toLowerCase(),
      collectorNumber: printing.collector_number,
      finish,
      language,
      tags: options.tag,
      cardId,
    },
    t('cli.addCard.addedLine', {
      mode: addMode(options.dryRun ?? false),
      list: target.displayName,
      line: line.trim(),
    }),
    scripting,
    options.dryRun ?? false,
  )
  info(formatSpecificPrintingPrice(printing, finish, getDefaultPriceCurrency()), scripting)
}

/**
 * Decide the wanted-list specificity: `--name-only` wins, `--specific` or a
 * printing pin selects the specific flow, and with neither the user is asked
 * interactively (non-TTY runs were already rejected by `validateTargetFlags`).
 */
async function resolveWantedMode(
  selectedName: string,
  pin: PrintingPin | undefined,
  options: AddCardOptions,
): Promise<WantedAddMode> {
  if (options.nameOnly) return 'name-only'
  if (options.specific || pin !== undefined) return 'specific'

  const specificity = await ask<WantedAddMode>({
    type: 'select',
    message: t('cli.addCard.promptSpecificity', { name: selectedName }),
    choices: [
      { title: t('cli.addCard.specificityNameOnly'), value: 'name-only' },
      { title: t('cli.addCard.specificityChoosePrinting'), value: 'specific' },
    ],
  })

  if (specificity === undefined) throw cancelledError()
  return specificity
}

/**
 * Printing selection for the wanted 'specific' flow. A failed resolution (no
 * printings, prompt cancelled, or several candidates with no terminal to ask
 * on) is an explicit error rather than a silent fallback to a name-only entry.
 */
async function resolveWantedPrinting(cardName: string): Promise<AddPrintingResolution> {
  return resolveInteractivePrinting(cardName, () =>
    localizedCommandError(
      'runtime_error',
      ExitCode.RuntimeError,
      'cli.addCard.noPrintingResolved',
      {
        name: cardName,
        setFlag: FLAG.set,
        collectorNumberFlag: FLAG.collectorNumber,
        nameOnlyFlag: FLAG.nameOnly,
      },
    ),
  )
}

// ── Output ────────────────────────────────────────────────────────────────────

/**
 * Informational chatter (cache counts, price lines): printed in text mode
 * unless `--quiet`; dropped entirely for machine output formats.
 */
function info(message: string, scripting: ScriptingOptions): void {
  if (scripting.output === 'text' && !scripting.quiet) console.log(message)
}

/**
 * Which branch of a success message a run selects: a dry run reports what
 * *would* happen, so the whole sentence — not a spliced verb — differs. The
 * catalog entries are `$select` tables keyed on this value.
 */
function addMode(dryRun: boolean): AddMode {
  return dryRun ? 'preview' : 'done'
}

/** The `$select` branch names the `cli.addCard.added*` messages offer. */
type AddMode = 'done' | 'preview'

function emitSuccess(
  payload: AddCardSuccess,
  textLine: string,
  scripting: ScriptingOptions,
  dryRun: boolean,
): void {
  // `add-card` renders its whole dry-run sentence through one wrapper message,
  // where the other card commands pick a `$select` branch inside their own.
  const line = dryRun ? t('cli.cardOps.dryRunLine', { line: textLine }) : textLine
  emitCardResult(payload, line, scripting, dryRun)
}

/** Text-mode price hint for a name-only wanted add: the cheapest printing. */
async function printCheapestPrinting(cardName: string, scripting: ScriptingOptions): Promise<void> {
  if (scripting.output !== 'text' || scripting.quiet) return
  const currency = getDefaultPriceCurrency()
  const allPrintings = await getCardPrintings(cardName)
  console.log(formatCheapestPrintingDisplay(findCheapestPrinting(allPrintings, currency), currency))
}
