import type { RitualSkill } from '../types'
import { asBullet, NO_INPUT_GUARANTEE, REFRESH_COMMANDS } from './shared'

export const overviewSkill: RitualSkill = {
  name: 'ritual',
  description:
    'Entry point for working with Ritual, a Magic: The Gathering toolkit that manages decks, collections, and wanted lists as Markdown files. Use when a workspace has decks/, collections/, or wanted/ folders or a ritual.config.json, or when the user mentions Ritual, MTG decks, collections, or wanted lists, asks how many cards or how much value their lists hold across several of them (ritual lists --summary), asks which lists hold a card or where a card is (ritual where), or asks to update Ritual itself (ritual self-update) or to diagnose or report a Ritual problem (ritual doctor).',
  body: `# Ritual — Magic: The Gathering decks, collections & wanted lists

Ritual is a CLI that manages Magic: The Gathering **decks**, **collections**, and
**wanted lists** as plain Markdown files in a workspace directory, and can publish
them as a static website. This is the entry-point skill; the focused \`ritual-*\`
skills cover each area in detail.

## Recognising a Ritual workspace

The current directory (or one passed with \`--base-dir <path>\`) is a Ritual
workspace if it contains \`decks/\`, \`collections/\`, or \`wanted/\` folders, or a
\`ritual.config.json\`. Confirm Ritual is installed with \`ritual --help\`, which
describes the core commands and only names the rest; \`ritual help --all\`
describes every command, the advanced ones (\`migrate\`, \`detect-changes\`,
\`list-all-cards\`, \`dep-license\`) included.

## Workspace layout

- \`decks/<name>.md\` — one deck per file
- \`collections/<name>.md\` — collections of owned cards
- \`wanted/<name>.md\` — cards you want to acquire
- \`<name>.changes.md\` — append-only changelog next to each list (auto-maintained;
  each entry is prose \`- \` lines plus a fenced \`ritual-changes\` block of JSON-Lines
  events: the block is what Ritual reads back, the prose is rendered only and is
  always English whatever the UI locale; an entry with no block is prose-only: its
  prose is kept, and it shows no events)
- \`<name>.md.sha256\` — a hash of the list as Ritual last wrote it, which lets
  \`ritual detect-changes\` tell Ritual's own writes from hand edits and log the
  hand edits; commit it with the list (the first command that creates one in a
  workspace prints a one-line note saying so, on stderr)
- \`<name>.art.json\` — optional custom-art sidecar next to a list, mapping card
  \`&N\` ids to a replacement image (see **Custom art** below)
- \`<name>.categories.json\` — optional per-list category sidecar (plus its
  \`.sha256\`), mapping card **names** to their categories (see **Categories** below)
- \`ritual.config.json\` — configuration (optional: reading config never creates
  it, so a workspace only has one once \`config set\`/\`unset\`, \`init-site\`, the
  admin Settings page, or the MCP \`update_config\` tool writes it)
- The **card cache** is not in the workspace: it is one per-user folder every workspace
  shares (\`~/.cache/ritual\` on Linux, \`~/Library/Caches/ritual\` on macOS,
  \`%LOCALAPPDATA%\\ritual\\cache\` on Windows), unless \`RITUAL_CACHE_DIR\` or the
  \`cacheDir\` config key names another (relative paths resolve against the workspace, so
  \`cacheDir: cache\` keeps a per-workspace \`cache/\`). \`ritual cache status\` prints the
  folder in use (\`cacheDir\`, \`cacheDirSource\` in JSON: \`env\`, \`config\` or \`default\`).
  \`cacheDir\`/\`RITUAL_CACHE_DIR\` refuse a leading \`~\` (write the full path), a root, the
  home folder, the workspace itself and list folders (usage error, exit 2). It is downloaded data, never hand-edited (rebuild it with
  \`ritual cache preload-all\`): \`cache.json\` is the Scryfall card cache (\`cards\` keyed by
  card name, each holding that name's printings as Scryfall card objects: set and collector
  number, EDHREC rank, TCGplayer (USD) and Cardmarket (EUR) market prices per finish,
  legalities), \`cardkingdom.json\` is Card Kingdom's buylist feed, and \`tags.json\` holds
  Scryfall Tagger tags.
  These are **internal formats** that change without notice, and \`cache.json\` can run to
  hundreds of MB, so **do not parse them**. Every value in them reaches you through a command:
  \`export --columns ...,scryfallId,edhrecRank\` (per line), \`price --output json\`
  (\`price\`, \`edhrecRank\`, \`typeLine\`, \`cmc\` per entry), and \`sell --output json\`
  (CK's \`priceBuy\` beside \`tcgplayerPrice\`, \`offerRatio\`, \`edhrecRank\`, \`ownedCopies\`
  and each entry's \`cardIds\`; see the **ritual-collections** skill)

A list is addressed by its **name** = the file basename without \`.md\`
(e.g. \`decks/Winota Stax.md\` → \`Winota Stax\`). A name typed **exactly** as the file
spells it always selects that one list, before any folding, which is the escape hatch when
two names look alike. Otherwise most commands resolve a name across all three types,
ignoring case, accents, separators, apostrophes, and the punctuation a file name
cannot hold (so \`cafe\` matches \`Café\`, \`winota-stax\` matches \`Winota Stax\`, and
\`Atraxa: Praetors' Voice\` matches the \`Atraxa Praetors' Voice.md\` that name created);
then by unique substring. When a name matches lists of **different**
types, pass a type flag (\`--deck\`, \`--collection\`, \`--wanted\`) or prefix the name
(\`deck:staples\`). Commands taking more than one list (\`diff\`'s two sides,
\`export\`'s list arguments, \`move\`'s \`--from\`/\`--to\`) suggest the prefix, since one
whole-command flag cannot scope a single argument. A prefix that contradicts a type
flag (\`delete deck:X --collection\`) is a usage error, not a silent override. When the
matches are all the **same** type, no type selector can help: type more of the name,
or the full name exactly as spelled. The error's last line always names the
remedy that applies. A name that matches nothing gets up to three
existing lists close to it as a suggestion ("No collection named 'Trade Bindr'
found. Did you mean 'Trade Binder'?"); under \`--output json\` its \`messageKey\` is
then \`errors.resolveList.didYouMean\`.

**Discovering lists:** \`ritual lists\` is the discovery primitive: it enumerates
every deck, collection, and wanted list as a headed table of type and name, plus a
file column (the slug) only when some list's file name differs from its name (the
text type column is worded in the UI language, e.g. \`wanted list\`). Filter with
\`--deck\`/\`--collection\`/\`--wanted\`, and pass \`--output json\` for machine-readable
\`{listType, slug, name}\` objects whose \`listType\` is always \`deck\`/\`collection\`/\`wanted\`. Every
CLI JSON payload names a list as \`listType\` + \`slug\` (+ display \`name\`), as the MCP
tools do: a single-list result's list, a \`move\`'s \`from\`/\`to\`, every report row. Prefer it over
globbing the workspace folders.

**Counting and valuing many lists:** \`ritual lists --summary\` reads every list once
and reports each one's entries (lines) and cards (copies), plus totals across them;
add \`--source <store>\` for each list's value. Use it instead of reading or pricing
lists one by one: \`ritual lists --summary --collection\` (cards across all
collections), \`--name box\` (lists whose name has every term), \`--deck --section
Commander --section Main\` (deck boards that count, exact heading), \`--label\`,
\`--format\`, \`--no-empty\`, named lists as arguments (\`deck:Burn\`), and \`--sort
name|quantity|value\` with \`--ascending\`/\`--descending\` and \`--limit\` (the totals
still cover every selected list). \`--sort value\` needs \`--source\`. Every one of
these options needs \`--summary\`. Under \`--output json\` each row is
\`{listType, slug, name, counts, value?, …}\` (the same \`listType\` + \`slug\` + \`name\`
plain \`lists\` returns), with \`totals\` and, across types, \`typeTotals\`; \`warnings\` are
message objects naming their list as \`list: {listType, slug}\` (an unreadable list, a
skipped line, missing prices), so a short total is never silent. Prices that cannot be
had (empty cache, no Card Kingdom feed) leave the counts with a warning; only
\`--sort value\` then fails (exit 1), since that order cannot be had.

**Finding a card across lists:** \`ritual where "<card>"\` answers "which of my lists
holds this card, and where in it?" from your own list files (read-only, offline: no card
cache, no network). The name matches **exactly** by default (case, accents and
punctuation folded; a double-faced card's front face counts), so \`ritual where "Ajani
Goldmane"\` never also lists \`Ajani, Nacatl Pariah\`; add \`--fuzzy\` to match every card
whose name contains all the words, in any order (several cards, closest name first).
Narrow with \`--deck\`/\`--collection\`/\`--wanted\` (one at most) and \`--set <code>\`. Each
text row is one card in one section of one list with its copy count: quantity, card, list
type, list name, section, and the printing as a card line writes it (\`LEA:161 [foil]\`,
the labels in force, tags, note; \`no printing\` for a name-only line). Under \`--output
json\` the payload is \`{cards, warnings}\`, one object per **physical copy** (a deck line
of 3 is three objects): \`key\`, \`listType\`, \`listSlug\`, \`listName\`, \`section\`, \`name\`,
the printing fields (\`set\` lowercase), \`labels\` (the line's own override),
\`effectiveLabels\` (absent on wanted lists), \`tags\`, \`note\`, \`cardId\` (on a line
the file has not numbered yet, the \`&N\` its next write gives it), \`copyIndex\`, and on such an unnumbered line alone
\`contentHash\` (the version of the file that \`cardId\` belongs to); \`--output ndjson\` streams the copies. These are exactly
the rows the MCP find_cards tool returns. Feed \`cardId\` to \`set-card\`, \`move\` or
\`remove-card --card-id\`. When nothing matches it exits 3 with messageKey
\`cli.where.notFound\`; after an exact miss the error lists the held names a term search
finds (in \`--output json\`, the error's \`details.suggestions\`) so you can retry with the
right name or \`--fuzzy\`. Use it instead of grepping list files.

**List lifecycle:** \`ritual new <deck|collection|wanted> "<name>"\` creates a list
(plurals such as \`decks\` or \`"wanted lists"\` are accepted too, as by
\`import --type\`; \`-f/--format\` for
decks, default \`commander\`; a deck whose format has a command zone starts with an
empty \`## Commander\` section before \`## Main\`), \`ritual rename <list> "<new name>"\`
renames one (file, sidecars, and front matter together), and
\`ritual delete <list> --confirm "<name>"\` deletes one (\`--confirm\` must repeat the
display name; without it a terminal prompts). \`new\` and \`rename\` **refuse** a name
that resolves to an existing list of the same type (\`atraxa superfriends\` beside
\`Atraxa Superfriends\` is an error, not a second deck), so no two lists ever share
one addressable name; re-spelling a list's own name (capitalization, punctuation) is
allowed. \`rename --output json\` returns \`newFilePath\`/\`oldFilePath\`, and
\`delete --output json\` returns \`deletedFiles\` and \`trashDir\`: a deleted list's files move into the
workspace's \`.trash/<time>-<type>-<slug>/\` folder (\`trashDir\` is absolute; workspace-relative paths kept
inside it), so moving them back restores it. \`ritual diff <listA> <listB>\` compares any two lists by card name
(\`--by printing\` for exact printings).

**File naming:** creating a list names its file exactly as the list is named: case,
spaces, and punctuation are kept (\`ritual new deck "Winota Stax"\` → \`decks/Winota Stax.md\`,
not \`winota-stax.md\`). Only what file systems reject is cleaned up: the characters
\`/ \\ : * ? " < > |\` are stripped, runs of dots collapse to a single dot, leading and
trailing dots are trimmed, and a name with nothing usable left is an error. Older
lists may still have hyphenated file names; they resolve by name as normal, and their
display name comes from the file's first \`# Title\` heading (every list type),
falling back to the file name. A list's title and its file name are **one name**, unique per
list type: no two lists of a type share a title, so a title names a list as surely as its file
name does. Change a title with \`ritual rename\` (which renames the file with it), never by
editing the \`# Title\` heading by hand.
\`ritual cleanup\` renames files whose names drifted from their titles (old hyphenated names,
a hand-edited heading, a file renamed on disk) in one pass, through the same rename; a title
another list already goes by, or two lists sharing a title, is reported (\`renameBlockedBy\` /
\`sharesTitleWith\` in its JSON) for the user to settle with \`ritual rename\`, and fails
\`--check\` and a real run (exit 1), as does a title no file can be named after. \`ritual doctor\` warns about all of these. Cleanup also renames
card lines spelled with a repeated face (\`Steam Vents // Steam Vents\`, Scryfall's name for a
reversible printing, which the card cache files under \`Steam Vents\`) to the card's own name,
moving their category assignments along, and combines identical deck lines (same card, printing,
labels, tags, note and custom art, a missing note or art matching only another missing one, in
one section) into the first, which keeps its \`&N\`. Each combine is
listed in \`linesCombined\` and logged to \`.changes.md\` (left to \`detect-changes\` for a
hand-edited file).

## File format

Full reference: the **List File Format** docs page (\`/list-format/\`). Every list is
optional YAML front matter, a \`# Title\` H1 (all three types; there is no \`name:\`
key), then \`## Section\` headings and \`- \` bulleted card lines. The canonical line
every write emits, in this order, with defaults omitted:

\`\`\`
- [qty] Name (SET:CN) [finish] [cond] [lang] [labels] #tag, tag {note} &N
\`\`\`

\`\`\`
---
format: commander
---

# Winota Stax

## Commander

- 1 Winota, Joiner of Forces (IKO:216) &1

## Main

- 3 Counterspell (LEA:55) [foil] &12
- 1 Sol Ring &5
\`\`\`

\`\`\`
# My Collection

- Black Lotus (LEA:232) [LP] [keep] {first edition} &7
\`\`\`

\`\`\`
# Wants

- Counterspell &3
\`\`\`

- **Decks** carry the copies as a quantity on the line; **collections and wanted lists
  hold one line per copy** and write no quantity.
- \`(SET:CollectorNumber)\` pins a printing; set codes are written **UPPERCASE** in
  files. **Collection lines always carry a printing**: a printing-less collection line
  is refused (\`missing-printing\`) and blocks whole-file writes until fixed. Deck and
  wanted lines may be name-only.
- \`[foil]\`/\`[etched]\` is the finish (\`nonfoil\` unwritten), \`[LP]\`/\`[MP]\`/\`[HP]\`/\`[DMG]\`
  the condition (\`NM\` unwritten), \`[ja]\`-style tokens the **language**: a lowercase
  Scryfall code (\`en es fr de it pt ja ko ru zhs zht he la grc ar sa ph\`; \`zhs\`/\`zht\`
  for Chinese, not ISO codes), omitted for English so a bare line always means \`en\`.
  \`{...}\` is a note, greedy to the last \`}\`.
- \`[sale]\`/\`[sale,trade]\`/\`[keep]\`/\`[proxy]\`/\`[trade,no-sale]\`/\`[no-proxy]\` is a **card
  label override**, which **adjusts** the list's front-matter default: a plain label
  adds it, \`no-<label>\` takes an inherited one away (positives first, then negatives).
  \`sale\` and \`trade\` combine, \`keep\` and \`proxy\` each stand alone (and displace an
  inherited label they cannot combine with); a label both set and negated is a warning.
  Collections take all four, **decks take \`proxy\`/\`no-proxy\` only** (another label on a deck line
  is a warning that keeps the card and drops the token), and **wanted lists carry
  neither labels nor a condition**: such a token on a wanted line is a named refusal of
  that line. A card's *effective* labels are its positives plus the default minus its
  negated labels. See the **ritual-collections** and **ritual-decks** skills.
- **Read tolerances** (rewritten to the canonical form on the next save): bracket
  tokens in any order; any whitespace run; the \`- \` bullet is optional on a deck line
  (a deck line is recognized by its leading quantity; a flat-list line by its bullet);
  \`4x\` quantities (four or more digits are a quantity **only** with the \`x\`:
  \`1996 World Champion\` is a name, so 1,000+ copies are written \`- 1234x Sol Ring\`);
  a quantity on a collection/wanted line (\`- 4 Sol Ring (C21:240)\`
  reads as four copies and is **expanded to four lines on save**, an advisory, never a
  refusal; the first copy keeps the \`&N\`); Arena/MTGO \`Name (SET) CN\` and Moxfield
  \`Name (SET) *F* CN\` printings; \`//\` comment lines (dropped on write); \`_\` in set
  codes. A refused line (an unknown or disallowed token, a collection line with no
  printing) is a warning naming the file, line, and token, and blocks every
  whole-file write of that file; line-preserving commands leave it alone.
- **Quantities:** a bare quantity is at most three digits (\`999 Sol Ring\`); 1,000 or
  more copies take the \`x\` (\`- 1234x Sol Ring\`). An unmarked run of four or more
  digits is the start of the card name, so \`- 1234 Sol Ring\` is one copy of a card
  named "1234 Sol Ring", and Ritual writes a digit-led card as \`- 1 1996 World Champion\`.
- **Sections** are matched by exact name (case-insensitive) against a closed table:
  \`Commander\`/\`Commanders\`/\`Command Zone\`, \`Companion\`, \`Oathbreaker\`/\`Signature
  Spell\`, \`Sideboard\`, \`Maybeboard\`, \`Tokens\`/\`Token\`, \`Main\`/\`Mainboard\`/\`Deck\`.
  **Every other name is a main-deck section**: \`## Token Generators\` or
  \`## Sideboard (post-board)\` is not special. Maybeboard and Tokens count toward no
  total and are left out of every decklist export.
- \`&N\` is a **stable internal card ID**. Never hand-author or renumber these: the tools manage them.
  Commands that add or edit card lines (editors, card mutations, imports, syncs \`deck-sync pull\`/\`push\`
  and \`collection-sync\` (not \`deck-sync status\`/\`link\`), \`cleanup\`,
  the site build, and the admin/MCP servers) backfill missing IDs on startup and persist
  them to the files. \`set-list-image\` backfills **conditionally**: only when the run names a
  card (\`--card\`, or the wizard's card picker), since \`--file\`/\`--url\`/\`--default\` never
  read an \`&N\`. Read-only commands (\`lists\`, \`where\`, \`diff\`, \`price\`, \`sell\`, \`export\`,
  \`list-all-cards\`, \`history --show\`, ...), the front-matter-only \`metadata\` command, the
  sidecar-only \`categories\` command (it writes a sidecar and a changelog, never card lines)
  and the \`new\`/\`rename\`/\`delete\` lifecycle never touch card lines, and \`-n\`/\`--dry-run\` writes nothing, including that backfill.
- A card line may carry tags: one \`#\` token holding a comma-separated list (\`#Ramp, Card
  Draw\`), after the labels and before the note, on every list type. Tags are the owner's free-form
  vocabulary, spaces and case kept, and the \`#\` is file punctuation no UI shows; see the
  **ritual-edit** skill (\`set-card --tag\`/\`--untag\`, \`add-card --tag\`, the editor's
  \`🔖 Edit Tags\` action). Front-matter \`tags:\` on a deck describes the list, not its cards.

**Fenced code blocks are prose.** Anything inside a \`\`\`\` \`\`\` \`\`\`\`/\`~~~\` fence in a list file is
ignored by card parsing: a card-looking line there is not a card, a \`## Heading\` there is
not a section, an \`&N\` there is not an ID in use, and none of it warns. Fenced lines are
never a mutation target and never get an ID stamped into them, so a block survives every
line-preserving edit byte-for-byte. An **unclosed fence extends to the end of the file**
(CommonMark), so a stray fence hides every card below it, and an \`add-card\`/\`move\` that
would append past it is refused rather than write a line no parse can see. The whole-file
rewrite paths cannot re-emit a fenced block: admin editor saves, \`import --append\`, and a
\`move\` with a deck on either side refuse such a file; \`cleanup\` skips its content rewrite;
the syncs hold it back behind the unreadable-lines gate. A \`ritual edit\` session warns on
load but still drops the block on save.

One shape the whole-file paths **do** delete, on purpose and without refusing: a deck's
empty **extras** section (a \`## Maybeboard\`/\`## Tokens\` header with no cards under it).
Extras count toward no total, so the header holds nothing to lose. Every whole-file write
clears it, and \`cleanup\` names it (\`Dropped empty section: Maybeboard\`) while still
rewriting. Any other empty heading (\`## Sideboard\`, \`## Commander\`, \`## Creatures\`) in a
deck with cards elsewhere is kept instead: it is written back bare, with no warning, and
removing or moving a section's last card leaves its heading the same way.

A deck's YAML front matter carries its \`format:\` and \`tags:\` (a fixed set of keys, see
the **ritual-decks** skill; the deck's name is its \`# Title\` H1, never a front-matter key). A deck with no \`format:\` is treated as Commander when it
has a \`## Commander\` section, and the tools write that down on the next save.
A **collection's** YAML front matter carries its default card labels
(\`labels: [sale, trade]\` or \`labels: [keep]\`), and a **deck's** carries
\`labels: [proxy]\`, the same key restricted to the labels that type takes;
wanted lists carry no labels. All three types carry \`description:\`, the prose
blurb the published site prints above the cards (\`ritual metadata set <list>
description "…"\`), and \`image:\`, the list's cover on the published site (see
**List cover images** below). Between them, these are the only front-matter keys a wanted
list defines. A flat list's block round-trips byte-for-byte through every save.

**Three kinds of thing you can say about a card**, deliberately different:

| Kind         | Belongs to                  | Vocabulary                       | Ordered?                     | Follows a move?                       | Where it lives                   |
| ------------ | --------------------------- | -------------------------------- | ---------------------------- | ------------------------------------- | -------------------------------- |
| **Label**    | a card line (\`&N\`)          | closed (\`sale trade keep proxy\`) | no                           | as far as the destination type allows | \`[…]\` token on the line          |
| **Tag**      | a card line — the *copy*    | open                             | no                           | **always**                            | \`#a, b\` token on the line        |
| **Category** | a card **name** in one list | open, per list + config defaults | yes — the first is *primary* | **never**                             | \`<name>.categories.json\` sidecar |

A label instructs Ritual (\`[proxy]\` changes pricing). A tag is a property of the physical
copy. A **category** is the card's role in this one list, which is what Archidekt calls a category
and Moxfield a tag.

## Categories

A per-list \`<name>.categories.json\` sidecar records each card **name**'s categories in that
list, plus the vocabulary's display order:

\`\`\`json
{
  "order": ["Ramp", "Draw", "Removal", "Artifacts"],
  "cards": {
    "Rhystic Study": ["Draw"],
    "Sol Ring": ["Ramp", "Artifacts"]
  }
}
\`\`\`

- **Keyed by card name, not \`&N\`.** One assignment covers every line of that name in the
  list, whatever its printing, section or quantity; lookups fold case and whitespace. A
  category never follows a card to another list.
- **Ordered per card, first is primary** — the one the site groups by. \`order\` is the
  vocabulary's display order; names a card uses but \`order\` does not list are appended on
  the next Ritual write (the configured \`defaultCategories\` first, then the rest).
- **A name is any non-empty plain text without a comma or a control character** (looser
  than the tag rule, since a category is never written on the card line; case kept).
- **It carries its own \`.sha256\` and is part of the list's recorded history** — unlike
  \`<name>.art.json\`, which records nothing. Edits appear in the list's \`.changes.md\` as
  \`Set categories of "Sol Ring" to Ramp, Artifacts\`, \`Renamed category "Draw" to "Card Draw"\`
  and \`Set category order to …\`, and a hand edit to the sidecar is picked up by
  \`detect-changes\`.
- **A malformed sidecar is refused whole** and never silently overwritten; an empty one is
  deleted rather than written as \`{}\`.
- Entries naming cards the list no longer holds are kept with a warning and pruned by the
  list's own save, by a \`move\` that rewrites it, or by \`cleanup\`.

Edit them with \`ritual categories\` (\`list\`/\`rename\`/\`order\`/\`remove\`),
\`set-card --categories\`/\`--no-categories\`, or the editors' \`🗂 Edit Categories\` action and
the list menu's \`🗂 Rename Category…\` / \`🗂 Reorder Categories…\` rows. See the
**ritual-edit** skill.

Over MCP: \`get_list\` reports the list's \`categories\` and each card's own; \`apply_changes\`
takes \`set-categories\` (by name, whole list, \`[]\` clears), \`rename-category\` and
\`set-category-order\`.

## Custom art

Any card in any list can show a **custom image** in place of the printing's own
scan (a proxy's artwork, an altered card, a photo of the physical copy). The
mapping is stored in a per-list \`<name>.art.json\` sidecar keyed by the card's \`&N\`
id, each entry naming either a file under the configured art directory or an
image URL:

\`\`\`json
{
  "5": { "file": "proxies/sol-ring.jpg" },
  "12": { "url": "https://example.com/art/bolt.png" }
}
\`\`\`

\`ritual config set artDir <path>\` picks the directory (default \`./art\`,
resolved against the workspace like \`decks/\`); nothing creates it, and a missing
one means no local art. Files are **referenced, never uploaded**: put the
image there yourself, then point at it with a forward-slash relative path that
stays inside the directory and ends in \`.avif\`, \`.gif\`, \`.jpeg\`, \`.jpg\`,
\`.png\` or \`.webp\` (the extensions the art route serves; a URL is not
extension-checked). Set it with \`ritual set-card <list> <card> --art\`
(see the **ritual-edit** skill), the \`ritual edit\` TUI's \`🎨 Set Custom Art\` card
action (the one deferred writer: staged in the session and written by its save), the
admin editors' **Set Custom Art…** card action, or the MCP \`set_card_art\` tool. Custom art is list *metadata* like a primer: it never
changes a card (a list whose line has no \`&N\` yet is numbered first) and records **no** changelog entry (every writer but the
\`edit\` TUI's also writes it immediately, needing no save). Building the site copies referenced files into \`dist/art/\` and embeds the
URL in the card; \`ritual serve --api\` serves them live from the art directory.

Custom art **also removes the card's price**, on the same rule as the \`proxy\`
label: a card with art of its own is not the printing a price is quoted for.
It prices as **0** in \`ritual price\` and on the site (unpriced reason
\`custom-art\`, which is *not* counted as an unpriced card), and it never appears
in \`ritual sell\`, the buylist quotes, or the sell cart. Surfaces show
\`CUSTOM\` where a price would be (\`PROXY\` for a proxy without custom art,
and \`CUSTOM\` when a card is both).

The sidecar follows the card lines automatically, because an \`&N\` freed by a
removal is handed to the next card added: removing a card (or a whole deck line)
drops its art entry, a cross-list move carries the entry to the id the
destination's new line gets (\`ritual move\`, the editors' move-to-another-list,
and the \`edit\` TUI's alike), a write that folds identical deck lines re-files it, and a
sync that pulls removals in (\`deck-sync pull\`, \`collection-sync\`) drops the
entries of the cards it removed. A removal is final for the art even when the
same edit re-adds the card and the new line takes the same \`&N\` back: a re-added
card is a new copy, so set its art again if it should have one. Art returns on
its own only by *undoing* the removal (the \`edit\` TUI's \`↩️ Undo Last Edit\` and
the web editors' undo, which reclaim the original id). Only a hand edit
(or another tool deleting a card line) can leave art behind pointing at an id the
list no longer has; that shows up as a load/build warning naming the raw ids.

## List cover images

Every list shows one **cover image** on the published site: the picture on its
tile on the index page and in Quick Switch. By default that is chosen for
you: a commander deck shows its commander, every other list its most expensive
printing. A list overrides it with an \`image:\` key in its front matter, which
decks, collections and wanted lists all carry:

\`\`\`yaml
image:
  card: 12                            # the &N of a line in THIS list
image:
  file: alters/atraxa.png             # art-dir-relative, same rules as custom art
image:
  url: https://example.com/cover.jpg  # absolute http(s), used verbatim
\`\`\`

**The mapping is the only spelling.** A scalar \`image: &12\` is a YAML *anchor*
that parses to \`null\`, not to the string \`&12\`, so scalars are rejected
outright rather than half-understood; there is likewise no \`image: default\`:
removing the key (or writing \`null\` through an API) is how a list goes back to
the built-in rule. \`file\` obeys the custom-art rules exactly (forward slashes,
inside the art directory, one of the servable extensions), and \`url\` must be an
absolute \`http(s)\` URL but is never fetched, so one that points at nothing fails
only in the browser.

Set it with \`ritual set-list-image\` (\`--card\`, \`--file\`, \`--url\`,
\`--default\`, or no flag for a wizard), the admin editors' **Cover
Image** button, the MCP \`set_list_metadata\` tool's \`image\` field, or by hand.
\`ritual metadata\` deliberately does **not** write it (a cover is a mapping,
which that command's scalar values cannot spell), though \`metadata list\`
still reports what is stored (\`get\`, like \`set\`, points you here instead).

\`\`\`bash
ritual set-list-image "Winota Stax" --card 12       # &12 in this deck; &12 also works
ritual set-list-image "Main Binder" --file alters/binder.png
ritual set-list-image "To Buy" --wanted --url https://example.com/cover.jpg
ritual set-list-image "Winota Stax" --default      # remove the key
ritual set-list-image                              # wizard: pick list, mode, then the image
\`\`\`

The three modes fail differently, on purpose:

- **\`card\`** is verified against the list *as it is written*: a write naming an
  \`&N\` the list does not carry is rejected (CLI exit 2, HTTP/MCP 400) rather than
  stored. The reference then **follows the card lines** the way custom art does
  (removing that card clears the key, and a write that folds the line into an identical
  one points it at the line that stays), because an \`&N\` freed by a removal is handed to the next card added, and a
  stale cover would silently show an unrelated card. A card whose printing cannot
  be resolved falls back to the default cover silently.
- **\`file\`** has only its *shape* checked when written: unlike a card's custom
  art, which is refused when the file is not there, a cover may name an image you
  add later. The site build warns about a path with nothing behind it (the same
  \`Custom art file not found\` line a card's missing art produces) and falls back to
  the default cover.
- **\`url\`** must be an absolute \`http(s)\` URL (anything else is rejected) and is
  never fetched, at write time or build time.

**Prefer the CLI (or the web admin / MCP server) over hand-editing files**, so the
\`&N\` IDs and \`.changes.md\` changelog stay correct. Reading files directly for
inspection is fine. To normalize a whole workspace, meaning canonical formatting (bullets,
token order, expanded flat-list quantities, repeated-face card names like \`Steam Vents // Steam Vents\` folded onto the card with
their categories following, identical deck lines combined), file names that match list names, and a \`format:\` on every deck, run
\`ritual cleanup\`
(\`-n\`/\`--dry-run\` to preview; \`--check\` to also exit 1 when any file would
change, for hooks and CI; \`--skip-formats\` to never prompt for deck formats,
leaving formatless decks untouched and reported). A file it cannot read or parse
is named, skipped, and reported with \`unreadable: true\` while its siblings are
still cleaned; one whose cleanup cannot be saved is left as it was with
\`notSaved: true\`. The first exits 1 in **every** mode,
including \`--dry-run\`; the second on a real run. Under
\`--no-input\`, a real run that needs the deck-format prompt is a usage error
(exit 2), not an unreadable file; pass \`--skip-formats\` to avoid the prompt.

## The ritual-* skills

- **ritual-decks** — create, import, sync, and price decks
- **ritual-collections** — manage, sync (Archidekt), price, and sell (Card Kingdom buylist) collections
- **ritual-wanted** — manage and price wanted lists
- **ritual-edit** — card edits across any list: one-shot non-interactive commands (\`add-card\`, \`remove-card\`, \`set-card\`, \`note\`, scripted \`move\`), the unified interactive editor, and card exports (CSV, JSON, plain text, Markdown)
- **ritual-cards** — look up cards and run Scryfall searches
- **ritual-site** — build, serve, and administer the published site, the CI publishing pipeline, the MCP server, and bringing a workspace up to date after upgrading Ritual (\`ritual migrate\`)

## Global options (work on every command)

- \`--base-dir <path>\` — operate on a workspace other than the current directory
  (the \`RITUAL_BASE_DIR\` environment variable does the same; the flag wins). The
  path must already be an existing directory: Ritual never creates it, and a
  path that is missing, not a directory, or unreadable is a usage error
  (exit 2), so a typo can never read as an empty workspace
- \`--cache-server <host:port>\` — share a card/price cache with other instances
  (the \`RITUAL_CACHE_SERVER\` environment variable does the same; host one with
  \`ritual cache server\`). A malformed address is a usage error (exit 2)
- \`--locale <tag>\` — the language of Ritual's **own interface text**, as a
  BCP-47 tag (\`de-AT\`, \`ja\`). The \`RITUAL_LOCALE\` environment variable and the
  \`uiLocale\` config key do the same at lower precedence:
  \`--locale\` → \`RITUAL_LOCALE\` → \`uiLocale\` → the OS environment → \`en\`.
  A malformed tag on the flag is a usage error (exit 2); a malformed
  \`RITUAL_LOCALE\`/\`uiLocale\` warns and falls through to the next tier. This is
  **not** \`defaultLanguage\` (which picks which *printing* of a card is used):
  the two are independent, and a Japanese interface listing English cards is a
  valid combination. A locale Ritual ships no dictionary for renders in English
  rather than failing. The OS-environment tier reads \`LC_ALL\`/\`LC_MESSAGES\`/
  \`LANGUAGE\`/\`LANG\` only; asking Windows or macOS directly costs a subprocess and
  happens **only** under \`ritual locale --detect\`
${asBullet(NO_INPUT_GUARANTEE)}

Exit codes are uniform across commands: **1** runtime error, **2** usage error,
**3** not found. A missing resource (a list, file, or sidecar that is
not there) is always **3**, never 1. **4** means updates are pending, and only
\`ritual migrate --check\` (workspace updates) and \`ritual self-update --check\`
(a newer Ritual release) use it.

A stderr line saying **this workspace has pending updates** is advisory: the
command still ran with its normal output and exit code. Run
\`ritual migrate --dry-run\`, show the user the plan, and ask before applying
(details in **ritual-site**).

A stderr line saying **Ritual X is available** is informational too: a newer
release exists, and nothing changed. Mention it if relevant, but never run
\`ritual self-update\` without asking the user first.

**When Ritual itself fails.** A failure Ritual did not anticipate (a bug, not a
refusal) prints its message plus one line: **This looks like a bug in Ritual**,
how to see details (\`RITUAL_DEBUG=1\`, which prints the full stack trace), and
the issue tracker to report it at. Re-run with \`RITUAL_DEBUG=1\` to capture the
trace, and run \`ritual doctor\` (read-only, offline) to see the setup: Ritual
version and install, the workspace and its list counts, list titles that no longer name
their files or that two lists share, every invalid
\`ritual.config.json\` setting, pending workspace updates, and the card cache.
Its text output is meant to be pasted into a bug report; offer to draft one, but
let the user file it. A failure of the machine around Ritual (a permission
error, no network) prints just its message.

**When a save was cut off.** A save is all or nothing: the list, its history, the
art and categories that follow its cards, and any other list a move touches change
together, or not at all (an import or sync of several lists saves each on its own).
If Ritual was stopped in the middle, the next command finishes the save first. When
a file was edited by hand since, a run without a terminal exits 1 and names it: ask
the user to run \`ritual lists\` in a terminal and choose which version to
keep (the other goes to \`.backups/\`). \`--dry-run\`, \`migrate --check\` and
\`detect-changes\` exit 1 until \`ritual lists\` has finished the save. A save that
reports a file it could not replace (locked, read-only) changed nothing. If part of
the interrupted save is gone, Ritual gives it up, puts what is left in
\`.backups/\` and names files to check: tell the user which. Never delete \`.journal/\` or
\`*.ritual-save-*\` files.

## Scripting conventions (uniform across commands)

- \`--output text|json|ndjson\` always selects the **stdout envelope**, never a
  file format or destination. \`json\` emits exactly one document per run (a
  card batch or a multi-page search is still one array); \`ndjson\` streams one
  object per line. Errors go to stderr as
  \`{"error":{"code","messageKey?","messageParams?","message","details?"}}\` in the structured
  modes: \`code\` and \`messageKey\` are locale-invariant (match on those, never
  on prose), while \`message\` follows the UI locale. A keyed engine failure (a
  cache lock that timed out, a failed Archidekt request) is \`code:
  "runtime_error"\` with its \`messageKey\`/\`messageParams\` and exit \`1\`. An
  unexpected internal failure uses the same envelope and code, carrying no
  \`messageKey\` (there is no catalog entry behind it) and \`details\` of
  \`{kind, issuesUrl}\`: \`kind\` is \`bug\` (report it at \`issuesUrl\`) or
  \`environment\` (a system or network error, the user's to fix);
  \`RITUAL_DEBUG=1\` adds the stack trace as \`details.stack\`. Three
  exceptions, all deliberate: \`scry\` and \`sell\` add a fourth value
  \`--output csv\` (Scryfall's server-side CSV and Card Kingdom's sell-cart
  upload format, respectively; \`sell\`'s csv is a different payload, not the
  report re-rendered), and \`export\` has no \`--output\` (its stdout
  payload *is* the export; pick the format with \`--format csv|json|text|md\`,
  redirect with \`--out\`).
- \`--quiet\` suppresses progress and status chatter **only**. The structured
  payload always emits, so \`--quiet --output json\` is clean JSON with no
  surrounding noise. Errors and data-loss warnings (an unparseable card line, a
  change skipped as a conflict, a truncated result set) always reach stderr
  regardless. A command with no chatter does not register the flag
  (\`card\`, \`diff\`, \`where\`, \`scry\`, \`cache status\`, \`dep-license\`, \`history\`,
  \`login status\`, \`deck-sync status\`, \`skills list\`).
- Piping structured output into an early-closing reader (\`… --output ndjson |
  head\`) is a clean exit 0, not a crash.

${REFRESH_COMMANDS}

## Setup

\`\`\`bash
ritual login archidekt            # log in to Archidekt (for imports/sync)
echo "$PASS" | ritual login archidekt --username you --password-stdin  # headless login
ritual login status               # stored login + whether its session still authenticates
                                  #   exit 0 usable, 1 expired (re-login), 3 nothing stored
ritual login logout               # remove the stored Archidekt session
ritual config set <prop> <value>  # set a config value (dot notation for nested keys)
ritual config set defaultPriceSource cardkingdom  # store price commands/displays default to
                                  #   (tcgplayer | cardkingdom | cardmarket | cardhoarder; its
                                  #   currency follows). Unset = first priceSources entry
ritual config set priceSources tcgplayer cardkingdom  # stores the sites offer prices from
                                  #   (tcgplayer = Scryfall USD, cardmarket = Scryfall EUR,
                                  #   cardkingdom = CK NM retail, cardhoarder = MTGO tix); sites
                                  #   offer only these stores' currencies. Default tcgplayer; remove every
                                  #   entry (--remove) to hide all site prices. cardkingdom makes
                                  #   builds/servers download the ~70 MB CK feed like sell mode
ritual config set defaultCategories Ramp Draw Removal  # global category vocabulary: what new
                                  #   lists suggest and the order categories are listed in
                                  #   (--add/--remove edit it; no commas or control characters)
ritual config set defaultLanguage ja   # language stamped on newly added cards (Scryfall codes;
                                  #   aliases like jp/Japanese normalize). Non-en switches cache
                                  #   downloads to Scryfall's much larger all-cards bulk
ritual config set searchDebounceMs 250 # web editors' add-card search debounce in ms (0 disables)
ritual config set updateCheck false  # stop the daily "Ritual X is available" stderr notice
                                  #   (RITUAL_NO_UPDATE_CHECK=1 does the same per process)
ritual config set artDir ./art    # directory custom card art is referenced from (default ./art)
ritual config set uiLocale de-AT  # language Ritual's own interface text speaks (BCP-47 tag).
                                  #   NOT defaultLanguage: that one picks card printings
ritual migrate --dry-run          # after upgrading Ritual: preview pending workspace updates
                                  #   (ask the user before \`ritual migrate --yes\` applies them)
ritual self-update --check        # is a newer Ritual release out? exit 4 yes, 0 no; writes nothing
                                  #   (exit 2 in a dev/local build or Docker, like the install)
ritual self-update --yes          # replace this Ritual binary with the newest release on its channel
                                  #   (--prerelease/--stable switch channel; --tag <tag> installs an
                                  #   exact release, even an older one). ASK THE USER FIRST: it replaces
                                  #   the program itself.
                                  #   Inside a workspace it then prints the new release's
                                  #   \`migrate --dry-run\` plan; applying that is a separate, asked-for step
ritual config get <prop>          # read one value (exit 3 when unset)
ritual config list                # print the full effective config (defaults marked)
ritual config unset <prop>        # revert a value to its default
ritual locale                     # resolved UI locale, which tier supplied it, the locales
                                  #   this build ships, and the card language, side by side
ritual locale --detect            # opt-in: also run the OS probes (a subprocess on Windows/macOS,
                                  #   skipped elsewhere and under WSL), report what each source
                                  #   said, and offer to save it as uiLocale. Writes only on a
                                  #   yes; --no-input and --output json print the finding and
                                  #   write nothing (json carries it as suggestedUiLocale)
ritual metadata set <list> <prop> <value...>  # list front matter, same shape as config:
                                  #   any list's description; deck tags/format/sourceId/
                                  #   sourceUrl/labels; collection labels
ritual metadata get|list|unset <list> [prop]  # read or clear it (get exits 3 when unset)
ritual cache status               # report cache size/freshness/source/location without refreshing
ritual doctor                     # check the setup: build, workspace, list names, config validity, pending
                                  #   updates, card cache, last update check — each ok/warn/fail
                                  #   with a one-line fix; exit 1 when a check fails. Read-only and
                                  #   offline; --output json is the same report as MCP get_diagnostics
ritual cache preload-all          # warm the Scryfall card cache + tags (bulk download); also
                                  #   refreshes the Card Kingdom buylist when site.sellMode is on
                                  #   or priceSources includes cardkingdom
ritual cache preload-set khm      # cache all cards of one set (exit 3 = unknown set code, 1 = search failed)
ritual cache refresh-tags         # refresh only the oracle/art tags on cached cards (exit 1 when the download fails)
ritual cache server               # host a shared cache server (default 127.0.0.1:4000)
ritual cache feed host            # host a P2P feed of the raw Scryfall bulk files
ritual cache feed fetch --url <feedUrl>  # sync the cache from a feed, then seed to peers
ritual config set cacheFeedUrl <feedUrl>  # the feed to use (there is no public one)
ritual config set cacheSource feed  # make all cache refreshes sync via the feed
\`\`\`

The cache feed is **experimental** (it may change or go away in any release); the default
\`cacheSource: scryfall\` is the supported path. A feed needs a URL: \`--source feed\`,
\`--cache-source feed\` and \`cache feed fetch\` with neither \`--url\` nor \`cacheFeedUrl\`
are usage errors (exit 2), and \`cacheSource: feed\` without \`cacheFeedUrl\` warns and
refreshes from Scryfall. \`cache server\` has no authentication and
unauthenticated write routes: keep it on loopback or a trusted private network.

\`ritual.config.json\` is created only by a genuine write (\`config set\`/\`unset\`,
\`init-site\`, the admin Settings page, or the MCP \`update_config\` tool); reading
config never does. If the file exists but is not valid JSON, every command fails with exit 1
and a message naming the path (under \`--output json\`, an error envelope with
\`messageKey: domain.config.fileNotJson\`), as for a \`--base-dir\` that is not a directory
(\`cli.baseDir.*\`, exit 2). It is worded in the language \`--locale\`/\`RITUAL_LOCALE\`/the
OS chose, since a broken file cannot name its own \`uiLocale\`. The file is never
rewritten, so fix (or delete) it rather than trying to overwrite it with \`config set\`.
\`config set\`/\`get\`/\`unset\` refusals are keyed \`cli.config.*\` (or \`domain.config.*\`
for a value the validator refuses, \`domain.export.problem.*\` for an \`exportPresets\`
one); \`PUT /api/config\` refuses a value in English plus that key, and \`update_config\`
with the same English.

Cache refreshes take an exclusive lock (\`.ritual-cache-lock\` in the cache folder); a refresh
started while another process (in this workspace or any other sharing the cache) is
refreshing waits up to the configurable \`cacheLockTimeoutSeconds\` (default 300) instead of
interleaving writes. Workspaces with different \`defaultLanguage\` values should not share a
cache (each refresh replaces the other's bulk); give one its own \`cacheDir\`.

## Alternative: the MCP server

For MCP-native agents, \`ritual mcp\` exposes the same deck/collection/wanted
operations as Model Context Protocol tools. These skills drive the CLI directly;
the MCP server is an alternative for clients that prefer tool calls. See the
**ritual-site** skill or \`ritual mcp --help\`.
`,
}
