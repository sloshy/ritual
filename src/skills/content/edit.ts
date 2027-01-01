import type { RitualSkill } from '../types'
import { asBullet, NO_INPUT_GUARANTEE, REFRESH_COMMANDS, sessionSavingSemantics } from './shared'

export const editSkill: RitualSkill = {
  name: 'ritual-edit',
  description:
    'Edit cards in any Ritual deck, collection, or wanted list: one-shot non-interactive commands for agents and scripts (add-card, remove-card, set-card, note, scripted move), plus the interactive editor TUI. Use when the user wants to add, remove, or update a card, label or tag a card, set card categories in a list or manage a list category vocabulary (`ritual categories`), give a card custom art, set or clear a card note, move cards between lists, edit lists interactively, apply a change bundle exported from the site editor, export cards as CSV, JSON, plain text, or Markdown, or read or compact a change history.',
  body: `# Editing cards in any Ritual list

The **one-shot commands** (\`add-card\`, \`remove-card\`, \`set-card\`, \`note\`, and the
scripted form of \`move\`) are how agents and scripts edit decks, collections, and
wanted lists: each is a single non-interactive invocation. They keep the \`&N\` card
IDs and the \`.changes.md\` changelog correct, so prefer them over hand-editing files.
\`remove-card\`, \`set-card\`, and \`note\` are line-preserving: they touch only the
targeted card's line, so hand-written prose or comments elsewhere in the file survive.
The interactive editor TUI (\`ritual edit\`, below) is the alternative when a human
is driving.

Conventions shared by every one-shot command:

- The first argument is the list **name** (file basename, no \`.md\`). It is resolved
  across all three types unless you pass \`--deck\`, \`--collection\`, or \`--wanted\`
  (or prefix the name: \`deck:burn\`, \`collection:Main Binder\`, \`wanted:To Buy\`).
  A prefix that contradicts the type flag (\`deck:burn --collection\`) is a usage
  error, not a silent override. Pass one or the other.
  An ambiguous name is an error; when the matches are all the same type, the fix is
  typing more of the name (or its full name exactly as the file spells it, which
  always wins outright), not a type flag.
- The card is matched by name (case-, accent-, and punctuation-insensitive).
  \`add-card\` matches the name against Scryfall's cards (splitting what you pass on
  whitespace and requiring **every term** to appear in the name, in any order, so
  \`"in tre"\` finds "In the Trenches"), while the other commands (\`remove-card\`,
  \`set-card\`, \`note\`, \`move\`) match the list's existing entries by exact name first,
  then substring, and when several match disambiguate with \`--card-id <N>\` (the
  \`&N\` suffix in the file; \`add-card\` has no \`--card-id\`). Passing a card name
  **and** \`--card-id\` requires them to agree: a mismatch is a usage error naming
  both, so a stale ID can never silently hit the wrong card.
- \`-n\`/\`--dry-run\` (\`--dry-run\` only on \`note\`, whose \`-n\` is \`--note\`) resolves
  and validates everything, reports what would change (text prefixed
  \`[dry-run]\`, JSON carrying \`dryRun: true\`), and writes nothing at all: no list
  file, changelog, sidecar, auto-created list, or card-ID backfill.
- \`--output json\` (or \`ndjson\`) emits a machine-readable result; \`--quiet\`
  suppresses non-essential text.
- Nothing blocks on a prompt in a script: when stdin is not a terminal, a missing
  argument or flag fails fast with exit code 2 (\`Input required: ...\`) instead of
  opening a picker. Exit codes: 1 runtime error, 2 usage error, 3 not found.
${asBullet(NO_INPUT_GUARANTEE)}
${asBullet(REFRESH_COMMANDS)}

## Add a card

\`\`\`bash
ritual add-card "Winota Stax" "Sol Ring"                 # resolve across all types
ritual add-card "Winota Stax" "Sol Ring" --deck -q 2     # 2 copies (deck only)
ritual add-card "Main Binder" "Black Lotus" --collection --set lea --collector-number 232 -c LP
ritual add-card "To Buy" "Mox Ruby" --wanted --name-only # any copy
ritual add-card "To Buy" "Demonic Tutor" --wanted --set sta --collector-number 90
ritual add-card "Winota Stax" "Lightning Bolt" --exact --output json
ritual add-card "Winota Stax" "Lightning Bolt" --deck --set sta --collector-number 42 -f foil --section Sideboard
ritual add-card "Winota Stax" "Kenrith, the Returned King" --deck --commander
ritual add-card "Main Binder" "Sol Ring" --collection --set c21 --collector-number 263 -c NM --language ja
ritual add-card "Winota Stax" "Sol Ring" --deck -q 4 --dry-run   # preview, writes nothing
\`\`\`

- \`--collection\` / \`--wanted\` create the list if the workspace has **no** list of that
  type yet. Beside existing ones, a name that matches none of them is refused (exit 3,
  with "Did you mean …?" naming the closest lists) as a likely typo; pass \`--create\`
  to make it anyway. \`--deck\` never creates: use \`ritual new deck\`. The file is
  created only at write time, so a failed add (or a \`--dry-run\`) leaves none.
- The text result names the list by its display name (\`Added '1 Sol Ring' to Winota
  Stax (Main)\`, \`Added to Main Binder: - Sol Ring (C21:263) &4\`); the JSON \`list\`
  field is the file name.
- Deck adds go through the same engine as the editors: copies **merge onto an
  existing line** of the same card (printing, labels and tags match, and the line has no
  note or custom art), else a new line is appended at the end
  of the target section (the deck's first regular section by default, never a
  hardcoded \`## Main\`), and \`-q N\` records N add events in the changelog.
- \`--set <code>\` + \`--collector-number <cn>\` (always together) pin an exact printing;
  the pair is validated against the card's real printings, and \`-f\` against the
  finishes that printing offers.
- \`-q\` quantity (deck only), \`-f\` finish (nonfoil/foil/etched; any list type),
  \`-c\` condition (NM/LP/MP/HP/DMG, or \`NONE\` to record no condition; decks and
  collections). Decks also take \`--section <name>\` and \`--commander\` to place the
  new line; with \`--section\`, copies merge only with such a line in that
  section (else a new line there). Section names match the deck's own sections
  case-insensitively or by role (\`Main\`/\`Deck\` = first main-deck section, card lines
  above the first heading included; a resolving name never creates a new section).
  A flag the target type does not support is an error. Neither finish nor condition
  has an implicit default: without a terminal a collection add needs \`-c\`, and
  any specific-printing add whose printing comes in several finishes needs \`-f\`.
  Otherwise the run exits 2 naming the flag instead of writing a half-specified
  line.
- \`--language <code>\` records a non-English copy (lowercase Scryfall codes: \`ja\`, \`de\`,
  \`zhs\`, ...; aliases like \`jp\` or \`Japanese\` normalize). Adding **never prompts** for a
  language: omitted, the configured \`defaultLanguage\` is stamped, and a bare line in the
  file always means English. A pinned non-English add is verified against the printing's
  real languages, like the set/collector-number pair itself.
- Wanted adds must choose a specificity: \`--name-only\` (any copy), a printing pin via
  \`--set\`/\`--collector-number\`, or \`--specific\` (interactive picker). Non-interactive
  runs without one exit 2.
- \`-e\`/\`--exact\` requires the card name to match exactly (no picker). Without a
  terminal the name must match exactly anyway, and a collection add without a
  printing pin succeeds only when the card has a single paper printing, so pass
  \`--set\`/\`--collector-number\` to be safe.
- \`--label <label>\` records the new copy's label override, adjusting the list
  default (a deck takes \`proxy\`/\`no-proxy\` alone; \`--label no-proxy\` adds a real
  card to a proxy-default deck), and \`--tag <tags>\` the tags the new line starts with (any list type;
  comma-separated, \`"Ramp, Card Draw"\`). There is **no art flag on \`add-card\`**: a line's \`&N\` is allocated by the
  write, so custom art at add time takes two steps. Add the card, then aim
  \`set-card --art\` at it (\`--output json\` reports the \`cardId\` the add produced, or
  read the \`&N\` off the written line). This is deliberate: art is list metadata in
  \`<list>.art.json\`, not part of the card line the add writes.

## Remove a card

\`\`\`bash
ritual remove-card "Winota Stax" "Lightning Bolt"            # one copy
ritual remove-card "Winota Stax" "Lightning Bolt" -q 2       # 2 copies (decks only)
ritual remove-card "Winota Stax" "Lightning Bolt" --all-copies
ritual remove-card "Main Binder" "Sol Ring" --card-id 5 --output json
\`\`\`

- Deck lines carry quantities: \`-q <n>\` removes that many copies (more than the line
  holds is an error) and \`--all-copies\` drops the whole line. Collection and wanted
  entries are one physical card each, so those flags do not apply there: remove
  copies one at a time, disambiguating with \`--card-id\`.
- JSON output: \`{listType, slug, name, cardName, cardId, removed, remaining}\`.

## Update a card in place

\`set-card\` changes a card's fields on its existing line and keeps the \`&N\` id:

\`\`\`bash
ritual set-card "Main Binder" "Lightning Bolt" --set 2xm --collector-number 157
ritual set-card "Main Binder" "Sol Ring" --finish foil --condition LP
ritual set-card "Main Binder" "Sol Ring" --language ja      # mark the Japanese copy
ritual set-card "Main Binder" "Sol Ring" --language en      # back to English (token removed)
ritual set-card "Winota Stax" "Lightning Bolt" --section Sideboard
ritual set-card "Winota Stax" "Winota, Joiner of Forces" --commander
ritual set-card "To Buy" "Demonic Tutor" --wanted --finish foil --output json
\`\`\`

- At least one change flag is required.
- \`--set\` + \`--collector-number\` (always together) change the printing; the pair is
  validated against the card's real printings (an unknown pair is a usage error
  listing what exists). Without \`--finish\` alongside, the current finish is kept.
- \`--finish nonfoil|foil|etched\` — always validated against the printing the line
  will carry (the new one when changing the printing, otherwise the entry's own).
  The check is cache-only: when the card cache cannot confirm the printing it is
  skipped rather than guessed. A line that names **no** printing cannot take
  \`foil\`/\`etched\` at all (exit 2), because a finish belongs to a printing; pass
  \`--set\`/\`--collector-number\` in the same call to pin one and record the finish
  together. \`--finish nonfoil\` always applies: it clears a token rather than
  asserting one.
- \`--condition NM|LP|MP|HP|DMG|NONE\` — decks and collections only (wanted entries
  carry no condition). \`NONE\` clears a recorded grade; note that \`NM\` is the
  unrecorded default and writes an ungraded line, exactly like \`NONE\`.
- \`--language <code>\` sets the card's language on any list type (canonical Scryfall codes
  or aliases like \`jp\`); \`en\` clears the line's token, since a bare line means English.
  Validated cache-only against the printing's real languages, like \`--finish\`.
- \`--label sale,trade|keep|proxy|no-<label>,…|none\` — decks and collections. Replaces
  the card's label override, which **adjusts** the list's front-matter default: a
  plain label adds it, \`no-<label>\` takes an inherited one away (\`--label
  trade,no-sale\`; \`sale\`/\`trade\` combine; \`keep\` and \`proxy\` each stand alone;
  a label cannot be both set and negated). \`none\` clears it so the default
  applies unchanged. A **deck takes \`proxy\`/\`no-proxy\` only** and a wanted list
  takes no labels at all. Anything else is a usage error naming what the type
  supports. \`add-card\` takes the
  same \`--label\` (minus \`none\`) to label a fresh add.
- \`--tag <tags>\` / \`--untag <tags>\` — every list type. Adds or removes the card's
  **tags**: the owner's own free-form words for the card (\`Ramp\`, \`Card Draw\`), as
  many per card as they like, written on the line as one comma-separated \`#\` token
  after the labels and before the note (\`#Card Draw, Ramp\`). A tag is plain text that
  keeps its spaces and case and cannot contain \`#\`, \`,\`, \`&\`, brackets, braces or
  parentheses; the \`#\` is file punctuation, never part of a value. Give several
  **comma-separated** (\`--tag "Ramp, Card Draw"\`); repeating a flag accumulates,
  and an empty value is a usage error (only the editor prompt reads empty as "clear").
  \`--tag\` never touches
  the tags already there and \`--untag\` removes only the named ones; each tag that
  actually changes is its own changelog line (\`Added tag "Ramp" to "Sol Ring" &1\`),
  and a tag already present (or already absent) is reported as unchanged rather than
  re-logged. The same tag to both flags at once is a usage error. Tags are **not
  labels**: a label is an instruction to Ritual from a closed vocabulary (\`[proxy]\`
  changes pricing), a tag means whatever its author meant and drives nothing but
  filtering and grouping, so \`Keep\` is a legal tag unrelated to the \`[keep]\`
  label. A deck's front-matter \`tags:\` key describes the **deck**, never its cards.
- \`--categories <list>\` / \`--no-categories\` — every list type. Sets (or clears)
  the card's **categories** in this list: its role here (\`Ramp\`, \`Removal\`), what
  Archidekt calls a category and Moxfield a tag. A category is keyed by the card's
  **name in this one list**, so it covers every line of that name whatever its
  printing or section, it is never written on the card line, and it **never follows
  a move**. The value is comma-separated and **the first entry is the card's primary
  category** (\`--categories "Ramp, Artifacts"\`); repeating the flag appends, because
  order is meaning. It is a whole-list replacement, not a per-category delta: an
  empty value is a usage error and \`--no-categories\` is the clear. Names are plain
  text without a comma or a control character (case and spaces kept). The assignment is written to
  \`<list>.categories.json\` plus its \`.sha256\` (both reported in the run's
  \`writtenFiles\`) and recorded as \`Set categories of "Sol Ring" to Ramp, Artifacts\`
  (or \`Cleared categories of "Sol Ring"\`). Categories are the third kind, distinct
  from labels (closed vocabulary, instructions to Ritual) and tags (properties of the
  physical copy, which do follow a move).
- \`--art <path|url|none>\` — any list type. Records the card's **custom art**: an
  image path relative to the configured \`artDir\` (which must already exist:
  Ritual references images, it never uploads them), an \`http(s)://\` URL kept
  verbatim, or \`none\` to clear it. A file path must end in \`.avif\`, \`.gif\`,
  \`.jpeg\`, \`.jpg\`, \`.png\` or \`.webp\`, the only extensions the art route
  serves; a URL is not extension-checked. A missing file exits 3 naming the path
  it checked; a malformed value (a \`..\` escape, a backslash, a non-image
  extension, a bad URL) exits 2.
  The write goes straight to the list's \`<name>.art.json\` sidecar keyed by the
  card's \`&N\` id: the card line is untouched and **no changelog entry** is
  recorded, so it composes with the other flags but is not a card change. Custom
  art also makes the card **priceless by rule**, exactly like \`--label proxy\`:
  it prices as 0 (unpriced reason \`custom-art\`, not counted as an unpriced
  card) and drops out of \`ritual sell\` and the buylist quotes. See the
  **ritual** skill's *Custom art* section.

\`\`\`bash
ritual set-card "Main Binder" "Sol Ring" --collection --art proxies/sol-ring.jpg
ritual set-card "Winota Stax" "Sol Ring" --deck --art https://example.com/alter.png
ritual set-card "Winota Stax" "Sol Ring" --deck --art none    # back to the printing's own scan
\`\`\`
- Decks only: \`--section <name>\` moves the line to that section (created if
  missing); \`--commander\` / \`--no-commander\` move it into / out of the
  \`## Commander\` section.

## Edit a list's categories

\`\`\`bash
ritual categories list "Winota Stax" --deck --output json
ritual categories rename "Winota Stax" --deck Draw "Card Draw"
ritual categories order "Winota Stax" --deck "Ramp, Card Draw, Removal"
ritual categories remove "Winota Stax" --deck Ramp --dry-run
\`\`\`

- \`list\` is read-only: it prints the vocabulary in display order with per-category
  card counts, then one line per categorized card. Its JSON payload is
  \`{listType, slug, name, order, cards: [{name, categories}], warnings}\`.
- \`rename\` renames a category in the vocabulary **and** on every card carrying it;
  \`order\` sets the display order (names the list does not use yet are accepted, an
  empty value exits 2); \`remove\` drops the name from the vocabulary and from every
  card, and a card left with none loses its entry. A category the list does not use
  given to \`rename\`/\`remove\` exits 3.
- Each mutating run writes \`<list>.categories.json\`, its \`.sha256\` and the list's
  \`.changes.md\`, all reported in \`writtenFiles\`; the list \`.md\` is never rewritten.
  \`--dry-run\` writes nothing and reports \`wouldWrite\` (whether a real run would
  touch the sidecar).
- **Nothing here prunes.** \`list\` reports entries naming cards the list no longer
  holds (on stderr, and \`--quiet\` does not hide them) but never removes them: a read
  does not write. Pruning happens on the list's own save (an editor session, an admin
  save), on a cross-list \`move\` that rewrites the list, and in \`ritual cleanup\`.

## Set or clear a note

\`\`\`bash
ritual note "Winota Stax" "Sol Ring" -n "fast mana"        # set or replace
ritual note "Winota Stax" "Sol Ring" --clear               # remove
ritual note "Winota Stax" "Sol Ring" --card-id 5 -n "..." --output json --quiet
\`\`\`

- \`-n/--note\` **replaces unconditionally** (there is no overwrite guard); the
  previous text comes back as \`previousNote\` in JSON output.
- \`--clear\` is idempotent: clearing a card with no note succeeds without touching
  the file (JSON reports \`cleared: false\`).
- Omitting both \`-n\` and \`--clear\` prompts for the text on a terminal, and exits 2
  without one.

## Move cards between lists

The scripted form (\`--from\` + \`--to\`) moves without prompts. Both flags take a plain
list name or a \`deck:\`/\`collection:\`/\`wanted:\` prefix:

\`\`\`bash
ritual move "Lightning Bolt" --from deck:burn --to deck:storm
ritual move "Lightning Bolt" --from burn --to "collection:Main Binder" -q 2
ritual move "Demonic Tutor" --from "wanted:To Buy" --to "collection:Main Binder" \\
  --set sta --collector-number 90     # purchase flow: assign the printing on arrival
ritual move "Duress" --from "collection:Main Binder" --to deck:storm --to-section Sideboard
ritual move --card-id 7 --from "wanted:To Buy" --to deck:storm --output json
\`\`\`

- Select the card by name (fuzzy) or \`--card-id\`. When the name matches several
  distinct printings, the command refuses to pick one arbitrarily and lists them.
  Narrow with \`--set\`, \`--collector-number\`, \`--finish\`, or \`--card-id\`.
- Moving into a **collection** requires a concrete printing: a card without one (a
  name-only wanted entry) takes it from \`--set\`/\`--collector-number\`, or from its
  single known printing; otherwise the command errors listing the cached printings.
  "Known printings" means the local card cache only: a card the cache has no entry
  for has no printing list, so pass \`--set\`/\`--collector-number\` (verified against
  Scryfall directly) or run \`ritual cache preload-all\` first.
- Moving into a **deck**, \`--to-section <name>\` targets that section (exact name,
  created if missing) instead of the default; it errors on non-deck destinations.
- Deck sources decrement quantity, notes travel with the card, both lists get
  changelog entries, and \`-q <n>\` moves n copies of the same printing. The card's
  **custom art** and its tags travel too, and so do its labels: a proxy stays a
  proxy and a real card real wherever both lists carry \`proxy\`, a sale/trade/keep
  state the source stated (default or line) is kept, a label it never stated takes
  the destination's default, and the destination writes the smallest token it needs. The
  art is re-filed under the destination line's new \`&N\`, unless the copy merged onto
  a line the destination already had. JSON output:
  \`{moved, card, from, to}\` (\`from\`/\`to\` are \`{listType, slug, name}\`). A copy joins an existing deck line
  only when that line holds the same card, note and custom art included; otherwise it
  gets its own line. An optional \`linesCombined\` lists identical lines combined on the
  written decks, each entry also naming its list.

Interactively, \`ritual move\` (requires a terminal) opens a TUI session across all
lists; \`--from <list>\` alone starts it with only that list enabled as a source
(widen it under Session Filters). A deck destination asks which section the card
lands in (the deck's sections plus "New section…"; the default one is preselected).
Its **🧺 Batch Mode** menu row switches the session to many-cards-one-destination:
pick which lists to view (seeded from the session's Move FROM filter, but local to
the batch), tick cards off one combined searchable checklist (with "Select all" /
"Select all from…" for whole lists), then choose a single destination for the lot.
Batches queue into the same pending state. Two things drop a card from a batch, each
reported with a count: it already sits in the destination, or it is a printing-less
card headed for a collection whose printing could not be resolved. The session stays
in batch mode until you exit it, or until the viewed lists hold nothing left to move.

You can also move a card **while editing a list** instead of using the dedicated batch
tool. In the admin or public in-browser editor, a **Move to list…** item appears in
the per-card menu, the per-list **Selected** menu, and the cross-list **All Selected**
navbar menu, opening a picker of destination lists. In the \`ritual edit\` TUI, the
same operation is the \`📤 Move to Another List\` action in every type's edit mode
(a deck line moves with all its copies). Either way the card leaves the list you're
editing, and on save **both** lists are
written: removed from the source, added to the destination, with a changelog entry on
each. In a public-site export the move is recorded once, in the bundle's top-level
\`moves\` array (never as a per-list change), and \`ritual import-changes\` applies it
to both lists the same way. Moving a printing-less card into a collection prompts for
a specific printing first. An editor/TUI move carries the card exactly as the scripted
\`ritual move\` does: its tags and note, its labels by the same rule (proxy kept as a fact,
stated sale/trade/keep kept, unstated labels taking the destination's default) as far as
the destination type accepts them (\`proxy\` into a deck, everything into a collection,
nothing into a wanted list; the smallest token that says so is written), and its **custom art**, re-filed under the
destination line's new \`&N\`. A copy with a different note or custom art than the deck
line of its printing gets a line of its own.

The web editors (admin and public) carry the same categories affordances: an
**Edit Categories…** row in a card's ⋯ menu (a comma-separated field, first name primary,
with ◀ ▶ buttons on the parsed chips to change which one is primary), and a **Categories**
button on the action bar opening a **Manage categories** dialog that renames, reorders and
removes the list's categories. Removing one takes it off every card that holds it. An
edit, a rename and a reorder are **one** undo step each; a removal records one change per
card that held the category plus one order change, so undoing it takes that many steps. After a save whose removals left sidecar entries behind, the
status line names the cards whose categories were pruned.

The web editors (admin and public) also offer a batch **Swap Printings…** wizard on decks and
collections, built on the same moves: re-pick the printings of many lines at once using copies
already owned in the *other* lists. Entry points are the action bar / navbar edit row (whole
list), the **Selected** menu (pre-checked on the selection), and a card's ⋯ menu (**Swap
printing…**, that card alone). Name-only lines take part too: the wizard is also how a deck's
unpinned lines get printings in bulk from the copies the collections hold. The steps are: tick
cards; choose source lists (decks + collections on by default, wanted lists off but
selectable; the edited list is never a source; only saved contents count); pick **Manual**,
**Most expensive** or **Least expensive** mode — every mode offers a finish filter (it also
seeds the picker's quick-filter) and where displaced copies go (back to each replacement's
source, or one chosen deck/collection, never a wanted list), the price modes add an
unpriced-candidate policy (**Skip** / **Ignore** / **Ask me** = force a pick by hand), and when
a checked card has no printing, a **Replace the copies taken from other lists** option (off by
default); then per-card picking or, in the price modes, a review with **Change…** overrides;
with the replace option on, a **Replacements** step asking which printing each source list gets
back per printing taken; and a summary with the moves grouped by list and value
before → after. Applying records one **move in** per replacement
copy and one **move out** per displaced copy into the editor's pending changes. A copy given to
a name-only line pins that line instead (\`move-to\` with \`replacesCardId\`; the line keeps its
\`&N\` when filled whole, a deck line filled partially or from several printings is split), so
nothing is displaced; a chosen replacement is carried on the event and is added to the source list
on save. Save (admin) writes both sides like any move, and a public export carries them in the
bundle's \`moves\` (\`pinsCardId\` / \`replacement\`).

## Interactive editor

\`ritual edit\` is the interactive TUI (requires a terminal) for editing decks,
collections, and wanted lists: a selection menu covers all lists (plus create-new
items). Sessions support name/collector entry modes, per-type edit modes over
existing entries (with nothing typed the whole list is listed below the menu
rows, so it can be scrolled as well as searched), and undo. Collector mode is a \`SET:CN\` search over **every
printing in the local Scryfall cache** (\`mkm:123\`, \`mkm 123\`, \`123 mkm\`, or a bare token
matched against set codes and collector numbers; terms are searched independently, an all-letter
one against set codes and any other against both halves). Nothing is preloaded, and
\`--sets\` is only an optional filter narrowing that pool. A collector-mode row
already names one printing, so it skips the printing picker and that picker's
language-availability check. Every type's edit mode includes a **Change Language**
action (Scryfall codes; picking \`en\` removes the line's token) and a
\`🎨 Set Custom Art\` action (enter an image URL, browse the configured \`artDir\` for a
file, or clear it; scripted equivalent: \`set-card --art\`). An art edit is deferred
like every other session edit: it is staged, written to the list's \`.art.json\` by the
save, undone by \`↩️ Undo Last Edit\`, and records no changelog entry. Adding a card never
prompts for a language (the session's current language is stamped), and under a
non-English default the printing picker notes when a printing does not exist in that
language, falling back to English. A session starts on the configured \`defaultLanguage\`
(warning once on startup when the key is absent) and two add-mode menu rows move it:
\`🌐 Card Language (English)\` changes what every later add is stamped with (this session
only; the config file is untouched), and \`🌐 Change Language (<card>)\` re-picks the
language of the card just added without re-asking its printing options. Selecting a change
in \`📋 View Session Changes\` opens an action menu: **Edit This Card** (that card's own
edit-mode menu), **Change This Card's Language**, **Discard This Change**, with the two
edit rows shown only while the change's card is still in the list. Creating a deck prompts for its format, and deck
sessions have \`🏷️ Change Format\` and \`🔖 Edit Deck Tags\` menu actions that rewrite the front
matter on the next save; deck and collection sessions both offer \`🏷️ Edit List Labels\`
for the default card labels (a deck's choices are \`proxy\` or none; scripted
equivalent: \`ritual metadata\`) plus a per-card \`🏷️ Change Label\` action in edit mode. Every list type's list menu also carries
\`🗂 Rename Category…\` and \`🗂 Reorder Categories…\` rows, which edit the list's category
vocabulary (recorded in the changelog, but **not** on the undo stack: an undo entry names a
card and these name none). Every
type's edit mode also has a per-card \`🔖 Edit Tags\` action: a free-text field prefilled with
the line's tags, comma-separated (empty clears them), recorded one event per
tag that changed, so re-adding a tag removed earlier in the session leaves nothing in the
changelog. (Do not confuse it with the deck session's \`🔖 Edit Deck Tags\` menu row, which edits
the deck's front-matter \`tags:\`.) There is also a per-card \`🗂 Edit Categories\` action:
a comma-separated field prefilled with the card's categories in this list (first is primary,
empty clears them), hinted with the list's own vocabulary, recorded as one latest-wins
\`set-categories\` event per card and written to \`<list>.categories.json\` by the save, which
also prunes the entries of names the list no longer holds. A deck with no
\`format:\` is read as Commander when it has a \`## Commander\`
section, and saving writes that inferred format into the file (see the **ritual-decks**
skill). Not suitable for non-interactive agents; use the one-shot commands above
instead:

\`\`\`bash
ritual edit
ritual edit "Winota Stax"                   # open one list directly, skipping the menu
ritual edit "wanted:To Buy"                 # deck:/collection:/wanted: prefixes and type flags work
ritual edit --sets "FDN,SPG" --finish foil --condition NM   # session filter defaults
ritual edit --section Sideboard             # pin the deck target section
ritual edit --collector                     # start in SET:CN search mode (whole cache)
ritual edit --collector --sets "FDN, SPG"   # ...narrowed to two sets
ritual edit --allow-digital-only-cards      # include digital-only sets (e.g. Alchemy)
ritual edit --refresh never                 # use the existing cache as-is, no prompt
ritual edit --refresh auto                  # redownload cache when prices are >1 day old
\`\`\`

The \`[listName]\` argument matches the list's **file basename** (like every other
command), not a deck's display title from its front matter.

${sessionSavingSemantics({ fileNoun: 'list file' })}

The selection menu leads with the **multi-list modes** (\`🗃️ All Lists\`, \`🎴 All Decks\`,
\`📦 All Collections\`, \`🎯 All Wanted Lists\`), each shown only when it spans two or more
lists (and \`All Lists\` is skipped when every list shares one type). They edit every list
in scope at once. Adding a card asks **which list** to add it to (an existing one, or a
\`➕ New …\` item that creates one on the spot) and then runs that list's own prompts, so
a deck may take a name-only card while the next card added to a collection still requires
a specific printing. A single-type mode offers only its own type's create item. Edit mode
autocompletes over every in-scope list's entries at once (each labelled with its list), so
cards can be edited or removed across lists without switching. Save writes each list to its
own file and changelog; there is no "save current list" item in these modes.

Every write to a deck (a save, \`set-card\`, \`note\`, \`add-card\`, \`remove-card\`, \`move\`, imports,
\`deck-sync\`, \`cleanup\`) combines identical lines (same card, printing, labels, tags, note and custom art,
a missing note or art matching only another missing one, in one section, e.g. left side by
side by a printing change or an undone removal) into the first, which keeps its \`&N\`. A line
with a note or art and one without hold different cards and stay apart. The combine is logged
to the changelog, and \`linesCombined\` lists it in the JSON of the one-shot commands,
\`move\`, \`import-changes\` (per list) and \`cleanup\` (\`{cardName, section, survivorId,
foldedId, quantity}\`): after an edit, a \`cardId\` equal to a \`foldedId\` is gone, so use its
\`survivorId\` from then on. \`deck-sync\` only logs it, and an import reports it in \`advisories\`.

Creating a list (from the selection menu or from All Lists mode) only creates it **in
memory**: the file appears when you save the editor, and never if you exit without
saving. A pending list shows a \`— new\` badge in the selection menu, and an empty one
still saves (as an empty list file). The creation is listed in \`📋 View Session Changes\`
as \`Created this deck\` (or collection / wanted list) ahead of that list's card changes;
discarding it drops the whole list, and is blocked until the list's own card changes are
discarded first.

## Apply exported changes

\`ritual import-changes\` applies a change bundle exported from the public site's
edit mode to the underlying list files. The
JSON is a \`ritual-change-bundle\` (version 2; a version 1 file, from
Ritual 1.x, is refused) covering one or more lists. Within a list, a positive \`cardId\` is the
\`&N\` of a line the exported list had, and a negative one a card the session added. The export
panel's "This list" and "All lists" scopes both produce it. Each list's own edits sit
in \`lists[].changes\`; cross-list moves are normalized into one top-level \`moves\`
array (source list, destination list, one entry per copy) instead of appearing in
either list's changes. The full change list is previewed grouped by target list, moves
included, and nothing is written until you confirm:

\`\`\`bash
ritual import-changes edits.json          # preview, then confirm interactively
ritual import-changes edits.json --yes    # apply without the confirmation prompt
\`\`\`

Agents and scripts must always pass \`--yes\`: when stdin is not a terminal the
command refuses with exit code 2 instead of prompting. With \`--output json\` the
preview is suppressed and the apply report (\`{success, failedCount, lists, message,
messageKey, messageParams}\`,
byte-identical to the admin \`/api/import-changes\` response; the MCP
\`import_change_bundle\` tool returns the same fields without the constant \`success\`)
is emitted on stdout; \`--yes\` is required there too, since the confirmation prompt
only exists in text mode. \`success\` is always \`true\` on a report that was produced
at all, so read \`failedCount\`, and each list's own \`error\` (English, with
\`errorKey\`/\`errorParams\` beside it when it has a catalog key; match on the key),
to tell a clean import from a partial one. A file that is not a valid bundle exits 2
before anything is applied, naming what is wrong and where (\`Move #1 "from" is not an
object.\`); its \`--output json\` envelope's \`messageKey\` is
\`cli.importChanges.invalidBundle\`.

Changes are re-targeted to each list's current \`&N\` card IDs, and a number in the file
means one line for the whole import. A positive number keeps its line while that line is
still the card (and, for a removal or a move out, still holds the recorded printing);
otherwise it goes by card name to the one line it can mean (a removal: the line holding
its printing; a move out: that line or the card's line with no printing; a pinning move:
the card's line with no printing; anything else: the card's only line). A negative number
only ever means the card its \`add\` or move brought in, which stays a line of its own
until the import combines identical deck lines at the end. A deck \`add\` under a positive
number is one more copy for that line, or a new line when it is gone. Once a number's
line is gone, later changes under it are skipped. Changes whose target line is gone or
cannot be told apart are reported as \`target-not-found\`. New cards take the smallest free
\`&N\` when their list is saved, and each list's changelog records it. A move is applied to both of its lists (removed from the source, added
to the destination) and a changelog entry is written on each. Every touched list gets
a changelog entry, and a failed list (e.g. one that no longer exists) is reported
without stopping the rest. Exits non-zero when any list
fails. The same JSON can also be applied in the web admin's **Import Changes** page.

## Export cards (CSV, JSON, text, Markdown)

\`ritual export\` renders any grouping of cards in one of four formats, chosen with
\`--format csv|json|text|md\` (default \`csv\`). There is no scripting \`--output\`
flag here: the raw payload on stdout is the export, unless \`--out <file>\`
writes it to a file instead. \`text\` is a plain-text decklist whose line form
follows \`--dialect\`: by default everything merges into **one flat list**
(\`1 Name (SET:CN)\` lines, quantities aggregated across lists); \`md\` is canonical
list markdown grouped by list and section, **without** \`&N\` ids. Bare \`ritual export\` in a
terminal opens an interactive wizard; agents should always pass flags (any
source, filter, or output flag runs non-interactively). With no lists and no
\`--card\` picks, **every list** is exported:

\`\`\`bash
ritual export --format json > all-cards.json          # everything, JSON on stdout
ritual export deck:burn --out burn.csv                # one deck to a CSV file
ritual export --all --format text                     # one merged decklist on stdout
ritual export deck:burn --format text --dialect arena # a decklist Arena/Moxfield import
ritual export --all --format md --out cards.md        # canonical markdown, no &N ids
ritual export "Main Binder" wishlist --set MKM        # two lists, filtered by set
ritual export --card "sol ring" --card "mana crypt"   # cherry-pick cards across lists
ritual export --collection --finish foil --condition NM
ritual export --all --columns name,quantity,listName --no-header --quote-all
ritual export --all --save-preset trade-sheet         # save format/columns/CSV options
ritual export --all --preset trade-sheet --out t.csv  # reuse them (flags override)
ritual export --collection --preset archidekt         # built-in: Archidekt import CSV
\`\`\`

List names take an optional \`deck:\`/\`collection:\`/\`wanted:\` prefix (or scope with
\`--deck\`/\`--collection\`/\`--wanted\`). Filters: \`--name <terms>\`, \`--set <code>\`,
\`--finish nonfoil|foil|etched\` (nonfoil also matches unmarked cards),
\`--condition <list>\` — comma-separated NM|LP|MP|HP|DMG|none, where a grade
matches only cards with it explicitly marked and \`none\` matches cards without
one (e.g. \`--condition NM,none\`); wanted entries never match — and
\`--labels <list>\` — comma-separated sale|trade|keep|proxy|none matched against
each deck and collection card's *effective* labels (\`none\` = unlabeled), a deck
line's resolved against the deck's front-matter default, so \`--labels proxy\`
selects a deck's proxies; wanted entries carry no labels and never match — and
\`--tags <list>\` — comma-separated tags matched exactly (case-sensitive, spaces
kept, so quote the value) against each card's own tags on every list type,
wanted lists included; a card with no tags never matches, and there is no
\`none\` value (\`none\` is an ordinary tag).
Available columns:
\`name\`, \`quantity\`, \`set\`, \`collectorNumber\`, \`edition\` (set + collector
number as \`SET:number\`), \`scryfallId\` (the printing's Scryfall UUID, resolved
from the local Scryfall cache; an uncached printing exports an empty cell plus a
warning), \`edhrecRank\` (the card's EDHREC rank, lower is more popular; also from
the cache, by name, so unpinned lines get one; empty when EDHREC has not ranked
it), \`finish\`, \`isFoil\` (true when foil or etched), \`condition\`,
\`language\` (Scryfall language code; blank for English), \`labels\`
(effective labels, comma-joined), \`tags\` (the card's tags, comma-joined, no \`#\`),
\`categories\` (the card name's categories in that list, comma-joined, primary
first, empty for an uncategorized card; md and every text dialect but moxfield drop them),
\`primaryCategory\` (just the first of them), \`note\`,
\`section\`, \`listName\`, \`listType\`. Columns apply to
csv/json only: giving \`--columns\`, \`--no-header\`, or \`--quote-all\`
alongside an explicit \`--format text|md\` is a usage error (a preset's stored
columns with a text/md format are unused); \`--dialect\` also shapes
\`--format text\`, so it conflicts with \`--format md\` alone. Set codes are
lowercase in JSON and UPPERCASE in CSV, text, and md output. CSV header cells
(\`Collector Number\`, Archidekt's \`Variant\`) are English in every UI language;
\`--columns\` always takes the ids above.

\`--dialect ritual|archidekt|arena|moxfield\` chooses the output vocabulary. For
csv/json it picks how finish and condition are spelled: \`ritual\` (default) writes
the file's own values, \`archidekt\` writes \`Normal|Foil|Etched\` under a
\`Variant\` header and \`NM|LP|MP|HP|D\`, filling in the effective value
(\`Normal\`/\`NM\`) for lines that mark none; \`arena\` and \`moxfield\` specify nothing
here and render as \`ritual\`. For \`--format text\` it picks the decklist form:
\`arena\` and \`moxfield\` write bare \`Commander\`/\`Deck\`/\`Sideboard\` board markers
over \`1 Name (SET) CN\` lines (the form those sites import), with moxfield
splicing its \`*F*\`/\`*E*\` finish marker between the set and the collector
number (\`1 Name (SET) *F* CN\`), where Moxfield's bulk-edit grammar puts it,
and closing each line with the card's categories as Moxfield tags
(\`#Ramp #Artifacts\`, primary first). Moxfield documents only single-word tags,
so a category with a space, a leading \`!\`, or a character a Ritual tag cannot hold
(\`#\`, \`&\`, brackets…) is left out and warned about;
\`ritual import\` reads those \`#\` tokens back as per-copy tags, not
categories (a Moxfield *URL* import is the path that brings tags in as
categories).
Those two are decklists, so maybeboard and token sections are left out and the
omitted count and sections are warned about on stderr (\`--quiet\` does not
silence it). \`ritual\` and \`archidekt\` write one flat \`1 Name (SET:CN)\` list
instead, carrying every selected entry. The built-in
\`archidekt\` preset is that dialect with columns
\`Scryfall ID,Quantity,Variant,Condition\`, the CSV archidekt.com/collections/import
accepts, and what \`ritual collection-sync push\` uploads for large batches.

Without \`--out\` the export goes to stdout (the confirmation goes to
stderr, so stdout stays parseable). Saved presets persist in \`ritual.config.json\`
under \`exportPresets\` and shadow a built-in of the same name. Exit codes: 2 usage
error, 3 unknown list/preset.

## Read or compact change history

\`ritual history\` interactively compacts and rewrites a list's \`.changes.md\` log.
Only the changelog is touched; the list file itself is never modified. Saving is
refused if the changelog changed while the editor was open. The editor
needs a terminal: without one (or under \`--no-input\`) it exits 2 pointing at
\`--show\` rather than opening, and \`--output json\`/\`ndjson\` requires \`--show\` too:

\`\`\`bash
ritual history "Winota Stax"
ritual history "Winota Stax" --deck
\`\`\`

**Reading history non-interactively:** \`--show\` prints the change history
newest-first and exits without opening the editor (nothing is ever written), and
\`--limit <n>\` (requires \`--show\`) keeps only the newest \`n\` change sets. This is
how agents read a changelog:

\`\`\`bash
ritual history "Winota Stax" --show
ritual history "Winota Stax" --show --limit 3
ritual history "Winota Stax" --show --output json
\`\`\`

\`--output json\` returns \`{ header, sets }\`; each set is \`{ timestamp, lines, events,
trailing? }\`, where \`lines\` are the prose \`- \` lines verbatim and \`events\` the typed change
events from the entry's fenced \`ritual-changes\` block (one per line, in order; empty
for a prose-only entry that has no block, which nothing converts). Read
\`events\`, not the prose.

Combining two change sets orders the merged lines oldest-set-first (newest changes
at the bottom) and cancels opposite changes (an add and a later remove of the same
card annihilate, decided on the typed events), mirroring the card editor's live
change log. Two prose-only sets (no events) combine as opaque prose with no cancellation;
a prose-only set never combines with a set that has events, and a set whose prose and
events are out of step is not offered at all.
`,
}
