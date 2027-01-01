# Changelog

Notable changes a Ritual user would notice. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and each release's section here
is also its notes on the [releases page](https://github.com/sloshy/ritual/releases).

**Ritual follows [semantic versioning](https://semver.org/).** A change that breaks
something you rely on (a command, flag or option, an exit code, the keys of
`--output json` or `ndjson`, an MCP tool or its schema, an admin API route, an export
column or a theme variable) ships only in a major release (2.0.0, 3.0.0, …); minor and
patch releases never break them. A major release's notes mark each breaking change and say
what to do. Features labelled **experimental** or **beta** are outside this promise and
may change in a minor release.

**Your data carries forward.** Your decks, collections, wanted lists, their changelogs and
your `ritual.config.json` keep working as you upgrade from one version to the next, major releases included. When a
release changes a file format or a generated file, it ships the change as a
`ritual migrate` migration, and Ritual tells you when one is pending.

## [Unreleased]

### Breaking

- **A deck line's note and custom art are part of the card.** A copy added or moved into a deck
  joins an existing line only when that line has the same note and the same custom art, or neither.
  Before, `ritual move`, the editors and imports merged by printing, labels and tags alone: the
  copy's note was dropped with a warning and its art was left behind. Nothing is dropped now, so
  `droppedNotes` is gone from the JSON of `ritual move` and `ritual import-changes`, from the
  save, move and import responses of the admin API, and from the `move_selected_cards` and
  `import_change_bundle` MCP results.
- The MCP `get_price_report` tool is now
  [`get_list_prices`](https://ritual.rpeters.dev/commands/mcp/#tools) and prices **one** list:
  `listType` and `slug` are both required. For totals across many lists (every list, or every
  list of a type), call the new [`summarize_lists`](https://ritual.rpeters.dev/commands/mcp/#summarizing-lists)
  with `source` instead. Rename the tool in any prompt, script or client allowlist that names it.
- `GET /api/price/summary` is removed. Use
  [`GET /api/lists/summary?source=<store>`](https://ritual.rpeters.dev/admin/api/lists/#list-summary)
  (with `listType=` in place of the old `type=`), which returns each list's `value` beside its
  counts. It has no default store: without `source` it reports counts only.
- `ritual price --summary` is removed. Run
  [`ritual lists --summary --source <store>`](https://ritual.rpeters.dev/commands/lists/#summary)
  for every list's totals (add `--deck`, `--collection` or `--wanted` to scope it, as before).
  Its JSON is shaped differently: rows are `lists[]` with `listType`, `slug`, `name`, `counts`
  and `value`, and the totals are `totals.value` and `typeTotals[].value`.
- A non-interactive `ritual price` (piped, `--output json`/`ndjson`, or `--no-input`) with
  neither a list name nor a card filter (`--name`, `--set`, `--collector`) now exits `2` with a
  usage error pointing at `ritual lists --summary --source <store>`. Before, it printed the
  summary. The interactive browser is unchanged.
- Price reports name each list by its display title (the list's `# Title`), not its file name:
  `list.name` and `cards[].listName` in `ritual price --output json` (and `ndjson`), in
  [`GET /api/price/:type/:slug`](https://ritual.rpeters.dev/admin/api/prices/#price-list) and in
  the MCP `get_list_prices` tool. To identify a list, read the new `list.slug` /
  `cards[].listSlug` (with the list type), the key every tool takes; a script that matched rows
  by file name must switch to the slug.
- Price responses drop `mode` (`GET /api/price/:type/:slug`, MCP `get_list_prices`): there is
  only one body now. A client that branched on it can stop reading it.
- Price and sell `warnings` are message objects instead of strings, each naming its list:
  `{ message, messageKey, messageParams, list: { listType, slug } }`, where `messageParams.cause`
  nests what went wrong. This covers `ritual price --output json`, `ritual sell --output json`,
  `GET /api/price/:type/:slug`, `GET /api/sell/report` and the MCP `get_list_prices` and
  `get_sell_report` tools. Read `message` where you read the string, and match on `messageKey`.
  The stderr lines are unchanged.
- The sell routes (`GET /api/sell/report`, `GET /api/sell/cart`) take one list per repeated
  [`list=type:slug`](https://ritual.rpeters.dev/admin/api/prices/#parameters) parameter
  (`?list=collection:binder&list=deck:burn`) instead of the comma-separated `lists=`, so a slug
  holding a comma works. A list named twice is matched once, and the type half is
  case-insensitive. A malformed ref is refused with key `admin.api.listRefInvalid` (was
  `admin.api.sell.refInvalid`), and a slug holding a path separator is now that `400` instead of
  a `404`. A ref naming no list is a `404` keyed `admin.api.list.notFound` with `listType` and
  `slug` params (was `admin.api.listNotFound` with `list`). The MCP sell tools' `lists` input is
  unchanged.
- The sell routes' list-type parameter is now `listType=` (was `type=`), as on
  `GET /api/lists/summary`: `GET /api/sell/report?listType=wanted`. It is matched
  case-insensitively and an unknown value is refused with `errors.enum.invalid`, like every
  other enum parameter, instead of `admin.api.listTypeInvalid`. A `type=` is now ignored, so
  the scope falls back to every collection; rename it in any script or bookmark.
  The message keys `admin.api.listTypeInvalid` and `admin.api.listNotFound` no longer exist; a
  client matching on them must switch to `errors.enum.invalid` and `admin.api.list.notFound`.
- `GET /api/price/:type/:slug` answers `404` (`admin.api.list.notFound`) when the list's file
  disappears between the lookup and the read, rather than `200` with no `list`;
  `ritual price <list>` exits `1` in that case.
- Every `--output json` / `ndjson` payload names a list the same way the MCP tools do:
  `{ listType, slug, name }` (type, file slug, display title). Update any script that reads:
  - The list's type is `listType`, not `type`: `ritual lists` (each row), `price <list>`
    (`list.type`), `sell` (`lists[].type`), `cleanup` (`files[].type`) and the top-level
    `type` of every single-list result below. `import-changes` reports each list's type as
    `lists[].listType` (was `lists[].kind`; the change bundle file itself still says `kind`).
    `price`'s card search reports its list-type filter as `filters.listType`.
  - Every single-list result carries the list as `listType`, `slug` and `name` (its display
    title). `add-card`, `remove-card`, `set-card`, `note`, `categories list|rename|order|remove`,
    `metadata set|unset|list` and `set-list-image` replace `list` (the file name) with `slug`
    and add `name`; `delete` adds `name`; `rename` reports the new slug as `slug` (was
    `newSlug`) beside `oldSlug`; `move` reports `from` and `to` as `{ listType, slug, name }`
    (was `{ type, name }`, with no slug).
  - The admin API changes with them. `GET /api/lists` and `GET /api/card-index` answer
    `lists[].listType`, `GET /api/price/:type/:slug` answers `list.listType`, and
    `GET /api/sell/report` and `POST /api/import-changes` answer `lists[].listType`. Request
    bodies follow: a `POST /api/export` list ref is `{ "listType": "deck", "name": … }` (was
    `type`), and each `POST /api/move/commit` and `POST /api/move/selected` item names its
    destination's type as `toListType` (was `toType`). The rename routes
    (`POST /api/{deck,collection,wanted}/:slug/rename`) answer the renamed list as `listType`,
    `slug` and `name` plus `oldSlug`, in place of `newSlug`, and the delete routes add the
    deleted list's `listType`, `slug` and `name`. An export ref with an unknown type is
    refused with `admin.api.export.listTypeInvalid` and the value sent as
    `messageParams.value` (was `type`).
  - Over MCP, `get_list_prices`' `list.type`, `get_sell_report`'s `lists[].type` and
    `import_change_bundle`'s `lists[].kind` are now `listType`, `rename_list` answers
    `listType`, `slug`, `name` and `oldSlug` in place of `newSlug`, and `delete_list` adds the
    deleted list's `listType`, `slug` and `name`. The shared schema fragment
    `ListRef` is now named `ListInfo`; its shape is unchanged. `list_lists`, `find_cards` and
    `diff_lists` already said `listType`.
- Sell reports name each list by its display title (its `# Title`), not its file name, and
  identify it by slug, the same as price reports: `lists[].name` and `entries[].listName` are
  the title, and the new `lists[].slug` and `entries[].listSlug` (with `listType`) are the key
  to match on. `lists[]` now has a row for **every list in scope**, as a price report has one
  per list it prices: a list with nothing to sell (every line a proxy or custom art, say), or
  whose every entry `--tags`, `--sets`, `--min`, `--min-ratio` or `--min-owned` drops, keeps its
  row with zero totals instead of vanishing, and `totals.listCount` counts every list in scope
  rather than only the lists with entries. This covers `ritual sell --output json` (and
  `ndjson`), `GET /api/sell/report` and the MCP `get_sell_report` tool. `ritual sell`'s text
  report heads each list with its title too, and shows such a list's heading with
  `(no cards to quote)` under it. A script that matched sell rows or entries by
  file name must switch to the slug, and one that read a row's presence as "this list has
  something to sell" must check its `cardCount` instead. The sell cart (`GET /api/sell/cart`,
  `get_sell_cart`, `sell --output csv`) names no lists and is unchanged.
- `ritual cleanup` words a rename it refuses as `cli.cleanup.renameTaken`, which names the list
  that already goes by the title (`file`, `name`, `otherFile`, `command` params), in place of
  `cli.cleanup.notRenamedOccupied` and `cli.cleanup.notRenamedCollision` (whose collision was
  nested as `reason`); the refused list's result carries that list as `renameBlockedBy`
  (`{ listType, slug, name }`). Lists of one type whose titles fold together are now reported
  too (`cli.cleanup.sharedTitle`, `sharesTitleWith`), as is a title no file can be named after
  (`titleUnusable: true`) and a rename that could not be made (`renameFailed: true`, with
  `cli.cleanup.renameFailed` or the refusal as its warning). Each makes a real `ritual cleanup`
  and `--check` exit `1`, since the workspace is not clean until the list gets a new title
  (`ritual rename`) or the obstacle is moved. A rename another list frees later in the same
  pass now goes through, and `--dry-run` models the whole pass, so it reports what the run
  does. Each `files[]` result also carries the list's title
  as `name`. A hook that matched the old keys, or relied on a run with such lists exiting `0`,
  must follow.
- Admin API: every item of [`POST /api/move/commit`](https://ritual.rpeters.dev/admin/api/cards/#commit-moves)
  must carry the card's `name`, as `GET /api/card-index` reported it; an item without one is
  refused with `400` and `admin.api.move.invalidMove`. A client that posts to this route must
  send it.
- Admin API [`POST /api/remove/commit`](https://ritual.rpeters.dev/admin/api/cards/#remove-cards)
  and [`POST /api/move/selected`](https://ritual.rpeters.dev/admin/api/cards/#move-selected-cards),
  and the MCP tools `remove_selected_cards` and `move_selected_cards`: an item whose `cardId`
  belongs to a card of another name is now skipped and counted in `skipped`, where the id used to
  win. A client must send the card's `name` exactly (case included) as the list line has it, as
  `GET /api/card-index`, `find_cards` or `get_list` reports it. Each of those now reports a
  `cardId` for every line, so an item without one is skipped too: send it along.
- **Change files are now version 2, and version 1 files are refused.** Import any change file you
  are still holding before you upgrade. Afterwards it cannot be read: the edits would have to be made again on the rebuilt site.
  Edits a visitor saved in their browser on an older site cannot be restored either, and the editor
  says so. In the new [format](https://ritual.rpeters.dev/commands/import-changes/#format), a card
  the session added has a negative number, so a number means one line for the whole file, and an
  edit to an added card never reaches an identical line beside it. If you write these files
  yourself, set `"version": 2` and number added cards `-1`, `-2` and so on.
- A list save ([`POST /api/{deck|collection|wanted}/:slug/save`](https://ritual.rpeters.dev/admin/api/lists/#save-a-list)
  and the MCP tools that edit one list) refuses a change whose `cardId` no line of the list has, and
  nothing is saved. Before, it was applied to the first line of that card name, so removing a copy
  that was already gone took another one. Read the list again, or leave out the `cardId` to mean the
  first line of the name. Importing a change file skips and reports such a change, and applies the rest.
- **A list save no longer lets the client choose the number of a card it adds.** An `add` or
  `move-to` whose positive `cardId` no line of the list has, or another card's line has, refuses the
  save with the new reason `not-its-line`, and so does any positive `cardId` on a card added to a
  collection or wanted list. Before, a free number was kept, and a taken one was replaced with
  another. Leave the `cardId` out, or send a negative placeholder and read the number from the
  answer's `assignedIds`. Since a save never renumbers a line any more, `effects` (and the MCP edit
  tools' `effects`) no longer has `previousCardId`, and the `admin.api.save.idPastCeiling` refusal is
  gone.
- MCP `remove_card`, `set_card_printing` and `apply_changes` take an optional `contentHash`, and fail
  without it when a `cardId` is one `get_list` reports under `unnumbered` (a line added by hand that
  has no `&N` in its file yet). Send the hash reported there. Without this, a list edited by hand in
  between could have another copy edited or removed.
- The same three routes and two tools skip a card whose line had no `&N` in its file when you read it
  (one added by hand while the server runs) unless the item also carries the `contentHash` reported
  with it, and say so in `warnings`. A row of `GET /api/card-index` or `find_cards` has it when its
  card needs one, and a list load (and `get_list`) reports it in the new `unnumbered`, beside the ids
  it covers. Send it back for those cards only: a card whose hash is out of date is skipped too, so
  read the list again. Without this, a list edited by hand in between could lose another copy.
- Rewriting a change history takes the version it was based on:
  [`POST /api/history/:type/:slug/save`](https://ritual.rpeters.dev/admin/api/lists/#save-change-history)
  and the MCP `rewrite_history` tool now require a `contentHash`, which
  `GET /api/history/:type/:slug` and `get_history` return. Without one the route answers `400`. When
  the history has changed since, it answers `409` with `conflict: true` and key
  `admin.api.history.conflict` (the tool fails with `code: "conflict"`) and writes nothing. A script
  or client that saves a history must load it first and send the hash back.

### Added

- **[`ritual where <card>`](https://ritual.rpeters.dev/commands/where/)** finds a card across
  every deck, collection and wanted list: a table of the list, section, printing and copy count
  of each place you hold it. The name matches exactly by default (case, accents and punctuation
  folded; a double-faced card also by its front face); `--fuzzy` matches every card whose name
  holds the words, in any order. An exact miss names the cards in your lists that a `--fuzzy`
  search would find. Narrow it with `--deck`/`--collection`/`--wanted` and `--set`;
  `--output json` returns one row per physical copy, the same rows as the card index below. It
  reads your list files only: no card cache, no network, no writes.
- The cross-list card index
  ([`GET /api/card-index`](https://ritual.rpeters.dev/admin/api/cards/#card-index) and the MCP
  `find_cards` tool) takes `match=exact` to match the whole card name (or a double-faced card's
  front face) instead of every term; term matching stays the default. Each row now also carries
  `listName`, `section`, `labels` (the line's own override), `effectiveLabels` (the labels in
  force; absent on wanted-list entries) and `tags`.
- **A list's title and its file name are one name**, unique per list type, and Ritual now says
  so wherever it can drift. [`ritual doctor`](https://ritual.rpeters.dev/commands/doctor/#what-it-checks)
  (and `GET /api/doctor`, MCP `get_diagnostics`) has a **list names** check that warns about a
  list whose `# Title` no longer names its file (edited by hand, or the file renamed on disk)
  and about a title two lists of a type share, one line each, with `listNames.drifted` and
  `listNames.shared` in its JSON (and `listNames.problem` when the lists could not be read to
  check). [`ritual cleanup`](https://ritual.rpeters.dev/commands/cleanup/)
  renames each drifted file to its title through the same rename `ritual rename` makes, moving
  every companion file, and reports, naming both lists, a title another list already goes by,
  for you to settle with `ritual rename`. Run `ritual doctor` once to see whether your
  workspace has any; most do not.

- [`ritual lists --summary`](https://ritual.rpeters.dev/commands/lists/#summary) counts every
  list's entries (lines) and cards (copies) in one pass, with per-type and grand totals
  (including distinct card names), and with `--source <store>` each list's value. Select with
  list names as arguments (`deck:Burn`), `--deck`/`--collection`/`--wanted`, `--name <terms>`,
  `--label`, `--format` and `--no-empty`; count only some deck boards with repeated
  `--section` (`--section Commander --section Main`); order with `--sort name|quantity|value`,
  `--ascending`/`--descending` and `--limit` (the totals still cover every selected list). It
  answers "how many cards are in all my collections", "which lists have box in the name",
  "each deck's board counts" and "my most valuable collections" in one command. Counting never
  needs the card cache; prices that cannot be had (an empty cache, no Card Kingdom feed) leave
  the counts with a warning, and only `--sort value` refuses then. Every summary option needs
  `--summary`; plain `ritual lists` is unchanged.
- [`GET /api/lists/summary`](https://ritual.rpeters.dev/admin/api/lists/#list-summary) and the
  MCP [`summarize_lists`](https://ritual.rpeters.dev/commands/mcp/#summarizing-lists) tool return
  the same summary, with the same filters (`listType`, `nameContains`, list refs, `label`,
  `format`, `includeEmpty`, deck sections; the route takes refs and sections as repeated
  `list=type:slug` and `section` parameters, the tool as `lists` and `sections` arrays), `source`, `sort`, `descending` and
  `limit`. Pricing is strictly cache-backed. A `list` ref naming no list is a warning, not an
  error. The MCP server's instructions now steer agents to one `summarize_lists` call instead
  of a `get_list` per list.
- [`ritual mcp --transport http --public-url <url>`](https://ritual.rpeters.dev/commands/mcp/#behind-a-reverse-proxy-or-tunnel)
  and [`ritual admin --mcp --mcp-public-url <url>`](https://ritual.rpeters.dev/commands/admin/#embedded-mcp-server)
  serve the MCP endpoint behind a tunnel or reverse proxy (such as a Cloudflare Tunnel) that
  forwards a public hostname to a loopback bind. The URL's host passes the loopback `Host`/`Origin`
  checks that used to answer every forwarded request with `403`, and the public endpoint is
  printed at startup. The value must be a bare `http://` or `https://` origin. Because a public
  URL exposes the endpoint, `ritual mcp` refuses it without a token or `--oauth` unless you pass
  `--allow-unauthenticated`.
- **Beta:** [OAuth sign-in for the MCP endpoint](https://ritual.rpeters.dev/commands/mcp/#oauth-sign-in-beta).
  `ritual mcp --transport http --oauth --public-url <url>` and
  `ritual admin --mcp --mcp-oauth --mcp-public-url <url>` serve a small, single-user OAuth 2.1
  authorization server beside `/mcp`, so hosted clients such as Claude's custom connectors can
  connect (Claude's custom connectors on the web are the target; the desktop and mobile apps, and
  voice mode, are not yet verified): enter `<url>/mcp` as the connector URL, and approve it by
  signing in with the Ritual admin account (and TOTP code, when enabled) on Ritual's consent page.
  Clients register themselves (dynamic client registration), PKCE S256 is required, access tokens
  last an hour and refresh tokens 90 days with rotation. A static token given alongside keeps
  working. OAuth needs an `https://` public URL and an existing admin account
  (`ritual admin setup`); behind a tunnel it also needs `admin.trustProxy` (the command
  refuses to start without it and says how to set it). Changing the admin password, or turning
  TOTP on or off, revokes every OAuth grant at once, even on a running server; deleting
  `.logins/mcp-oauth.json` with the server stopped also forgets every registered client.
- **A `--pending-opacity` theme variable** (Misc group in the theme editor, default `0.6`) sets
  how far content dims while it stays on screen and newer data for it loads.
- **Identical deck lines are combined whenever Ritual writes the deck.** Two lines in one section with the same card, printing,
  labels, tags, note and custom art become one, which keeps the first line's `&N`; a missing note or
  art matches only another missing one. Every command that writes a deck's card lines does this:
  saves in `ritual edit`, the web editors, the admin API and MCP, `set-card`, `note`, `add-card`,
  `remove-card`, `move`, imports, `deck-sync` and `cleanup`. It is logged to `.changes.md`
  (`cleanup` leaves a hand-edited file's to `detect-changes`). Results list it in
  `linesCombined`; imports report it in `advisories` or `warnings`, and `deck-sync` in its log.

### Changed

- `deck-sync pull` adds new copies of a card only to a line that is exactly the card Archidekt lists,
  with no label, tags, condition, language, note or custom art of its own. Otherwise they start a
  line; in a terminal the pull asks first. Before, they joined the card's first line and took on
  whatever it said, a `[proxy]` label included.
- Quick Switch says it is loading cards while the lists download, instead of "No matches".
- Price reports at Card Kingdom (`source=cardkingdom`) report `lastRefreshedAt` as the age of the
  Card Kingdom feed they were priced from, not the card cache's last refresh: in
  `GET /api/price/:type/:slug`, MCP `get_list_prices`, the new summary surfaces, and the header
  of the `ritual price` browser. Every other store still reports the card cache's age.
- The `ritual price` browser's main screen is built from the new list summary, and a list's card
  screen is priced only when you open it, so a list file that cannot be read is left out with a
  warning rather than stopping the browser. **Refresh prices** also refreshes the Card Kingdom
  feed when Card Kingdom is the store.
- The public and admin sites now run on Solid 2.0, compiled by Solid's native JSX compiler
  (`@solidjs/compiler`) instead of Babel. Nothing should look or behave differently. Running or
  building Ritual from source needs a fresh `bun install`, on a platform the compiler ships a
  binary for (macOS on x64 or arm64, Linux with glibc on x64 or arm64, or Windows on x64), so
  contributors on Alpine or Windows on arm64 can no longer build from source there (the release
  binaries and Docker image still run on them). The Docker image now builds on a Debian base and
  still runs on Alpine; building it downloads the musl Bun runtime.
- Admin: signing in now waits for the site configuration before showing the dashboard; if the
  configuration cannot be read, the page says so and offers Try again.
- Site: a combined view's title and toolbar now appear with its cards, instead of above a spinner
  while the lists load.
- Admin, Settings: the form is locked while its save is in flight, so nothing can be edited until
  the save has answered.
- Share filters: when several of the selected lists are still loading, the view filters once all
  of them have loaded.
- Site: a page opened in an interface language other than English appears once that language's
  dictionary has loaded, already translated. It used to appear in English and switch.
- The `ritual` binary is built with Bun 1.5 and is smaller: about 100 MB instead of 118 MB on
  macOS (Apple silicon).
- The site's and the admin's styles are now compiled for browsers from early 2023 on: Chrome and
  Edge 111, Firefox 114 and Safari 16.4 or newer. In an older browser some styling may be missing.
- Cache feed host (experimental): a `HEAD` request with a `Range` is answered like the same `GET`,
  with a 206 or 416 and no body, as nginx and Apache do. `/files` used to ignore it. A `.torrent`
  answers a malformed `Range` with a 416, as `/files` does. A listed file or torrent that is
  missing from disk is a 404 with the usual JSON refusal, with or without a `Range`, and
  `--verbose` logs it as one.

### Fixed

- A card line added by hand while the admin or a live site (`serve --api`) is running now has its
  `&N` id in everything they load, before any save writes it. Such a line could be shown but not
  edited, and the rows of `ritual where --output json`, `GET /api/card-index` and the MCP
  `find_cards` tool could give two copies the same `key`, so a move could take the wrong one. Loading
  still leaves the file as you wrote it. An `&N` that two lines share is told apart the same way.
- Custom art or a card cover can be set on such a line without saving an edit first. The admin site
  does it for you. An API client sends the `contentHash` of its load with
  [`PUT /api/art`](https://ritual.rpeters.dev/admin/api/lists/#card-art) or `PUT /api/metadata`; the
  list is then written with its ids, and the art response reports the new hash as `listNumbered`.
- `cardIds` in price and sell reports name the right line when two lines share an `&N`, and include
  lines added by hand. Custom art on one of two such lines no longer prices the other at 0.
- Moving one copy of a collection or wanted-list line with a quantity (`- 3 Island (LEA:288)`) no
  longer removes the whole line, and a move or removal that finds none of its cards no longer
  rewrites the list.
- A collection or wanted-list line with a quantity and labels that conflict (`- 3 Island (LEA:288)
[sale,keep]`) is split into one line per copy when ids are filled in, like any other quantity line,
  and every copy keeps the labels. Each copy can now be moved or removed. The labels still have to be
  fixed in the file before the list can be saved.
- A move or removal of a card on a line that has no `&N` in its file yet no longer takes another copy
  of that card when the file was edited by hand in between: the card is skipped, with a warning.
- In the list editors, a card you add no longer takes the number of one you removed in the same
  session, so nothing meant for the removed card (its custom art, an edit still pending) can end up on
  the new one. Adding the same copy of a card again after removing it from a collection or wanted list
  brings back the line it was, with its note and place in the list; in a deck, it does when the line
  had no note or custom art of its own. A copy added with custom art is always a new line.
- Importing a change file no longer edits another copy of a card when the copy a change means was not
  imported: the change is skipped and reported.
- In the deck editor, pressing − after adding and moving copies of the same card no longer leaves its
  line without a printing, and an edit made while a save is out no longer spreads to the copies of an
  identical line that save combined: it is dropped, for you to make again.
- API clients can edit a card in the same [save](https://ritual.rpeters.dev/admin/api/lists/#save-a-list)
  that adds it: give the `add` a negative `cardId` of your choosing and name the line by it in later
  changes. The answer's `assignedIds` says which `&N` each one got, and `copiesApart` names any copy
  moved into a deck that did not match the line it named and got its own.
- A git commit or push that fails after a save no longer makes the admin site, the admin API or an MCP
  tool report the save as failed, which made the next try conflict with your own change. The save
  succeeds, and a warning says whether the commit or only the push failed, with git's own message:
  `gitWarning` in [API](https://ritual.rpeters.dev/admin/api/#git-warnings) and MCP results. A push is
  given up after a minute, and git no longer waits for a password on the server's terminal.
- With git auto-commit on, saving files that hold no change, or renaming or deleting a list git never
  tracked, no longer fails in git.
- With `admin.gitAutoPush` on, a settings change made in the admin site or by MCP is pushed like every
  other commit. It was only committed.
- Saving the admin [Change History](https://ritual.rpeters.dev/admin/history/) page no longer erases
  entries recorded after the page was opened (by the CLI, another tab or an agent). The save is
  refused, your edits stay on screen, and the page offers to reload.
- **A save is all or nothing.** Everything that changes a list (`ritual edit`, the one-shot card
  commands, `move`, `cleanup`, `rename`, imports, both syncs, the web editors, the admin API and MCP)
  now writes the list, its changelog, the art, cover and category entries that follow its cards, and
  every other list its moves touch, in one commit. An import of several lists and a sync of several
  decks make one commit per list. Before, a failure partway (a full disk, a file another program held
  open) left some files saved and others not: a moved card could end up in both lists, and in
  `ritual edit` undoing or saving again afterwards could lose a card's art and categories or give them
  to another card. A file that cannot be replaced (locked, or read-only) now fails the save, which
  names it and changes nothing.
- If Ritual itself is stopped in the middle of a save, the next command finishes it first. When one of
  its files was edited by hand since, Ritual asks which version to keep; without a terminal the command
  stops with exit code `1` and names the file. When part of the save itself is gone, Ritual gives it up,
  puts what is left in `.backups/` and names the files to check. `--dry-run`, `migrate --check` and `detect-changes` write
  nothing, so they stop too until `ritual lists` has finished the save. Ritual keeps track of a save in a
  `.journal/` folder in the workspace, so the generated `.gitignore` has two new entries: answer yes when
  Ritual offers `ritual migrate`, or run it. In Docker, mount `./.journal` to `/app/.journal`.
- A list that another program changes while a save of it is being prepared is no longer overwritten: the
  save works from the new file, or is refused (over HTTP a `409` with `conflict: true`, keyed
  `domain.list.save.changedOnDisk`).
- `ritual edit` asks before saving over a list that something else changed while it was open (a hand edit,
  another command, the web editor), where it used to replace that version without a word. Saving anyway
  copies the replaced version, history included, to `.backups/`, and puts the list back as it was when
  you opened or last saved it before saving your changes.
- `deck-sync` keeps an edit made to a deck while it was talking to Archidekt, which it used to overwrite.
  A pull with changes to apply reports that deck as failed, to be pulled again; a push records the sync and leaves the edit
  for the next push. The history editor (`ritual history`) likewise refuses to save over a history that
  changed while it was open.
- `remove-card`, `set-card` and `note` no longer edit a different card when the list changed while they
  waited for an answer and the card's `&N` had gone to another card.
- The move and remove routes (and `move_selected_cards`, `remove_selected_cards`) count every requested
  item that was not moved or removed in `skipped`; some were left out of the count.
- Renaming two lists to the same name at the same time no longer loses one of them.
- `detect-changes` (and the deploy workflow) records a card that took over the `&N` of one removed by hand,
  and keeps both histories when a list renamed by hand was edited with Ritual since.
- `ritual move` no longer removes a different card when the list changed while the move was being put
  together and the card's `&N` had gone to another card: that move is skipped.
- `PUT /api/art` can no longer file art under an `&N` that goes to another card at the same moment.
- A deck `deck-sync` cannot save is reported as failed, and the run goes on with the other decks; a push
  says when Archidekt already has the changes. `ritual cleanup` goes on past a list it cannot save too,
  with `notSaved: true` in its JSON result.
- A list file that starts with a byte order mark (some Windows editors add one) is read without it, so
  its front matter and title are recognized everywhere a list is saved.
- `deck-sync pull`: the changelog names the lines that gave up copies. For a card on several lines the
  file took them from the last line and the changelog named the first, so a rebuilt history kept the
  wrong line. A repinned card that also gained copies could log a printing change against another line.
- A CSV append to a deck records one changelog event per copy, and the note a new line starts with.
  It recorded one event per row, so a rebuilt history had too few copies.
- `ritual edit` on a deck: adding a plain copy of a card that also has a `[proxy]`, tagged or noted
  line of the same printing could record the add against that other line (#64).
- Site editors (public and admin): moving a `[foil]` (or etched) line that names no printing into a
  collection keeps its finish. The printing picker now starts each printing on the line's finish
  wherever that printing offers it, and on the printing's default otherwise. Before, it always
  started on the default, so a printing picked without touching the finish buttons landed nonfoil.
  On the public site, adding such a card to a trade (from a selection, a card's Add to Trade, or
  the Trade page's search) starts on its finish the same way, and changing the printing of a trade
  row starts on the row's finish.
- `ritual edit`, on decks, collections and wanted lists: after a line is removed and a new
  line of the same card takes its `&N` in the same session, edits to the new line are recorded in
  `.changes.md` again. Before, an edit that set a field (printing, finish, condition, language,
  labels, note, a deck line's section) to the removed line's value was dropped from the changelog,
  though the saved list was right, so replaying the history gave the wrong card. The same held after
  discarding an add and after undoing a removal whose id another line had taken.
- `ritual edit`, on decks, collections and wanted lists: undoing a removal gives the card its own
  `&N` back even when a card added since had taken it; the added card moves to a fresh one. Before,
  the restored card took the fresh number, so `.changes.md` no longer replayed to the saved list and
  the card lost its custom art and its place as the list's cover (#63).
- `ritual edit`: a card's removal stays in `.changes.md` when a card added afterwards takes its `&N`
  and is then discarded or moved to another list. Before, the removal was erased from the history
  though the card had left the saved list. The changelog also replays correctly after other added
  cards are renumbered by a discard, after one copy of a deck line is removed and then the rest, and
  after a card is added, moved out, brought back with undo and removed.
- `ritual edit` on a deck: Edit Previous Card changes only the copy you just added. Before, it changed
  every copy on that card's line, copies the deck already had included, while `.changes.md` recorded
  one. The changed copy gets a line of its own, or joins one already holding that exact card.
- Moving a card to another list takes the custom art it has at that moment. In `ritual edit`, art set
  or cleared before the move was ignored, so the card arrived with the picture last saved, or with
  none. There and in the web editors, a card that had taken a removed card's `&N` arrived wearing the
  removed card's art. A card moved into a list and on to another before one save now keeps its art
  too, rather than leaving it for the next card given that `&N`.
- `ritual edit`: removing a deck card added in the same session no longer removes the cards added
  after it as well.
- `ritual edit`: a cover that a save dropped or moved to another line is no longer written back by the
  session's next save.
- `ritual edit`: undoing a category edit keeps a category renamed since under its new name.
- `ritual edit`: `.changes.md` records the categories a save writes. They could differ when a card
  whose categories you had edited was removed and added back, when undoing a removal followed a newer
  category edit, or when a category was renamed between an edit and an undo. If the categories file
  cannot be read, the category edits the save could not write are no longer logged either.
- `ritual edit`: a list's cover follows its card, whatever happens to that card's custom art.
  Clearing the cover card's art (or undoing art just set on it) no longer drops the cover, and a card
  that takes a removed cover card's `&N` no longer becomes the cover when it has art.
- `ritual edit`: a card added onto a removed card's `&N` no longer shows that card's unsaved custom
  art, and undoing its move to another list no longer gives it the removed card's art.
- `ritual edit`: after another card is edited, removed, moved or has a change undone, Add Exact
  Copy and Edit Last still record the last added card in `.changes.md`. They could copy or overwrite another card's change.
- `ritual edit` on a deck: undoing a removal whose `&N` another line had taken, while a move to
  another list was pending, could give the restored line the moving line's `&N`.
- `ritual edit` on a deck: undoing a removal (or a move to another list) brings the line back as
  its own line. Before, when an identical line (same card, printing, labels and tags) was in the
  deck by then, the restored copies merged onto it. The line's pending changelog events were then
  recorded under an `&N` no line held, which a card added later could take, its note moved to the
  other line, and its custom art was kept under the old `&N` instead of following the line.
- Importing a change file, restoring edits saved in the browser, and resuming edits over a list that
  changed: a change whose card ID no longer names the same line (gone, reused by another card, or
  now on another printing of the card) is applied only to the one line it can mean (a removal goes
  to the copy of the printing it names) and is otherwise reported as skipped, and several changes
  to one line stay together on it. Such a change used to land on the first line of that card, which
  could be another printing or another section. The skip reason now reads "card not found, or its
  line is ambiguous". The same holds for `ritual import-changes`, the admin Import Changes page and
  the MCP `import_change_bundle` tool.
- Admin, Move Cards: a queued move can no longer move a different card when a list changed after
  the page loaded (a card's id is reused once it is removed). Such a move is skipped and counted
  among the skipped moves.
- Admin, "Remove all selected" and "Move all to list…": can no longer remove or move a different
  card when a list changed after it was shown (a card's id is reused once it is removed). Such a
  card is skipped and counted among the skipped cards.
- Admin list editors: after adding several cards and removing one of the earlier ones, Save is no
  longer refused with `changes[0] claims &N, past the … this save could allocate.` The save
  now numbers every new card itself.
- List editors: an empty collection or wanted list shows its page and its action bar, so the last
  card can be removed and the removal saved, and the first card added with the Add card button.
- Admin list editors: a list that fails to load shows the failure in place of the list, with Try
  again, instead of a message over an empty page; when the list of lists cannot be read, the
  failure and its Try again show under the list picker.
- List editors: the add-card shortcut (Ctrl+Enter) does nothing until a list is on screen,
  including while a list is being re-read after a discard or a save.
- Admin list editors: a link to a list opens it at once, without waiting for the list picker's
  options, and still opens it when those cannot be read.
- Admin list editors: after switching lists while a save is out, the list switched to is not shown
  as saving and can be saved and undone, and a save that answers while the next list is still
  loading shows no "saved" message over it.
- Admin list editors: a save that combined lines shows that it saved (and a
  custom-art write that failed after it) while the list is re-read.
- Admin editors: an edit made while a save was in flight can be undone after the save has landed
  (unless that save combined lines, or the edits made meanwhile changed custom art).
- Admin editors: after a save numbered a hand-added line, re-adding a copy removed during that save
  no longer leaves two cards under one `&N`.
- Admin editors: switching to another list while a save is in flight no longer skips writing the
  custom art of the cards that save added.
- Admin editors: custom art set while a save is finishing is written by that save instead of being
  left unsaved.
- Admin editors: custom art set on a card added in place of a removed card is kept when the list is
  saved.
- Admin editors: Discard, Labels and Cover Image are disabled while a save is in flight (Discard
  opened a dialog whose confirmation did nothing).
- Public site: edits resumed on a list that has changed since they were made are matched to its
  cards by name, and no longer applied to whichever card took a line's number; edits that no
  longer fit the list are left out, and a message says how many.
- Public site: a link followed (or Back pressed) while the page is still fading out to another page
  is no longer ignored, which left the address bar naming one page while another was shown. The
  page being left takes no clicks while it fades.
- Public list editors: the offer to restore edits saved to this browser counts the changes
  restoring would add, and is not made when it would add none.
- Public editor: the Restore bar for a previously saved session is offered only while the list has
  no unsaved changes, so restoring can no longer replace edits just made.
- Admin editors: a list whose file name contains `#`, `?` or `%` opens in the editor.
- List pages: when a price update fetches nothing, the page says "Could not update prices."
- Trade page: lists added to or removed from the site are picked up without a reload.
- Find Other Printings: lists added to or removed from the site are picked up without a reload.
- Trade page: a shared trade link is applied once. Coming back to it (Back from a list) keeps the
  cards added since, instead of replacing the board with the link's trade again.
- Trade page: a search suggestion's price follows the selected price store, like the rows do;
  it showed the build's figure in the selected currency, and a deck card always read as unpriced.
- Trade page: a shared trade link's collection rows are priced like rows added by hand (they
  showed the build's figure until the next currency switch).
- Trade page: the quantity stepper keeps its focus while it steps, so pressing Enter again on it
  adds another copy.
- Add card: picking a second card before the first card's printings arrive can no longer show
  the first card's printings; a printings lookup that fails says so and offers Try again.
- Swap Printings: when a card's printings cannot be loaded, the picker offers Try again.
- Add card: pressing Enter on the printing step while the printings are still loading, or after
  the lookup failed, no longer adds the card with no printing.
- Change printing on several cards: skipping a card while its printings were still loading could
  apply that card's only matching printing to a later card in the run. Each card's automatic pick
  now belongs to its own step.
- On a live site, Quick Switch finds the cards of a list added after the page was opened (once
  the site has picked up the new list), instead of only the cards of the lists there when it was
  first opened.
- Combined view: a list that could not be loaded is reported ("Failed to load one or more
  lists.") instead of silently missing.
- Combined view: an open card dialog closes when the combined selection changes, instead of
  staying up on a card of the previous selection (where Add to Trade acted on that card).
- Site: when the site's index cannot be loaded the page says so and offers Try again instead of
  rendering as an empty site; a list that fails to load offers Try again.
- On the admin Refresh Cache page, a Card Kingdom buylist status that cannot be read now offers
  Try again inside the buylist card, instead of leaving the error up until the page is reopened.
- In the list editors, picking a different printing for a card you had already pinned and set
  foil in the same session keeps the foil. The second pick used to be queued after the foil, so
  the save applied the foil to a card with no printing yet and dropped it.
- Editors: un-foiling a card added as foil in the same session now saves it as nonfoil;
  re-adding a line you removed restores the line as the file has it; an edit made while a save
  is in flight that undoes something the save is sending (a finish, a label) is kept and sent by
  the next save; decrementing one of two lines of the same card in a deck no longer frees the
  other line's number for the next card added; cards added before a list's default labels
  change land under the new defaults at once (a deck copy that now matches a line folds onto
  it). A category edit for a card the list does not hold (from a loaded change file) is kept
  with the session and comes back with the card, but is no longer exported or counted as a
  change. Loading changes while a save is in progress says it loaded nothing instead of
  reporting zero changes.
- Editors: when a deck holds the same card on two lines, + and − act on the line you clicked
  (they used to act on the first line of that name, and − could remove it outright); removing
  every copy of a selected deck card, or moving it to another list, takes the copies the line
  holds when you do it. In any list, a bulk action on a selected card that was removed since it
  was selected does nothing, instead of editing another line of the same card. A move to another
  list sends the printing each copy holds when you move it, and asks for a printing only when a
  copy it moves has none and the destination is a collection (a copy that has one keeps its own);
  a printing picked for a move that exists in a single language keeps that language. An edit of
  a line that has no id in the file yet (one added by hand while the server runs) no longer lands on
  another line of the same card. Removing a copy you added no longer leaves an edit you
  made to it on another copy of the same card. Making a card commander when it already is records
  nothing. A copy added with + no longer shows custom
  art that belonged to a card you removed. An edit confirmed in a dialog (tags, language,
  labels, categories, a section or list move, a new printing, a section or category name) after
  the editor opened another list, re-read this one, or saved and combined lines, is not
  applied to whatever card now has that number; the editor says so each time, and a card menu
  left open then closes. A category edit of a card you removed is no longer counted or saved
  while the card is gone, and counts again when you add the card back in any printing. A batch
  of printing swaps, or a printing change, that no longer fits the list is not applied in part.
- In the admin editors, a save that also moved cards out of another list no longer drops the
  categories of a card this list still holds when the other list pruned that card's name.
  Custom art confirmed for a card the session added, after the save that wrote its line,
  is written and shown instead of staying unsaved. A save answer the editor cannot read is
  reported as a failed save.
- Dialogs on the public and admin sites keep their contents in place while they close. Before,
  the contents of a closing dialog were removed and rebuilt for an instant as its exit animation
  began.
- In the public site's Selected Cards dialog, removing a card with its preview image showing no
  longer leaves the image on screen.
- On the public site, adding two "To keep" cards to a trade at once asks about the first one.
  Before, the second confirmation replaced the first, which was then never answered.
- In the admin site's collection and wanted list editors, adding several copies of a card with
  custom art right after removing one gives every new copy that art. Before, only the copy that
  restored the removed one got it; the others showed no custom art, or art left over from a card
  removed earlier.
- In the admin site, the Archidekt Login, Sync Decks and Sync Collection pages show a Try again
  button when they cannot load their status. Before, a failed load left an error (or, on
  Archidekt Login, a note) with no way to retry short of reloading the browser. The Audit Log
  shows the same button when it cannot load, and its Refresh now keeps the table on screen,
  dimmed, until the new entries arrive, instead of blanking the page.
- Admin, Sync Decks and Sync Collection: confirming a sync past unreadable lines after unticking
  every deck or list no longer syncs all of them.
- Admin, Change History: picking another list while one is loading can no longer show the first
  list's history under the second; the edit controls lock while a save is in flight and the page
  shows what was stored.
- Admin, Settings: a settings load that fails offers Try again instead of waiting forever; a
  two-factor status that cannot be read is reported instead of reading as off.
- Admin, Settings: typing into the list fields (trusted proxies, the IP and user-agent lists, the
  public-site lists, banned printings), the API base URL and the number fields no longer erases a
  newline or space as it is typed or snaps a cleared number back to its default; each field
  stores its value when you leave it.
- Admin, Move Cards: saving no longer flashes a loading message; a list that fails to load offers
  Try again; the queue is locked while a save is in flight, so a move changed during the save can
  no longer be left behind. A collection card with no finish token is priced at its printing's
  price instead of $0.00, and the list picker keeps showing the viewed list after a save.
- Admin, Manage Lists: switching tabs quickly can no longer show the previous tab's lists; the
  first load says it is loading instead of claiming there are no lists; a failed load offers Try
  again; a Rename or Delete started while another tab's lists are still loading can no longer act
  on a list of the other type. A config that cannot be read is reported with Try again instead of
  silently disabling the visibility toggles.
- Admin, Import CSV: changing the list type clears the chosen target list, and a target list that
  cannot be loaded is reported with Try again instead of reading as "no lists".
- Admin, Import Changes: the result of an apply no longer stays on screen over a different bundle
  after switching between Upload and Paste Text.
- Admin, Import Deck, Import CSV and Import Changes: the form is locked while its import is
  running.
- Admin, Import Deck, Import CSV and Import Changes: picking the same file again reads it again (a
  file corrected on disk was not re-read), and a second file picked while the first is still being
  read is the one that is used.
- Importing a deck over an existing one no longer leaves the file titled differently from its
  name. Replacing the deck that holds the same source id (the source renamed the deck since you
  imported it), a deck whose name only folds onto the import's (`burn` over `Burn.md`), or
  answering the conflict prompt with a new name, all wrote the import's own name as the
  `# Title`; the file now keeps the title that names it (and a replaced file whose title had
  already drifted from its name is retitled after its file name). When the source renamed the
  deck since you imported it, the import adds an advisory naming the source's new name and the
  `ritual rename` command that adopts it; the local title stands, as `deck-sync` keeps it. A
  typed-in new name that folds onto another deck is refused like any other name conflict.
- Importing over an existing deck (a URL or text import, or a CSV `overwrite`) keeps its front
  matter, as a collection overwrite already did: every key but `format`, which the import
  restates, including its cover `image`, `labels` default, `description`, `tags`, its sync link
  and stamps, and any key you wrote by hand. Before, all of it was dropped. A source's
  `sourceId` and `sourceUrl` replace the kept ones when it gives them; the deck's own
  description wins over the source's, as its title does. The new lines land against the kept
  `labels` default, except that `proxy` stays a physical fact: a line imported from text in
  Ritual's own grammar (a file or pasted text, whether or not it declares a `labels:` default)
  stays a real card under a `proxy` default, while a service or CSV, which says nothing about
  labels, inherits it. When the source links the deck to another source deck than the one
  kept, the kept `lastSynced` and `sourceUpdatedAt` stamps are dropped with the old link. A replaced deck whose front
  matter is not valid YAML is now refused (`domain.import.replacedDeckUnreadable`), with the
  file left as it was, instead of replaced without it.
- `ritual rename` (and the admin rename routes, MCP `rename_list`, and `ritual cleanup`)
  refuses a new name whose companion file (`<name>.changes.md`, `.art.json`,
  `.categories.json`, `.primer.md`, `.sha256`) is already on disk with no list of its own,
  instead of overwriting or adopting it. The refusal is a `409` keyed
  `domain.list.lifecycle.sidecarInTheWay`, and names the file.
- A list name whose file name would end like a companion file (`Burn.changes`,
  `X.Primer`, in any case) is refused by `new`, `rename`, the editors and the importers
  (`domain.list.name.reservedEnding`), and `ritual cleanup` and `ritual doctor` report an
  existing list titled that way as needing a new title. Before, Ritual wrote
  `Burn.changes.md`, which every list reader skips as the changelog of `Burn.md`. Such a name
  still finds an existing list of that name.
- A list name that folds to nothing (`???`, `-`) no longer resolves to the only list of a type
  (`add-card --deck ???` added to whichever deck you had); only a list whose file is spelled
  exactly that way matches it.
- A CSV import in `overwrite` mode over the admin API (`POST /api/import-csv`, MCP
  `import_csv`) now replaces the list its name folds onto (`trade-binder` replaces
  `Trade Binder.md`) and keeps that list's title, as `ritual import` already did. Before, it
  wrote a second list beside it (or, on a case-insensitive file system, retitled the existing
  one).
- A deck whose front matter is not valid YAML is now reported as unreadable every time it is read
  by a long-running process (`ritual admin`, `ritual mcp`, `serve --api`). Before, only the first
  read failed and later ones saw empty front matter, so, for example, the deck-sync listing showed
  a broken deck as "not linked to Archidekt" instead of unreadable.
- **Security:** the admin login (`POST /api/login`) now counts each attempt before checking its
  password, so a burst of parallel wrong passwords gets no more checks than the rate limit allows;
  the extra requests get the usual "too many failed attempts" answer. Before, every request in a
  burst was checked.
- **Security:** wrong two-factor (TOTP) codes at the admin login are now also limited across all
  addresses: after 10 wrong codes in 15 minutes, each following a right password, no code is
  checked until the window passes, and the login answers with the usual "too many failed
  attempts" (`429`). Before, the per-address limit alone let someone who had the password try
  codes from many addresses at once. A wrong password is answered as before. The budget is shared
  with the new MCP OAuth consent page. The trade-off: someone who already has the password can
  keep code logins refused for as long as they keep guessing; changing the password stops them.
- **Security:** with [`admin.trustProxy`](https://ritual.rpeters.dev/commands/admin/#network-options)
  on, the admin site and the MCP OAuth sign-in now believe `X-Forwarded-For` and
  `X-Forwarded-Host` only from a trusted proxy: a connection from loopback (`127.0.0.0/8`, `::1`,
  `::ffff:127.x.x.x`), or from an address in the new `admin.trustedProxies` setting (IPv4 and IPv6
  addresses and CIDR ranges). Before, every connection's headers were believed, so a client that
  reached a server bound to a network address directly could write any address into the header,
  dodge the per-address login lockout and put a false address in the audit log. Any other
  connection is now taken at its own address and `Host`. `X-Forwarded-For` is read from the right,
  skipping entries that are trusted proxies themselves, so a chain (a CDN in front of your proxy)
  resolves to the real client once the CDN is listed. An entry that would trust every client (a
  `/0`, or an IPv6 range holding the IPv4-mapped block) is refused. A tunnel client or proxy on the
  same machine (cloudflared, Tailscale Serve, Caddy) needs nothing; nginx must be set to append the
  header (`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`), and a forwarder that
  does not rewrite HTTP headers (`ssh -L`, socat) must not be used with `admin.trustProxy`. **Action needed if your
  proxy is on another machine or in another container**, including any Docker or Docker Compose
  setup, where the proxy connects from a network address rather than loopback: add it with
  `ritual config set --add admin.trustedProxies <address-or-range>`, or on the admin Settings page under **Trusted proxies** (see
  [Docker](https://ritual.rpeters.dev/docker/#behind-a-reverse-proxy-container)). Until you do,
  Ritual sees every client as the proxy: one shared login lockout, and the proxy's address in the
  audit log and the IP allow and deny lists.
- **Security:** the admin login's per-address lockout now counts an IPv6 client by its /64, as the
  MCP OAuth sign-in already did, so moving to another address inside one prefix no longer gets a
  fresh set of attempts. The audit log still records each full address.
- On the trade page, picking a finish (foil, etched) straight from a printing in the printing
  picker, without first clicking the printing itself, now adds that finish; it used to add the
  printing's default finish instead.
- Admin: when the server's status cannot be read at start-up, the page says so and offers Try
  again instead of showing the create-account form.
- Admin sign-in: a server error is no longer reported as invalid credentials.
- Admin account setup: when the sign-in right after creating the account fails, the page now
  shows the sign-in form with the reason instead of leaving the create-account form up.
- Admin: the default-labels, cover-image and custom-art dialogs stay open until their save has
  answered, so a save that finishes late can no longer be applied to a list opened meanwhile or
  close a dialog opened since.
- Admin: a failed "Remove all selected" or "Move all to list" from the selection menu keeps the
  selection and reports the failure, a lost connection included; both actions are disabled
  while one is being sent.
- Admin: "Move all to list" and "Remove all selected" deselect only the cards they sent. A card
  whose printing you skipped, or one already on the destination list, stays selected; when
  nothing can be moved because every card is already there, the page says so.
- Admin: when the server skips some of the cards of a "Move all to list" or "Remove all
  selected", the page now says how many, with the server's warnings.
- Admin: the selection menu's "Move all to list" offers lists created, renamed or deleted since
  the page was opened, once you move to another page.
- Site: "Move all to list" from the selection menu keeps a card selected when you skip its
  printing or it could not be moved, instead of deselecting every card it was given.
- Site: a card moved from the selection menu into a collection keeps its language when the
  printing you pick has none of its own, instead of arriving as English.
- Admin: the configured interface language (`uiLocale`) applies after sign-in, and a change made
  outside the admin is picked up on the next page, not only after saving Settings.
- Language picker: when a language's dictionary cannot be loaded, the picker goes back to English
  with the page.
- Public site with a live API: when the site stops offering sell mode, a visitor's sell mode turns
  off with the toggle; buylist prices and the cart export no longer stay on with nothing to switch
  them off.
- Admin: a default card language changed outside the Settings page (from the CLI or an MCP client)
  is used after the next navigation instead of the next page reload; the search delay and the
  default categories follow the same way on every page.
- Public site: on the Search Results page, the Card Kingdom store prices cards from their lists' own
  quotes. On a site without a live API it used to ask for a quote service that is not there and
  report buylist prices as unavailable.
- Public site: Find Other Printings prices every list's copies under the Card Kingdom store, which
  sell mode views. Copies in lists that had not been opened yet used to read N/A.
- Public site: following a link to another list while the current one is still loading no longer
  strips that link's sort, grouping or filters.
- Public site: a shared link's price store and sell mode are applied once, when the link is opened:
  the header shows the link's store while the list loads, and rebuilding the page (Try again after
  a failed load) no longer puts it back over a store picked since.
- Public site, Trade: a shared trade link opened while the Trade page is on screen is applied, and
  the add controls are locked until a shared link's trade has loaded.
- Public site: a card picked in Find Other Printings is no longer highlighted on a later visit when
  its list was never opened; Read more, Show less, Copy Link and Reset pressed while a page is
  fading out no longer cancel the navigation.
- Public site: entering edit mode no longer clears the list's sort, grouping and filters from the
  address bar; the view you had is back after Done.
- Admin: the list editors no longer add view parameters to the address bar (a reload dropped
  them), and a deck primer's Read more no longer rewrites the admin's address.
- Public site: the address bar keeps showing the list's view after an in-page link (a primer
  heading) and after choosing other lists in the combined view.
- A shared trade link opened over another trade replaces both sides. A link with cards on one side
  only used to leave the other side's earlier cards on the board.
- On the Trade page, a printing picker whose lookup failed says so and offers Try again. It used to
  open empty.
- The Find page, Find Other Printings, Quick Switch and the Trade page say which lists could not be
  loaded. They used to leave those lists out and report the rest as the whole answer.
- A list opened again after its prices changed (on a live site, or in the admin after Refresh
  Cache) shows the new prices. It used to keep showing the card data from the first time any page
  loaded that card, until the tab was reloaded.
- The "Shares cards with" and "Doesn't share cards with" filters read the other list as it is when
  the page is opened. They used to keep the first copy loaded in the tab, so a list saved since
  then (or changed on a live site) was compared as it had been, and a list that failed to load
  once was never tried again.
- Expanding a deck primer that has a heading shows it. The deck page (and the admin's deck editor)
  used to be replaced by "Failed to load data.", and a link to the open primer could not be opened
  at all.
- A deck primer's contents entries scroll to their section wherever the primer is shown. In the
  admin's deck editor an entry used to leave the editor for the dashboard, and in the public editor
  it did nothing.
- Expanding a deck primer that has a heading line with no text (an untitled panel imported from
  Moxfield) no longer freezes the page.
- Public site: **Remove all selected** in the header no longer deselects a card the open editor did
  not remove.
- Editors: **Move to section** on a tile that stands for several copies of a collection card moves
  every copy, not only the first; a move of cards that have no id yet no longer leaves an empty
  section behind.
- Deck editors: **Change Printing** from the selection menu on part of a line's copies (or after
  the line gained copies) changes the number asked for, not the whole line.
- Restoring edits saved in the browser says how many of them no longer fit the list, instead of
  leaving them out without a word.
- Typing a printing filter while a failed printings lookup is being retried keeps every character.
- The public editor's export panel is a real dialog: it takes the keyboard focus, and the page behind
  it cannot be reached by Tab, click or the editor's shortcuts until it is closed.
- Public site: a link with `noExtras=1` to a collection, wanted list or combined view no longer
  shows a Filters badge with nothing to turn off; the parameter is ignored there and leaves the
  address bar.
- Public site: Search Results offers sell mode (the toggle, the buylist filters and the buylist
  total) on a site that has it, where it showed buy prices with no control.
- List editors: after removing a copy and adding another copy of the same printing to a collection
  or wanted list, each tile shows and edits its own line. Two tiles could show the newer copy's
  finish, condition and labels, and − / + / the card menu on the older tile acted on the newer copy.
- Card tiles are kept when prices, buylist quotes or another card change: a tile's + / − / ⋯
  button keeps keyboard focus after it is used, a double-faced card stays flipped, and card images
  are not reloaded. After a line is removed, focus leaves the tile.
- Admin: after **Remove all selected** or **Move all to list** in the header, the list open in the
  editor and the Move Cards page are read again (also when the request failed, since the files may
  have changed), so they no longer show cards that are gone (and the next save is no longer refused
  as a conflict). The action is refused while the list open in the editor has unsaved changes or
  a save of the same lists is still out on the page, and the page takes no input while the request
  is out.
- Move Cards: after a save that failed, the lists are read again and a queued move that no longer
  names the same copy is dropped from the queue with a note, so saving again cannot move a copy
  that was never queued (a deck line's remaining copies could be taken when the first save had
  written before failing).
- Move Cards: moving a list's own copy no longer redirects another, already queued copy of the
  same printing, and a one-copy tile no longer asks how many of two.
- Admin: **Move all to list** with a picked printing no longer sends the condition the card had
  when it was selected; the line's own condition travels.
- Admin: **Remove all selected** and **Move all to list** now say how many selected copies were
  left because they are not saved in their list yet (a move still queued on the Move Cards
  page).
- Collection and wanted-list editors: when a list's second section is removed while it is open,
  its cards are shown ungrouped and the Group menu says so. The menu used to read Type while the
  cards stayed under one section heading.
- Ctrl+K no longer opens Quick Switch behind an open dialog, where it could not be typed in or
  closed with Escape.
- Admin collection and wanted list editors: a collection line with no finish token shows its
  price, counts in the total and shows its Foil state as the copy it is, instead of showing no
  price; a copy added and removed again leaves nothing to save; and a wanted line's card details
  say again when it wants any printing or any finish.
- Admin collection editor: a line with no finish token on a printing that comes only in foil (or
  only etched) is priced, quoted and marked as that finish, instead of showing no price.
- Admin: Swap Printings opens at the click while the list selector is retrying a failed load,
  instead of opening by itself when the retry answers.
- A move, label, language, printing or custom-art dialog opened from an editor closes when its
  page is left (Back, Forward), instead of staying open over the next page with buttons that did
  nothing.
- Admin editors: custom art written by a save that finished after its list was left and opened
  again from the list selector shows on the card without another reload.
- List pages and editors: the selection follows its cards. Removing or adding a card no longer
  moves the highlight onto a neighbour (unticking that neighbour then deselected another card), and
  a card selected with Group Duplicates on is the same selection with it off.
- Combined view and Search Results: a card selected on its own list page shows as selected, and
  ticking it again no longer counts it twice.
- Selection menu: **Remove from list**, **Move to list**, and the header's **Remove all selected**
  and **Move all to list** act on the number of copies selected. They used to take every copy of a
  card after some of its copies were taken out of the selection (the confirmation named the
  smaller number). A deck card selected whole is still removed or moved whole in its editor, with
  any copy added since. In a collection or wanted list every bulk action now applies to the
  selected copies only; in a deck, actions on the line itself (finish, language, labels, tags,
  section, commander) still apply to the whole line.
- Public site: **Remove all selected** and **Move all to list** skip a selected deck line that has
  no card ID yet when its deck is not the one open in the editor, instead of acting on another
  line of the same card by name.
- Collection pages: identical copies ticked one by one and sent with **Add to Trade** all reach the
  trade. Only one of them did unless Group Duplicates was on.
- Importing a change file, restoring edits saved in the browser, and resuming edits over a list
  that changed: a copy added with a deck card's `+` joins its line. It used to become a
  second line of the card with no printing when the line names one. The same holds for
  `ritual import-changes`, the admin Import Changes page and the MCP `import_change_bundle` tool.
- Editors: a selected card that is removed from the list (its last copy taken with the stepper,
  **Remove from list**, a move to another list, an undo, or leaving edit mode with unsaved changes)
  leaves the selection. It used to stay counted in the header's selection menu, and the same card
  added again could show as selected.

## [1.0.0] - 2026-11-25

The first release of Ritual. Ritual is a command-line program that keeps your Magic: The
Gathering decks, collections and wanted lists as plain markdown files in a folder, usually a
git repository. It prices them, imports and syncs them, lets you edit them in the terminal or
a browser, and builds them into a website you can host anywhere. Start with the
[install page](https://ritual.rpeters.dev/start/install/) and the
[quick tour](https://ritual.rpeters.dev/start/tour/), or look around the
[live demo](https://ritual.rpeters.dev/demo/).

### Lists and file format

- One markdown file per list under `decks/`, `collections/` and `wanted/`. Edit them with
  Ritual or by hand. The [list format](https://ritual.rpeters.dev/list-format/) page
  describes every token.
- A card line can carry a printing (`(SET:CN)`), finish, condition, card language
  (`[ja]`), labels, tags and a note. Each line ends in a stable card ID (`&N`).
- Decks have sections (Commander, Main, Sideboard, Maybeboard and any of your own) and a
  format. A new deck in a Commander-style format starts with a `## Commander` section.
- Collections hold exact printings, one line per copy. Collection labels (`sale`, `trade`,
  `keep`, `proxy`) can be set as a list default and adjusted per card; decks can mark proxies.
  Proxies, and cards with custom art, are priced at zero.
- Wanted lists name a card, a printing, or a printing and finish, and are priced to match.
- Per-card tags, per-list card categories (`<name>.categories.json`), custom card art
  (`.art.json`), list descriptions and a cover image for each list.
- Every change Ritual makes is logged in a `.changes.md` file beside the list. A small
  `.sha256` file lets Ritual tell its own edits from yours, and
  [`detect-changes`](https://ritual.rpeters.dev/commands/detect-changes/) logs hand edits.
- [`cleanup`](https://ritual.rpeters.dev/commands/cleanup/) rewrites every list in the
  standard form.

### Command line and editing

- `ritual edit` is an interactive terminal editor for any list, with card autocomplete,
  collector-number entry, undo, moving cards between lists, and save when you are done.
- One-shot commands for scripts: `new`, `add-card`, `remove-card`, `set-card`, `note`,
  `move`, `rename`, `delete`, `metadata`, `categories` and `set-list-image`. `config` changes
  settings, and `login` signs in to Archidekt.
- `lists`, `card`, `scry`, `diff`, `history` (read or tidy a list's change history) and
  `get-primer`.
- Deleting a list moves its files to the workspace's `.trash/` folder.
- `ritual --help` shows the commands a newcomer needs; `ritual help --all` shows every
  command.
- Most commands take `--output json` (or `ndjson`) for scripts, and the global `--no-input`
  never prompts. See [CLI conventions](https://ritual.rpeters.dev/cli-conventions/).

### Pricing and selling

- Prices from TCGplayer (the default), Cardmarket, Card Kingdom and Cardhoarder (MTGO
  tix). The `priceSources` and `defaultPriceSource` settings pick the stores you use.
- [`ritual price`](https://ritual.rpeters.dev/commands/price/) browses every list's value,
  down to the card, or prints one list's prices.
- [`ritual sell`](https://ritual.rpeters.dev/commands/sell/) shows what Card Kingdom's
  buylist would pay for cards in your lists, with filters by set, price, ratio, copies owned
  and tags.

### Import, export and sync

- [`import`](https://ritual.rpeters.dev/commands/import/) reads decks from Archidekt,
  Moxfield and MTGGoldfish URLs (Moxfield needs a User-Agent string it has approved), and lists from text files (MTG Arena and MTGO exports
  included) and CSV files, with a wizard for the CSV columns.
- `import-account` imports every deck on an Archidekt account.
- [`export`](https://ritual.rpeters.dev/commands/export/) writes cards as CSV, JSON, plain
  text or Markdown, in Ritual's, Archidekt's, Arena's or Moxfield's spelling, with saved
  presets.
- Two-way Archidekt sync for decks
  ([`deck-sync`](https://ritual.rpeters.dev/commands/deck-sync/) `pull`, `push`, `link`,
  `status`) and for your collection
  ([`collection-sync`](https://ritual.rpeters.dev/commands/collection-sync/) `pull`,
  `push`). Syncs preview with `--dry-run` and list every card with `--verbose`; deck syncs
  can also carry printings and categories. A sync never empties one side because the other is empty
  unless you pass `--allow-remove-all`. See the
  [Archidekt sync guide](https://ritual.rpeters.dev/guides/archidekt-sync/).
- [`import-changes`](https://ritual.rpeters.dev/commands/import-changes/) applies a change
  bundle exported from a site editor.

### The public site

- [`build-site`](https://ritual.rpeters.dev/commands/build-site/) writes your lists as a
  static website; `serve --build` builds and serves it locally.
  [`init-site`](https://ritual.rpeters.dev/commands/init-site/) sets up publishing to
  GitHub Pages, either built by GitHub Actions ("Publish for me") or from a local build.
- Browse lists as card images or text rows, open any card for its details and other printings, and
  jump between lists with Quick Switch (Ctrl+K).
- Filter, sort and group any list, and share the view by link. Combine several lists into
  one view.
- Find Cards searches every list for a set of names; Find in Lists shows other copies of
  one card.
- A Trade Planner for laying out a trade from your collections and wanted lists, shareable
  by URL.
- Visitors can edit any list in the browser and export the changes as a bundle for you to
  apply. See [taking edits from your site](https://ritual.rpeters.dev/guides/public-edits/).
- Prices from every store you enable, eleven themes (each with an inverted variant), custom
  themes and an in-browser theme editor, and a layout for phones.
- **Sell mode** shows Card Kingdom buylist offers beside your cards and exports a cart. It is
  **beta** and off by default: turn it on with `site.sellMode` or `--sell-mode`. See
  [Sell Mode](https://ritual.rpeters.dev/public-site/sell/).
- **`serve --api`** serves the same site with live list data and search over the card
  cache. It is **beta**, and its API has no sign-in. See
  [Hosting with a Live Backend](https://ritual.rpeters.dev/public-site/hosted/).
- Every page credits Scryfall, carries the Fan Content Policy notice, and links to the
  source of the Ritual version that built it.

### The admin site

- [`ritual admin`](https://ritual.rpeters.dev/commands/admin/) runs a browser interface for
  your workspace, behind a password and optional TOTP.
- Edit lists, move cards between them, create, rename and delete lists, import decks, CSV
  files and change bundles, browse and tidy change history, sync with Archidekt, build the
  site, refresh the card cache, and change settings. Every page has its own link.
- The [admin API](https://ritual.rpeters.dev/admin/api/) behind it is usable by any client.

### AI assistants

- [`ritual mcp`](https://ritual.rpeters.dev/commands/mcp/) runs an MCP server, over stdio or
  HTTP, or inside `ritual admin --mcp`. Its tools read and edit your lists with the same
  checks and change history as the admin site. Long tools report progress and run as tasks
  for clients that support them.
- [`ritual skills install`](https://ritual.rpeters.dev/commands/skills/) installs Claude Code
  skills that teach an agent to drive the `ritual` command. See the
  [AI agents guide](https://ritual.rpeters.dev/guides/ai-agents/).

### Card cache

- A local copy of Scryfall's card data, images and prices, shared by every workspace on
  your computer: about 80 MB to download and 450 MB on disk (more for a non-English `defaultLanguage`). Ritual asks before the first
  download, and most commands then work offline. See
  [Card Cache](https://ritual.rpeters.dev/card-cache/).
- `--refresh ask|auto|no-bulk|never` decides when commands refresh it.
- [`ritual cache`](https://ritual.rpeters.dev/commands/cache/) reports and refreshes it.
  `cache server` shares one cache between machines; it is for **trusted networks only**,
  since its write routes have no sign-in. `cache feed` shares the card data peer to peer
  and is **experimental**.

### Install, update and releases

- Binaries for Linux, macOS and Windows on x86_64 and arm64, installed with
  `install.sh` or `install.ps1`. The binaries are not code-signed, so macOS and Windows warn
  on the first run of one downloaded in a browser. See [Install](https://ritual.rpeters.dev/start/install/).
- Each release archive has a SHA-256 checksum and a build provenance attestation, and each
  release publishes a CycloneDX software bill of materials. Check a download with
  `gh attestation verify <file> --repo sloshy/ritual`.
- [`ritual self-update`](https://ritual.rpeters.dev/commands/self-update/) installs a newer
  release after checking it. A release build prints a one-line notice when a newer release
  is out.
- A Docker image, `ghcr.io/sloshy/ritual`, for `linux/amd64` and `linux/arm64`, with a
  health check. See [Docker](https://ritual.rpeters.dev/docker/).
- [`ritual doctor`](https://ritual.rpeters.dev/commands/doctor/) checks your setup and prints
  a report for bug reports. `RITUAL_DEBUG=1` prints the stack trace of an unexpected error.

### Workspaces and migrations

- A workspace is a folder holding your lists and `ritual.config.json`. See
  [Workspace](https://ritual.rpeters.dev/workspace/) and
  [Configuration](https://ritual.rpeters.dev/configuration/).
- [`ritual migrate`](https://ritual.rpeters.dev/commands/migrate/) brings a workspace up to
  date after an upgrade, backing up what it rewrites to `.backups/`. Ritual tells you when a
  migration is pending.
- Ritual saves files through a temporary file and a rename, so a crash cannot leave one
  half-written.

### Security and privacy

- No telemetry and no analytics. Ritual contacts Scryfall, Card Kingdom, Archidekt,
  Moxfield, MTGGoldfish and GitHub only for something you asked for, plus a daily update
  check you can turn off. See [Security and Privacy](https://ritual.rpeters.dev/reference/security/).
- Sign-ins live in the workspace's `.logins/` folder, readable only by you and kept out of
  git by its own `.gitignore`.
- The admin site refuses requests sent from other websites, and every server caps the size
  of a request.

### Language

- Every message Ritual shows goes through a message catalog, so Ritual can be translated.
  English is the only language that ships. See
  [Localization](https://ritual.rpeters.dev/localization/).

### Documentation and demo

- Documentation at [ritual.rpeters.dev](https://ritual.rpeters.dev/), with a getting-started
  path, guides, a reference page for every command, and troubleshooting.
- A [live demo](https://ritual.rpeters.dev/demo/) site, built by Ritual from made-up lists.
