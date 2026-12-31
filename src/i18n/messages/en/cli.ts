/**
 * `cli.*` — everything the terminal prints or prompts for, except Commander's
 * registered help text (that is `help.*`, resolved earlier in the boot
 * sequence). Never imported by `src/site/**` or `src/admin/site/**`; the
 * namespace boundary is what keeps the CLI's message inventory out of the SPA
 * bundles.
 */

import type { MessageCatalogShape } from '../../types'

export const cliMessages = {
  // ── Refused prompts (`--no-input`) ────────────────────────────────────
  //
  // `cli.prompt.subject.*` are short **noun phrases**, never questions: they are
  // interpolated into the declarative frame `errors.input.required`
  // ("Input required: {subject} ({reason}).") and a question spliced into that
  // frame is ungrammatical in most languages. A prompt names its subject with a
  // `subject`; the prompt's own question text is never reused here.
  'cli.prompt.reason.noInput': 'prompts are disabled by {flag} / {envVar}',
  'cli.prompt.reason.noTty': 'no terminal available for prompts',
  'cli.prompt.subject.pass': 'pass {what}',
  'cli.prompt.subject.interactiveInput': 'interactive input',
  'cli.prompt.subject.passListName': 'pass a list name',
  'cli.prompt.subject.passEither': 'pass {first} or {second}',
  'cli.prompt.subject.passBoth': 'pass {first} and {second}',
  'cli.prompt.subject.noInteractiveEditor':
    'the interactive editor is unavailable — use the one-shot commands ({addCardCommand}, {removeCardCommand}, {setCardCommand}, {noteCommand}, {moveCommand}) to edit lists from scripts',
  'cli.prompt.subject.noHistoryEditor':
    'the interactive history editor is unavailable — use {flag} to print the change history from a script',
  'cli.prompt.subject.passCardOrId': 'pass a card name or {flag}',
  'cli.prompt.subject.listType': 'the kind of list to import into',
  'cli.prompt.subject.deckSection': 'the deck section to move into',
  'cli.prompt.subject.moveDestination': 'the list to move the cards into',
  'cli.prompt.subject.cardsToMove': 'a card to move, or a menu option',
  'cli.prompt.subject.syncPrintings':
    'whether to import the exact printings (pass {syncPrintingsFlag} or {noSyncPrintingsFlag})',
  'cli.prompt.subject.filterValue': 'a filter value',
  'cli.prompt.subject.exitChoice': 'a choice of what to do with the unsaved changes',
  'cli.prompt.subject.artChoice': "a choice of what to do with the card's custom art",
  'cli.prompt.subject.artUrl': 'an image URL',
  'cli.prompt.subject.artFile': 'an image file from the art directory',
  'cli.prompt.subject.listImageMode': "a choice of how the list's cover image is chosen",
  'cli.prompt.subject.listImageCard': 'a card from the list to use as its cover image',
  'cli.prompt.subject.sectionName': 'a name for the new deck section',
  'cli.prompt.subject.addSection': 'the deck section to add the card to',
  'cli.prompt.subject.targetSection': 'the section new cards should go to',
  'cli.prompt.subject.moveSection': 'the deck section to move the line into',
  'cli.prompt.subject.setFilter': 'the session set filter',
  'cli.prompt.subject.editAction': 'what to change on the card',
  'cli.prompt.subject.noteText': 'the note text',
  'cli.prompt.subject.tagsText': 'the tags',
  'cli.prompt.subject.categoriesText': 'the categories',
  'cli.prompt.subject.categoryChoice': 'a category',
  'cli.prompt.subject.categoryName': 'the new category name',
  'cli.prompt.subject.categoryOrderText': 'the category order',
  'cli.prompt.subject.sessionChange': 'a pending change to act on',
  'cli.prompt.subject.saveConflict': 'which version of an edited file to keep',
  'cli.prompt.subject.replaceChangedList': 'whether to replace a list that changed on disk',
  'cli.prompt.subject.changeAction': 'what to do with the pending change',
  'cli.prompt.subject.sessionCard': 'a card to add, or a menu option',
  'cli.prompt.subject.listToEdit': 'a list to edit',
  'cli.prompt.subject.newListName': 'a name for the new list',
  'cli.prompt.subject.addTarget': 'a list to add the card to',
  'cli.prompt.subject.printing': 'a printing of the card',
  'cli.prompt.subject.languageFallback': 'whether to add the card in another language',
  'cli.prompt.subject.finish': 'a finish',
  'cli.prompt.subject.condition': 'a condition',
  'cli.prompt.subject.language': 'a card language',
  'cli.prompt.subject.cardLabel': 'a label for the card',
  'cli.prompt.subject.defaultLabels': 'the default labels for cards added to the list',
  'cli.prompt.subject.wantedFinish': 'a preferred finish, or no preference',
  'cli.prompt.subject.specificity': 'whether to want a specific printing or any printing',
  'cli.prompt.subject.deckTags': 'the deck tags',
  'cli.prompt.subject.removeConfirm': 'confirmation to remove the card',

  // ── `prompts` library strings Ritual overrides ────────────────────────
  //
  // The library ships its own English for these and takes an override per
  // prompt; `ask()` supplies them so every prompt in the CLI speaks one
  // language. Key names (`{key}` / `{keys}`) stay English: they are what is
  // printed on the keys themselves.
  'cli.prompt.noMatches': 'no matches found',
  'cli.prompt.toggleOn': 'on',
  'cli.prompt.toggleOff': 'off',
  'cli.prompt.selectHint': 'Use the arrow keys. {key} to submit.',
  'cli.prompt.disabledChoice': 'This option is disabled',
  'cli.prompt.invalidValue': 'Please enter a valid value',
  'cli.prompt.confirmYes': 'yes',
  'cli.prompt.confirmNo': 'no',
  'cli.prompt.confirmKeys': '({yesKey}/{noKey})',
  'cli.prompt.instructions.heading': 'Instructions:',
  'cli.prompt.instructions.highlight': '{keys}: Highlight option',
  'cli.prompt.instructions.toggle': '{keys}: Toggle selection',
  'cli.prompt.instructions.toggleAll': '{keys}: Toggle all',
  'cli.prompt.instructions.filter': '{keys}: Filter choices',
  'cli.prompt.instructions.complete': '{keys}: Complete answer',

  // ── Card text (`card` and `scry` without --output json) ──────────────
  'cli.card.text.nameWithCost': '{name}  {manaCost}',
  'cli.card.text.printing': 'Printing: {printing} ({setName})',
  'cli.card.text.price': 'Price: {price} ({store})',
  'cli.scry.line': '{name} · {printing} · {typeLine} · {price}',

  'cli.menu.saveAndExit': 'Save and exit',
  'cli.menu.exitWithoutSaving': 'Exit without saving',
  'cli.menu.cancelKeepEditing': 'Cancel (keep editing)',
  'cli.menu.exit': 'Exit',
  'cli.menu.back': 'Back',
  'cli.menu.cancel': 'Cancel',
  'cli.menu.switchList': 'Switch List',
  'cli.menu.addExactCopy': 'Add Exact Copy ({name})',
  'cli.menu.addSimilarCopy': 'Add Similar Copy ({name}, choose new options)',
  'cli.menu.addNote': 'Add Note ({name})',
  'cli.menu.editPrevious': 'Edit Previous Card ({name})',
  'cli.menu.changeLastLanguage': 'Change Language ({name})',
  'cli.menu.cardLanguage': 'Card Language ({language})',
  'cli.menu.undoLastAdd': 'Undo Last Add ({name})',
  'cli.menu.undoLastEdit': 'Undo Last Edit ({label})',
  'cli.menu.configureFilters': 'Configure Session Filters',
  'cli.menu.collectorMode': 'Switch to Collector Number Mode',
  'cli.menu.nameMode': 'Switch to Name Mode',
  'cli.menu.editMode': 'Switch to Edit Mode (edit existing cards)',
  'cli.menu.addMode': 'Switch to Add Mode',
  'cli.menu.viewChanges': 'View Session Changes ({count})',
  'cli.menu.save': {
    $plural: 'count',
    one: 'Save {count} change (keep editing)',
    other: 'Save {count} changes (keep editing)',
  },
  'cli.menu.saveDirty': 'Save changes (keep editing)',
  'cli.menu.saveAll': 'Save all changes ({scope})',
  'cli.menu.saveAllScope': '{count} across {lists}',
  'cli.menu.saveCurrent': 'Save current list changes ({count})',
  'cli.menu.saveCurrentPlain': 'Save current list changes',

  // ── The interactive card session ──────────────────────────────────────
  //
  // Shared by the deck, collection, wanted, and unified `edit` sessions through
  // `CardSessionStrategy`, so this is the deepest interactive surface in the
  // CLI and one edit covers all four.
  'cli.session.loadingCards': 'Loading card database for autocomplete...',
  'cli.session.reloadingCards': 'Reloading card database with new filters...',
  'cli.session.loadedCards': 'Loaded {count} cards.',
  'cli.session.cacheEmpty': 'Card cache is empty.',
  'cli.session.preloadPrompt':
    'Ritual runs faster and hits rate limits less often if data is cached up front. Would you like to pre-cache Scryfall data for {scope}?',
  'cli.session.preloadScopeEnglish': 'all English MTG cards',
  'cli.session.preloadScopeAllLanguages':
    "all MTG cards in every language ({configKey} '{language}' needs the larger all_cards bulk)",
  'cli.session.preloadFailed': '\nFailed to preload all cards:',
  'cli.session.createdFile': 'Created new {label} file: {file}',
  'cli.session.usingFile': 'Using {label} file: {file}',
  'cli.session.loadingPrintings': 'Loading printings for collector number search...',
  'cli.session.loadedPrintings': 'Loaded {count} printings.',
  'cli.session.filtersUpdated': 'Session filters updated.',
  'cli.session.changesSaved': 'Changes saved.',
  'cli.session.multiListSave': 'A multi-list session must be saved one open list at a time.',
  'cli.session.changelogSaved': 'Changelog saved.',
  'cli.session.artSidecarUnreadable':
    "⚠️  A list's custom art was left as it is — it could not be read: {reason}",
  'cli.session.discardedAll': 'Discarded all unsaved changes.',
  'cli.session.exitingEditor': 'Exiting editor.',
  'cli.session.exitingManager': 'Exiting {manager}.',
  'cli.session.returningToLists': 'Returning to list selection.',
  'cli.session.cardNotFound': '❌ Card not found.',
  'cli.session.setFiltersActive':
    '(Note: Set filters are active: {sets}. The card might exist in a different set.)',
  'cli.session.addingSimilar': 'Adding a similar copy of {name}:',
  'cli.session.noteAdded': 'Note added to {name}: {note}',
  'cli.session.switchedToEdit':
    'Switched to edit mode. Pick an existing card to change or remove it.',
  'cli.session.switchedToAdd': 'Switched to add mode.',
  'cli.session.switchedToCollector':
    'Switched to collector number mode. Search by set code and/or collector number.',
  'cli.session.switchedToName': 'Switched to name mode.',
  'cli.session.editingCard': 'Editing: {name}',
  'cli.session.noChanges': 'No changes this session.',
  'cli.session.discardBlocked': 'Cannot discard this change yet — {reason}.',
  'cli.session.forceOptions': '{title} (Force Options)',
  'cli.session.collectorChoice': '{printing} — {name}',
  'cli.session.streakHint': ' ({count}x {name})',
  'cli.row.quantity': '{count}x {item}',

  // ── The interactive card session's prompts ────────────────────────────
  'cli.session.promptPickToEdit': 'Select a card to edit (type to search)',
  'cli.session.promptCardName': 'Enter card name to add{streak}',
  'cli.session.promptCollectorSearch': 'Enter set and/or collector # (e.g. MKM:123){streak}',
  'cli.session.promptNote': 'Enter note:',
  'cli.session.promptNoteEdit': 'Note (empty clears it):',
  'cli.session.promptTagsEdit': 'Tags (separated by spaces or commas; empty clears them):',
  'cli.session.promptCategoriesEdit':
    'Categories (comma-separated, first is primary; empty clears them):',
  'cli.session.promptCategoryRenameFrom': 'Which category should be renamed?',
  'cli.session.promptCategoryRenameTo': 'New name for "{category}":',
  'cli.session.promptCategoryOrder': 'Category order (comma-separated, first is shown first):',
  'cli.session.categoriesSidecarUnreadable':
    "The list's categories sidecar could not be read, so its categories were left unchanged: {reason}",
  'cli.session.categoriesPruned': 'Dropped categories for cards no longer in this list: {names}',
  'cli.session.promptEditEntry': 'Edit {entry}:',
  'cli.session.promptSetFilter': 'Filter by Set Codes (comma separated, e.g. "ECL, ECC"):',
  'cli.session.promptDefaultFinish': 'Default Finish:',
  'cli.session.promptDefaultCondition': 'Default Condition:',
  'cli.session.promptPickChange': {
    $plural: 'count',
    one: '{count} change this session — select one:',
    other: '{count} changes this session — select one:',
  },
  'cli.session.promptChangeAction': '{label}:',
  'cli.session.changeActionDetails': 'Edit This Card',
  'cli.session.changeActionLanguage': 'Change This Card’s Language',
  'cli.session.changeActionDiscard': 'Discard This Change',
  'cli.session.cardLanguageSet': 'Cards added from here on are {language} ({code}).',
  'cli.session.finishAlwaysPrompt': 'None (Always Prompt)',
  'cli.session.conditionAlwaysPrompt': 'None (Always Prompt)',
  'cli.session.conditionDontCare': "Don't Care",

  // ── The shared unsaved-changes exit menu ──────────────────────────────
  'cli.exitMenu.promptCounted': {
    $plural: 'count',
    one: 'You have {count} unsaved change:',
    other: 'You have {count} unsaved changes:',
  },
  'cli.exitMenu.prompt': 'You have unsaved changes:',

  // ── Import prompts ────────────────────────────────────────────────────
  'cli.import.promptListType': 'What kind of list is this?',

  // ── Sentences whose *verb* or *pronoun* agrees with a count ───────────
  //
  // A bare `domain.count.*` fragment is not enough for these: English inflects
  // the verb ("1 file was" / "2 files were") or swaps a pronoun ("add it" /
  // "add them"), and a language with more plural categories inflects more. The
  // whole sentence is therefore one message.
  'cli.addCard.matchCount': {
    $plural: 'count',
    one: '{shown} card matches that name.',
    other: '{shown} cards match that name.',
  },
  'cli.cleanup.unreadableFiles': {
    $plural: 'count',
    one: '{count} file could not be read and was skipped (see the warnings above).',
    other: '{count} files could not be read and were skipped (see the warnings above).',
  },
  'cli.cleanup.notSavedFiles': {
    $plural: 'count',
    one: '{count} file could not be saved and is as it was (see the warnings above).',
    other: '{count} files could not be saved and are as they were (see the warnings above).',
  },
  'cli.cleanup.decksNeedFormat': {
    $plural: 'count',
    one: '{count} deck still needs a format (run interactively to choose, or pass {flag} to leave as-is).',
    other:
      '{count} decks still need a format (run interactively to choose, or pass {flag} to leave as-is).',
  },
  'cli.resolveAmbiguity.needsDecision': {
    $plural: 'count',
    one: '{count} ambiguous removal needs a decision. {advice}',
    other: '{count} ambiguous removals need a decision. {advice}',
  },
  'cli.resolveAmbiguity.confirm': {
    $plural: 'count',
    one: '{count} removal is ambiguous. Resolve them one by one now?',
    other: '{count} removals are ambiguous. Resolve them one by one now?',
  },
  'cli.move.movedFewer': {
    $plural: 'count',
    one: 'Moved only {moved} of {count} requested copy.',
    other: 'Moved only {moved} of {count} requested copies.',
  },
  'cli.move.notEnoughCopies': {
    $plural: 'count',
    one: "Only {count} copy of '{name}' in {list} (requested {requested}).",
    other: "Only {count} copies of '{name}' in {list} (requested {requested}).",
  },
  'cli.scry.pageRange': {
    $plural: 'count',
    one: 'page 1',
    other: 'pages 1-{count}',
  },
  'cli.serve.priceSourcesUnderApi':
    '{priceSourcesFlag} has no effect under {apiFlag}: the live server offers the enabled {configKey}. Change {configKey} instead.',
  'cli.serve.buildFlagsIgnored': {
    $plural: 'count',
    one: '{flags} only applies when building; add {flag} to build the site before serving.',
    other: '{flags} only apply when building; add {flag} to build the site before serving.',
  },

  // ── Skill install/update summary ──────────────────────────────────────
  //
  // {counted} arrives pre-rendered from `domain.count.skills` or
  // `domain.count.agentSkills` — the caller chooses which noun it is talking
  // about, so the count and its noun still agree.
  'cli.skills.written': {
    $select: 'verb',
    installedTo: '✓ Installed {counted} to {dir}',
    installedIn: '✓ Installed {counted} in {dir}',
    updatedIn: '✓ Updated {counted} in {dir}',
  },
  'cli.skills.upToDate': '• {counted} already up to date',
  'cli.skills.skipped': '⊘ {counted} with local edits left untouched ({forceHint})',
  'cli.skills.absent': {
    $plural: 'count',
    one: '• {counted} not installed; use `{command}` to add it',
    other: '• {counted} not installed; use `{command}` to add them',
  },

  // ── Unreadable-line gate, shared by deck sync and collection sync ─────
  //
  // Two subjects, three sentences each, rather than one sentence with the noun
  // spliced in: the verb agrees with the count *and* the noun is grammatically
  // gendered in most target languages, which a `{subject}` parameter cannot
  // express. `UNREADABLE_MESSAGES` in `src/commands/sync-helpers.ts` picks the
  // set.
  'cli.sync.unreadableDecks': {
    $plural: 'count',
    one: '{count} deck contains lines Ritual cannot read.',
    other: '{count} decks contain lines Ritual cannot read.',
  },
  'cli.sync.unreadableCollectionLists': {
    $plural: 'count',
    one: '{count} collection list contains lines Ritual cannot read.',
    other: '{count} collection lists contain lines Ritual cannot read.',
  },
  'cli.sync.confirmDecks': {
    $plural: 'count',
    one: 'Sync {count} deck anyway, {cost}?',
    other: 'Sync {count} decks anyway, {cost}?',
  },
  'cli.sync.confirmCollectionLists': {
    $plural: 'count',
    one: 'Sync {count} collection list anyway, {cost}?',
    other: 'Sync {count} collection lists anyway, {cost}?',
  },
  'cli.sync.refuseDecks':
    'Confirmation required: pass {flag} to sync these decks non-interactively ({cost}), or fix the lines first.',
  'cli.sync.refuseCollectionLists':
    'Confirmation required: pass {flag} to sync these collection lists non-interactively ({cost}), or fix the lines first.',

  // ── unexpected failures (src/cli/unexpected-error.ts) ─────────────────
  'cli.unexpected.causedBy': 'Caused by: {trace}',
  'cli.unexpected.causeTruncated': '… (more causes not shown)',
  'cli.unexpected.reportBugWithDebug':
    'This looks like a bug in Ritual. Run the command again with {envVar}=1 for details, and please report it at {url}',
  'cli.unexpected.reportBug':
    'This looks like a bug in Ritual. Please report it at {url}, with the details above.',
} as const satisfies MessageCatalogShape
