import { McpServer } from '@modelcontextprotocol/server'
import { ISSUES_URL, SOURCE_OFFER, version } from '../config/version'
import { NEVER_CACHE, STATIC_CATALOG_CACHE } from './cache-hints'
import { createListChangeNotifier } from './notify'
import { registerResources } from './resources'
import { registerDestructiveTools } from './tools/destructive-tools'
import { registerReadTools } from './tools/read-tools'
import { registerWriteTools } from './tools/write-tools'
import { createTaskTools, sharedTaskRuntime, type TaskRuntime } from './tasks/runtime'

/**
 * Cross-tool invariants only.
 *
 * Anything a single tool's description already says is left to that description:
 * these instructions are served on every session, so restating per-tool prose
 * here pays for it twice. What stays is what no one description can say, plus
 * the one-line source offer every network surface makes (AGPL §13).
 */
const INSTRUCTIONS = `Ritual manages Magic: The Gathering decks, collections, and wanted lists stored as markdown files.

- Lists are addressed by listType ("deck" | "collection" | "wanted") + slug (the file basename
  without ".md"); a list's name (its "# Title") and its file name are one name, unique per
  type (rename_list changes both). list_lists enumerates; get_list reads (start with view
  "summary" on an unfamiliar list). Lists are also readable resources at ritual://{type}/{slug}.
  For counts or value across several lists (copies in every collection, lists whose name
  contains a word, each deck's board counts, the most valuable collections), call
  summarize_lists once rather than list_lists plus a get_list per list; get_list_prices prices
  one list card by card.
- Card targeting is exact and case-sensitive. On a single-list edit, cardId (the &N id get_list
  shows) wins when present; the cross-list batch tools need cardName and cardId to name the same
  entry and skip an item where they disagree. Either way, pair a cardId only with a cardName from
  the same get_list snapshot (ids are recycled after removals, and a deck write that combines
  identical lines releases the folded one: follow linesCombined, foldedId to survivorId).
  A card whose line has no &N in its file yet comes with a contentHash (on its find_cards row, or
  under unnumbered in get_list): send it with the cardId. The batch tools skip the card without
  it, and a single-list edit fails.
- Single-list edits are all-or-nothing; the cross-list batch tools and import_change_bundle skip
  and report instead.
- Every tool returns structuredContent against its declared outputSchema; read that, not
  content[0].text. A failure is isError with { error, code, message, conflict?, recovery?,
  unmatched? }, where code is "conflict" | "cancelled" | "invalid-request" | "internal".
- Language: tool names, descriptions, these instructions, and every result "message" are
  English by contract, whatever UI locale the user configured (that setting moves Ritual's own
  terminal output and its web UIs, never this surface, except the sync_collection elicitation
  form and a task's statusMessage, which the client shows its user, so they follow the user's
  UI locale). Results authored by the admin API carry
  a "messageKey" (plus "messageParams" when it interpolates) beside the English "message", a
  locale-invariant identifier to match on instead of matching prose. Those params may nest, and a
  param is then a message ({ messageKey, messageParams }), a list ({ list, join }), a duration
  ({ elapsedMs } or { durationMs }) or a card language ({ language }): import results' counts,
  the sync tools' per-item "reasonParams" and run-level "report.errorMessages[].messageParams",
  export_cards' and diff_lists' "warnings" (a list's parse warning nested as "warning", the
  sections a decklist dialect left out as a list, each "section" a "domain.board.*" message
  for a standard board such as Maybeboard and the heading as written otherwise), and get_sell_cart's "warnings" (the etched
  titles as a list).
  A failed import_change_bundle list carries "errorKey"/"errorParams" beside "error".
  get_list's "warnings", the sync tools' "report.unreadable[].warnings", export_cards' and
  diff_lists' "warnings", import_deck's and import_csv's "warnings"/"advisories", and
  refresh_buylist's "staleFallback" and "skippedRows" (a skipped feed row's reason nested as
  "reason"), and get_diagnostics' "checks[].summary"/"hint"/"details", "config.problems",
  "migrations.problem" and "cache.problem", and summarize_lists', get_list_prices' and
  get_sell_report's "warnings" (each naming the list it is about as "list": { listType, slug }
  when it is about one) are
  message objects, not strings ({ message,
  messageKey?, messageParams? }; an import_deck warning whose card was kept without its labels
  adds "labelsDropped": true), and each import_csv "failures" row carries "reasonKey"/
  "reasonParams" beside its English "reason".
- Tasks: when your client declares the io.modelcontextprotocol/tasks extension, build_site,
  sync_decks, sync_collection and refresh_cache may answer with a task (resultType "task")
  instead of a result. Poll tasks/get until it is completed, then read its "result" exactly as
  the tool's own result (an isError result still completes the task); a sync_collection task
  may go input_required with the removal forms, answered through tasks/update; tasks/cancel
  stops the work at its next safe point (a cancelled sync still completes, with
  report.cancelled; a cancelled build_site or refresh_cache ends "cancelled"). Every other tool
  always answers directly.
- Card names on writes are validated against the local cache; an unknown one is rejected with the
  closest cached names, and a cold cache says to run refresh_cache.
- Card labels are per list type: a collection takes the whole vocabulary ("sale"/"trade" combine,
  "keep" and "proxy" each stand alone), a deck takes "proxy" alone, a wanted list none. A list
  declares a default (front matter "labels"), and a card's own labels ADJUST it: they are signed,
  so "trade" adds a label and "no-sale" takes an inherited one away (["trade","no-sale"]). A
  card's effective labels are its positives plus the default minus its negated labels, and a
  positive displaces an inherited label it cannot combine with (["keep"] under a "sale" default
  is just keep; ["no-proxy"] in a "proxy"-default deck is a real card). A card labeled "proxy" is
  not a real copy, and a card given custom art (set_card_art) is no longer the
  printing a price is quoted for: either one prices as 0 everywhere and is left out of unpriced
  counts, sell reports, and buylist quotes entirely. Its absence there is the rule, not a lookup
  failure. In a price report such an entry carries unpricedReason "proxy" or "custom-art"
  ("custom-art" wins when both apply). A move (move_selected_cards, a bundle move) keeps a
  card's labels: a proxy stays a proxy and a real card stays real wherever both lists carry
  "proxy", a "sale"/"trade"/"keep" state its source list stated (by default or on the card)
  is kept, and a label the source never stated takes the destination's default. The destination
  keeps only what its type takes and writes the smallest override that says so.
- Card tags are the owner's own free-form vocabulary, on any list type: get_list reports a card's
  "tags" (canonical: trimmed, sorted, in the owner's own casing, without the "#" the card line
  writes), add_card and an apply_changes "add" take "tags" for a new card, and apply_changes
  "add-tag" / "remove-tag" put one tag on or take one off an existing card (one event per tag). A
  tag is plain text such as "Ramp" or "Card Draw". Spaces and case are kept, but it can never
  contain "#", ",", "&", brackets, braces or parentheses; anything else is a schema refusal. Tags
  are not labels: a "Keep" tag is a plain tag with none of the "keep" label's
  meaning, and a deck's front-matter "tags" (set_list_metadata) describe the deck, not a card.
- Card categories are the card's role in one list (what Archidekt calls a category and Moxfield
  a tag), and they are keyed by card NAME, not by the &N id: one assignment covers every line of
  that name, and a category never follows a card to another list. They are ordered, first is
  primary. get_list reports them twice: the list's own "categories" ({order, cards}) beside the
  entries, and each card's resolved "categories" on the entry itself. Absent means none, at both
  levels. apply_changes writes them: "set-categories" (per card, by name, replacing the whole
  list; [] clears) and the two list-level actions "rename-category" and "set-category-order",
  which are the only changes that name no card. They are not tags: a tag belongs to the physical
  copy and travels with a move, a category belongs to the name in this list and does not.
- A list's cover image is list front matter, not a card property: get_list reports it as "image"
  and set_list_metadata's image field overrides it for any list type; null there restores the
  built-in rule (a commander deck shows its commander, every other list its priciest printing).
- Card language: an entry without a language field is English ("en"; a bare card line always
  means English). Adds never prompt for one: the defaultLanguage config key stamps new cards;
  set-language / the language fields change it afterwards. Non-English copies are not quotable
  on the Card Kingdom buylist (its feed is English-only).
- Network vs local, by name: search_scryfall always queries Scryfall; find_cards and
  autocomplete_card read only your lists and your local cache; get_card_details,
  get_card_printings and get_card_price read the cache but fetch from Scryfall when it lacks the
  card (get_card_price also when its cached copy is more than a day old). get_sell_report reads
  the locally cached Card Kingdom buylist; refresh_buylist is what downloads it. Its entries
  carry the cardIds (&N) of the lines each one aggregates, so a follow-up edit can target
  exactly the copies being sold, ownedCopies (collection / deck counts of the card by name
  across every collection and deck) for spotting duplicates, and tcgplayerPrice / offerRatio to weigh CK's
  offer against the market (CK's own priceRetail runs high). To sell a hand-picked batch, tag
  those copies (apply_changes "add-tag") and pass the tag as get_sell_cart's tags: the tag scope
  applies before CK's buy limits are shared out, so the cart covers exactly the batch.
- The buylist tools are opt-in and off by default. get_sell_report, get_sell_cart,
  get_buylist_quotes and refresh_buylist error "Not found" unless the workspace set the
  site.sellMode config key, listed "cardkingdom" in priceSources, or the server was started with
  --sell-mode; that is a configuration decision, not a missing feed, so refresh_buylist will not
  fix it. Say so instead of retrying. Either setting makes build_site bake the Card Kingdom feed
  into the published site; site.sellMode alone decides whether the site offers sell mode.
  get_config shows which one is on: "config" is the stored configuration, and "overrides"
  (present only under a session flag) is what this running server is operating with,
  e.g. {"site.sellMode": true}.
- About: Ritual ${SOURCE_OFFER.version}, free software under the ${SOURCE_OFFER.license}. The source
  of this version is at ${SOURCE_OFFER.revisionUrl}. When Ritual itself misbehaves, get_diagnostics
  reports the setup; bugs are reported at ${ISSUES_URL}.`

/** How a transport wants the server built. */
export interface McpServerOptions {
  /**
   * Advertise `resources.listChanged` and emit the notification from the tools
   * that create, rename, or delete a list. Only true on a transport that keeps
   * one server instance per connection — stdio does, the stateless HTTP leg
   * does not.
   */
  notifyListChanged?: boolean
  /**
   * Where tasks live. Defaults to the process-wide runtime every server shares,
   * which is what lets a task outlive the per-request server that created it.
   */
  taskRuntime?: TaskRuntime
}

/** Build the Ritual MCP server with all tools and resources registered (transport-agnostic). */
export function buildMcpServer(options: McpServerOptions = {}): McpServer {
  const notifyListChanged = options.notifyListChanged === true
  const server = new McpServer(
    { name: 'ritual', version },
    {
      // The SDK defaults declared capabilities to `listChanged: true`. Ritual's
      // tool catalogue is fixed per binary and it supports no subscriptions, so
      // advertising either would be a lie. `resources.listChanged` is true only
      // on a transport that can actually deliver the notification.
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: notifyListChanged, subscribe: false },
        // `extensions` (the Tasks extension) is added by the task runtime's
        // install below, and only when it installs.
      },
      instructions: INSTRUCTIONS,
      // See cache-hints.ts for the policy rationale. `server/discover` is as
      // fixed per binary as the tool catalog, so it shares the long TTL.
      cacheHints: {
        'tools/list': STATIC_CATALOG_CACHE,
        'resources/templates/list': STATIC_CATALOG_CACHE,
        'server/discover': STATIC_CATALOG_CACHE,
        'resources/list': NEVER_CACHE,
        'resources/read': NEVER_CACHE,
      },
    },
  )
  const notifier = createListChangeNotifier(server, notifyListChanged)
  const taskTools = createTaskTools()
  registerReadTools(server)
  registerWriteTools(server, notifier)
  registerDestructiveTools(server, notifier, taskTools)
  registerResources(server)
  // Last: it wraps the tools/call handler the registrations above serve, and
  // when task support is off it leaves the server exactly as built.
  ;(options.taskRuntime ?? sharedTaskRuntime).install(server, taskTools)
  return server
}
