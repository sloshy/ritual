import type { RitualSkill } from '../types'
import {
  csvImportSection,
  IMPORT_DRY_RUN_GUARANTEE,
  interactiveEditIntro,
  moxfieldUserAgentNote,
  PRICE_SOURCE_COMMENT,
  priceIntro,
  REFRESH_SESSION,
  sessionSemantics,
  SYNC_CHANGE_FILTER,
  SYNC_REMOVE_ALL_GUARD,
  wrapProse,
} from './shared'

export const decksSkill: RitualSkill = {
  name: 'ritual-decks',
  description:
    'Create, build, import, sync, and price Magic: The Gathering decks with Ritual. Use when the user wants to make a new deck, interactively build a deck by adding cards to sections, import a decklist from Archidekt, Moxfield, or MTGGoldfish, import a deck from a CSV file, pull or push changes (including board moves and card categories) to Archidekt, extract a deck primer, mark deck cards as proxies, or price a deck.',
  body: `# Managing decks with Ritual

Decks are stored in \`decks/<name>.md\`. See the **ritual** skill for the file format and
the **ritual-edit** skill for adding/removing individual cards.

## Create

\`\`\`bash
ritual new deck "Winota Stax"                 # defaults to commander: starts with ## Commander and ## Main
ritual new deck "Mono-Red Aggro" -f standard  # -f / --format
\`\`\`

Renaming and deleting decks (\`ritual rename\`, \`ritual delete\`) are covered in
the **ritual** skill.

### Deck format

\`--format\` takes one of: \`commander\`, \`oathbreaker\`, \`standard\`, \`modern\`,
\`pioneer\`, \`legacy\`, \`vintage\`, \`pauper\`, \`historic\`, \`alchemy\`, \`explorer\`,
\`timeless\`, \`penny-dreadful\`, \`brawl\`, \`historic-brawl\`, \`duel-commander\`,
\`pauper-commander\`, \`pre-dh\`, \`pre-modern\`, \`limited\`. Common aliases are accepted
and normalized (\`EDH\` → \`commander\`, \`premodern\` → \`pre-modern\`); anything else is
an error.

The format is stored as \`format:\` in the deck's front matter. A deck that declares
none is inferred from its sections: an \`## Oathbreaker\` or \`## Signature Spell\`
section means Oathbreaker (checked first), and a command-zone section such as
\`## Commander\` means Commander. That inference is written into the file on
its next save, so do not add a \`format:\` by hand to "fix" a deck that displays
correctly.

The rest of the deck's front matter (\`description\`, which is the blurb the published
site prints above the cards and the one key every list type carries, plus
\`tags\`, \`format\`, the default card \`labels\`, and the
\`sourceId\`/\`sourceUrl\` sync link) is scripted
with \`ritual metadata\`, a
front-matter-only write that never touches card lines and records no changelog:

\`\`\`bash
ritual metadata set my-deck description "A budget mono-red burn list"
ritual metadata set my-deck tags aggro budget     # replace; --add / --remove merge
ritual metadata set my-deck format modern
ritual metadata list my-deck                      # every field, (unset) included
ritual metadata unset my-deck description
\`\`\`

The one front-matter key \`metadata\` does not write is the deck's cover
\`image:\` (a mapping, not a scalar), which has its own command (see the
**ritual** skill's *List cover images* section):

\`\`\`bash
ritual set-list-image my-deck --card 12          # the &N of a line in this deck
ritual set-list-image my-deck --default          # back to the commander/priciest rule
\`\`\`

## One-shot edits (non-interactive — best for agents)

Use the one-shot commands (covered in full by the **ritual-edit** skill) to edit an
existing deck without a TUI:

\`\`\`bash
ritual add-card "Winota Stax" "Sol Ring" --deck
ritual add-card "Winota Stax" "Lightning Bolt" --deck -q 4         # -q quantity
ritual add-card "Winota Stax" "Kenrith, the Returned King" --deck --commander
ritual add-card "Winota Stax" "Pyroblast" --deck --section Sideboard -f foil
ritual remove-card "Winota Stax" "Lightning Bolt" --deck -q 2      # or --all-copies
ritual set-card "Winota Stax" "Sol Ring" --deck --section Sideboard
ritual set-card "Winota Stax" "Winota, Joiner of Forces" --deck --commander
ritual note "Winota Stax" "Sol Ring" --deck -n "fast mana"         # or --clear
ritual move "Lightning Bolt" --from "deck:Winota Stax" --to deck:burn
\`\`\`

Deck adds join an existing line only when card, printing, effective labels and tags
match and that line has no note or custom art (the line keeps its \`&N\`); otherwise
they append new lines at the end of the deck's first regular section unless
\`--section\`/\`--commander\` says otherwise. Merging wins over placement: when the
deck already runs the printing, the copies join that line where it is, and
\`--commander\` then moves the whole line into the Commander section. Add \`-n\`/\`--dry-run\`
to any one-shot command to preview it without writing anything.

## Proxies

A deck card can be marked a **proxy**, the one card label decks carry (\`sale\`,
\`trade\`, and \`keep\` stay collection-only, and passing one on a deck is an error
naming what the type supports). It is the same bracketed token collections use,
written between the language token and the note: \`1 Sol Ring (LEA:270) [proxy] &5\`.
A \`labels: [proxy]\` key in the deck's front matter marks the **whole deck** as
proxies; a card's own token adjusts that default (\`[no-proxy]\` marks a real card
in a proxy deck), and \`--label none\` clears the override so the deck default
applies again. A front-matter value the deck cannot
carry (\`labels: [sale]\`) is dropped whole and reported as a parse warning: the
next whole-file save would delete the key. Labels are part of a deck line's merge
identity: adding a \`[proxy]\` copy of a card the deck already runs for real makes
a second line rather than folding the proxies into the real copies.

\`\`\`bash
ritual set-card "Winota Stax" "Sol Ring" --deck --label proxy   # one card
ritual set-card "Winota Stax" "Sol Ring" --deck --label none    # back to the deck default
ritual set-card "Playtest" "Sol Ring" --deck --label no-proxy   # a real card in a proxy deck
ritual add-card "Winota Stax" "Mox Jet" --deck --label proxy
ritual metadata set "Winota Stax" labels proxy                  # every card in the deck
ritual metadata unset "Winota Stax" labels                      # no deck default
\`\`\`

A proxy is **not a real card**: it prices as **0** everywhere (\`ritual price\`,
the published site's deck totals, the card's own price) instead of counting as
an unpriced card, and it never appears in \`ritual sell\`, the Card Kingdom
buylist quotes, or the sell cart. \`ritual export --labels proxy\` selects a deck's
proxies (effective labels, so the front-matter default counts). The published deck
page shows a **Proxy** badge and a proxy/unlabeled filter. Pair it with custom art (see the **ritual**
skill's *Custom art* section, \`--art\`) to show the proxy's own image instead of
the printing's scan. That is a two-step for a card being added, since \`add-card\` takes
\`--label\` but no art flag: add the line, then \`set-card <deck> <card> --deck --art
<path|url>\` against the \`&N\` the add reports. Custom art carries the same no-price rule on its own
(unpriced reason \`custom-art\`, which wins over \`proxy\` when a card has both). The same edits are available in the \`ritual edit\` deck
session (\`🏷️ Change Label\` per card, \`🏷️ Edit List Labels\` for the default),
the admin deck editor, and the MCP \`apply_changes\` (\`set-label\`) and
\`set_list_metadata\` tools.

## Card tags vs. deck tags

Two different things are called tags. The front-matter \`tags:\` key (\`ritual
metadata set <deck> tags edh,budget\`, or the session's \`🔖 Edit Deck Tags\` menu row)
describes the **deck** and never applies to its cards. A **card** tag is written in the
\`#\` token on the line itself (\`1 Sol Ring (LEA:270) [proxy] #Ramp, Staple &5\`,
comma-separated, after the labels and before the note). It is the owner's own free-form
vocabulary (plain text, spaces and case kept; no \`#\`, \`,\`, \`&\`, brackets, braces
or parentheses), as many per line as wanted, and part of a deck line's merge identity
like labels are: a \`Ramp\` copy does not fold into an untagged line. Set them with
\`set-card --tag\`/\`--untag\`, \`add-card --tag\`, or the per-card \`🔖 Edit Tags\`
action in edit mode.

\`\`\`bash
ritual set-card "Winota Stax" "Sol Ring" --deck --tag "Ramp, Staple"   # card tags
ritual set-card "Winota Stax" "Sol Ring" --deck --untag Staple
ritual metadata set "Winota Stax" tags edh,budget                       # deck tags (front matter)
\`\`\`

## Build interactively

${interactiveEditIntro({
  pick:
    'pick a deck (or `➕ New Deck`, which prompts for a format) from its list selection menu, ' +
    'then add cards to named `## Section` headers with name/collector entry modes and session ' +
    'filters (`-s/--sets`, `-f/--finish`, `-c/--condition`) plus section targeting and a ' +
    '`🏷️ Change Format` action',
})}

\`\`\`bash
ritual edit                                   # pick a deck, prompt for a section per card
ritual edit "Winota Stax"                     # open one deck directly (matches the file basename)
ritual edit --section Sideboard               # add every deck card to one section
ritual edit --collector --sets "FDN, SPG"     # SET:CN search, narrowed to two sets
ritual edit --refresh never                   # use the existing cache as-is, no prompt
ritual edit --refresh auto                    # redownload the cache when prices are >1 day old
\`\`\`

${REFRESH_SESSION}

Set the **target section** to a fixed section or "prompt every time" via \`--section\`,
the \`🗂️ Set Target Section\` menu, or the session filters. Adding a card whose printing
already exists in the deck increments its quantity instead of duplicating the line.

${sessionSemantics({
  fileNoun: 'deck file',
  editScope: "the deck's existing lines",
  editFields:
    "change a line's printing, language, label or tags, add/remove copies, move it to another section or another list, edit its note, or remove it entirely",
  undoAddVerb: 'takes back',
  changeKinds: 'copy adds, field edits, and removals',
  discardTarget: 'same-line changes',
  discardAddEffect:
    'Discarding an add decrements or removes the line; a fully removed session line frees its `&N` id and keeps the remaining session ids dense (none moves onto an id a line removed this session had held).',
})}

## Import from a URL or text file

\`\`\`bash
# Archidekt, Moxfield, or MTGGoldfish URL, or a local decklist file
ritual import https://archidekt.com/decks/123456
ritual import ./my-decklist.txt --type deck
ritual import <url> --overwrite          # replace an existing deck of the same name
ritual import <url> --dry-run            # preview without writing files
ritual import <url> --sync-printings     # keep the source's exact printings, without asking
ritual import <url> --no-sync-printings  # import bare card names, without asking
ritual import <url> --no-input           # never prompt (fail if input is required)
\`\`\`

URLs always import decks. A text file import prompts for the list type (deck,
collection, or wanted list) unless \`--type\` is passed; under the global
\`--no-input\` flag a run without \`--type\` defaults to a deck.

Whether a URL import keeps each card's exact printing (set, collector number,
and foil/etched finish) as the source states it is a **prompt** (default yes)
unless \`--sync-printings\` or \`--no-sync-printings\` answers it up front. As an
agent, pass one explicitly (ask the user which they want if unclear).
Declining writes bare card names. Under \`--no-input\` with neither flag the
printings are kept, with a line saying so. MTGGoldfish carries no printing
data, so those imports never ask. Both flags are URL-only: on a CSV or
text-file source they are a usage error (exit 2), since a file's printings are
its own data.

A URL import from Archidekt or Moxfield also writes each card's categories (its
role in the deck: Archidekt categories, Moxfield tags) to
\`<deck>.categories.json\`, first = primary, with no flag or prompt. Archidekt
categories that are boards (Commander, Sideboard, Maybeboard, a premier
category, or one excluded from the deck count) set the card's section instead.
An overwrite replaces the categories file; MTGGoldfish imports leave it alone.
\`import-account\` does the same per deck.

Text imports read Ritual's own format and the MTG Arena/MTGO export dialect:
\`4 Lightning Bolt (M10) 146\` lines plus bare \`Deck\`/\`Sideboard\`/\`Commander\`/
\`Companion\`/\`About\` markers, a \`*F*\`/\`*E*\` foil marker either trailing or
between the set and the collector number (Moxfield's form), and the
inside of a \`\`\` fence (a decklist pasted from Discord or GitHub arrives wrapped
in one, so on the import path, and only there, the fence is packaging, not
prose). A \`(SET)\` with no collector number is **not** read as a printing: half a
printing cannot be written to a card line, and \`Very Cryptic Command (Untap)\` is
a real card name, so the name is kept verbatim and an advisory is printed.
Lines the parser cannot read are skipped and reported (exit 1); content that
imports but is worth noting (a name still holding a printing token, or an empty
\`## Maybeboard\`/\`## Tokens\` header the write drops) prints an advisory on
stderr and appears in the JSON \`advisories\` array without changing the exit code.
Under \`--output json\` each \`warnings\`/\`advisories\` entry is an object: the
English \`message\`, plus \`messageKey\`/\`messageParams\` when present (match on
the key when it is there, never on the prose); a warning whose card was imported
without its labels carries \`labelsDropped: true\`.

\`--moxfield-user-agent\` applies to URL imports only. Passing it with a CSV or
text-file source is a usage error (exit 2).

${IMPORT_DRY_RUN_GUARANTEE}

${wrapProse(moxfieldUserAgentNote({ subject: 'imports' }))}

## Import from a CSV file

${csvImportSection({
  source: 'a CSV export',
  typeNoun: 'deck',
  examples: `ritual import burn.csv --type deck --name "Burn" --deck-format modern \\
  --columns "quantity=1,name=2,section=3"
ritual import more.csv --type deck --name "Burn" --append \\
  --columns "quantity=1,name=2"          # merge into existing lines`,
  requiredColumns: 'only `name` is required for decks',
  appendNote:
    'appends merge rows into lines of the same card (printing, labels, tags and note), continue card IDs, and record the changelog',
  typeNotes:
    'Conditions/finishes/sections are normalized (e.g. `Near Mint` → `NM`, `F` → foil, `side` → `Sideboard`). `--deck-format` applies only when creating a deck. Passing it with `--append` is a usage error.',
})}

## Import an entire Archidekt account

\`\`\`bash
ritual import-account someuser            # interactively pick decks
ritual import-account someuser --all      # import every deck
ritual import-account --all               # use the logged-in account
ritual import-account someuser --all --output json --quiet   # structured result
\`\`\`

Deck selection is a prompt, so \`--all\` is mandatory for an agent: without a
terminal (or under \`--no-input\`) the run exits 2 before fetching anything.
The printing question above applies here too, asked **once for the whole run**.
\`--sync-printings\` / \`--no-sync-printings\` answer it up front.
Existing decks conflict unless \`--overwrite\`/\`--yes\` says what to do. The whole
account is fetched (every page) unless Archidekt stops serving it part way. Then
\`--output json\` carries \`listIncomplete\` (a message saying why; \`found\` may be
short) and stderr says so. \`--output json\` reports
\`found\`/\`selected\`/\`imported\`/\`failed\`/\`skipped\` plus a per-deck array.
Each deck carries \`status\`, its English \`error\` (with \`errorKey\`/\`errorParams\`
when present) when it failed or was skipped, and \`advisories\` (message objects
like the import's) when Ritual could not keep all of its categories.
A username with no results is reported as such: Archidekt cannot distinguish an
unknown user from an account with no public decks, so check the spelling.

## Sync with Archidekt

\`deck-sync\` has four subcommands, \`pull\` (Archidekt → local), \`push\`
(local → Archidekt), \`link\`, and \`status\`; anything else exits with code 2:

\`\`\`bash
ritual deck-sync pull                        # pull remote changes for all linked decks
ritual deck-sync push "Winota Stax"          # push local changes for one deck
ritual deck-sync push --dry-run              # preview without sending anything
ritual deck-sync pull --yes                  # accept dropping lines the parser can't read
ritual deck-sync pull --only additions       # add cards locally, never remove any
ritual deck-sync push --only removals        # push removals only, add nothing remotely
ritual deck-sync push "Winota Stax" --force  # overwrite remote edits made since the last sync
ritual deck-sync pull --allow-remove-all     # let a deck emptied on Archidekt empty the local deck
ritual deck-sync push --sync-printings       # also sync each card's exact printing + finish
ritual deck-sync pull --sync-categories      # also sync each card's categories (its role: Ramp, Draw…)
ritual deck-sync pull --dry-run -v           # also list every card the run changes, one line each
ritual deck-sync status --output json        # what is linked, and when each last synced
ritual deck-sync link "Alpha Deck" https://archidekt.com/decks/123456  # link an existing remote deck
\`\`\`

A text-mode run closes with a tally
(\`Synced 4 decks (2 with changes), 1 skipped, 1 failed.\`), while
\`--output json\` emits the full per-deck report instead. Branch on each deck's
\`outcome\` (\`changed\`, \`unchanged\`, \`dry-run\`, \`cancelled\`; absent on a
failure or other skip) rather than on \`reason\`, which is English prose with
\`reasonKey\`/\`reasonParams\` beside it.

A deck edited while the sync runs keeps the edit: a pull with changes to apply
reports it failed (pull again), a push leaves it for the next push. A push that is
failed with \`reasonKey: domain.sync.pushedNotRecorded\` **did** reach Archidekt; only
the deck file was not updated. Pull that deck before pushing it again.

Each deck prints only a \`Changes:\` count by default. \`-v\`/\`--verbose\` lists the
cards behind it, one line each, under the count: \`+ 1 Lightning Bolt to Main\`,
\`- 1 Brainstorm from Sideboard\`, \`~ Counterspell in Main: 2 → 3\`,
\`> 2 Island: Main → Sideboard\` (board move), \`* Sol Ring in Main: (C21:263) → (LEA:270)\`
(printing), \`= Sol Ring categories: Ramp, Artifacts\`. It honours \`--only\`. A run
without it that had cards to list ends with a hint to re-run with \`--verbose\`.
Pair \`--dry-run --verbose\` to review exactly what a sync would change before
running it. The listing is progress output: \`--quiet\` and \`--output json\` omit
the lines, but the JSON report carries the same cards as data: each deck with
changes has a \`changes\` array of entries discriminated by \`kind\` (\`added\`,
\`removed\`, \`quantity\`, \`move\`, \`printing\`, \`categories\`), narrowed by
\`--only\` and present with or without \`--verbose\`.

### Linking and status

\`push\` only operates on decks whose front matter carries \`sourceUrl\` +
\`sourceId\`, which \`import\`/\`import-account\` write. For a deck built locally,
create it on archidekt.com first (Ritual cannot create one: Archidekt has no
API for it), then link it. \`link\` takes an Archidekt **deck** URL (a bare id or
another service exits 2), canonicalizes it, and rewrites the front matter only:
card lines, \`&N\` ids, and prose survive byte for byte. It takes \`--dry-run\`,
\`--output\`, and \`--quiet\`; the MCP \`set_list_metadata\` tool performs the same
write (there, \`sourceId\` and \`sourceUrl\` must name the same Archidekt deck or
the call is rejected). A deck name that matches two decks exits 2, not 3.

\`status\` is read-only and offline (no Archidekt session needed): it lists every
linked deck with its URL and \`lastSynced\`, plus when the account's collection
last synced (or, when that record exists but cannot be read,
\`Collection: sync state unreadable (…)\` rather than \`never synced\`).

### Push divergence guard

A push makes Archidekt match the local file, so cards added on archidekt.com
since the last sync would be deleted. A push therefore compares the remote deck's
\`updatedAt\` against the deck's \`sourceUpdatedAt\` (the remote \`updatedAt\` the
last sync observed) and **fails** that deck when the remote moved on:

\`\`\`
Remote deck changed since last sync (remote: …, last synced against: …) — pull first, or pass --force to overwrite remote changes.
\`\`\`

Pull that deck first (the usual fix), or pass \`--force\` to overwrite
deliberately. A pull records the baseline even when it finds **no card changes**:
a remote rename or category shuffle moves \`updatedAt\` without giving a pull
anything to apply, and "pull first" has to clear the refusal in that case too
(such a pull rewrites the front matter only). \`--dry-run\` reports the same
refusal without needing \`--force\`. A deck that has never synced has nothing to
compare against and pushes normally; a remote that reports no usable
\`updatedAt\` is pushed with a warning saying the guard could not run.

Both sides of the comparison are Archidekt's clock, which is why it is
\`sourceUpdatedAt\` and not \`lastSynced\` (your machine's wall clock, shown by
\`status\`): a client running behind the server would otherwise diverge against
its own push. Never hand-author either field.
Only decks that pushed cleanly get fresh stamps, and a failed deck keeps
its old ones. \`collection-sync push\` has **no** such guard: it is
last-writer-wins, so preview it with \`--dry-run\` when you also edit on
Archidekt.

${SYNC_CHANGE_FILTER}

${wrapProse(
  'Use it when the remote and local decks are deliberately out of step and only ' +
    'one direction of change should carry over. It filters cards only: a pull ' +
    'still adopts the remote format. `collection-sync` takes the identical flag ' +
    '(see the **ritual-collections** skill).',
)}

${SYNC_REMOVE_ALL_GUARD}

Syncing rewrites the deck file, so a line the parser cannot read would be deleted.
Such decks are listed with their exact lines and confirmed before syncing;
\`--yes\` answers up front, and without a terminal (\`--no-input\`, a pipe, or
\`--output json\`) those decks fail instead.

New copies a pull adds count as exactly the card Archidekt lists: they join a line with no
label beyond the deck default, no tags, condition, language, note or custom art, and
otherwise start one of their own (a terminal run asks first,
\`--yes\` and scripted runs do not).

A pull also adopts the deck's Archidekt format (mapped onto Ritual's format
keys). A push does not push the local format back.

An extras section (\`## Maybeboard\`, \`## Tokens\`) that a pull empties is removed
with its last card rather than left as a bare header, as is one that was already
empty in the file. Empty \`## Main\`/\`## Sideboard\` headers are kept, and an empty
extras header never counts as unreadable content, so it cannot block a sync.

### Board moves

Both directions diff **per board** (Commander, Main, Sideboard, Maybeboard;
\`## Tokens\` counts as Maybeboard, \`## Companion\`/\`## Oathbreaker\` as Main), and
a card on a different board on each side is **moved** (always, no flag). Copies
one board loses and another gains pair by name (and by printing under
\`--sync-printings\`; a card changing board *and* printing is removed and
re-added; a gaining line naming no printing takes the copies at theirs);
unpaired copies are ordinary adds/removes/quantity changes, so local \`1 Main\`
vs remote \`1 Main + 1 Maybeboard\` removes the Maybeboard copy only. Copies
never move onto a board that already holds the card. That is a quantity change
(removed there, added to the existing line/entry) instead.
A pull moves the line itself (keeping its \`&N\`, tags, labels, note,
condition, language; changelogged as \`set-section\`), splitting it when only some
copies move (the line keeps its \`&N\` and note; the split-off line gets a new
\`&N\`, changelogged as remove + add). A section a pull empties is removed, except
\`## Main\`/\`## Sideboard\`.
A push swaps the Archidekt entry's board category (Main = none, Commander = the
deck's premier category, Sideboard, Maybeboard = the deck's \`Maybeboard\` or
other excluded category), keeping its id, label, printing and role categories; a
new card is added with its board's category. \`--only\` never drops a move: a
move changes no copy count, so only the leftovers around it are filtered, and a
move still takes copies off the losing board under \`--only additions\`. The
summary line says \`…, N board moves\`, and each deck's structured result
carries \`boardMoves\`.

### Printing sync

By default the diff **syncs names and quantities only**: printings
(\`SET:CN\`) and finishes (\`[foil]\`/\`[etched]\`) are compared but never written.
\`--sync-printings\` (on \`pull\` and \`push\`) also syncs each card's exact
printing: a pull rewrites local lines to the printing Archidekt records
(changelogged as \`set-printing\` events), and a push moves the remote entries to
the local file's printing and finish.

A card can be held at several printings at once (two local lines, or several
Archidekt entries of the same card). With \`--sync-printings\` those are
reconciled **printing by printing**: copies at a shared printing are
re-quantified, a printing only the source holds is added as a new line/entry,
one only the destination holds is removed, and any leftovers are re-pinned in
place (so a local line keeps its \`&N\` and an Archidekt entry keeps its
categories). Pushing local \`2 Bolt (LEA:161)\` + \`1 Bolt (2XM:157)\` against a
remote \`3 Bolt (LEA:161)\` sets the existing entry to 2 and adds a 2XM entry.

Without the flag nothing is ever added or removed to fix a printing. A card's
new total is spread over the lines/entries it already occupies rather than
collapsed onto one, and a card holding a printing the other side has no
counterpart for is reported (\`Printings not synced for "…" … Re-run with
--sync-printings to reconcile them.\`, \`printingsUnaligned\` in the structured
report) and left alone. A plain difference of printing is not reported: that is
what the flag re-pins.

A local line that names no printing is left alone on a push (it expresses no
preference) and never counts as a mismatch in either direction. A finish the local line states must
exist for that printing on Archidekt or the deck is reported failed; \`--only\`
does not filter printing updates (they neither add nor remove cards). Condition
and language tokens are never synced: Archidekt deck entries carry neither.

### Category sync

A card's **categories** are its role in one deck (\`Ramp\`, \`Removal\`). They are
Archidekt's categories, kept in \`<deck>.categories.json\` (see the
**ritual-edit** skill). By default a sync leaves them alone.
\`--sync-categories\` (on \`pull\` and \`push\`) also syncs them: a pull makes
every card the deck holds carry exactly Archidekt's categories, in Archidekt's
order (first = primary; changelogged as \`set-categories\` events, and a
categories-only pull leaves the card lines untouched), and a push makes every
Archidekt entry of a card the local deck holds carry the local categories
beside the board category of the board it ends up on (role categories never
decide a board). A push from a deck with **no local
categories at all** leaves Archidekt's alone. Pull with the flag first. An
unreadable categories file fails the deck; \`--only\` does not filter category
changes. Each deck's structured result carries \`categoriesChanged\`.

Archidekt files boards as categories too, and with or without the flag a
category is a **board** (it sets the card's section, never a category) when its
name is a reserved section name (\`Commander\`, \`Sideboard\`, \`Maybeboard\`, …,
matched exactly), when the deck marks it premier (→ Commander), or when the deck
excludes it from the count (Archidekt's "Tokens & Extras" → Maybeboard). \`Tokens\`
counted in the deck is a category (token makers), not the Tokens board.

The same sync runs from the admin site's **Sync Decks** page (deck toggles,
direction, change filter, printing and category sync, live per-deck progress,
and each deck's last-synced time) and from the MCP \`sync_decks\` tool (same
\`only\`, \`syncPrintings\` and \`syncCategories\` fields).

## Primer

\`\`\`bash
ritual get-primer "Winota Stax"           # print a local deck's primer as Markdown
ritual get-primer <moxfield-url>          # fetch a primer from Moxfield
\`\`\`

## Price

${priceIntro({ scopeFlag: '--deck' })}

\`\`\`bash
ritual lists --summary --deck --source tcgplayer   # every deck's totals
ritual lists --summary --deck --section Commander --section Main   # board counts, no sideboard
ritual price "Winota Stax" --no-input               # one deck's cards + totals
ritual price "Winota Stax" --output json --quiet
ritual price "Winota Stax" --source cardkingdom     ${PRICE_SOURCE_COMMENT}
\`\`\`

Deck totals cover every section except extras (maybeboard/token). Each deck also
reports a "lowest" total (cheapest printing of every card) and a quantity-weighted
unpriced-card count. Cards labeled \`proxy\`, and cards given custom art, price as
0 and are **not** counted as unpriced: their reason is \`proxy\` or
\`custom-art\`, not a missing price. A total that includes any card with no pinned
printing (priced at a representative one) or with no price reads **"~"**
(\`Total ~$12.34\`); JSON reports those copies as \`estimatedCount\`.
`,
}
