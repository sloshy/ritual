---
title: 'ritual where'
description: 'Show every list that holds a card, with its section, printing, and copy count.'
sidebar:
  label: 'where'
---

Find a card across all of your lists: every deck, collection, and wanted list that holds it, the section each copy sits in, and its printing. `where` reads your own list files only. It never touches the card cache or the network, and it never writes anything. The same cross-list card index backs the admin [`GET /api/card-index`](/admin/api/cards/#card-index) endpoint and the [MCP](/commands/mcp/) `find_cards` tool, and `--output json` returns exactly their rows.

## Usage

```bash
ritual where <card> [options]
```

```bash
ritual where "Lightning Bolt"                 # every copy, in every list
ritual where "Delver of Secrets"              # a double-faced card by its front face
ritual where ajani --fuzzy                    # every card whose name contains "ajani"
ritual where "Sol Ring" --collection          # only collections
ritual where "Lightning Bolt" --set lea --output json
```

## Arguments

| Argument | Description                                                                       | Required |
| -------- | --------------------------------------------------------------------------------- | -------- |
| `<card>` | Card name, matched exactly (or a double-faced card's front face) unless `--fuzzy` | Yes      |

## Options

| Option              | Description                                                                             | Default |
| ------------------- | --------------------------------------------------------------------------------------- | ------- |
| `--fuzzy`           | Match every card whose name contains the terms, in any order, instead of the exact name | off     |
| `--deck`            | Only look in decks                                                                      |         |
| `--collection`      | Only look in collections                                                                |         |
| `--wanted`          | Only look in wanted lists                                                               |         |
| `--set <code>`      | Only copies of this set code (any casing)                                               |         |
| `--output <format>` | Output format: `text`, `json`, or `ndjson`                                              | `text`  |

`--deck`, `--collection`, and `--wanted` are mutually exclusive; giving two is a usage error. `where` has no `--quiet`: it prints its results plus read warnings and nothing else ([shared convention](/cli-conventions/#scripting)).

## Matching

By default the name matches **exactly**, ignoring case, accents, and punctuation: `ritual where "jaces archivist"` finds `Jace's Archivist`. A double-faced card also matches by its front face, so `Delver of Secrets` finds `Delver of Secrets // Insectile Aberration`. A shared prefix is not a match: `ritual where "Ajani Goldmane"` never lists `Ajani, Nacatl Pariah`.

With `--fuzzy`, the name matches every card whose name contains all of the whitespace-separated terms, in any order, as the admin autocomplete matches (`in tre` finds `In the Trenches`). Several different cards can match; they are listed card by card, the closest name first.

When an exact search finds nothing but some cards in the lists searched contain every word you typed, the not-found error lists those names (up to 10, then a count of the rest) and suggests re-running with `--fuzzy`. Suggestions come only from the lists the search covered, after `--deck`/`--collection`/`--wanted` and `--set` narrowed them: `ritual where ajani --collection` suggests only names held in collections.

A name with no letters or digits is a usage error rather than a search for everything.

## Output

Text output is one table. Each row is one card in one section of one list, with the number of copies there that share a printing. Rows are grouped by card, the cards ordered by how closely their name matches what you typed (the closest first, which matters with `--fuzzy`), and each card's rows keep the order of your lists. Known deck boards show under their display name; JSON keeps the section exactly as the file names it.

```text
Qty  Card            Type         List    Section    Printing
  2  Lightning Bolt  deck         Burn    Main       LEA:161
  1  Lightning Bolt  deck         Burn    Sideboard  2XM:141 [foil]
  1  Lightning Bolt  collection   Binder  Red        M10:146 [trade]
  1  Lightning Bolt  wanted list  Needs   Main       no printing
```

The printing reads as a card line writes it: an uppercase `SET:CN`, then the finish, condition, language, the labels in force (the list default adjusted by the line's own labels), tags, and note. A line that pins no printing shows `no printing`. In text and `ndjson` output nothing prints on stdout when no copy matches.

### JSON

`--output json` emits `{ "cards": [...], "warnings": [...] }`, one object per **physical copy**, in the same order as the text table (a deck line with quantity 3 is three objects, told apart by `copyIndex`):

```json
{
  "cards": [
    {
      "key": "deck:burn:1:0",
      "listType": "deck",
      "listSlug": "burn",
      "listName": "Burn",
      "section": "Main",
      "name": "Lightning Bolt",
      "set": "lea",
      "collectorNumber": "161",
      "effectiveLabels": [],
      "cardId": 1,
      "copyIndex": 0
    }
  ],
  "warnings": []
}
```

- Set codes are lowercase in JSON (a data format) and uppercase in text output.
- `set`, `collectorNumber`, `finish`, `condition`, `language`, `labels` (the line's own signed override), `tags`, and `note` are present only when the line carries them. `effectiveLabels` (the labels in force) is present on deck and collection copies, possibly empty, and absent on wanted-list entries, which take no labels.
- `cardId` is the line's `&N`, which [`set-card`](/commands/set-card/), [`move`](/commands/move/), and [`remove-card`](/commands/remove-card/) take as `--card-id`. A line added by hand that the file has not numbered yet shows the id Ritual gives it the next time it writes the list; `where` itself writes nothing, so a `--dry-run` of those commands does not know that id yet. Such a row also carries `contentHash`, the version of the file the id belongs to.
- `warnings` names each list file that could not be fully read, so an empty result is never silently wrong. They also print to stderr in every output mode.
- `--output ndjson` streams the `cards` alone, one copy per line.

When nothing matches, `--output json` still prints the payload, `{ "cards": [], "warnings": [...] }`, on stdout and exits `3`, as a [`card`](/commands/card/) batch with a missing name does; the error envelope on stderr carries `code: "not_found"` and `messageKey: "cli.where.notFound"`. After an exact miss with suggestions, the envelope's `details.suggestions` lists the held names a term search found, closest first.

## Exit Codes

| Code | Meaning                                                                                       |
| ---- | --------------------------------------------------------------------------------------------- |
| `0`  | Success: at least one copy matched                                                            |
| `1`  | Runtime error                                                                                 |
| `2`  | Usage error (two list-type flags, a malformed `--set` code, a name with no letters or digits) |
| `3`  | Not found (no copy matched); `--output json` still prints the empty payload on stdout         |

## See also

- [MCP `find_cards`](/commands/mcp/#read-read-only) — the same rows as an MCP tool.
- [Admin API: Card Index](/admin/api/cards/#card-index) — the underlying HTTP endpoint.
- [`lists`](/commands/lists/) — the lists themselves, and `--summary` for counts across them.
- [`card`](/commands/card/) — what Scryfall knows about a card, rather than where you hold it.
