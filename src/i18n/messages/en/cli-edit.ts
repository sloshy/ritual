/**
 * `cli.*` messages for the interactive editors — the unified `edit` session, list lifecycle, history, and cleanup.
 *
 * A fragment of the cli namespace, split out purely so the command surfaces can
 * be converted independently without contending for one file. Every key still
 * begins with `cli.`, and a translator sees one flat catalog.
 *
 * Two conventions run through this fragment:
 *
 * - **Icons and markers stay in the code.** `🗑️`, `➕`, `← `, `+ ` and the
 *   indentation of printed blocks are layout, not wording, so they are neither
 *   translatable nor counted against a `maxLen` budget.
 * - **A list type is a `$select`, never a spliced noun.** `deck` /
 *   `collection` / `wanted list` are gendered in most target languages, so a
 *   sentence naming one is written out per type rather than interpolating the
 *   noun into a shared frame (the same reasoning as
 *   `errors.resolveList.noListsOfType`).
 */

import type { MessageCatalogShape } from '../../types'

export const cliEditMessages = {
  // ── Session manager names ─────────────────────────────────────────────
  //
  // Spliced into `cli.session.exitingManager` ("Exiting {manager}.") by the
  // shared card-session engine, one per strategy.
  'cli.manager.deck': 'deck manager',
  'cli.manager.collection': 'collection manager',
  'cli.manager.wanted': 'wanted list manager',
  'cli.manager.editor': 'editor',

  // ── Row decorations shared by every picker ────────────────────────────
  'cli.edit.current': '{label} (current)',
  'cli.edit.new': '{label} (new)',

  // ── The bare list-type noun ───────────────────────────────────────────
  //
  // Spliced into `cli.session.createdFile` / `cli.session.usingFile` by
  // `ensureListFile`, which is why this is a bare noun rather than a sentence.
  'cli.edit.listNoun': {
    $select: 'type',
    deck: 'deck',
    collection: 'collection',
    wanted: 'wanted list',
  },

  // ── The unified `edit` command ────────────────────────────────────────
  'cli.edit.promptSelectList': 'Select a list to edit',
  'cli.edit.promptNewListName': {
    $select: 'type',
    deck: 'Enter name for new deck:',
    collection: 'Enter name for new collection:',
    wanted: 'Enter name for new wanted list:',
  },
  'cli.edit.nameEmpty': 'Name cannot be empty',
  'cli.edit.badgeNew': 'new',
  'cli.edit.badgedList': '{title} — {badges}',
  'cli.edit.badgeUnsaved': {
    $plural: 'count',
    one: '{count} unsaved change',
    other: '{count} unsaved changes',
  },
  'cli.edit.listFileExists': {
    $select: 'type',
    deck: 'A deck already exists at {file}.',
    collection: 'A collection already exists at {file}.',
    wanted: 'A wanted list already exists at {file}.',
  },
  'cli.edit.pendingCollision': {
    $select: 'type',
    deck: "A deck named '{name}' is already open in this session (it matches '{query}' under list-name folding).",
    collection:
      "A collection named '{name}' is already open in this session (it matches '{query}' under list-name folding).",
    wanted:
      "A wanted list named '{name}' is already open in this session (it matches '{query}' under list-name folding).",
  },
  'cli.edit.createdList': {
    $select: 'type',
    deck: 'Created deck "{name}" (saved when you save the editor).',
    collection: 'Created collection "{name}" (saved when you save the editor).',
    wanted: 'Created wanted list "{name}" (saved when you save the editor).',
  },
  'cli.edit.creatingList': {
    $select: 'type',
    deck: 'Creating deck "{name}"...',
    collection: 'Creating collection "{name}"...',
    wanted: 'Creating wanted list "{name}"...',
  },
  'cli.edit.savingList': {
    $select: 'type',
    deck: 'Saving deck "{name}"...',
    collection: 'Saving collection "{name}"...',
    wanted: 'Saving wanted list "{name}"...',
  },
  'cli.edit.openingLists': {
    $plural: 'count',
    one: 'Opening {count} list...',
    other: 'Opening {count} lists...',
  },
  'cli.edit.creationChange': {
    $select: 'type',
    deck: 'Created this deck',
    collection: 'Created this collection',
    wanted: 'Created this wanted list',
  },
  'cli.edit.discardCardChangesFirst': {
    $select: 'type',
    deck: "discard this deck's {changes} first",
    collection: "discard this collection's {changes} first",
    wanted: "discard this wanted list's {changes} first",
  },
  'cli.edit.cardChangeCount': {
    $plural: 'count',
    one: '{count} card change',
    other: '{count} card changes',
  },
  'cli.edit.discardInboundMovesFirst': {
    $select: 'type',
    deck: 'discard the {moves} into this deck first',
    collection: 'discard the {moves} into this collection first',
    wanted: 'discard the {moves} into this wanted list first',
  },
  'cli.edit.pendingMoveCount': {
    $plural: 'count',
    one: '{count} pending move',
    other: '{count} pending moves',
  },
  'cli.edit.discardedList': {
    $select: 'type',
    deck: 'Discarded deck "{name}".',
    collection: 'Discarded collection "{name}".',
    wanted: 'Discarded wanted list "{name}".',
  },

  // ── The multi-list scopes ─────────────────────────────────────────────
  'cli.scope.allLists': 'All Lists',
  'cli.scope.allOfType': {
    $select: 'type',
    deck: 'All Decks',
    collection: 'All Collections',
    wanted: 'All Wanted Lists',
  },
  'cli.edit.promptAddTarget': 'Add to which list?',
  'cli.edit.noListSelected': 'No list selected. Skipping.',

  // ── Session changes and the edit-mode undo stack ──────────────────────
  'cli.edit.sessionAdd': 'Added {label}',
  'cli.edit.undoBlockedGone': 'the change no longer exists',
  'cli.edit.undoBlockedNewer': 'discard the newer "{label}" first',
  'cli.edit.cannotDiscardYet': 'Cannot discard "{label}" yet — {reason}.',
  'cli.edit.undid': 'Undid {label}.',
  'cli.edit.undoHistoryCleared': '(Edit undo history cleared by the discard.)',

  // ── What an edit-mode operation is called ─────────────────────────────
  //
  // Short noun phrases, not sentences: each is spliced into `cli.edit.undid`,
  // `cli.edit.cannotDiscardYet` and the Undo Last Edit menu row, so it has to
  // read as the *object* of "Undo …" rather than as a statement of its own.
  'cli.editLabel.printing': 'printing on {name}',
  'cli.editLabel.finish': 'finish on {name}',
  'cli.editLabel.condition': 'condition on {name}',
  'cli.editLabel.language': 'language on {name}',
  'cli.editLabel.labels': 'labels on {name}',
  'cli.editLabel.tags': 'tags on {name}',
  'cli.editLabel.categories': 'categories on {name}',
  'cli.editLabel.art': 'custom art on {name}',
  'cli.editLabel.note': 'note on {name}',
  'cli.editLabel.section': 'section of {name}',
  'cli.editLabel.removeCopy': 'removing a copy of {name}',
  'cli.editLabel.removal': 'removal of {name}',
  'cli.editLabel.moveToList': 'move of {name} to {list}',

  // ── The edit-mode action menu ─────────────────────────────────────────
  'cli.editAction.changePrinting': 'Change Printing',
  'cli.editAction.setPrinting': 'Set Printing',
  'cli.editAction.changeFinish': 'Change Finish',
  'cli.editAction.changeCondition': 'Change Condition',
  'cli.editAction.changeLanguage': 'Change Language',
  'cli.editAction.changeLabel': 'Change Label',
  'cli.editAction.editTags': 'Edit Tags',
  'cli.editAction.editCategories': 'Edit Categories',
  'cli.editAction.setArt': 'Set Custom Art',
  'cli.editAction.moveToSection': 'Move to Section',
  'cli.editAction.moveToList': 'Move to Another List',
  'cli.editAction.editNote': 'Edit Note',
  'cli.editAction.addCopy': 'Add a Copy',
  'cli.editAction.removeCopy': 'Remove a Copy',
  'cli.editAction.removeAllCopies': 'Remove All Copies ({count})',
  'cli.editAction.removeCard': 'Remove Card',
  'cli.editAction.remove': 'Remove',

  // ── What an edit did ──────────────────────────────────────────────────
  //
  // `{line}` is an already-rendered canonical card line (`2 Sol Ring (C19:221)
  // [foil] — Main &5`), so it is never translated and never reordered inside.
  'cli.edit.confirmRemove': 'Remove {line}?',
  'cli.edit.changedLine': 'Changed: {line}',
  'cli.edit.addedLine': 'Added: {line}',
  'cli.edit.addedLineTotal': 'Added: {line} ({count}x total)',
  'cli.edit.editedLine': 'Edited: {line}',
  'cli.edit.removedLine': 'Removed: {line}',
  'cli.edit.discardedCard': 'Discarded: {name}',
  'cli.edit.removedPlaceholder': '(removed) &{id}',
  'cli.edit.noteSet': 'Note set on {name}.',
  'cli.edit.noteCleared': 'Note cleared on {name}.',
  'cli.edit.tagsSet': 'Tags on {name}: {tags}',
  'cli.edit.tagsCleared': 'Tags cleared on {name}.',
  'cli.edit.tagsInvalid': '{reason} Try again.',
  'cli.edit.categoriesSet': 'Categories on {name}: {categories}',
  'cli.edit.categoriesCleared': 'Categories cleared on {name}.',
  'cli.edit.categoriesInvalid': '{reason} Try again.',
  'cli.edit.categoriesVocabulary': 'Categories in this list: {categories}',
  'cli.edit.categoriesNone': 'This list has no categories yet.',
  'cli.edit.categoryOrderEmpty': 'Give at least one category, separated by commas.',
  'cli.edit.categoriesRenamed': 'Renamed category "{from}" to "{to}".',
  'cli.edit.categoriesReordered': 'Category order: {order}',
  'cli.edit.noPrintings': 'No printings found.',
  'cli.edit.noPrintingsNameOnly': 'No printings found. Adding name only.',
  'cli.edit.fileWarning': '{file}: {warning}',

  // ── Moving a card to another list ─────────────────────────────────────
  'cli.edit.promptMoveTarget': 'Move {name} to which list?',
  'cli.edit.noMoveTargets': 'There is no other list to move this card to.',
  'cli.edit.moveNeedsPrinting':
    'Cannot move {name} into a collection: no printings found to pin it to.',
  'cli.edit.movedToList': 'Moved: {line} → {list} (delivered on save)',
  'cli.edit.savedMoveDest': 'Saved {name} (received moved cards).',
  'cli.edit.moveCommitFailed': 'Could not deliver moved cards, so {name} was left unsaved: {error}',
  'cli.edit.saveFailed': 'Could not save {name}, so no file was changed: {error}',
  'cli.edit.changedOnDisk':
    'Something else changed {name} after you opened it. Saving replaces its version with yours:',
  'cli.edit.replaceChanged': 'Save my version',
  'cli.edit.replacedBackup': 'Copied the replaced version to {folder}.',
  'cli.edit.sidecarNotRead':
    '{file} could not be read when the list was opened, so the list cannot be put back as it was then.',
  'cli.edit.notSaved': 'Did not save {name}. Your changes are still open in the editor.',

  // ── Deck sessions ─────────────────────────────────────────────────────
  'cli.deck.promptFormat': 'Deck format:',
  'cli.deck.formatNotSet': 'not set',
  'cli.deck.formatChanged': 'Format changed to {format}.',
  'cli.deck.tagsNone': 'none',
  'cli.deck.promptTags': 'Tags (comma separated; empty clears them):',
  'cli.deck.tagsSet': 'Tags set to: {tags}.',
  'cli.deck.tagsCleared': 'Tags cleared.',
  'cli.deck.menuTargetSection': 'Set Target Section ({section})',
  'cli.deck.menuChangeFormat': 'Change Format ({format})',
  'cli.deck.menuEditTags': 'Edit Deck Tags ({tags})',
  'cli.deck.promptEveryTime': 'Prompt every time',
  'cli.deck.promptEveryTimeInline': 'prompt every time',
  'cli.deck.newSection': 'New Section',
  'cli.deck.newSectionMore': 'New section…',
  'cli.deck.promptNewSectionName': 'New section name:',
  'cli.deck.sectionNameEmpty': 'Section name cannot be empty',
  'cli.deck.promptAddSection': 'Add to which section?',
  'cli.deck.promptMoveSection': 'Move to which section?',
  'cli.deck.promptTargetSection': 'Add cards to section:',
  'cli.deck.targetSectionSet': 'Target section: {section}.',
  'cli.deck.filtersUpdatedSection': 'Session filters updated. Target section: {section}.',
  'cli.deck.addedCard': 'Added: {card} to {section}',
  'cli.deck.addedAnother': 'Added another {name} to {section} ({count}x total)',
  'cli.deck.removedFromSection': 'Removed: {name} from {section}',
  'cli.deck.noSectionSelected': 'No section selected. Skipping.',
  'cli.deck.editedPrinting': 'Edited {name} → {printing}',

  // ── Card labels (deck and collection sessions) ────────────────────────
  'cli.labels.promptOverride': 'Label:',
  'cli.labels.promptDefault': 'Default labels:',
  'cli.labels.menuListLabels': 'Edit List Labels (default: {labels})',
  'cli.labels.none': 'none',
  'cli.labels.defaultSet': 'Default labels set to {labels}.',
  'cli.labels.defaultCleared': 'Default labels cleared.',

  // ── Custom art (the Set Custom Art edit action) ───────────────────────
  //
  // `{art}` is always a file path or a URL — a reference the user typed or
  // picked, echoed back verbatim and never translated.
  'cli.art.promptAction': 'Custom art ({art}):',
  'cli.art.none': 'none set',
  'cli.art.actionUrl': 'Enter an Image URL',
  'cli.art.actionFile': 'Pick a Local File',
  'cli.art.actionClear': 'Clear Custom Art',
  'cli.art.promptUrl': 'Image URL:',
  'cli.art.promptPickFile': 'Pick an image in {dir}:',
  'cli.art.rowUp': '.. (up one level)',
  'cli.art.dirMissing':
    "No art directory at {dir}. Put your images there (or point somewhere else with '{command}') and try again.",
  'cli.art.dirGone': 'No directory at {dir} any more — it went away while you were browsing.',
  'cli.art.dirUnreadable': 'Could not read {dir}: {reason}',
  'cli.art.dirEmpty': 'No images in {dir}. Custom art files must be one of: {extensions}.',
  'cli.art.invalid': 'Custom art unchanged — {reason}.',
  'cli.art.sidecarUnreadable':
    "The list's custom art cannot be edited — it could not be read: {reason}",
  'cli.art.set': 'Custom art on {name} → {art} (written when you save).',
  'cli.art.cleared': 'Custom art cleared on {name} (written when you save).',

  // ── Collection sessions ───────────────────────────────────────────────
  'cli.collection.frontMatterUnreadable':
    "The file's front matter could not be read as YAML, so editing the default labels would overwrite it. Fix the block by hand first.",
  'cli.collection.noPrintingsSkip': 'No printings found. Skipping.',

  // ── Wanted-list sessions ──────────────────────────────────────────────
  'cli.wanted.promptSpecificity': 'How specific for {name}?',
  'cli.wanted.specificityNameOnly': 'Name only (cheapest printing)',
  'cli.wanted.specificitySpecific': 'Choose specific printing',
  'cli.wanted.noPreference': 'No preference',
  'cli.wanted.noPreferenceAny': 'No preference (any finish)',

  // ── The printing / finish / condition pickers ─────────────────────────
  'cli.printing.promptSelect': 'Select Printing:',
  'cli.printing.promptFinish': 'Select Finish:',
  'cli.printing.promptFinishShort': 'Finish:',
  'cli.printing.promptCondition': 'Condition:',
  'cli.printing.promptLanguage': 'Language:',
  'cli.printing.row': '{setName} ({set}) #{number} [{rarity}]',
  'cli.printing.languageBadge': '({languages} only)',
  'cli.printing.languageRow': '{name} ({code})',
  'cli.printing.languageUnavailable':
    '{printing} is not available in {language} — only {available}.',
  'cli.printing.useLanguage': 'Use {language} ({code})',
  'cli.printing.pickAnother': 'Pick another printing',
  'cli.printing.noSetFilterMatch':
    'No printings found matching set filters [{sets}]. Showing all printings.',
  'cli.printing.noneCached': "No printings of '{name}' found in the card cache.",
  'cli.printing.pinNotFound':
    "No printing {printing} of '{name}'. Available printings: {listed}{more}.",
  'cli.printing.andMore': ', and {count} more',
  'cli.printing.finishUnavailable':
    "Printing {printing} of '{name}' is not available in {finish}. Available finishes: {available}.",

  // ── `ritual history` ──────────────────────────────────────────────────
  'cli.history.limitInvalid': "{flag} must be a positive integer (got '{value}').",
  'cli.history.limitRequiresShow': '{limitFlag} requires {showFlag}.',
  'cli.history.outputRequiresShow': '{outputFlag} {output} requires {showFlag}.',
  'cli.history.noHistory': 'No change history recorded.',
  'cli.history.setCount': {
    $plural: 'count',
    one: '{count} change set',
    other: '{count} change sets',
  },
  'cli.history.heading': {
    $select: 'type',
    deck: "Change history for Deck '{name}' — {sets}.",
    collection: "Change history for Collection '{name}' — {sets}.",
    wanted: "Change history for Wanted List '{name}' — {sets}.",
  },
  'cli.history.setHeading': '{timestamp}  ({changes})',
  'cli.history.noListsOfType': {
    $select: 'type',
    deck: 'No deck lists found.',
    collection: 'No collection lists found.',
    wanted: 'No wanted list lists found.',
  },
  'cli.history.promptSelectList': 'Select a list (type to filter):',
  'cli.history.listRow': '{name} — {type}',
  'cli.history.promptMain': 'Change history (type to filter sets):',
  'cli.history.undoLast': 'Undo last change ({count})',
  'cli.history.preview': 'Preview changes to be saved',
  'cli.history.rewrite': 'Rewrite all change sets with defaults',
  'cli.history.promptSetAction': 'Action for this change set:',
  'cli.history.deleteSet': 'Delete this change set',
  'cli.history.combineSet': 'Combine with another change set',
  'cli.history.editTimestamp': 'Edit timestamp',
  'cli.history.setDeleted': 'Change set deleted (in memory).',
  'cli.history.noOtherSet': 'No other change set to combine with.',
  'cli.history.promptCombine':
    'Combine with which other set (type to filter)? Its entries move in, then it is deleted:',
  'cli.history.setsCombined': 'Change sets combined (in memory).',
  'cli.history.promptTimestamp': 'New ISO-8601 timestamp:',
  'cli.history.timestampInvalid':
    'Must be a valid ISO-8601 timestamp (e.g. 2026-05-29T12:00:00.000Z).',
  'cli.history.timestampUpdated': 'Timestamp updated (in memory).',
  'cli.history.proseWarning': {
    $plural: 'count',
    one: '{count} hand-written line will be discarded.',
    other: '{count} hand-written lines will be discarded.',
  },
  'cli.history.confirmRewrite':
    'Replace ALL change sets with a single set describing the list as it stands now?{warning}',
  'cli.history.rewriteYes': 'Yes, rewrite with defaults',
  'cli.history.rewriteNo': 'No, cancel',
  'cli.history.emptyList': 'The list is empty — nothing to rewrite.',
  'cli.history.categoriesUnreadable':
    "⚠️  The rewrite describes no categories — the list's categories sidecar could not be read: {reason}",
  'cli.history.rewrote': {
    $plural: 'count',
    one: 'Rewrote history as a single change set with {count} entry (in memory).',
    other: 'Rewrote history as a single change set with {count} entries (in memory).',
  },
  'cli.history.nothingToUndo': 'Nothing to undo.',
  'cli.history.reverted': 'Reverted the last change.',
  'cli.history.previewHeading': '── Preview of changes to be saved ──',
  'cli.history.previewSets': 'Change sets: {before} → {after}',
  'cli.history.previewLines': 'Change lines: {before} → {after}',
  'cli.history.noPending': 'No changes pending — the file would be written unchanged.',
  'cli.history.resultingSets': 'Resulting change sets (newest first):',
  'cli.history.noneEmptied': '(none — the changelog would be emptied)',
  'cli.history.promptDonePreview': 'Done previewing?',
  'cli.history.backToMenu': 'Back to menu',
  'cli.history.noChangesToSave': 'No changes to save.',
  'cli.history.notSaved': 'Could not save the history, so nothing was changed: {error}',
  'cli.history.saved': {
    $plural: 'count',
    one: 'Saved {count} change set to {file}',
    other: 'Saved {count} change sets to {file}',
  },
  'cli.history.discardedAll': 'Discarded all changes.',

  // ── One-shot line edits (`set-card`, `remove-card`, `note`) ───────────
  'cli.lineMutate.appendIntoOpenFence':
    'The file ends inside an unclosed code fence, so a new card line appended at the end would be read as prose. Close the fence first.',
  'cli.lineMutate.targetLineGone':
    'Card line no longer present in file (it may have been edited concurrently).',
  'cli.lineMutate.conflictingLabels':
    'The target line carries a conflicting labels token [{token}], which a rewrite would drop. Fix the token in the file first.',
  'cli.lineMutate.finishWithoutPrinting':
    'Cannot set the finish to {finish}: the card line names no printing, and a finish belongs to one. Pass {setFlag} and {collectorNumberFlag} to pin a printing first.',

  // ── The Archidekt CSV-upload decision ─────────────────────────────────
  'cli.csvUpload.flagAdvice':
    'Pass {csvFlag} to upload them as one CSV import, or {csvFileFlag} to write the CSV for a manual upload.',
  'cli.csvUpload.tooMany':
    '{cards} would be added — more than {threshold}, so adding them one at a time would cost {searches} printing searches. {advice}',
  'cli.csvUpload.prompt': {
    $plural: 'count',
    one: '{cards} would be added — more than {threshold}. How should it reach Archidekt?',
    other: '{cards} would be added — more than {threshold}. How should they reach Archidekt?',
  },
  'cli.csvUpload.optionUpload': 'Upload them automatically as one CSV import (recommended)',
  'cli.csvUpload.optionExport': 'Save the CSV to a file for a manual upload',
  'cli.csvUpload.optionIndividual': 'Add them individually (slow; may be rate limited)',
  'cli.csvUpload.optionCancel': 'Cancel the run',
  'cli.csvUpload.cancelled': 'Cancelled before adding {cards}. {advice}',
  'cli.csvUpload.promptPath': 'Write the CSV where? (import it at {url})',
} as const satisfies MessageCatalogShape
