/**
 * `domain.*` — the shared Magic vocabulary every surface renders: conditions,
 * finishes, list types, card labels, currencies. The highest-payoff namespace
 * per edit, because one entry translates the CLI and both SPAs at once.
 *
 * Persisted slugs never live here: `CARD_LABELS`, `DeckFormatKey`,
 * `CardLanguage`, set codes and the `[foil]`/`[ja]` line tokens are English by
 * contract.
 */

import type { MessageCatalogShape } from '../../types'

export const domainMessages = {
  'domain.condition.nm': 'Near Mint',
  'domain.condition.lp': 'Lightly Played',
  'domain.condition.mp': 'Moderately Played',
  'domain.condition.hp': 'Heavily Played',
  'domain.condition.dmg': 'Damaged',
  'domain.finish.nonfoil': 'Nonfoil',
  'domain.finish.foil': 'Foil',
  'domain.finish.etched': 'Etched',
  'domain.label.sale': 'For sale',
  'domain.label.trade': 'For trade',
  'domain.label.keep': 'To keep',
  'domain.label.proxy': 'Proxy',
  'domain.label.notSale': 'Not for sale',
  'domain.label.notTrade': 'Not for trade',
  'domain.label.notKeep': 'Not to keep',
  'domain.label.notProxy': 'Not a proxy',
  'domain.label.noLabels': 'No labels',
  'domain.label.saleAndTrade': 'For sale + trade',
  'domain.label.useListDefault': 'Use list default',
  'domain.label.noDefault': 'No default',
  'domain.label.badge.sale': 'sale',
  'domain.label.badge.trade': 'trade',
  'domain.label.badge.keep': 'keep',
  'domain.label.badge.proxy': 'proxy',
  'domain.board.commander': 'Commander',
  'domain.board.main': 'Main',
  'domain.board.sideboard': 'Sideboard',
  'domain.board.maybeboard': 'Maybeboard',
  'domain.listType.deck': 'Decks',
  'domain.listType.collection': 'Collections',
  'domain.listType.wanted': 'Wanted Lists',
  'domain.listTypeSingular.deck': 'Deck',
  'domain.listTypeSingular.collection': 'Collection',
  'domain.listTypeSingular.wanted': 'Wanted List',
  'domain.listType.noun': {
    $select: 'type',
    deck: 'deck',
    collection: 'collection',
    wanted: 'wanted list',
  },
  'domain.currency.tix': '{amount} tix',

  // ── Counted nouns ─────────────────────────────────────────────────────
  //
  // The one place a count and its noun agree. Nothing in the codebase may
  // append an `s` to a noun itself: English is the only language where that
  // works, and Ritual already renders Japanese card names.
  //
  // These are *fragments*, deliberately: they are spliced into a surrounding
  // sentence that is still an English literal until that surface's own
  // conversion lands. A translator can safely reorder inside the fragment but
  // cannot yet move it within its sentence.
  'domain.count.cards': { $plural: 'count', one: '{count} card', other: '{count} cards' },
  'domain.deckCount.unusual': '({cards})',
  'domain.count.copies': { $plural: 'count', one: '{count} copy', other: '{count} copies' },
  'domain.count.rows': { $plural: 'count', one: '{count} row', other: '{count} rows' },
  'domain.count.items': { $plural: 'count', one: '{count} item', other: '{count} items' },
  'domain.count.files': { $plural: 'count', one: '{count} file', other: '{count} files' },
  'domain.count.listFiles': {
    $plural: 'count',
    one: '{count} list file',
    other: '{count} list files',
  },
  'domain.count.lists': { $plural: 'count', one: '{count} list', other: '{count} lists' },
  'domain.count.decks': { $plural: 'count', one: '{count} deck', other: '{count} decks' },
  'domain.count.collections': {
    $plural: 'count',
    one: '{count} collection',
    other: '{count} collections',
  },
  'domain.count.wantedLists': {
    $plural: 'count',
    one: '{count} wanted list',
    other: '{count} wanted lists',
  },
  'domain.count.sources': { $plural: 'count', one: '{count} source', other: '{count} sources' },
  'domain.count.changes': { $plural: 'count', one: '{count} change', other: '{count} changes' },
  'domain.count.moves': { $plural: 'count', one: '{count} move', other: '{count} moves' },
  'domain.count.pickedCards': {
    $plural: 'count',
    one: '{count} picked card',
    other: '{count} picked cards',
  },
  'domain.count.cardEntries': {
    $plural: 'count',
    one: '{count} card entry',
    other: '{count} card entries',
  },
  'domain.count.printings': {
    $plural: 'count',
    one: '{count} printing',
    other: '{count} printings',
  },
  'domain.count.boardMoves': {
    $plural: 'count',
    one: '{count} board move',
    other: '{count} board moves',
  },
  'domain.count.cardCategories': {
    $plural: 'count',
    one: "{count} card's categories",
    other: "{count} cards' categories",
  },
  'domain.count.collectionLists': {
    $plural: 'count',
    one: '{count} collection list',
    other: '{count} collection lists',
  },
  'domain.count.collectionRecords': {
    $plural: 'count',
    one: '{count} collection record',
    other: '{count} collection records',
  },
  'domain.count.requests': { $plural: 'count', one: '{count} request', other: '{count} requests' },
  'domain.count.pages': { $plural: 'count', one: '{count} page', other: '{count} pages' },
  'domain.count.ambiguousRemovals': {
    $plural: 'count',
    one: '{count} ambiguous removal',
    other: '{count} ambiguous removals',
  },
  'domain.count.skills': { $plural: 'count', one: '{count} skill', other: '{count} skills' },
  'domain.count.agentSkills': {
    $plural: 'count',
    one: '{count} Ritual agent skill',
    other: '{count} Ritual agent skills',
  },

  // ── Durations ─────────────────────────────────────────────────────────
  //
  // Everything above a minute is rendered by `Intl.NumberFormat`'s unit style
  // and joined by `Intl.ListFormat`, so only the floor case needs wording.
  'domain.duration.lessThanMinute': 'less than a minute',

  // ── Money ─────────────────────────────────────────────────────────────
  //
  // The amount itself is an `Intl.NumberFormat` currency rendering; only the
  // sentence around a partially-known total lives here. `formatPriceInvariant`
  // (CSV and other machine paths) never reaches the catalog at all.
  'domain.price.atLeastMissing': {
    $plural: 'count',
    one: '{price}+ ({count} unpriced)',
    other: '{price}+ ({count} unpriced)',
  },
  'domain.price.estimated': '~{price}',
  'domain.price.estimatedAtLeastMissing': {
    $plural: 'count',
    one: '~{price}+ ({count} unpriced)',
    other: '~{price}+ ({count} unpriced)',
  },
  // The same three totals spelled out, for screen readers and the hover title:
  // the short forms above lean on "~" and "+", which are read aloud literally.
  'domain.price.estimatedSpoken': 'Estimated {price}',
  'domain.price.atLeastMissingSpoken': {
    $plural: 'count',
    one: 'At least {price}, {count} card has no price',
    other: 'At least {price}, {count} cards have no price',
  },
  'domain.price.estimatedAtLeastMissingSpoken': {
    $plural: 'count',
    one: 'Estimated at least {price}, {count} card has no price',
    other: 'Estimated at least {price}, {count} cards have no price',
  },
  // The price line the CLI prints after adding a card: the printing's own
  // price, or for a name-only wanted card the cheapest printing's.
  'domain.price.withFinish': '{price} {finish}',
  'domain.price.printing': 'Price: {price}',
  'domain.price.printingUnavailable': 'Price: unavailable',
  'domain.price.cheapest': 'Cheapest printing: {price} ({printing}) [{finish}]',
  'domain.price.cheapestUnavailable': 'Cheapest printing: unavailable',
  // A price report's warning about one of the lists it priced.
  'domain.price.inList': '{list}: {cause}',

  // ── Site navigation ───────────────────────────────────────────────────
  //
  // The primary destinations, rendered by both the desktop header links and
  // the mobile tab bar. The tab bar is the tight one, hence the short budgets.
  'domain.nav.decks': 'Decks',
  'domain.nav.collections': 'Collections',
  'domain.nav.wanted': 'Wanted',
  'domain.nav.all': 'All',
  'domain.nav.trade': 'Trade',
  'domain.nav.find': 'Find',

  // ── Toolbar sort fields (public site) ─────────────────────────────────
  'domain.sortBy.name': 'Name',
  'domain.sortBy.cmc': 'Mana Value',
  'domain.sortBy.price': 'Price',
  'domain.sortBy.buylistPrice': 'Buylist Price',
  'domain.sortBy.buylistSpread': 'Buylist vs Price',
  'domain.sortBy.edhrec': 'EDHRec Rank',
  'domain.sortBy.fileOrder': 'File Order',
  'domain.sortBy.setCode': 'Set Code',
  'domain.sortBy.colorIdentity': 'Color Identity',
  'domain.sortBy.listOrder': 'List Order',

  // ── Toolbar group-by fields sell mode adds ────────────────────────────
  'domain.groupBy.buylistPrice': 'Buylist Price',
  'domain.groupBy.onBuylist': 'On Buylist',

  // ── Price browser sort fields (CLI) ───────────────────────────────────
  'domain.priceSort.name': 'Name',
  'domain.priceSort.price': 'Price',
  'domain.priceSort.lowest': 'Lowest price',
  'domain.priceSort.set': 'Set code',
  'domain.priceSort.cmc': 'Mana value',
  'domain.priceSort.edhrec': 'EDHREC rank',
  'domain.priceSort.quantity': 'Quantity',

  // ── Buyers ────────────────────────────────────────────────────────────
  'domain.buyer.cardkingdom': 'Card Kingdom',

  // ── Deck formats ──────────────────────────────────────────────────────
  //
  // Format names are the game's own proper nouns. A translator should only
  // change one where the local player community actually uses another word.
  'domain.deckFormat.commander': 'Commander',
  'domain.deckFormat.oathbreaker': 'Oathbreaker',
  'domain.deckFormat.standard': 'Standard',
  'domain.deckFormat.modern': 'Modern',
  'domain.deckFormat.pioneer': 'Pioneer',
  'domain.deckFormat.legacy': 'Legacy',
  'domain.deckFormat.vintage': 'Vintage',
  'domain.deckFormat.pauper': 'Pauper',
  'domain.deckFormat.historic': 'Historic',
  'domain.deckFormat.alchemy': 'Alchemy',
  'domain.deckFormat.explorer': 'Explorer',
  'domain.deckFormat.timeless': 'Timeless',
  'domain.deckFormat.pennyDreadful': 'Penny Dreadful',
  'domain.deckFormat.brawl': 'Brawl',
  'domain.deckFormat.historicBrawl': 'Historic Brawl',
  'domain.deckFormat.duelCommander': 'Duel Commander',
  'domain.deckFormat.pauperCommander': 'Pauper Commander',
  'domain.deckFormat.preDh': 'PreDH',
  'domain.deckFormat.preModern': 'Pre-Modern',
  'domain.deckFormat.limited': 'Limited',

  // ── New-list menu rows ────────────────────────────────────────────────
  'domain.newList.deck': 'New Deck',
  'domain.newList.collection': 'New Collection',
  'domain.newList.wanted': 'New Wanted List',

  // ── Export ────────────────────────────────────────────────────────────
  //
  // The CSV header cells stay English by contract (`EXPORT_COLUMN_HEADERS`).
  // The column picker's labels are `domain.export.column.*`; these are the
  // parenthetical hints shown beside them while *choosing* columns, and the
  // format picker's rows.
  'domain.exportHint.edition': 'set + collector number',
  'domain.exportHint.scryfallId': 'resolved from the local Scryfall cache',
  'domain.exportHint.edhrecRank': 'lower is more popular; from the local Scryfall cache',
  'domain.exportHint.isFoil': 'true when foil or etched',
  'domain.exportHint.language': 'Scryfall language code; blank for English',
  'domain.exportHint.labels':
    "effective labels — the list default adjusted by the card's own labels",
  'domain.exportHint.tags': "the card's tags, comma-joined",
  'domain.exportHint.categories': "the card's categories in this list, primary first",
  'domain.exportHint.primaryCategory': "the first of the card's categories in this list",
  'domain.exportFormat.csv': 'CSV',
  'domain.exportFormat.json': 'JSON',
  'domain.exportFormat.text': 'Plain text decklist (dialect picks the form)',
  'domain.exportFormat.md': 'Markdown (canonical list markdown, no &N ids)',

  // ── Change-bundle import conflicts ────────────────────────────────────
  'domain.importConflict.targetNotFound': 'card not found, or its line is ambiguous',
  'domain.importConflict.notApplicable': 'not applicable to this list',
  'domain.importConflict.needsPrinting': 'card has no printing for that finish',

  // ── Content-hash sidecar states ───────────────────────────────────────
  'domain.sidecar.clean': 'clean',
  'domain.sidecar.diverged': 'diverged',
  'domain.sidecar.missing': 'no sidecar',

  // ── Admin pages ───────────────────────────────────────────────────────
  //
  // Each page's name, read by the sidebar, the dashboard cards, and the page's
  // own heading. These live here rather than in `admin.*` only because the
  // admin namespace is converted as a whole in a later phase.
  'domain.adminPage.dashboard': 'Dashboard',
  'domain.adminPage.listEditor': 'Edit Lists',
  'domain.adminPage.moveCards': 'Move Cards',
  'domain.adminPage.listManager': 'Manage Lists',
  'domain.adminPage.history': 'Change History',
  'domain.adminPage.importDeck': 'Import Deck',
  'domain.adminPage.importCsv': 'Import CSV',
  'domain.adminPage.importChanges': 'Import Changes',
  'domain.adminPage.buildSite': 'Build Site',
  'domain.adminPage.cacheRefresh': 'Refresh Cache',
  'domain.adminPage.deckSync': 'Sync Decks',
  'domain.adminPage.collectionSync': 'Sync Collection',
  'domain.adminPage.archidektLogin': 'Archidekt Login',
  'domain.adminPage.settings': 'Settings',
  'domain.adminPage.auditLog': 'Audit Log',

  // ── Change descriptions ───────────────────────────────────────────────
  //
  // The display half of the changelog. `formatChangeCore` in
  // `src/change-event.ts` still writes the English `.changes.md` line — these
  // keys never reach that writer (see the persistence fence). `changeMessage`
  // in `src/change-message.ts` is the only consumer, shared by the CLI, the
  // public site's changelog modal, and the admin editors.
  //
  // Two placeholders are pre-rendered fragments rather than words, and both
  // are attached to the preceding token with no space of their own:
  //
  //   {annotation} — ` (NEO:234) [foil] [LP] [ja]`, already space-prefixed,
  //                  empty when the change names no specific printing.
  //   {id}         — ` &5`, the card's internal line ID, empty when absent.
  //
  // Keep both immediately after the token they qualify; never translate their
  // contents (set codes and bracket tokens are file-format vocabulary).
  'domain.change.add': {
    $select: 'tense',
    present: 'Add {name}{annotation}{id}',
    past: 'Added {name}{annotation}{id}',
  },
  'domain.change.addToBoard': {
    $select: 'tense',
    present: 'Add {name}{annotation} to {board}{id}',
    past: 'Added {name}{annotation} to {board}{id}',
  },
  'domain.change.remove': {
    $select: 'tense',
    present: 'Remove {name}{annotation}{id}',
    past: 'Removed {name}{annotation}{id}',
  },
  'domain.change.removeFromBoard': {
    $select: 'tense',
    present: 'Remove {name}{annotation} from {board}{id}',
    past: 'Removed {name}{annotation} from {board}{id}',
  },
  'domain.change.setCommander': 'Set {name} as commander{id}',
  'domain.change.unsetCommander': 'Unset {name} as commander{id}',
  'domain.change.setFinish': 'Set {name} finish to {finish}{id}',
  'domain.change.setPrinting': 'Set {name} printing to {printing}{id}',
  'domain.change.setPrintingNone': 'Set {name} printing to no specific printing{id}',
  'domain.change.setLanguage': 'Set language of {name} to {language}{id}',
  'domain.change.setNote': 'Set note on {name}{id} to "{note}"',
  'domain.change.clearNote': {
    $select: 'tense',
    present: 'Clear note on {name}{id}',
    past: 'Cleared note on {name}{id}',
  },
  'domain.change.setLabels': 'Set labels on {name}{id} to [{labels}]',
  'domain.change.clearLabels': {
    $select: 'tense',
    present: 'Clear labels on {name}{id}',
    past: 'Cleared labels on {name}{id}',
  },
  'domain.change.addTag': {
    $select: 'tense',
    present: 'Add tag "{tag}" to {name}{id}',
    past: 'Added tag "{tag}" to {name}{id}',
  },
  'domain.change.removeTag': {
    $select: 'tense',
    present: 'Remove tag "{tag}" from {name}{id}',
    past: 'Removed tag "{tag}" from {name}{id}',
  },
  'domain.change.listRef': {
    $select: 'type',
    deck: "Deck '{name}'",
    collection: "Collection '{name}'",
    wanted: "Wanted list '{name}'",
  },
  'domain.change.moveToList': {
    $select: 'tense',
    present: 'Move {name}{annotation}{id} to {list}',
    past: 'Moved {name}{annotation}{id} to {list}',
  },
  'domain.change.moveFromList': {
    $select: 'tense',
    present: 'Move {name}{annotation}{id} from {list}',
    past: 'Moved {name}{annotation}{id} from {list}',
  },
  'domain.change.addSection': {
    $select: 'tense',
    present: 'Add section "{section}"',
    past: 'Added section "{section}"',
  },
  'domain.change.removeSection': {
    $select: 'tense',
    present: 'Remove section "{section}"',
    past: 'Removed section "{section}"',
  },
  'domain.change.renameSection': {
    $select: 'tense',
    present: 'Rename section "{section}" to "{newSection}"',
    past: 'Renamed section "{section}" to "{newSection}"',
  },
  'domain.change.setSection': {
    $select: 'tense',
    present: 'Move {name} to section "{section}"{id}',
    past: 'Moved {name} to section "{section}"{id}',
  },
  'domain.change.setCategories': 'Set categories of {name} to {categories}',
  'domain.change.clearCategories': {
    $select: 'tense',
    present: 'Clear categories of {name}',
    past: 'Cleared categories of {name}',
  },
  'domain.change.renameCategory': {
    $select: 'tense',
    present: 'Rename category "{category}" to "{newCategory}"',
    past: 'Renamed category "{category}" to "{newCategory}"',
  },
  'domain.change.setCategoryOrder': 'Set category order to {order}',
  'domain.change.clearCategoryOrder': {
    $select: 'tense',
    present: 'Clear category order',
    past: 'Cleared category order',
  },

  // ── The Card Kingdom sell-cart CSV ────────────────────────────────────
  'domain.buylist.cart.etchedAsFoil':
    'The CK CSV format cannot mark etched foils; exported as foil — adjust in the sell cart: {titles}',
  'domain.buylist.cart.tooManyTitles':
    'CK imports at most {max} unique titles per upload (this file has {count}); split it before uploading.',
  'domain.buylist.cart.tooManyCards':
    'CK imports at most {max} cards per upload (this file has {count}); split it before uploading.',
} as const satisfies MessageCatalogShape
