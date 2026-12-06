/** Translator metadata for the `domain.*` namespace. See `src/i18n/types.ts`. */

import type { MetaFor } from '../../types'
import type { domainMessages } from './domain'

const FINISH_CONTEXT =
  'A card printing\'s finish, title case: in a card\'s printing label ("SLD:1234 · Foil · NM"), the finish pickers of the CLI and both editors, and a CLI card row. The persisted token (nonfoil, foil, etched) never changes; only this name is translated. The lower-case chip form is site.finishChip.*.'

const CONDITION_CONTEXT =
  'Trading-card grade shown next to a card. Use the wording collectors in the target language use.'

const CHANGE_CONTEXT =
  'One line of a list\'s change history, shown in the CLI and in both web UIs. {tense} selects the wording: "present" describes a change the user is about to save, "past" one that already happened. {name} is the card name and is never translated.'

const ID_CONTEXT =
  '{id} is a pre-rendered " &5" card-ID suffix (empty when absent) — keep it at the end and never translate it.'

const ANNOTATION_CONTEXT = `{annotation} is a pre-rendered, already space-prefixed printing tail like " (NEO:234) [foil] [ja]" (empty when absent) — keep it immediately after {name} with no space of your own, and never translate it. ${ID_CONTEXT}`

const NAV_CONTEXT =
  'A primary navigation destination on the public site, shown both as a header link and as a bottom tab-bar label on phones. The tab bar puts five or six of these side by side, so keep it to one short word.'

const SORT_CONTEXT =
  'A field the public site can sort cards by, shown in the toolbar\'s "Sort" dropdown. The stored value is an English slug, so translating this only changes what the reader sees.'

const GROUP_CONTEXT =
  'A field the public site can group cards by, shown in the toolbar\'s "Group" dropdown. Only offered while sell mode is on.'

const PRICE_SORT_CONTEXT =
  "A field the CLI's interactive price browser can sort by, shown in its sort menu."

const FORMAT_CONTEXT =
  'The name of a Magic deck format, shown on deck covers and in the format picker. The stored value is an English slug; translate this only if the local player community actually uses a different name.'

const NEW_LIST_CONTEXT =
  'A row in the CLI editor\'s list picker that creates a new list instead of opening an existing one. A "+" icon is prepended separately.'

const EXPORT_HINT_CONTEXT =
  'A short parenthetical shown beside an export column while the user is *choosing* columns. It never reaches the exported file — CSV header cells stay English by contract.'

const EXPORT_FORMAT_CONTEXT = "A row in the export wizard's output-format picker."

const CONFLICT_CONTEXT =
  'Why one change in an imported change bundle could not be applied. Shown in a per-reason tally (cli.importChanges.reasonCount, "card not found: 2") and again beside each skipped change, so keep it a short lowercase noun phrase rather than a sentence.'

const SIDECAR_CONTEXT =
  'The state of a list file measured against its `.sha256` sidecar, printed by `ritual detect-changes --verify` in a `<file>: <state>` column. Keep it a short lowercase phrase.'

const ADMIN_PAGE_CONTEXT =
  "A page of the admin site, named identically in the sidebar, on its dashboard card, and in the page's own heading."

const COUNT_CONTEXT =
  'A count and the thing it counts, agreeing in number. Supply every plural category your language uses — English needs only "one" and "other", Russian needs "one", "few", "many" and "other". This is a *fragment* spliced into a longer sentence that is still English, so keep it a bare noun phrase with no leading capital and no final punctuation.'

const LABEL_BADGE_CONTEXT =
  'The compact tag a card tile shows for one of its labels, beside the card name, rendered in small capitals. Tiles are narrow, so keep it one short word; the full wording (domain.label.*) is used where there is room.'

const BOARD_CONTEXT =
  'One of the four standard deck boards, shown as a section heading and in section pickers. The deck file keeps its own heading, so translating this only changes what the reader sees. A heading is this board when it matches case-insensitively; any other section is shown exactly as written. A reader who types this translation as a new section name gets this board.'

export const domainMeta = {
  'domain.condition.nm': { description: `${CONDITION_CONTEXT} Best grade.`, maxLen: 20 },
  'domain.condition.lp': { description: `${CONDITION_CONTEXT} Second-best grade.`, maxLen: 20 },
  'domain.condition.mp': { description: `${CONDITION_CONTEXT} Middle grade.`, maxLen: 20 },
  'domain.condition.hp': { description: `${CONDITION_CONTEXT} Second-worst grade.`, maxLen: 20 },
  'domain.condition.dmg': { description: `${CONDITION_CONTEXT} Worst grade.`, maxLen: 20 },
  'domain.finish.nonfoil': {
    description: `${FINISH_CONTEXT} The plain, non-shiny printing.`,
    maxLen: 12,
  },
  'domain.finish.foil': {
    description: `${FINISH_CONTEXT} The shiny (foil) printing.`,
    maxLen: 12,
  },
  'domain.finish.etched': {
    description: `${FINISH_CONTEXT} The etched-foil printing — a distinct treatment from ordinary foil.`,
    maxLen: 12,
  },
  'domain.label.sale': {
    description: 'Card label meaning the owner is willing to sell this card.',
    maxLen: 16,
  },
  'domain.label.trade': {
    description: 'Card label meaning the owner is willing to trade this card.',
    maxLen: 16,
  },
  'domain.label.keep': {
    description: 'Card label meaning the owner will not part with this card.',
    maxLen: 16,
  },
  'domain.label.proxy': {
    description:
      'Card label meaning this copy is a proxy — a stand-in printout, not a real card — so it is worth nothing.',
    maxLen: 16,
  },
  'domain.label.notSale': {
    description:
      'Negated card label on a card that takes "for sale" away from its list default: this copy is not for sale. Shown as a badge and in label pickers.',
    maxLen: 16,
  },
  'domain.label.notTrade': {
    description:
      'Negated card label on a card that takes "for trade" away from its list default: this copy is not for trade.',
    maxLen: 16,
  },
  'domain.label.notKeep': {
    description:
      'Negated card label on a card that takes "to keep" away from its list default: this copy is not one the owner insists on keeping.',
    maxLen: 16,
  },
  'domain.label.notProxy': {
    description:
      'Negated card label meaning this copy is a real card, not a proxy, even though its list defaults to proxies. Also the deck label-picker row for that state.',
    maxLen: 16,
  },
  'domain.label.noLabels': {
    description:
      "Label picker row giving a card no labels at all, taking away whatever its list's default labels would give it.",
    maxLen: 24,
  },
  'domain.label.saleAndTrade': {
    description: 'Label picker row applying both the "for sale" and "for trade" labels at once.',
    maxLen: 24,
  },
  'domain.label.useListDefault': {
    description:
      "Label picker row clearing a card's own label override so the list's default applies again.",
    maxLen: 24,
  },
  'domain.label.noDefault': {
    description:
      'Row in the *list default* label picker meaning the list declares no default at all.',
    maxLen: 24,
  },
  'domain.label.badge.sale': {
    description: `${LABEL_BADGE_CONTEXT} The "for sale" label.`,
    maxLen: 8,
  },
  'domain.label.badge.trade': {
    description: `${LABEL_BADGE_CONTEXT} The "for trade" label. A tile also shows it struck through when a card takes an inherited "for trade" away.`,
    maxLen: 8,
  },
  'domain.label.badge.keep': {
    description: `${LABEL_BADGE_CONTEXT} The "to keep" label: the owner will not part with this card.`,
    maxLen: 8,
  },
  'domain.label.badge.proxy': {
    description: `${LABEL_BADGE_CONTEXT} The "proxy" label: a stand-in printout, not a real card.`,
    maxLen: 8,
  },
  'domain.board.commander': {
    description: `${BOARD_CONTEXT} The command zone: the deck's commander.`,
    maxLen: 20,
  },
  'domain.board.main': {
    description: `${BOARD_CONTEXT} The main deck.`,
    maxLen: 20,
  },
  'domain.board.sideboard': {
    description: `${BOARD_CONTEXT} Cards kept beside the deck to swap in between games.`,
    maxLen: 20,
  },
  'domain.board.maybeboard': {
    description: `${BOARD_CONTEXT} Cards the owner is considering for the deck but has not put in it.`,
    maxLen: 20,
  },
  'domain.listType.deck': { description: 'Plural name for the deck list type.', maxLen: 20 },
  'domain.listType.collection': {
    description: 'Plural name for the collection list type.',
    maxLen: 20,
  },
  'domain.listType.wanted': {
    description: 'Plural name for the wanted list type.',
    maxLen: 20,
  },
  'domain.listTypeSingular.deck': {
    description: 'Singular name for the deck list type.',
    maxLen: 20,
  },
  'domain.listTypeSingular.collection': {
    description: 'Singular name for the collection list type.',
    maxLen: 20,
  },
  'domain.listTypeSingular.wanted': {
    description: 'Singular name for the wanted list type.',
    maxLen: 20,
  },
  'domain.listType.noun': {
    description:
      'A list type as a lowercase common noun. It is spliced mid-sentence into CLI import messages (the {label} of cli.import.promptListName, cli.import.savedList and their siblings, the {type} of cli.importChanges.listHeading), the {sourceKind} of site.trade.unknownCardIds, and it is also shown bare: listed, comma-joined, as the {kinds} of ui.editor.importWrongKind, and as the type column of `ritual lists`. One branch per type: a deck, a collection, or a wanted list (a list of cards the user is looking for). Use the form that reads in both places.',
  },
  'domain.currency.tix': {
    description:
      'A price in Magic Online event tickets. "tix" is the community name for the currency and is normally left untranslated. {amount} is an already-formatted number.',
  },

  'domain.count.cards': { description: `${COUNT_CONTEXT} Magic cards.` },
  'domain.deckCount.unusual': {
    description:
      'On a deck cover and in Quick Switch, shown smaller after the deck\'s format name when the deck does not hold that format\'s usual number of cards, e.g. "Commander (99 cards)". {cards} is an already-rendered count (domain.count.cards).',
  },
  'domain.count.copies': {
    description: `${COUNT_CONTEXT} Copies of one card — how many of the same card a list holds.`,
  },
  'domain.count.rows': { description: `${COUNT_CONTEXT} Rows of a CSV file.` },
  'domain.count.items': {
    description: `${COUNT_CONTEXT} Raw entries returned by a Scryfall set query, before non-printings are filtered out.`,
  },
  'domain.count.files': { description: `${COUNT_CONTEXT} Files on disk.` },
  'domain.count.listFiles': {
    description: `${COUNT_CONTEXT} Markdown files holding a deck, collection, or wanted list.`,
  },
  'domain.count.lists': { description: `${COUNT_CONTEXT} Card lists of any type.` },
  'domain.count.decks': { description: `${COUNT_CONTEXT} Decks.` },
  'domain.count.collections': { description: `${COUNT_CONTEXT} Collections.` },
  'domain.count.wantedLists': { description: `${COUNT_CONTEXT} Wanted lists.` },
  'domain.count.sources': {
    description: `${COUNT_CONTEXT} Source lists a site build was asked to include.`,
  },
  'domain.count.changes': {
    description: `${COUNT_CONTEXT} Recorded changes to a list (one changelog entry each).`,
  },
  'domain.count.moves': {
    description: `${COUNT_CONTEXT} Cross-list moves (one physical copy each) in a change bundle.`,
  },
  'domain.count.pickedCards': {
    description: `${COUNT_CONTEXT} Cards the user picked by hand in the export wizard, as opposed to whole lists.`,
  },
  'domain.count.cardEntries': {
    description: `${COUNT_CONTEXT} Entries in an imported deck file, counted while parsing.`,
  },
  'domain.count.printings': {
    description: `${COUNT_CONTEXT} Card printings (a specific set/collector-number/finish of a card), e.g. in a deck sync's "2 printings changed".`,
  },
  'domain.count.boardMoves': {
    description: `${COUNT_CONTEXT} Cards a deck sync moves from one deck board (Main, Sideboard, Maybeboard, Commander) to another without adding or removing copies, e.g. "2 board moves" in a sync's change summary.`,
  },
  'domain.count.cardCategories': {
    description: `${COUNT_CONTEXT} Cards whose categories (a card's role in the deck, e.g. Ramp) a deck sync changes, e.g. "3 cards' categories changed".`,
  },
  'domain.count.collectionLists': {
    description: `${COUNT_CONTEXT} Markdown files holding part of the user's card collection.`,
  },
  'domain.count.collectionRecords': {
    description: `${COUNT_CONTEXT} Entries in the user's collection on Archidekt, the remote service Ritual syncs with.`,
  },
  'domain.count.requests': { description: `${COUNT_CONTEXT} HTTP requests made to a remote API.` },
  'domain.count.pages': {
    description: `${COUNT_CONTEXT} Pages of results a remote API (Archidekt) served one after another.`,
  },
  'domain.count.ambiguousRemovals': {
    description: `${COUNT_CONTEXT} Removals Ritual cannot attribute to one list on its own, because several lists hold the card.`,
  },
  'domain.count.skills': {
    description: `${COUNT_CONTEXT} Installable Claude Code agent skills.`,
  },
  'domain.count.agentSkills': {
    description: `${COUNT_CONTEXT} The same skills, named in full for the site-scaffolding command, which mentions them without prior context.`,
  },

  'domain.duration.lessThanMinute': {
    description:
      'A duration too short to name in minutes, e.g. "Prices were last updated less than a minute ago." Every longer duration is rendered by Intl and needs no translation.',
  },

  'domain.price.atLeastMissing': {
    description:
      'A list total that is known to be incomplete because some cards have no published price, so the real total is at least this much. {price} is an already-formatted money amount; the trailing "+" reads as "or more". {count} is how many cards were left out. Shown on compact tiles and rows; keep it as short as the English.',
  },
  'domain.price.estimated': {
    description:
      'A deck or wanted-list total that is an estimate, because some card in it names no specific printing (it is priced at a representative one) or its printing has no listed price. {price} is an already-formatted money amount. "~" reads as "approximately"; keep it a single symbol if your locale has one.',
  },
  'domain.price.estimatedAtLeastMissing': {
    description:
      'Combines the two previous keys: a total that is both an estimate ("~", approximately) and known to be incomplete ("+", or more). {price} is an already-formatted money amount; {count} is how many cards had no price at all.',
  },

  'domain.price.estimatedSpoken': {
    description:
      'The spelled-out form of the "~{price}" estimate, read by screen readers and shown as a hover tooltip in place of the symbol. {price} is an already-formatted money amount.',
  },
  'domain.price.atLeastMissingSpoken': {
    description:
      'The spelled-out form of "{price}+ ({count} unpriced)", read by screen readers and shown as a hover tooltip: the real total is at least {price} because {count} cards have no published price.',
  },
  'domain.price.estimatedAtLeastMissingSpoken': {
    description:
      'The spelled-out form of "~{price}+ ({count} unpriced)": a total that is both an estimate and at least {price}, because {count} cards have no published price. Read by screen readers and shown as a hover tooltip.',
  },
  'domain.price.withFinish': {
    description:
      'A price tagged with the finish it is for, in a printing picker\'s price column ("$12.00 etched", "N/A foil"). {price} is an already-formatted money amount or the no-price stand-in; {finish} is the lower-case finish name (site.finishChip.*). Reorder freely; keep it as short as the English.',
  },
  'domain.price.printing': {
    description:
      "Line printed after a card is added with a specific printing: what that printing costs. {price} is an already-formatted money amount in the reader's locale.",
  },
  'domain.price.printingUnavailable': {
    description:
      'The same line when the added printing has no published price in the active currency.',
  },
  'domain.price.cheapest': {
    description:
      'Line printed after a card is added to a wanted list without naming a printing: the cheapest printing and its price. {price} is an already-formatted money amount; {printing} is the printing as SET:NUMBER (e.g. "MKM:123"); {finish} is the finish token (nonfoil, foil or etched) — both are identifiers and are never translated. Keep the parentheses and square brackets around them.',
  },
  'domain.price.cheapestUnavailable': {
    description:
      "The same line when none of the card's printings has a published price in the active currency.",
  },
  'domain.price.inList': {
    description:
      "A warning from a price report about one of the lists it priced. {list} is the list's name; {cause} is a full sentence about it (a line its reader could not understand, so the totals leave that card out, or a custom-art file that could not be read). Only the order and the separator are yours to change.",
  },

  'domain.nav.decks': { description: `${NAV_CONTEXT} The deck index.`, maxLen: 12 },
  'domain.nav.collections': { description: `${NAV_CONTEXT} The collection index.`, maxLen: 12 },
  'domain.nav.wanted': { description: `${NAV_CONTEXT} The wanted-list index.`, maxLen: 12 },
  'domain.nav.all': {
    description: `${NAV_CONTEXT} Every list of every type, merged into one view.`,
    maxLen: 12,
  },
  'domain.nav.trade': {
    description: `${NAV_CONTEXT} The trade builder, where two people compare wants against each other's cards.`,
    maxLen: 12,
  },
  'domain.nav.find': {
    description: `${NAV_CONTEXT} Card search across every list.`,
    maxLen: 12,
  },

  'domain.sortBy.name': { description: `${SORT_CONTEXT} Alphabetical by card name.`, maxLen: 24 },
  'domain.sortBy.cmc': {
    description: `${SORT_CONTEXT} Mana value (converted mana cost) — the game's own term.`,
    maxLen: 24,
  },
  'domain.sortBy.price': { description: `${SORT_CONTEXT} Retail price per copy.`, maxLen: 24 },
  'domain.sortBy.buylistPrice': {
    description: `${SORT_CONTEXT} What the selected buyer pays per copy.`,
    maxLen: 24,
  },
  'domain.sortBy.buylistSpread': {
    description: `${SORT_CONTEXT} The buylist offer measured against the retail price — how close a buyer's offer comes to what the card sells for.`,
    maxLen: 24,
  },
  'domain.sortBy.edhrec': {
    description: `${SORT_CONTEXT} Popularity rank from the EDHREC site. "EDHRec" is a product name — do not translate it.`,
    maxLen: 24,
  },
  'domain.sortBy.fileOrder': {
    description: `${SORT_CONTEXT} The order the cards appear in the list's own markdown file.`,
    maxLen: 24,
  },
  'domain.sortBy.setCode': {
    description: `${SORT_CONTEXT} The three-to-five letter code of the set a card was printed in.`,
    maxLen: 24,
  },
  'domain.sortBy.colorIdentity': {
    description: `${SORT_CONTEXT} The card's colour identity (white/blue/black/red/green).`,
    maxLen: 24,
  },
  'domain.sortBy.listOrder': {
    description: `${SORT_CONTEXT} What "file order" is called in the combined view, where the cards come from several files at once.`,
    maxLen: 24,
  },

  'domain.groupBy.buylistPrice': {
    description: `${GROUP_CONTEXT} Buckets by what the selected buyer pays.`,
    maxLen: 24,
  },
  'domain.groupBy.onBuylist': {
    description: `${GROUP_CONTEXT} Splits cards the buyer is currently buying from those it is not.`,
    maxLen: 24,
  },

  'domain.priceSort.name': { description: `${PRICE_SORT_CONTEXT} Card name.`, maxLen: 24 },
  'domain.priceSort.price': {
    description: `${PRICE_SORT_CONTEXT} The price of the printing the list names.`,
    maxLen: 24,
  },
  'domain.priceSort.lowest': {
    description: `${PRICE_SORT_CONTEXT} The cheapest printing of the card, whichever the list names.`,
    maxLen: 24,
  },
  'domain.priceSort.set': { description: `${PRICE_SORT_CONTEXT} Set code.`, maxLen: 24 },
  'domain.priceSort.cmc': {
    description: `${PRICE_SORT_CONTEXT} Mana value (converted mana cost).`,
    maxLen: 24,
  },
  'domain.priceSort.edhrec': {
    description: `${PRICE_SORT_CONTEXT} Popularity rank from the EDHREC site; "EDHREC" is a product name.`,
    maxLen: 24,
  },
  'domain.priceSort.quantity': {
    description: `${PRICE_SORT_CONTEXT} How many copies the list holds.`,
    maxLen: 24,
  },

  'domain.buyer.cardkingdom': {
    description:
      'Card Kingdom, the store Ritual can fetch buylist offers from. A company name — leave it untranslated.',
    maxLen: 20,
  },

  'domain.deckFormat.commander': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.oathbreaker': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.standard': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.modern': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.pioneer': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.legacy': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.vintage': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.pauper': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.historic': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.alchemy': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.explorer': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.timeless': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.pennyDreadful': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.brawl': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.historicBrawl': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.duelCommander': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.pauperCommander': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.preDh': {
    description: `${FORMAT_CONTEXT} "PreDH" is the community abbreviation for pre-Dominaria-Horizons Commander.`,
    maxLen: 24,
  },
  'domain.deckFormat.preModern': { description: `${FORMAT_CONTEXT}`, maxLen: 24 },
  'domain.deckFormat.limited': {
    description: `${FORMAT_CONTEXT} Covers both draft and sealed.`,
    maxLen: 24,
  },

  'domain.newList.deck': { description: `${NEW_LIST_CONTEXT} A deck.`, maxLen: 24 },
  'domain.newList.collection': { description: `${NEW_LIST_CONTEXT} A collection.`, maxLen: 24 },
  'domain.newList.wanted': { description: `${NEW_LIST_CONTEXT} A wanted list.`, maxLen: 24 },

  'domain.exportHint.edition': {
    description: `${EXPORT_HINT_CONTEXT} The "edition" column, which pairs the set code with the collector number.`,
  },
  'domain.exportHint.scryfallId': {
    description: `${EXPORT_HINT_CONTEXT} The "Scryfall ID" column, whose value is looked up in the locally cached card database rather than stored in the list file.`,
  },
  'domain.exportHint.edhrecRank': {
    description: `${EXPORT_HINT_CONTEXT} The "EDHREC rank" column: the card's popularity rank on EDHREC, a Commander deck-building site (rank 1 is the most-played card). Like the Scryfall ID, it is looked up in the locally cached card database.`,
  },
  'domain.exportHint.isFoil': {
    description: `${EXPORT_HINT_CONTEXT} The "is foil" column, a true/false flag that covers both foil and etched-foil cards.`,
  },
  'domain.exportHint.language': {
    description: `${EXPORT_HINT_CONTEXT} The "language" column, which holds the *card printing's* language code (never the interface language) and is left blank for English cards.`,
  },
  'domain.exportHint.labels': {
    description: `${EXPORT_HINT_CONTEXT} The "labels" column, which exports the labels actually in force — the list's default, adjusted by the card's own labels (which can add a label or take one away).`,
  },
  'domain.exportHint.tags': {
    description: `${EXPORT_HINT_CONTEXT} The "tags" column: the owner's free-form card tags (e.g. "Ramp", "Card Draw"), joined with commas.`,
  },
  'domain.exportHint.categories': {
    description: `${EXPORT_HINT_CONTEXT} The "categories" column: the roles the owner gave this card *in this list* (e.g. "Ramp", "Removal"), joined with commas, the first one being its primary category.`,
  },
  'domain.exportHint.primaryCategory': {
    description: `${EXPORT_HINT_CONTEXT} The "primary category" column: just the first of the card's categories in this list — the one the site groups by.`,
  },
  'domain.exportFormat.csv': {
    description: `${EXPORT_FORMAT_CONTEXT} Comma-separated values. A file-format name — normally left untranslated.`,
    maxLen: 48,
  },
  'domain.exportFormat.json': {
    description: `${EXPORT_FORMAT_CONTEXT} JSON. A file-format name — leave it untranslated.`,
    maxLen: 48,
  },
  'domain.exportFormat.text': {
    description: `${EXPORT_FORMAT_CONTEXT} Plain text, one card per line. The line form depends on the export dialect (Ritual's own "1 Name (SET:CN)", or an Arena/Moxfield decklist), so the row deliberately shows no sample line. "dialect" is the option's name.`,
    maxLen: 48,
  },
  'domain.exportFormat.md': {
    description: `${EXPORT_FORMAT_CONTEXT} Ritual's own list markdown. "&N" is the internal card-ID token and is never translated.`,
    maxLen: 48,
  },

  'domain.importConflict.targetNotFound': {
    description: `${CONFLICT_CONTEXT} Either the change names a card the target list does not contain, or the list holds the card on several lines and the change does not say which of them it was made on.`,
    maxLen: 40,
  },
  'domain.importConflict.notApplicable': {
    description: `${CONFLICT_CONTEXT} The change is meaningless for this kind of list — setting a commander on a collection, for instance.`,
    maxLen: 40,
  },
  'domain.importConflict.needsPrinting': {
    description: `${CONFLICT_CONTEXT} The change would set a foil or etched finish on a card line that names no specific printing, which Ritual refuses — the card itself is present.`,
    maxLen: 40,
  },

  'domain.sidecar.clean': {
    description: `${SIDECAR_CONTEXT} The file matches its sidecar: Ritual wrote every change in it.`,
    maxLen: 16,
  },
  'domain.sidecar.diverged': {
    description: `${SIDECAR_CONTEXT} The file has been edited by hand since Ritual last wrote it.`,
    maxLen: 16,
  },
  'domain.sidecar.missing': {
    description: `${SIDECAR_CONTEXT} The file has no sidecar at all, so nothing can be compared.`,
    maxLen: 16,
  },

  'domain.adminPage.dashboard': {
    description: `${ADMIN_PAGE_CONTEXT} The landing page of shortcuts.`,
    maxLen: 24,
  },
  'domain.adminPage.listEditor': {
    description: `${ADMIN_PAGE_CONTEXT} Editing the cards in a list.`,
    maxLen: 24,
  },
  'domain.adminPage.moveCards': {
    description: `${ADMIN_PAGE_CONTEXT} Moving cards from one list to another.`,
    maxLen: 24,
  },
  'domain.adminPage.listManager': {
    description: `${ADMIN_PAGE_CONTEXT} Creating, renaming, and deleting whole lists.`,
    maxLen: 24,
  },
  'domain.adminPage.history': {
    description: `${ADMIN_PAGE_CONTEXT} Browsing what changed in each list over time.`,
    maxLen: 24,
  },
  'domain.adminPage.importDeck': {
    description: `${ADMIN_PAGE_CONTEXT} Importing a deck from another site.`,
    maxLen: 24,
  },
  'domain.adminPage.importCsv': {
    description: `${ADMIN_PAGE_CONTEXT} Importing cards from a spreadsheet export.`,
    maxLen: 24,
  },
  'domain.adminPage.importChanges': {
    description: `${ADMIN_PAGE_CONTEXT} Applying a change bundle exported from the public site.`,
    maxLen: 24,
  },
  'domain.adminPage.buildSite': {
    description: `${ADMIN_PAGE_CONTEXT} Publishing the read-only public site.`,
    maxLen: 24,
  },
  'domain.adminPage.cacheRefresh': {
    description: `${ADMIN_PAGE_CONTEXT} Re-downloading the local card database.`,
    maxLen: 24,
  },
  'domain.adminPage.deckSync': {
    description: `${ADMIN_PAGE_CONTEXT} Two-way sync of decks with an external site.`,
    maxLen: 24,
  },
  'domain.adminPage.collectionSync': {
    description: `${ADMIN_PAGE_CONTEXT} Two-way sync of a collection with an external site.`,
    maxLen: 24,
  },
  'domain.adminPage.archidektLogin': {
    description: `${ADMIN_PAGE_CONTEXT} Signing in to Archidekt, an external deck site. A product name — leave it untranslated.`,
    maxLen: 24,
  },
  'domain.adminPage.settings': {
    description: `${ADMIN_PAGE_CONTEXT} Configuration.`,
    maxLen: 24,
  },
  'domain.adminPage.auditLog': {
    description: `${ADMIN_PAGE_CONTEXT} The record of who did what through the admin server.`,
    maxLen: 24,
  },

  'domain.change.add': {
    description: `${CHANGE_CONTEXT} A card was added to a list. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.addToBoard': {
    description: `${CHANGE_CONTEXT} A card was added to a named deck board. {board} is the board name, already in the reader's language when it is a standard board (domain.board.*) and the owner's own section name otherwise. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.remove': {
    description: `${CHANGE_CONTEXT} A card was removed from a list. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.removeFromBoard': {
    description: `${CHANGE_CONTEXT} A card was removed from a named deck board. {board} is the board name, already in the reader's language when it is a standard board (domain.board.*) and the owner's own section name otherwise. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.setCommander': {
    description: `${CHANGE_CONTEXT} A card was made the deck's commander. ${ID_CONTEXT}`,
  },
  'domain.change.unsetCommander': {
    description: `${CHANGE_CONTEXT} A card stopped being the deck's commander. ${ID_CONTEXT}`,
  },
  'domain.change.setFinish': {
    description: `${CHANGE_CONTEXT} A card's finish changed. {finish} is the finish's lower-case name, already in the reader's language (site.finishChip.*). ${ID_CONTEXT}`,
  },
  'domain.change.setPrinting': {
    description: `${CHANGE_CONTEXT} A card was pinned to a specific printing. {printing} is a pre-rendered descriptor like "NEO:234 [foil] [ja]" — never translate it. ${ID_CONTEXT}`,
  },
  'domain.change.setPrintingNone': {
    description: `${CHANGE_CONTEXT} A card's pinned printing was cleared, so any printing of the card counts again. ${ID_CONTEXT}`,
  },
  'domain.change.setLanguage': {
    description: `${CHANGE_CONTEXT} A card's *printing* language changed — the language the physical card is printed in, not the interface language. {language} is that language's name, already rendered in the reader's locale. ${ID_CONTEXT}`,
  },
  'domain.change.setNote': {
    description: `${CHANGE_CONTEXT} A free-text note was written on a card. {note} is the user's own text; keep it inside quotation marks appropriate to the target language. ${ID_CONTEXT}`,
  },
  'domain.change.clearNote': {
    description: `${CHANGE_CONTEXT} A card's note was deleted. ${ID_CONTEXT}`,
  },
  'domain.change.setLabels': {
    description: `${CHANGE_CONTEXT} A card's labels were set. {labels} is the card line's own label token, a comma-joined list of the untranslated tokens sale / trade / keep / proxy (with a no- prefix for a negation); keep the square brackets, which are file-format punctuation. ${ID_CONTEXT}`,
  },
  'domain.change.clearLabels': {
    description: `${CHANGE_CONTEXT} A card's label override was cleared, so the list default applies again. ${ID_CONTEXT}`,
  },
  'domain.change.addTag': {
    description: `${CHANGE_CONTEXT} One tag was put on a card. {tag} is the user's own tag exactly as they wrote it (e.g. Card Draw) and is never translated; keep the surrounding quotes. ${ID_CONTEXT}`,
  },
  'domain.change.removeTag': {
    description: `${CHANGE_CONTEXT} One tag was taken off a card. {tag} is the user's own tag exactly as they wrote it (e.g. Card Draw) and is never translated; keep the surrounding quotes. ${ID_CONTEXT}`,
  },
  'domain.change.listRef': {
    description:
      "The other list of a move, as the {list} of domain.change.moveToList / domain.change.moveFromList. One branch per list type ({type} is deck, collection or wanted) so the noun can carry its own article and agreement; {name} is the list's name and is never translated.",
  },
  'domain.change.moveToList': {
    description: `${CHANGE_CONTEXT} A card moved out of this list into another one. {list} is the destination's rendered name, e.g. Deck 'Standard Burn'. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.moveFromList': {
    description: `${CHANGE_CONTEXT} A card moved into this list from another one. {list} is the source's rendered name. ${ANNOTATION_CONTEXT}`,
  },
  'domain.change.addSection': {
    description: `${CHANGE_CONTEXT} A section (a named group of cards within one list) was created. {section} is its name. A standard deck board (Commander, Main, Sideboard, Maybeboard) arrives already in the reader's language (domain.board.*); any other section name is the user's own text.`,
  },
  'domain.change.removeSection': {
    description: `${CHANGE_CONTEXT} A section was deleted. {section} is its name. A standard deck board (Commander, Main, Sideboard, Maybeboard) arrives already in the reader's language (domain.board.*); any other section name is the user's own text.`,
  },
  'domain.change.renameSection': {
    description: `${CHANGE_CONTEXT} A section was renamed. A standard deck board (Commander, Main, Sideboard, Maybeboard) arrives already in the reader's language (domain.board.*); any other section name is the user's own text.`,
  },
  'domain.change.setSection': {
    description: `${CHANGE_CONTEXT} A card moved into a different section of the same list. {section} is its name. A standard deck board (Commander, Main, Sideboard, Maybeboard) arrives already in the reader's language (domain.board.*); any other section name is the user's own text. ${ID_CONTEXT}`,
  },
  'domain.change.setCategories': {
    description: `${CHANGE_CONTEXT} A card's categories — its roles in this one list, e.g. Ramp or Removal — were set. {categories} is the user's own comma-joined list in their chosen order (the first is the primary category) and is never translated.`,
  },
  'domain.change.clearCategories': {
    description: `${CHANGE_CONTEXT} Every category was taken off a card, so it is uncategorized in this list again.`,
  },
  'domain.change.renameCategory': {
    description: `${CHANGE_CONTEXT} A category was renamed throughout one list. Both names are the user's own text; keep the quotation marks.`,
  },
  'domain.change.setCategoryOrder': {
    description: `${CHANGE_CONTEXT} A list's category display order was set. {order} is the user's own comma-joined vocabulary in its new order and is never translated.`,
  },
  'domain.change.clearCategoryOrder': {
    description: `${CHANGE_CONTEXT} A list's category display order was emptied, so categories fall back to the configured default order.`,
  },
  'domain.buylist.cart.etchedAsFoil': {
    description:
      'Warning shown beside a Card Kingdom (CK) sell-cart CSV — a file the user uploads to CK to sell them cards: the file format has no way to say "etched foil", so those cards were written as plain foil and the user must fix them in CK’s cart after uploading. {titles} is a list of CK’s own card titles, never translated. “CK” is the store’s abbreviation; keep it.',
  },
  'domain.buylist.cart.tooManyTitles': {
    description:
      'Warning shown beside a Card Kingdom (CK) sell-cart CSV: CK’s uploader takes at most {max} different card titles at once (always 500), and this file has {count}, so the user should split it into several uploads. The file is still written. “CK” is the store’s abbreviation; keep it.',
  },
  'domain.buylist.cart.tooManyCards': {
    description:
      'Warning shown beside a Card Kingdom (CK) sell-cart CSV: CK’s uploader takes at most {max} cards at once (always 5000), and this file has {count}, so the user should split it into several uploads. The file is still written. “CK” is the store’s abbreviation; keep it.',
  },
} as const satisfies MetaFor<typeof domainMessages>
