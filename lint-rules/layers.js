/**
 * The directory layering `ritual/no-upward-import` enforces, bottom-up: a file
 * may import its own layer or anything below, never above. Directories missing
 * from the table are unconstrained.
 */

/**
 * @typedef {object} Layer
 * @property {string} name
 * @property {string[]} dirs Path fragments; the longest matching one wins, so
 *   an entry can pin a single file whose imports differ from its directory's layer.
 */

/** @typedef {{ from: string, to: string }} AllowedImport */

/** @type {Layer[]} */
export const LAYERS = [
  {
    name: 'core',
    dirs: [
      'src/i18n',
      'src/util',
      'src/config',
      'src/card',
      'src/list',
      // How a save reaches the disk, under every list writer.
      'src/save',
      'src/changes',
      'src/theme',
      'src/export',
      // The export engine's words, outside the persistence fence;
      // the config validator words a preset refusal through it.
      'src/export-wording',
      'src/buylist',
      'src/sync',
      'src/scryfall/types',
      'src/scryfall/card-utils',
      'src/pricing/price-currency',
      // The display formatter a message's price param renders through.
      'src/pricing/money-format',
      'src/pricing/price-source',
      'src/pricing/price-summary',
      'src/pricing/price-data',
      'src/cache/constants',
      'src/importers/text-file',
      'src/importers/archidekt-types',
      'src/importers/archidekt-categories',
      'src/importers/archidekt-collection',
      'src/importers/csv',
      // Dependency-free release coordinates, read by config/source-offer.
      'src/update/release-source',
    ],
  },
  {
    name: 'providers',
    dirs: [
      'src/scryfall',
      'src/cache',
      'src/cardkingdom',
      'src/pricing',
      'src/auth',
      // Imports `cache/bulk-provenance`; every importer is a command.
      'src/card/printing-pin',
      // Type-only imports from `buylist`, `cardkingdom`, `pricing`, `list`.
      'src/site-build/types',
    ],
  },
  {
    name: 'engines',
    dirs: [
      'src/clients',
      'src/importers',
      'src/deck-sync',
      'src/collection-sync',
      'src/api',
      'src/site-build',
      // `self-update`'s release lookup, verification and binary swap.
      'src/update',
      // `ritual doctor`'s facts and verdicts; the migration check is
      // handed in from the entry layer (`setMigrationProbe`).
      'src/doctor',
      // The cross-list summary: counts lists (core) and prices them
      // with the single-list price engine (providers).
      'src/summary',
    ],
  },
  { name: 'ui', dirs: ['src/ui'] },
  { name: 'list-view', dirs: ['src/list-view'] },
  { name: 'editor', dirs: ['src/editor'] },
  { name: 'site', dirs: ['src/site'] },
  { name: 'admin', dirs: ['src/admin'] },
  {
    name: 'entry',
    dirs: [
      'src/cli',
      'src/commands',
      'src/mcp',
      'src/serve',
      'src/skills',
      // The migration engine refreshes installed skills.
      'src/migrate',
      'src/cache-server',
      'src/cache-feed',
    ],
  },
]

/**
 * Known debt: an upward import that is tolerated. Empty, and meant to stay that
 * way: fix the layering, not the list.
 * @type {AllowedImport[]}
 */
export const ALLOWED_UPWARD_IMPORTS = []
