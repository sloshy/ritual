/**
 * `cli.*` messages for the sync and import/export commands — deck sync, collection sync, importers, exporters.
 *
 * A fragment of the cli namespace, split out purely so the command surfaces can
 * be converted independently without contending for one file. Every key still
 * begins with `cli.`, and a translator sees one flat catalog.
 *
 * Nothing here crosses into an interchange format. CSV and export *headers*,
 * the Archidekt/Moxfield dialect spellings, `EXPORT_COLUMN_HEADERS`, list-type
 * slugs, set codes, and `--output json` payload keys are English by contract
 * and are spliced in as parameters rather than translated. (The CSV import's
 * column labels are translated: `domain.import.csv.field.*`, and so are the
 * export column picker's: `domain.export.column.*`.)
 */

import type { MessageCatalogShape } from '../../types'

export const cliSyncMessages = {
  // ── `login` ───────────────────────────────────────────────────────────
  'cli.login.loggedInAs': 'Logged in as {username}',
  'cli.login.sessionExpiredFor': 'Session for {username} expired.',
  'cli.login.needsCredentialFlags':
    'Non-interactive login requires both {usernameFlag} and {passwordStdinFlag}.',
  'cli.login.emptyPassword': 'The password read from stdin is empty.',
  'cli.login.usernamePrompt': 'Username or Email',
  'cli.login.passwordPrompt': 'Password',
  'cli.login.success': 'Login successful! Logged in as {username}',
  'cli.login.successUnnamed': 'Login successful!',
  'cli.login.failed': 'Login failed: {reason}',
  'cli.login.cancelled': 'Cancelled.',
  'cli.prompt.subject.loginCredentials':
    'Archidekt login credentials — pass {usernameFlag} and {passwordStdinFlag} instead',
  'cli.login.notLoggedIn': 'Not logged in.',
  'cli.login.accountUnnamed': 'Logged in to Archidekt (the stored login does not name an account)',
  'cli.login.accountNamed': 'Logged in to Archidekt as {username}',
  'cli.login.statusExpired': '{account} (session expired — run "{command}")',
  'cli.login.statusRefreshable':
    '{account} (access token expired; it refreshes on the next request)',
  'cli.login.statusValidUntil': '{account} (session valid until {expiration})',
  'cli.login.loggedOut': 'Logged out of Archidekt (was {username}). Stored token cleared.',
  'cli.login.nothingToClear': 'No stored Archidekt login to clear.',

  // ── `import` — conflicts and saves ────────────────────────────────────
  'cli.import.cancelled': 'Cancelled.',
  'cli.import.conflict':
    "Import conflict for '{target}'. Re-run with {overwriteFlag} or {yesFlag} to replace it.",
  'cli.import.conflictCsv':
    "Import conflict for '{target}'. Re-run with {appendFlag} to add to it, or {overwriteFlag}/{yesFlag} to replace it.",
  'cli.import.conflictAction': 'Action: [O]verwrite, [R]ename, [C]ancel? ',
  'cli.import.overwritingFile': 'Overwriting {file}...',
  'cli.import.deckExistsId': 'Deck already exists (ID Match): {file}',
  'cli.import.fileExistsName': 'File already exists (Name Conflict): {file}',
  'cli.import.promptNewFileName': 'Enter new filename (without .md): ',
  'cli.import.promptNewListName': 'Enter new {label} name: ',
  'cli.import.cancelledSave': 'Import cancelled.',
  'cli.import.dryRunOverwriteDeck': '[dry-run] Would overwrite deck: {path}',
  'cli.import.dryRunSaveDeck': '[dry-run] Would save deck to: {path}',
  'cli.import.dryRunSavePrimer': '[dry-run] Would save primer to: {path}',
  'cli.import.savedDeck': 'Successfully imported deck to: {path}',
  'cli.import.savedPrimer': 'Successfully saved primer to: {path}',
  'cli.import.dryRunSaveCategories': {
    $plural: 'count',
    one: '[dry-run] Would save categories for {count} card to: {path}',
    other: '[dry-run] Would save categories for {count} cards to: {path}',
  },
  'cli.import.savedCategories': {
    $plural: 'count',
    one: 'Saved categories for {count} card to: {path}',
    other: 'Saved categories for {count} cards to: {path}',
  },
  'cli.import.dryRunOverwriteList': '[dry-run] Would overwrite {label}: {path}',
  'cli.import.dryRunSaveList': '[dry-run] Would save {label} to: {path}',
  'cli.import.savedList': 'Successfully imported {label} to: {path}',
  'cli.import.collectionNeedsPrinting': {
    $plural: 'count',
    one: 'Cannot import as a collection: {count} card line has no printing (set and collector number required): {names}{more}',
    other:
      'Cannot import as a collection: {count} card lines have no printing (set and collector number required): {names}{more}',
  },
  'cli.import.andMore': ', and {count} more',

  // ── `import` — source and flag validation ─────────────────────────────
  'cli.import.defaultedToDeck':
    'No {flag} given; importing as a deck (pass {flag} to import a collection or wanted list).',
  'cli.import.promptSyncPrintings':
    'Import the exact printings (set, collector number, and finish) the source lists?',
  'cli.import.defaultedToPrintings':
    'Keeping the exact printings the source lists (pass {flag} to import bare card names).',
  'cli.import.flagNotForUrl': '{flag} does not apply to URL imports.',
  'cli.import.flagNeedsCsv':
    '{flag} requires a CSV source (a .csv file, or {csvFlag} to force CSV parsing).',
  'cli.import.moxfieldAgentSourceOnly': {
    $select: 'kind',
    csv: '{flag} only applies to URL imports; it does not apply to CSV imports.',
    text: '{flag} only applies to URL imports; it does not apply to text-file imports.',
  },
  'cli.import.syncPrintingsUrlOnly': {
    $select: 'kind',
    csv: '{syncPrintingsFlag}/{noSyncPrintingsFlag} only apply to URL imports; a CSV import states its own printings through the column mapping.',
    text: '{syncPrintingsFlag}/{noSyncPrintingsFlag} only apply to URL imports; a text-file import states its own printings on its card lines.',
  },
  'cli.import.urlDeckOnly':
    'URL imports only support decks; importing a {label} from a URL is not supported.',
  'cli.import.fileNotFound': 'File not found: {path}',
  'cli.import.readingFile': 'Reading cards from file: {path}...',
  'cli.import.failed': 'Failed to import: {reason}',

  // ── `import` — parse diagnostics ──────────────────────────────────────
  'cli.import.linesNotImported': {
    $plural: 'count',
    one: '{count} line could not be imported:',
    other: '{count} lines could not be imported:',
  },
  'cli.import.linesWithoutLabels': {
    $plural: 'count',
    one: '{count} line was imported without its labels:',
    other: '{count} lines were imported without their labels:',
  },
  'cli.import.advisory': 'Warning: {message}',
  'cli.import.rowsFailed': {
    $plural: 'count',
    one: '{count} row failed to import:',
    other: '{count} rows failed to import:',
  },
  'cli.import.failureLine': 'Line {line}: {raw}',

  // ── `import` — CSV flow ───────────────────────────────────────────────
  'cli.import.overwriteAppendExclusive': '{overwriteFlag} and {appendFlag} are mutually exclusive',
  'cli.import.csvUnreadable': 'Could not read CSV file: {path}',
  'cli.import.csvParseFailed': 'Failed to parse CSV: {reason}',
  'cli.import.csvNoRows': 'CSV file contains no rows',
  'cli.import.csvHeaderNoData': 'CSV file contains a header row but no data rows',
  'cli.import.csvNoDataRows': 'CSV file contains no data rows',
  'cli.import.noRowsImported': 'No rows could be imported.',
  'cli.import.nameEmpty': 'List name cannot be empty',
  'cli.import.nameEmptyValidation': 'Name cannot be empty',
  'cli.import.missingScriptedFlags':
    'Missing required flags for a scripted import (prompts are unavailable): {flags}',
  'cli.import.deckFormatDeckOnly': '{flag} only applies to deck imports',
  'cli.import.deckFormatNotAppend': '{flag} only applies when creating a deck, not when appending',
  'cli.import.promptListName': 'Name of the {label} to create or append to:',
  'cli.import.promptExisting': "'{file}' already exists. What should happen?",
  'cli.import.choiceAppend': 'Append the cards to it',
  'cli.import.choiceOverwrite': 'Overwrite it with the import',
  'cli.import.promptDeckFormat': 'Deck format:',
  'cli.import.promptHasHeader': 'Does the first row contain column headers?',
  'cli.import.skippingHeader': 'Skipping header row: {row}',
  'cli.import.headerLooksLikeData':
    'Warning: the first row does not look like a header but was skipped as one: {row} — pass {flag} to import it as a card.',
  'cli.import.repeatHint': 'To repeat this import without the setup wizard, run:',
  'cli.import.columnNotPresent': '(not in this file)',
  'cli.import.column': 'Column {number}',
  'cli.import.columnWithHeader': 'Column {number}: "{header}"',
  'cli.import.columnSample': ' — e.g. "{sample}"',
  'cli.import.promptWhichColumn': 'Which column holds: {field}?',
  'cli.import.promptWhichColumnOptional': 'Which column holds: {field}? (optional)',
  'cli.import.dryRunOverwriteCsv':
    "[dry-run] Would overwrite {listType} '{name}' with {cards}: {path}",
  'cli.import.dryRunApplyCsv': {
    $select: 'mode',
    append: "[dry-run] Would append {cards} to {listType} '{name}': {path}",
    create: "[dry-run] Would import {cards} into {listType} '{name}': {path}",
    overwrite: "[dry-run] Would import {cards} into {listType} '{name}': {path}",
  },
  'cli.import.appliedCsv': {
    $select: 'mode',
    append: "Appended {cards} to {listType} '{name}': {path}",
    create: "Imported {cards} into {listType} '{name}': {path}",
    overwrite: "Imported {cards} into {listType} '{name}': {path}",
  },

  // ── `import-account` ──────────────────────────────────────────────────
  'cli.importAccount.noDecksSelf': 'No decks found for the logged-in account.',
  'cli.importAccount.noDecksPublic':
    "No public decks found for '{username}' — check the spelling; Archidekt does not distinguish an unknown user from an account with no public decks. Private decks require `{command}`.",
  'cli.importAccount.selectionNeedsPrompt':
    'Deck selection requires a prompt. Pass {flag} to import every deck ({reason}).',
  'cli.importAccount.needUsernameOrLogin': 'You must specify a username or login first.',
  'cli.importAccount.fetchingOwn': 'Fetching decks for logged in user: {username}...',
  'cli.importAccount.fetchingAuthenticated': 'Fetching authenticated decks for: {username}...',
  'cli.importAccount.fetchingPublic': 'Fetching public decks for: {username}...',
  'cli.importAccount.sessionExpiredFallback': 'Session expired, falling back to public fetch.',
  'cli.importAccount.sessionExpiredNoPrompt':
    'Session expired or invalid. Use `{command}` before retrying.',
  'cli.importAccount.sessionExpiredRelogin': 'Session expired or invalid. Please login again.',
  'cli.importAccount.noToken': 'Could not retrieve valid token.',
  'cli.importAccount.foundDecks': 'Found {count} decks.',
  'cli.importAccount.selectPrompt': 'Select decks to import',
  'cli.importAccount.deckFormatHint': 'Format: {format}',
  'cli.importAccount.noneSelected': 'No decks selected.',
  'cli.importAccount.importingDecks': 'Importing {count} decks...',
  'cli.importAccount.processingDeck': 'Processing: {name} ({id})...',
  'cli.importAccount.skippedAtPrompt': 'Import cancelled at the conflict prompt',
  'cli.importAccount.deckDone': {
    $select: 'state',
    planned: 'Planned {name}',
    saved: 'Saved {name}',
  },
  'cli.importAccount.deckFailed': 'Failed to import {name}: {reason}',
  'cli.importAccount.dryRunComplete': 'Dry run complete.',
  'cli.importAccount.done': 'Done!',

  // ── `import-changes` ──────────────────────────────────────────────────
  'cli.importChanges.unreadable': "Cannot read '{file}': {reason}",
  'cli.importChanges.invalidBundle': 'Invalid change bundle: {reason}',
  'cli.importChanges.empty': 'The file contains no changes to apply.',
  'cli.importChanges.reasonCount': '{reason}: {count}',
  'cli.importChanges.confirmationRequired':
    'Confirmation required: pass {flag} to apply changes non-interactively.',
  'cli.importChanges.confirmApply': 'Apply {changes} to {lists}?',
  'cli.importChanges.listHeading': "{name} ({type} '{slug}')",
  'cli.importChanges.previewHeading': '{heading} — {changes}',
  'cli.importChanges.movesHeading': '🔀 Moves between lists — {moves}',
  'cli.importChanges.moveLine': '{change} (from {from})',
  'cli.importChanges.replacementLine': '{change} in {list}, replacing the copy taken',
  'cli.importChanges.listFailed': '{heading}: {reason}',
  'cli.importChanges.listApplied': '{heading}: applied {changes}',
  'cli.importChanges.listSkipped': '{heading}: {changes} skipped ({reasons})',
  'cli.importChanges.skippedChange': 'Skipped ({reason}): {change}',

  // ── `detect-changes` — git detection ──────────────────────────────────
  'cli.detectChanges.missingFile':
    'skipped {path}: changed in the range but missing from the working tree',
  'cli.detectChanges.parseWarning': {
    $select: 'revision',
    'working-tree': '{path}: {detail}',
    committed: '{path} at {commit}: {detail}',
  },
  'cli.detectChanges.wouldRename': 'Would rename: {from} → {to}',
  'cli.detectChanges.renamed': 'Renamed: {from} → {to}',
  'cli.detectChanges.wouldDelete': 'Would delete: {path}',
  'cli.detectChanges.deleted': 'Deleted: {path}',
  'cli.detectChanges.upToDate': '{label}: up to date with Ritual — skipping',
  'cli.detectChanges.noCardChanges': '{label}: no card changes detected',
  'cli.detectChanges.changeCount': {
    $plural: 'count',
    one: '{label}: {count} change',
    other: '{label}: {count} changes',
  },
  'cli.detectChanges.gitProbeFailed': 'Failed to check for a git repository',
  'cli.detectChanges.gitRepoCheckFailed': 'Failed to check whether {dir} is a git repository',
  'cli.detectChanges.gitResolveFailed': 'Failed to resolve "{commit}" in {dir}',
  'cli.detectChanges.gitDiffFailed':
    'Failed to read the git diff between {commit} and HEAD in {dir}',
  'cli.detectChanges.gitReadFailed': 'Failed to read {file} at {commit} in {dir}',
  'cli.detectChanges.gitMissing': 'git is not installed or not on PATH',
  'cli.detectChanges.gitDetail': '{failure}\n  git: {detail}',
  'cli.detectChanges.failureReason': '{failure}: {reason}',
  'cli.detectChanges.notGitRepo':
    'Not a git repository: {path}\n  Detection reads git history. Use "{command}" to stamp {file} sidecars without git.',
  'cli.detectChanges.resolveRefFailed': 'Failed to resolve {commit}',
  'cli.detectChanges.unknownRef':
    'Unknown git ref: {commit}\n  Pass a commit, tag, or branch that exists in {path}.',
  'cli.detectChanges.detectFailed': 'Failed to detect changes',
  'cli.detectChanges.applyFailed': 'Failed to apply detected changes: {reason}',
  'cli.detectChanges.comparing': 'Comparing against {commit}...',
  'cli.detectChanges.dryRunNotice': '(dry run — no files will be modified)',
  'cli.detectChanges.noChanges': 'No deck, collection, or wanted list changes detected.',
  'cli.detectChanges.dryRunComplete': 'Dry run complete. No files were modified.',
  'cli.detectChanges.changelogsUpdated': 'Changelogs updated.',
  'cli.detectChanges.noChangelogUpdates': 'No changelog updates needed.',

  // ── `detect-changes` — sidecar modes ──────────────────────────────────
  'cli.detectChanges.noListFiles': 'No list files found.',
  'cli.detectChanges.hashLine': {
    $select: 'mode',
    dryRun: '[dry-run] {file}: {hash}',
    applied: '{file}: {hash}',
  },
  'cli.detectChanges.stampWarning': {
    $select: 'mode',
    dryRun:
      'would stamp {count} with unrecorded edits — these edits will not receive changelog entries:',
    applied:
      'stamped {count} with unrecorded edits — these edits will not receive changelog entries:',
  },
  'cli.detectChanges.stamped': {
    $select: 'mode',
    dryRun: 'Would stamp {count}.',
    applied: 'Stamped {count}.',
  },
  'cli.detectChanges.verifyLine': '{file}: {state}',
  'cli.detectChanges.verifySummary':
    '{files}: {clean} clean, {diverged} diverged, {missing} without a sidecar.',
  'cli.detectChanges.verifyAdvice':
    'Run "{detectChangesCommand}" to record these edits in changelogs, or "{detectChangesHashOnlyCommand}" to stamp them as already recorded.',

  // ── `detect-changes` — mode selection ─────────────────────────────────
  'cli.detectChanges.modesExclusive': '{hashOnlyFlag} and {verifyFlag} cannot be combined.',
  'cli.detectChanges.verifyNoDryRun': '{verifyFlag} never writes, so {dryRunFlag} does not apply.',
  'cli.detectChanges.missingCommit':
    'Missing required argument <commit>. Pass a commit to diff against, or use {hashOnlyFlag} / {verifyFlag} to work without git.',
  'cli.detectChanges.commitNotUsed': 'The <commit> argument is not used with {flag}.',

  // ── Shared sync surface ───────────────────────────────────────────────
  'cli.sync.syncing': 'Syncing "{name}" ({direction})...',
  'cli.sync.verboseHint': 'Run with {flag} to list the cards being synced.',
  'cli.sync.notSignedIn': 'Not signed into Archidekt. Run "{command}" first.',
  'cli.sync.accountUnnamed':
    'The stored Archidekt login does not name an account. Re-run "{command}" to record it.',
  'cli.sync.costRemoveLines': 'removing the lines above',
  'cli.sync.costRemoveFromArchidekt': 'removing those cards from your Archidekt collection',

  // ── `deck-sync` ───────────────────────────────────────────────────────
  'cli.deckSync.growthPrompt': {
    $plural: 'count',
    one: 'Archidekt has {count} more copy of {name} in {deck} ({board}), where every line of it has a note or custom art. Where does it go?',
    other:
      'Archidekt has {count} more copies of {name} in {deck} ({board}), where every line of it has a note or custom art. Where do they go?',
  },
  'cli.deckSync.growthNewLine': 'On a line of their own, without a note or art',
  'cli.deckSync.growthOntoLine': 'With {line}',
  'cli.deckSync.growthLineWithArt': '{line} (custom art)',
  'cli.deckSync.syncedDecks': {
    $select: 'mode',
    dryRun: '[dry-run] Would sync {decks} ({changed} with changes)',
    applied: 'Synced {decks} ({changed} with changes)',
  },
  'cli.deckSync.skipped': '{count} skipped',
  'cli.deckSync.failed': '{count} failed',
  'cli.deckSync.decksFailed': '{failed} of {total} decks failed',
  'cli.deckSync.linked': {
    $select: 'mode',
    dryRun: '[dry-run] Would link "{name}" to {url} (deck {id}).',
    applied: 'Linked "{name}" to {url} (deck {id}).',
  },
  'cli.deckSync.previouslyLinked': 'It was linked to {target}.',
  'cli.deckSync.deckRef': 'deck {id}',
  'cli.deckSync.noLinkedDecks': 'No Archidekt-linked decks. Link one with "{command}".',
  'cli.deckSync.linkedHeading': '{decks} linked to Archidekt:',
  'cli.deckSync.lastSynced': 'last synced: {when}',
  'cli.deckSync.never': 'never',
  'cli.deckSync.collectionSynced': 'Collection: last synced {when} (Archidekt user {username}).',
  'cli.deckSync.collectionUnreadable': 'Collection: sync state unreadable ({reason}).',
  'cli.deckSync.collectionNever': 'Collection: never synced.',

  // ── `collection-sync` ─────────────────────────────────────────────────
  'cli.collectionSync.intoRequiresName': '{flag} requires a collection list name.',
  'cli.collectionSync.removalPriorityRequiresName': '{flag} requires a collection list name.',
  'cli.collectionSync.csvFileRequiresPath': '{flag} requires a file path.',
  'cli.collectionSync.csvFlagsExclusive':
    '{csvFlag} and {csvFileFlag} cannot be combined: {csvFlag} uploads the new cards, {csvFileFlag} writes them to a file instead of pushing them.',
  'cli.collectionSync.ignoringInto': 'Ignoring {flag}: it only applies to a pull.',
  'cli.collectionSync.ignoringRemovalPriority': 'Ignoring {flag}: it only applies to a pull.',
  'cli.collectionSync.ignoringCsv': 'Ignoring {flag}: it only applies to a push.',
  'cli.collectionSync.ignoringCsvFile': 'Ignoring {flag}: it only applies to a push.',
  'cli.collectionSync.tally': '+{added} added, -{removed} removed{waiting}',
  'cli.collectionSync.awaitingUpload': ', {count} awaiting upload',
  'cli.collectionSync.intoClause': ' (additions into "{list}")',
  'cli.collectionSync.notSynced': 'Not synced: {change}{where}.',
  'cli.collectionSync.wouldSync': '[dry-run] Would sync: {change}{where}.',
  'cli.collectionSync.synced': 'Synced: {change}{where}.',
  'cli.collectionSync.csvExported': {
    $plural: 'count',
    one: '{cards} was not pushed: upload {path} at {url} to add it.',
    other: '{cards} were not pushed: upload {path} at {url} to add them.',
  },
  'cli.collectionSync.csvPlanned':
    '[dry-run] {cards} would await a manual upload of {path} at {url}.',
  'cli.collectionSync.listsFailed': '{failed} of {total} collection lists failed',

  // ── `export` (flag mode) ──────────────────────────────────────────────
  'cli.export.formatFlagConflict':
    '{flags} cannot be combined with {formatFlag} {format}: {format} exports have a fixed line format. Columns and CSV options apply to csv/json output only, and {dialectFlag} to csv/json/text.',
  'cli.export.unknownPreset': "No export preset named '{name}'. Available presets: {available}.",
  'cli.export.savedPreset': "Saved export preset '{name}'",
  'cli.export.exportedToFile': 'Exported {cards} to {target}',
  'cli.export.exportedToStdout': 'Exported {cards}',
  'cli.export.wizardNeedsTerminal':
    'The export wizard needs an interactive terminal, and prompts are unavailable. Specify what to export instead — e.g. {allFlag} for every list, list names, {cardFlag} picks, or filters.',

  // ── `export` wizard — header and menu ─────────────────────────────────
  'cli.exportWizard.menuTitle': 'Export',
  'cli.exportWizard.nothingSelected': 'nothing selected',
  'cli.exportWizard.sourcesLine': 'Sources: {sources} — {cards} to export',
  'cli.exportWizard.filtersLine': 'Filters: {filters}',
  'cli.exportWizard.formatLine': 'Format: {format}',
  'cli.exportWizard.columnsSegment': ' · Columns: {columns}',
  'cli.exportWizard.dialectValues': '{dialect} values',
  'cli.exportWizard.dialectLines': '{dialect} lines',
  'cli.exportWizard.csvLine': 'CSV: header {header} · {quoting}',
  'cli.exportWizard.menuAddLists': 'Add lists ({count} selected)',
  'cli.exportWizard.menuAddCards': 'Add individual cards ({count} picked)',
  'cli.exportWizard.menuFilters': 'Filters: {filters}',
  'cli.exportWizard.menuLoadPreset': 'Load preset ({count} available)',
  'cli.exportWizard.menuFormat': 'Format: {format}',
  'cli.exportWizard.menuColumns': 'Columns ({count})',
  'cli.exportWizard.menuCsvOptions': 'CSV options: header {header} · {quoting}',
  'cli.exportWizard.menuSavePreset': 'Save current settings as a preset',
  'cli.exportWizard.menuReview': 'Review {cards}',
  'cli.exportWizard.menuExport': 'Export {cards}',
  'cli.exportWizard.menuExit': 'Exit',
  'cli.exportWizard.confirmExit': 'Exit without exporting?',

  // ── `export` wizard — shared vocabulary ───────────────────────────────
  'cli.exportWizard.done': '✔ Done',
  'cli.exportWizard.back': '← Back',
  'cli.exportWizard.on': 'on',
  'cli.exportWizard.off': 'off',
  'cli.exportWizard.quoteAllCells': 'quote all cells',
  'cli.exportWizard.minimalQuoting': 'minimal quoting',
  'cli.exportWizard.quoteAll': 'quote all',
  'cli.exportWizard.alwaysQuote': 'always quote',
  'cli.exportWizard.minimal': 'minimal',
  'cli.exportWizard.any': 'Any',
  'cli.exportWizard.anyValue': 'any',
  'cli.exportWizard.anyClearFilter': 'Any (clear the filter)',
  'cli.exportWizard.currentSuffix': ' (current)',

  // ── `export` wizard — sources ─────────────────────────────────────────
  'cli.exportWizard.allListsSelected': 'Every list is already selected.',
  'cli.exportWizard.allCardsPicked': 'Every card is already picked.',
  'cli.exportWizard.promptAddList': 'Add a list ({count} selected)',
  'cli.exportWizard.promptAddCard': 'Add a card ({count} picked) — type to search all lists',

  // ── `export` wizard — filters ─────────────────────────────────────────
  'cli.exportWizard.filtersNone': 'none',
  'cli.exportWizard.filterName': 'name "{value}"',
  'cli.exportWizard.filterSet': 'set {value}',
  'cli.exportWizard.filterLabels': 'labels {value}',
  'cli.exportWizard.filterTags': 'tags {value}',
  'cli.exportWizard.promptFilters': 'Filters (applied to the whole export)',
  'cli.exportWizard.filterRowName': 'Name contains: {value}',
  'cli.exportWizard.filterRowSet': 'Set code: {value}',
  'cli.exportWizard.filterRowFinish': 'Finish: {value}',
  'cli.exportWizard.filterRowCondition': 'Condition: {value}',
  'cli.exportWizard.filterRowLabels': 'Labels: {value}',
  'cli.exportWizard.filterRowTags': 'Tags: {value}',
  'cli.exportWizard.promptNameTerms': 'Name terms (empty for any)',
  'cli.exportWizard.promptSetCode': 'Set code (empty for any)',
  'cli.exportWizard.promptFinish': 'Show cards with finish',
  'cli.exportWizard.promptCondition': 'Show cards with condition (toggle any combination)',
  'cli.exportWizard.noConditionMarked': 'No condition marked',
  'cli.exportWizard.promptLabels':
    'Show deck and collection cards with labels (toggle any combination)',
  'cli.exportWizard.noLabels': 'No labels at all',
  'cli.exportWizard.promptTags': 'Tags, comma-separated (empty for any)',

  // ── `export` wizard — output shape ────────────────────────────────────
  'cli.exportWizard.promptFormat': 'Export format',
  'cli.exportWizard.promptCsvOptions': 'CSV options',
  'cli.exportWizard.csvHeaderRow': 'Header row: {value}',
  'cli.exportWizard.csvQuoting': 'Quoting: {value}',
  'cli.exportWizard.pickColumns': 'Pick columns in output order',
  'cli.exportWizard.keepCurrent': 'Keep current ({columns})',
  'cli.exportWizard.resetDefault': '↺ Reset to default',
  'cli.exportWizard.orderSoFar': 'Order so far: {columns}',

  // ── `export` wizard — presets, review, write ──────────────────────────
  'cli.exportWizard.promptLoadPreset': 'Load preset',
  'cli.exportWizard.presetNoHeader': 'no header',
  'cli.exportWizard.loadedPreset': "Loaded preset '{name}'",
  'cli.exportWizard.promptPresetName': 'Preset name',
  'cli.exportWizard.enterName': 'Enter a name',
  'cli.exportWizard.presetExists': "Preset '{name}' exists. Overwrite?",
  'cli.exportWizard.savedPreset': "Saved preset '{name}'",
  'cli.exportWizard.reviewEmpty': 'Nothing selected yet — add lists or individual cards first.',
  'cli.exportWizard.exportEmpty': 'Nothing to export yet — add lists or individual cards first.',
  'cli.exportWizard.promptOutputFile': 'Output file',
} as const satisfies MessageCatalogShape
