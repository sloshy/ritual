/**
 * `cli.*` messages for one-shot card commands (add / remove / set / note / move) and the card-lookup surfaces.
 *
 * A fragment of the cli namespace, split out purely so the command surfaces can
 * be converted independently without contending for one file. Every key still
 * begins with `cli.`, and a translator sees one flat catalog.
 *
 * Two conventions run through this fragment:
 *
 * - **`$select` on a list type** rather than a `{type}` noun spliced into one
 *   sentence. The noun is gendered in most target languages, so the article and
 *   every agreeing word in the sentence changes with it.
 * - **`$select` on `mode`** (`done` / `preview`) rather than a spliced verb. A
 *   dry run reports what *would* happen, which is a different sentence — and in
 *   English it also carries the `[dry-run]` marker, which stays as-is.
 */

import type { MessageCatalogShape } from '../../types'

export const cliCardsMessages = {
  // ── Shared by every one-shot card command ─────────────────────────────
  'cli.cardOps.cancelled': 'Cancelled.',
  'cli.cardOps.pinNeedsBoth': '{setFlag} and {collectorNumberFlag} must be given together.',
  'cli.cardOps.tagFlagInvalid': '{reason} {flag} takes one or more tags separated by commas.',
  'cli.cardOps.tagFlagEmpty': '{flag} needs at least one tag.',
  'cli.cardOps.categoriesFlagInvalid':
    '{reason} {flag} takes one or more categories separated by commas.',
  'cli.cardOps.languageFlagInvalid':
    'Invalid language {value} for {flag}. Valid languages: {languages}',
  'cli.cardOps.categoriesFlagEmpty':
    '{flag} needs at least one category — use {noCategoriesFlag} to clear them.',
  'cli.cardOps.wantedNoCondition':
    'Wanted list entries do not track condition — {flag} applies to decks and collections only.',
  'cli.cardOps.labelsUnsupported': {
    $select: 'type',
    deck: 'Decks only carry these labels: {supported} — {labels} cannot be used there.',
    collection: 'Collections only carry these labels: {supported} — {labels} cannot be used there.',
    wanted: 'Wanted list entries do not carry labels — {flag} applies to decks and collections.',
  },
  'cli.cardOps.cardIdPositive': "{flag} must be a positive integer (got '{value}').",
  'cli.cardOps.quantityPositive': "{flag} must be a positive integer (got '{value}').",
  'cli.cardOps.invalidCondition':
    "Invalid condition '{value}'. Use one of: {choices}, or NONE to record no condition.",
  'cli.cardOps.oneTypeFlag': 'Specify only one of {deckFlag}, {collectionFlag}, or {wantedFlag}.',
  'cli.cardOps.noListFiles': 'No decks, collections, or wanted lists found. Create one first.',
  'cli.cardOps.noListFilesOfType': {
    $select: 'type',
    deck: 'No deck files found. Create one first.',
    collection: 'No collection files found. Create one first.',
    wanted: 'No wanted list files found. Create one first.',
  },
  'cli.cardOps.promptSelectList': 'Select a list:',
  'cli.cardOps.listChoice': '{name} — {type}',
  'cli.cardOps.promptSelectCard': 'Select a card:',
  'cli.cardOps.cardChoiceWithNote': '{entry} — note: "{note}"',
  'cli.cardOps.selectionOutOfRange': 'Selection out of range.',
  'cli.cardOps.typeLabel': {
    $select: 'type',
    deck: 'Deck',
    collection: 'Collection',
    wanted: 'Wanted list',
  },
  'cli.cardOps.listEmpty': {
    $select: 'type',
    deck: 'Deck is empty.',
    collection: 'Collection is empty.',
    wanted: 'Wanted list is empty.',
  },
  'cli.cardOps.noCardWithId': 'No card with id {id} found in {file}.',
  'cli.cardOps.noCardMatching': "No card matching '{name}' found in {file}.",
  'cli.cardOps.ambiguousCard':
    "Multiple cards match '{name}'. Pick one with {flag} or run interactively:\n{matches}",
  'cli.cardOps.matchLine': '  - {entry}',
  'cli.cardOps.andMore': '  ... and {count} more',
  'cli.cardOps.cardIdNameMismatch':
    "{flag} {cardId} is '{entryName}', which does not match '{requestedName}'. Pass one selector or the other.",
  'cli.cardOps.noCachedPrintingList':
    "The card cache holds no printing list for '{name}'. Run '{command}' to download it.",
  'cli.cardOps.verifyPrintingFailed': 'Failed to verify printing {printing}: {reason}. {advice}',
  'cli.cardOps.printingUnverified':
    "Could not verify printing {printing} of '{name}' with Scryfall. {advice}",
  'cli.cardOps.printingIsOther': "{printing} is '{actual}', not '{name}'.",
  'cli.cardOps.printingLookupFailed': "Failed to look up printings for '{name}': {reason}",
  'cli.cardOps.languageUnavailable':
    "Printing {printing} of '{name}' is not available in {language} ({code}). Available languages: {available}.",
  'cli.cardOps.noLanguageObject':
    "Scryfall has no {language} ({code}) object for printing {printing} of '{name}'.",
  'cli.cardOps.finishCarriedOver':
    '{reason} The entry already records {finish}; pass {flag} to record an available one.',
  'cli.cardOps.dryRunLine': '[dry-run] {line}',

  // ── Refused prompts (`--no-input`) ────────────────────────────────────
  //
  // Noun phrases, never questions: they are interpolated into the declarative
  // frame `errors.input.required`. See `src/no-input.ts`.
  'cli.prompt.subject.wantedAdd':
    'wanted-list adds are interactive by default — pass {nameOnlyFlag}, {specificFlag}, or {setFlag}/{collectorNumberFlag}',
  'cli.prompt.subject.fullCardName':
    "pass the full card name — '{name}' does not exactly match a cached card name, and the card picker cannot open",

  // ── add-card ──────────────────────────────────────────────────────────
  'cli.addCard.collectorNumberEmpty': 'Collector number cannot be empty.',
  'cli.addCard.cacheUnavailable': 'Card cache is not available.',
  'cli.addCard.wantedOnlyFlags':
    '{nameOnlyFlag} and {specificFlag} apply only to wanted list targets.',
  'cli.addCard.deckOnlyFlags': '{sectionFlag} and {commanderFlag} apply only to deck targets.',
  'cli.addCard.quantityDeckOnly':
    '{flag} applies only to deck targets (collection and wanted entries are one physical card per line).',
  'cli.addCard.changelogNotAList': "'{name}' is a changelog file and cannot be used as a list.",
  'cli.addCard.deckNotFound': "{message} To start a new deck, run '{command}'.",
  'cli.addCard.createAdvice': {
    $select: 'type',
    collection: '{message} To start a new collection with that name, add {flag}.',
    wanted: '{message} To start a new wanted list with that name, add {flag}.',
  },
  'cli.addCard.createNeedsType':
    "{createFlag} needs {collectionFlag} or {wantedFlag} (start a new deck with '{command}').",
  'cli.addCard.noExactMatch': "No exact match for '{name}'. {matches}",
  'cli.addCard.exactMatchFound': 'Exact match found: {name}',
  'cli.addCard.noCardsMatching': "No cards found matching '{name}'.",
  'cli.addCard.foundMatching': "Found {counted} matching '{name}'.",
  'cli.addCard.addedToDeck': {
    $select: 'mode',
    done: "Added '{card}' to {list} ({section})",
    preview: "Would add '{card}' to {list} ({section})",
  },
  'cli.addCard.addedLine': {
    $select: 'mode',
    done: 'Added to {list}: {line}',
    preview: 'Would add to {list}: {line}',
  },
  'cli.addCard.noPrintingSelected':
    "No printing selected for '{name}'. Pass {setFlag} and {collectorNumberFlag} to pin one.",
  'cli.addCard.noPrintingResolved':
    "Could not resolve a printing for '{name}'. Pass {setFlag} and {collectorNumberFlag}, or use {nameOnlyFlag}.",
  'cli.addCard.promptSpecificity': 'How specific for {name}?',
  'cli.addCard.specificityNameOnly': 'Name only (any copy)',
  'cli.addCard.specificityChoosePrinting': 'Choose specific printing',

  // ── remove-card ───────────────────────────────────────────────────────
  'cli.removeCard.quantityAllCopiesExclusive':
    '{quantityFlag} and {allCopiesFlag} are mutually exclusive.',
  'cli.removeCard.allCopiesDeckOnly': {
    $select: 'type',
    collection:
      '{allCopiesFlag} only applies to decks — each collection entry is one physical card. Remove other copies individually (disambiguate with {cardIdFlag}).',
    wanted:
      '{allCopiesFlag} only applies to decks — each wanted list entry is one physical card. Remove other copies individually (disambiguate with {cardIdFlag}).',
  },
  'cli.removeCard.quantityDeckOnly': {
    $select: 'type',
    collection:
      '{quantityFlag} only applies to decks — each collection entry is one physical card. Remove other copies individually (disambiguate with {cardIdFlag}).',
    wanted:
      '{quantityFlag} only applies to decks — each wanted list entry is one physical card. Remove other copies individually (disambiguate with {cardIdFlag}).',
  },
  'cli.removeCard.tooManyCopies': {
    $plural: 'count',
    one: "Cannot remove {count} copy of '{name}' — the deck has {available}.",
    other: "Cannot remove {count} copies of '{name}' — the deck has {available}.",
  },
  'cli.removeCard.removed': {
    $select: 'mode',
    done: 'Removed {count} x {entry} from {list} ({remaining} remaining)',
    preview: '[dry-run] Would remove {count} x {entry} from {list} ({remaining} remaining)',
  },

  // ── set-card ──────────────────────────────────────────────────────────
  'cli.setCard.labelWithNone': "{reason} Or pass 'none' to clear the override.",
  'cli.setCard.languageFlagInvalid':
    'Invalid language {value} for {flag} (en clears the token). Valid languages: {languages}',
  'cli.setCard.conditionCleared': 'condition → none (grade cleared)',
  'cli.setCard.conditionDefault':
    'condition → NM (written as an ungraded line — NM is the default)',
  'cli.setCard.conditionSet': 'condition → {condition}',
  'cli.setCard.languageCleared': 'language → en (token cleared — a bare line means English)',
  'cli.setCard.languageSet': 'language → {code} ({language})',
  'cli.setCard.finishCheckUnknownPrinting':
    "Note: could not verify finish '{finish}' for {entry} — {printing} is not a known printing of '{name}'.",
  'cli.setCard.finishCheckCacheMiss':
    "Note: could not verify finish '{finish}' for {entry} — the card cache holds no complete printing list for it. Run '{command}' to enable the check.",
  'cli.setCard.noChangeGiven':
    'Specify at least one change: {setFlag}/{collectorNumberFlag}, {finishFlag}, {conditionFlag}, {languageFlag}, {labelFlag}, {tagFlag}, {untagFlag}, {categoriesFlag}, {noCategoriesFlag}, {artFlag}, {sectionFlag}, {commanderFlag}, or {noCommanderFlag}.',
  'cli.setCard.tagBothWays':
    'A tag cannot be both added and removed in one run — given to both {tagFlag} and {untagFlag}: {tags}',
  'cli.setCard.artInvalid': "{reason}. Or pass 'none' to clear the custom art.",
  'cli.setCard.artFileMissing':
    "No image file at {path}. Custom art paths are relative to the art directory ({dir}) — move the image there, or point elsewhere with '{command}'.",
  'cli.setCard.artFileUnreadable': 'Could not read {path}: {reason}',
  'cli.setCard.artNotAFile': '{path} is not an image file.',
  'cli.setCard.artNeedsId':
    'Custom art is stored per card ID, and the line for {entry} carries no &N id.',
  'cli.setCard.artSidecarUnreadable':
    'Could not read the custom art already recorded for this list: {reason}',
  'cli.setCard.appliedArt': 'custom art → {art}',
  'cli.setCard.artCleared': 'custom art → none (cleared)',
  'cli.setCard.sectionDecksOnly': '{flag} only applies to decks.',
  'cli.setCard.commanderDecksOnly': '{commanderFlag}/{noCommanderFlag} only apply to decks.',
  'cli.setCard.languageUnverified':
    'Note: could not verify that {printing} exists in {language} ({code}) — Scryfall could not be reached{detail}. Recording it as asserted.',
  'cli.setCard.reasonSuffix': ': {reason}',
  'cli.setCard.appliedPrinting': 'printing → {printing}',
  'cli.setCard.appliedFinish': 'finish → {finish}',
  'cli.setCard.labelCleared': 'label → none (list default)',
  'cli.setCard.appliedLabel': 'label → {labels}',
  'cli.setCard.appliedTagsAdded': 'tags added → {tags}',
  'cli.setCard.appliedTagsRemoved': 'tags removed → {tags}',
  'cli.setCard.tagsAlreadyPresent': 'tags unchanged ({tags} already on the line)',
  'cli.setCard.tagsAlreadyAbsent': 'tags unchanged ({tags} not on the line)',
  'cli.setCard.appliedCategories': 'categories → {categories}',
  'cli.setCard.categoriesCleared': 'categories cleared',
  'cli.setCard.appliedSection': 'section → {section}',
  'cli.setCard.appliedCommander': 'commander',
  'cli.setCard.appliedNotCommander': 'not commander',
  'cli.setCard.updated': {
    $select: 'mode',
    done: 'Updated {entry} in {list}: {changes}',
    preview: '[dry-run] Would update {entry} in {list}: {changes}',
  },

  // ── note ──────────────────────────────────────────────────────────────
  'cli.note.set': {
    $select: 'mode',
    done: 'Set note on {name}{id} to "{note}"',
    preview: '[dry-run] Would set note on {name}{id} to "{note}"',
  },
  'cli.note.nothingToClear': {
    $select: 'mode',
    done: 'No note on {name}{id}; nothing to clear.',
    preview: '[dry-run] No note on {name}{id}; nothing to clear.',
  },
  'cli.note.cleared': {
    $select: 'mode',
    done: 'Cleared note on {name}{id}',
    preview: '[dry-run] Would clear note on {name}{id}',
  },
  'cli.note.promptReplace': 'Replace note (current: "{current}"):',
  'cli.note.promptText': 'Note text:',
  'cli.note.emptyNote': 'Note text cannot be empty. Use {flag} to remove a note.',

  // ── set-list-image ────────────────────────────────────────────────────
  'cli.setListImage.set': {
    $select: 'mode',
    card: "{type} '{list}': cover image is now the card {value}",
    file: "{type} '{list}': cover image is now the art file {value}",
    url: "{type} '{list}': cover image is now {value}",
  },
  'cli.setListImage.setPreview': {
    $select: 'mode',
    card: "[dry-run] {type} '{list}': cover image would become the card {value}",
    file: "[dry-run] {type} '{list}': cover image would become the art file {value}",
    url: "[dry-run] {type} '{list}': cover image would become {value}",
  },
  'cli.setListImage.cleared':
    "{type} '{list}': cover image cleared; the built-in choice applies again",
  'cli.setListImage.clearedPreview': "[dry-run] {type} '{list}': cover image would be cleared",
  'cli.setListImage.invalid': 'Cover image unchanged — {reason}.',
  'cli.setListImage.noCards': "{type} '{list}' has no cards to use as a cover image.",
  'cli.setListImage.current': {
    $select: 'mode',
    default: 'not set',
    card: 'the card {value}',
    file: 'the art file {value}',
    url: '{value}',
  },
  'cli.setListImage.modePrompt': "{type} '{list}' — cover image (currently {current}):",
  'cli.setListImage.modeDefault': "Use Ritual's Own Choice",
  'cli.setListImage.modeCard': 'Pick a Card from This List',
  'cli.setListImage.cardPrompt': 'Which card should the cover image show?',

  // ── card ──────────────────────────────────────────────────────────────
  'cli.card.stdinOrFile': 'Use either {stdinFlag} or {fromFileFlag}, not both.',
  'cli.card.readFailed': "Could not read file '{file}': {reason}",
  'cli.card.nameRequired':
    'Provide a card name argument or use {stdinFlag}/{fromFileFlag} for batch input.',
  'cli.card.fetchFailed': "Failed to fetch card '{name}': {reason}",
  'cli.card.notFound': "Card '{name}' not found.",
  'cli.card.notFoundHint':
    'Check the spelling, or re-run with {flag} to match a partial or misspelled name.',

  // ── scry ──────────────────────────────────────────────────────────────
  'cli.scry.pagesWithRandom': '{pagesFlag} cannot be used with {randomFlag}.',
  'cli.scry.csvWithRandom': '{outputCsvFlag} cannot be used with {randomFlag}.',
  'cli.scry.countNeedsRandom': '{countFlag} requires {randomFlag}.',
  'cli.scry.queryRequired': 'A search query is required unless {flag} is given.',
  'cli.scry.fieldsWithCsv': '{fieldsFlag} cannot be used with {outputCsvFlag}.',
  'cli.scry.pageFetchFailed': 'Error fetching page {page}: {reason}',
  'cli.scry.noResults': 'No results found.',
  'cli.scry.promptNextPage': 'Page {page} displayed. Fetch next page?',
  'cli.scry.truncatedUnknown': 'More results remain (fetched {pages}); use {flag} for more.',
  'cli.scry.truncated': 'Fetched {fetched} of {total} results ({pages}); use {flag} for more.',
  'cli.scry.randomFailed': 'Failed to fetch random card: {reason}',
  'cli.scry.randomNotFound': 'No card found for the supplied random filter.',
  'cli.scry.pagesPositive': 'Pages must be a positive integer.',
  'cli.scry.pagesTooLarge': 'Pages must be at most {max}.',
  'cli.scry.countPositive': 'Count must be a positive integer.',
  'cli.scry.countTooLarge': 'Count must be at most {max}.',

  // ── diff ──────────────────────────────────────────────────────────────
  // ── where ─────────────────────────────────────────────────────────────
  'cli.where.nameEmpty': "Card name '{name}' has no letters or digits to match.",
  'cli.where.notFound': "No list holds a card named '{name}'.",
  'cli.where.suggestionsHeading': 'Cards in your lists whose names contain those words:',
  'cli.where.suggestionLine': '  - {name}',
  'cli.where.fuzzyHint': 'Re-run with {flag} to list every one of them.',
  'cli.where.columnQuantity': 'Qty',
  'cli.where.columnCard': 'Card',
  'cli.where.columnType': 'Type',
  'cli.where.columnList': 'List',
  'cli.where.columnSection': 'Section',
  'cli.where.columnPrinting': 'Printing',
  'cli.where.noPrinting': 'no printing',

  'cli.diff.invalidMode': "Invalid mode '{value}'. Use 'name' or 'printing'.",
  'cli.diff.identical': 'Lists are identical by {by}.',
  'cli.diff.noPrinting': 'no printing',
  'cli.diff.bucket': '{printing} x{count}',
  'cli.diff.breakdown': '{name} ({buckets})',
  'cli.diff.onlyInHeading': 'Only in {list} ({count})',
  'cli.diff.quantityHeading': 'Different quantities ({count})',
  'cli.diff.onlyLine': '  {quantity} {card}',
  'cli.diff.mismatchLine': '  {card}: {aQuantity} in {aList}, {bQuantity} in {bList}',
  'cli.diff.warningLine': '⚠️  {warning}',

  // ── move ──────────────────────────────────────────────────────────────
  'cli.move.indexWarning': 'Warning: {warning}',
  'cli.move.menuViewPending': '📋 View Pending Changes',
  'cli.move.menuViewPendingCount': '📋 View Pending Changes ({count})',
  'cli.move.menuFilters': '⚙️  Configure Session Filters',
  'cli.move.menuBatch': '🧺 Batch Mode — select many cards at once',
  'cli.move.menuExit': '🚪 Exit',
  'cli.move.toRequiresFrom': '{toFlag} requires {fromFlag}. Pass both to script a move.',
  'cli.move.scriptedNeedsBoth':
    'Scripted moves need both {fromFlag} and {toFlag}. Run `{command}` without card arguments for the interactive session.',
  'cli.move.loadingLists': 'Loading all lists...',
  'cli.move.noLists': 'No list files found. Create a deck, collection, or wanted list first.',
  'cli.move.sourceNotLoaded': 'Source list not found among loaded lists.',
  'cli.move.loadingCards': 'Loading cards...',
  'cli.move.noCards': 'No cards found in any list.',
  'cli.move.sourceFilter': 'Source filter: {list} (widen it under Session Filters).',
  'cli.move.ready': 'Ready. {cards} across {lists}.',
  'cli.move.promptSearch': 'Search for a card to move, or choose an option:',
  'cli.move.selectorRequired': 'Provide a card name or {flag} to select the card to move.',
  'cli.move.sameList': 'Source and destination are the same list.',
  'cli.move.toSectionEmpty': '{flag} cannot be empty.',
  'cli.move.toSectionDeckOnly': '{flag} requires a deck destination.',
  'cli.move.listNotLoaded': 'A resolved list could not be loaded.',
  'cli.move.noteDroppedWarning':
    'Warning: note on "{name}"{id} was dropped (merged onto an existing line): {note}',
  'cli.move.noteDroppedLine':
    '  ⚠ Note on "{name}"{id} was dropped (merged onto an existing line): {note}',
  'cli.move.noCardWithId': 'No card with id {id} found in {list}.',
  'cli.move.noCardMatching': "No card matching '{name}' found in {list}.",
  'cli.move.noCopiesMatching': "No copies of '{name}' matching {criteria} found in {list}.",
  'cli.move.multiplePrintings':
    'Multiple printings match in {list}. Narrow with {setFlag}, {collectorNumberFlag}, {finishFlag}, or {cardIdFlag}:\n{matches}',
  'cli.move.criteriaSet': 'set {set}',
  'cli.move.criteriaCollectorNumber': 'collector number {value}',
  'cli.move.criteriaFinish': 'finish {finish}',
  'cli.move.printingNeedsBoth':
    "'{name}' has no printing; pass both {setFlag} and {collectorNumberFlag} to assign one for the collection destination.",
  'cli.move.printingsUnknown':
    "No printings of '{name}' are known from the card cache, so its printing can't be determined. Pass {setFlag} and {collectorNumberFlag} to assign one for the collection destination, or run '{command}'.",
  'cli.move.multipleCardPrintings':
    "'{name}' has multiple printings. Pick one with {setFlag} and {collectorNumberFlag}:\n{printings}",
  'cli.move.printingLine': '  - {setName} ({printing})',
  'cli.move.moved': 'Moved {count} x {card} from {from} to {to}',
  'cli.move.noPending': 'No pending moves.',
  'cli.move.saving': {
    $plural: 'count',
    one: 'Saving {count} move...',
    other: 'Saving {count} moves...',
  },
  'cli.move.doneMoved': {
    $plural: 'count',
    one: 'Done. Moved {count} card.',
    other: 'Done. Moved {count} cards.',
  },
  'cli.move.pendingHeading': 'Pending moves ({count}):',
  'cli.move.pendingLine': '  {card}: {from} → {to}',
  'cli.move.noDestinations':
    'No valid destinations available. Configure destinations in session filters.',
  'cli.move.promptDestination': 'Move "{name}" to:',
  'cli.move.needsPrinting':
    '"{name}" has no printing info. Resolve printing for collection destination.',
  'cli.move.printingCancelled': 'Printing selection cancelled.',
  'cli.move.noPrintingsFound': 'No printings found for "{name}"; cannot move it to a collection.',
  'cli.move.queued': '  ✓ Queued: {card} → {list}',
  'cli.move.sectionPrompt': 'Section in {list}:',
  'cli.move.sectionNew': '➕ New section…',
  'cli.move.sectionNewPrompt': 'New section name:',
  'cli.move.batchNoSources': 'No lists selected to view. Leaving batch mode.',
  'cli.move.batchNoCards': 'No cards left to move in the selected lists. Leaving batch mode.',
  'cli.move.batchPrompt': 'Select cards to move ({count} selected), or choose an option:',
  'cli.move.batchDone': {
    $plural: 'count',
    one: '✅ Done selecting ({count} card)',
    other: '✅ Done selecting ({count} cards)',
  },
  'cli.move.batchSelectAll': '☐ Select all',
  'cli.move.batchDeselectAll': '☑ Deselect all',
  'cli.move.batchSelectAllFrom': '☑ Select all from…',
  'cli.move.batchExit': '⬅ Exit batch mode',
  'cli.move.batchNoneSelected': 'No cards selected yet. Pick at least one card to move.',
  'cli.move.batchSelectFromPrompt': 'Select every card from which lists?',
  'cli.move.batchAllSelectedLists': '★ All selected lists',
  'cli.move.batchContinue': '→ Continue',
  'cli.move.batchNoListsPicked': 'No lists picked. Choose a list, or “All selected lists”.',
  'cli.move.batchDestination': {
    $plural: 'count',
    one: 'Move {count} selected card to:',
    other: 'Move {count} selected cards to:',
  },
  'cli.move.batchQueued': {
    $plural: 'count',
    one: '  ✓ Queued {count} card → {list}',
    other: '  ✓ Queued {count} cards → {list}',
  },
  'cli.move.batchSkippedSameList': {
    $plural: 'count',
    one: '  ⚠ Skipped {count} card already in that list.',
    other: '  ⚠ Skipped {count} cards already in that list.',
  },
  'cli.move.batchSkippedPrinting': {
    $plural: 'count',
    one: '  ⚠ Skipped {count} card with no resolved printing.',
    other: '  ⚠ Skipped {count} cards with no resolved printing.',
  },
  'cli.move.batchAbandoned': {
    $plural: 'count',
    one: '  ⚠ Cancelled — {count} card was left unqueued.',
    other: '  ⚠ Cancelled — {count} cards were left unqueued.',
  },
  'cli.move.filtersPrompt': 'Session Filters:',
  'cli.move.configureSources': 'Configure Sources (which lists to move cards FROM)',
  'cli.move.configureDestinations': 'Configure Destinations (which lists to move cards TO)',
  'cli.move.back': '← Back',
  'cli.move.done': '← Done',
  'cli.move.toggleListsPrompt': {
    $select: 'direction',
    from: 'Move FROM — Toggle Lists:',
    to: 'Move TO — Toggle Lists:',
    batch: 'Batch Mode — Toggle Lists to View:',
  },
  'cli.move.toggleGroupDecks': '[{state}] Decks ({enabled}/{total})',
  'cli.move.toggleGroupCollections': '[{state}] Collections ({enabled}/{total})',
  'cli.move.toggleGroupWanted': '[{state}] Wanted Lists ({enabled}/{total})',
  'cli.move.toggleAllOn': '── Toggle All ON ──',
  'cli.move.toggleAllOff': '── Toggle All OFF ──',
  'cli.move.toggleItem': '[{state}] {name}',
  'cli.move.categoryPrompt': '{category}:',
  'cli.move.keepOneDestination': 'At least one destination must remain enabled.',
  'cli.move.listUnreadable':
    '{file}: could not be read or parsed; its cards are missing from the index.',
  'cli.move.listWarning': '{file}: {warning}',
  'cli.move.frontMatterUnreadable':
    '{file}: its front matter could not be read, so its default labels are left out ({error}).',
  // ── List lifecycle: new / rename / delete ─────────────────────────────
  'cli.new.formatDecksOnly': '{flag} only applies to decks.',
  'cli.new.created': {
    $select: 'type',
    deck: 'Created deck: {file}',
    collection: 'Created collection: {file}',
    wanted: 'Created wanted list: {file}',
  },
  'cli.rename.renamed': {
    $select: 'type',
    deck: "Renamed deck '{oldName}' to '{name}' ({file})",
    collection: "Renamed collection '{oldName}' to '{name}' ({file})",
    wanted: "Renamed wanted list '{oldName}' to '{name}' ({file})",
  },
  'cli.delete.deleted': {
    $select: 'type',
    deck: "Deleted deck '{name}'; its files are in {trash}",
    collection: "Deleted collection '{name}'; its files are in {trash}",
    wanted: "Deleted wanted list '{name}'; its files are in {trash}",
  },
  'cli.delete.notice': {
    $select: 'type',
    deck: "About to delete deck '{name}' ({file}) and its sidecar files.",
    collection: "About to delete collection '{name}' ({file}) and its sidecar files.",
    wanted: "About to delete wanted list '{name}' ({file}) and its sidecar files.",
  },
  'cli.delete.promptConfirm': "Type '{name}' to confirm:",

  // ── lists / list-all-cards ────────────────────────────────────────────
  'cli.lists.empty': '(no lists)',
  'cli.lists.columnType': 'Type',
  'cli.lists.columnName': 'Name',
  'cli.lists.columnFile': 'File',
  'cli.lists.columnEntries': 'Entries',
  'cli.lists.columnCards': 'Cards',
  'cli.lists.columnValue': 'Value',
  'cli.lists.allLists': 'All lists',
  'cli.lists.totalsLine': '{label}: {totals}',
  'cli.lists.totalsLists': { $plural: 'count', one: '{count} list', other: '{count} lists' },
  'cli.lists.totalsEntries': { $plural: 'count', one: '{count} entry', other: '{count} entries' },
  'cli.lists.totalsCards': { $plural: 'count', one: '{count} card', other: '{count} cards' },
  'cli.lists.totalsDistinct': {
    $plural: 'count',
    one: '{count} distinct card',
    other: '{count} distinct cards',
  },
  'cli.lists.needsSummary': 'These only apply to a summary, so they need {summary}: {given}',
  'cli.lists.directionConflict': 'Give {ascending} or {descending}, not both.',
  'cli.listAllCards.warning': 'warning: {warning}',
  'cli.listAllCards.skipped': 'warning: skipped {file}: {reason}',
  'cli.listAllCards.wrote': 'Wrote {count} cards to {target}',
  'cli.listAllCards.writeFailed': 'Failed to write {file}: {reason}',

  // ── metadata ──────────────────────────────────────────────────────────
  'cli.metadata.rejectedLastSynced': 'lastSynced is stamped by deck sync and cannot be edited.',
  'cli.metadata.unknownField': {
    $select: 'type',
    deck: "Unknown metadata field '{property}'. Accepted fields for a deck: {keys}.",
    collection: "Unknown metadata field '{property}'. Accepted fields for a collection: {keys}.",
    wanted: "Unknown metadata field '{property}'. Accepted fields for a wanted list: {keys}.",
  },
  'cli.metadata.useSetListImage':
    "A list's cover image is a mapping, not a scalar; set it with {command}.",
  'cli.metadata.frontMatterUnreadable': {
    $select: 'reason',
    notAMapping: "The file's front matter is not a key/value mapping. Fix the block by hand first.",
    invalidYaml: "The file's front matter could not be read as YAML. Fix the block by hand first.",
  },
  'cli.metadata.storedLabelsInvalid': "The stored 'labels' value is invalid: {reason}",
  'cli.metadata.storedDescriptionInvalid': "The stored 'description' value is invalid: {reason}",
  'cli.metadata.arrayOnly': {
    $select: 'type',
    deck: "{addFlag}/{removeFlag} apply to array properties (a deck's: tags).",
    collection: "{addFlag}/{removeFlag} apply to array properties (a collection's: labels).",
    wanted: '{addFlag}/{removeFlag} apply to array properties; a wanted list has none.',
  },
  'cli.metadata.singleValue': '{property} takes exactly one value.',
  'cli.metadata.invalidLabel': "Invalid label '{value}'. Use one of: {choices}.",
  'cli.metadata.noLabels': 'No labels given. To clear the default, use {command}.',
  'cli.metadata.set': {
    $select: 'type',
    deck: "Set {property} = {value} on deck '{list}'",
    collection: "Set {property} = {value} on collection '{list}'",
    wanted: "Set {property} = {value} on wanted list '{list}'",
  },
  'cli.metadata.cleared': {
    $select: 'type',
    deck: "Cleared {property} on deck '{list}'",
    collection: "Cleared {property} on collection '{list}'",
    wanted: "Cleared {property} on wanted list '{list}'",
  },
  'cli.metadata.unset': {
    $select: 'type',
    deck: "Unset {property} on deck '{list}'",
    collection: "Unset {property} on collection '{list}'",
    wanted: "Unset {property} on wanted list '{list}'",
  },
  'cli.metadata.notSet': {
    $select: 'type',
    deck: '"{property}" is not set on deck \'{list}\'.',
    collection: '"{property}" is not set on collection \'{list}\'.',
    wanted: '"{property}" is not set on wanted list \'{list}\'.',
  },
  'cli.metadata.row': '{key} = {value}',
  'cli.metadata.rowUnset': '{key} = (unset)',

  // ── categories ────────────────────────────────────────────────────────
  'cli.categories.none': 'No categories in {list}.',
  'cli.categories.vocabularyLine': {
    $plural: 'count',
    one: '{index}. {category} ({count} card)',
    other: '{index}. {category} ({count} cards)',
  },
  'cli.categories.cardLine': '{name}: {categories}',
  'cli.categories.staleNotChecked':
    'The list has lines this could not read, so entries for cards it did not see are not reported as stale.',
  'cli.categories.staleNames':
    'Categories are recorded for cards this list no longer holds: {names}. They are kept until the list is saved or cleaned up.',
  'cli.categories.renamed': {
    $select: 'mode',
    done: 'Renamed category "{from}" to "{to}" in {list}.',
    preview: '[dry-run] Would rename category "{from}" to "{to}" in {list}.',
  },
  'cli.categories.reordered': {
    $select: 'mode',
    done: 'Category order in {list}: {order}',
    preview: '[dry-run] Would set the category order in {list} to: {order}',
  },
  'cli.categories.removedDone': {
    $plural: 'count',
    one: 'Removed category "{category}" from {list} ({count} card updated).',
    other: 'Removed category "{category}" from {list} ({count} cards updated).',
  },
  'cli.categories.removedPreview': {
    $plural: 'count',
    one: '[dry-run] Would remove category "{category}" from {list} ({count} card updated).',
    other: '[dry-run] Would remove category "{category}" from {list} ({count} cards updated).',
  },
  'cli.categories.unknown': 'No category named "{category}" in {list}.',
  'cli.categories.orderEmpty': '{command} takes one or more categories separated by commas.',
  'cli.categories.nameInvalid':
    '{reason} A category is plain text without commas or control characters.',
  'cli.categories.sidecarUnreadable': "The list's categories sidecar could not be read: {reason}",
  'cli.categories.menuRename': 'Rename Category…',
  'cli.categories.menuReorder': 'Reorder Categories…',

  // ── cleanup ───────────────────────────────────────────────────────────
  'cli.cleanup.couldNotRead': 'could not be read: {reason}',
  'cli.cleanup.skipped': 'skipped: fix the file and rerun cleanup',
  'cli.cleanup.renameTaken':
    "not renamed to '{file}': '{name}' ('{otherFile}') already goes by this list's title; give one of the two a new title with `{command}`",
  'cli.cleanup.renameFailed': "not renamed to '{file}': {reason}",
  'cli.cleanup.sharedTitle':
    "shares the title '{name}' with {others}; give all but one of them a new title with `{command}`",
  'cli.cleanup.notRewritten': 'not rewritten: fix the lines above and rerun cleanup',
  'cli.cleanup.categoriesNotPruned':
    'categories not pruned: the parse skipped lines, so a card still in the file could look gone',
  'cli.cleanup.actionFormatSet': 'format set to {format}',
  'cli.cleanup.actionRenamed': "renamed to '{file}'",
  'cli.cleanup.actionRewritten': 'rewritten in canonical form',
  'cli.cleanup.actionCategoriesRewritten': 'categories sidecar rewritten in canonical form',
  'cli.cleanup.cardNamesFolded': {
    $plural: 'count',
    one: 'folded {count} repeated-face card name onto the card it prints: {names}',
    other: 'folded {count} repeated-face card names onto the cards they print: {names}',
  },
  'cli.cleanup.linesCombined': {
    $plural: 'count',
    one: 'combined {count} identical deck line into the line above it: {names}',
    other: 'combined {count} identical deck lines into the lines above them: {names}',
  },
  'cli.cleanup.linesNotCombined': 'identical deck lines not combined: {reason}',
  'cli.cleanup.categoriesPruned': {
    $plural: 'count',
    one: 'pruned {count} category assignment for a card no longer in the list: {names}',
    other: 'pruned {count} category assignments for cards no longer in the list: {names}',
  },
  'cli.cleanup.actionNeedsFormat': 'needs a format',
  'cli.cleanup.actionFormatSkipped': 'format skipped',
  'cli.cleanup.actionNoFormat': 'left without a format',
  'cli.cleanup.signalCommandZone':
    "Deck '{name}' has no format — a commander was detected, so command-zone formats are listed first.",
  'cli.cleanup.signalConstructed':
    "Deck '{name}' has no format — {count} cards with no commander, so 60-card constructed formats are listed first.",
  'cli.cleanup.signalLimited':
    "Deck '{name}' has no format — {count} cards with no commander suggests Limited (sealed or draft).",
  'cli.cleanup.signalNone': "Deck '{name}' has no format.",
  'cli.cleanup.formatlessDecks': {
    $plural: 'count',
    one: '{count} deck has no format and prompts are unavailable ({names}). Re-run with {flag} to leave it untouched, or run interactively to choose formats.',
    other:
      '{count} decks have no format and prompts are unavailable ({names}). Re-run with {flag} to leave them untouched, or run interactively to choose formats.',
  },
  'cli.cleanup.fileLine': '{file}: {actions}',
  'cli.cleanup.fileWarning': '{file}: warning: {warning}',
  'cli.cleanup.checkLine': '[check] {line}',
  'cli.cleanup.noListFiles': 'No list files found.',
  'cli.cleanup.allClean': 'Checked {counted}; everything is already clean.',
  'cli.cleanup.summary': {
    $select: 'mode',
    done: 'Cleaned up {changed} of {counted}.',
    preview: 'Would clean up {changed} of {counted}.',
  },

  // ── get-primer ────────────────────────────────────────────────────────
  'cli.getPrimer.userAgentRequired':
    'Error: Moxfield URL sources require a unique Moxfield-approved user agent string. Set {envVar} or pass {flag}.',
  'cli.getPrimer.noPrimerFetched': 'No primer found for this deck.',
  'cli.getPrimer.readFailed': "Failed to read deck file '{file}':",
  'cli.getPrimer.noPrimer': "Deck '{name}' has no primer ({file} sidecar).",

  // ── Ambiguous collection-sync removals ────────────────────────────────
  'cli.resolveAmbiguity.priorityAdvice':
    'Pass {flag} (repeatable, in priority order) to say which lists may lose copies, or run in a terminal to resolve them one by one.',
  'cli.resolveAmbiguity.leftUnresolved': '{counted} left unresolved. {advice}',
  'cli.resolveAmbiguity.copiesLiveIn': '{card}: {count} to remove — copies live in {lists}.',
  'cli.resolveAmbiguity.promptWhichList': 'Which list lost {card}? (copy {copy} of {total})',
  'cli.resolveAmbiguity.listChoice': '{name} ({left} left)',
  'cli.resolveAmbiguity.cancelledAfter': 'Cancelled after {done} of {total} copies of {card}.',
} as const satisfies MessageCatalogShape
