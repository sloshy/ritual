/**
 * @fileoverview The deck-sync engine's vocabulary: the public option, event
 * and result types every surface consumes (re-exported through `engine.ts`),
 * plus the {@link DeckTarget} and {@link SyncFlow} bags the resolution,
 * download and upload halves share.
 */

import type { CopyGrowth, GrowthTarget } from './diff'
import type { ArchidektClient } from '../clients/ArchidektClient'
import type { DeckFrontMatter } from '../list/deck-file'
import type { Board, DeckData } from '../list/deck'
import type { CardCategory } from '../card/card-categories'
import type { DeckPrintingRef } from './reconcile'
import type { SyncMessage } from '../sync/message'
import type {
  ConfirmUnreadable,
  SyncChangeFilter,
  SyncDirection,
  SyncEvent,
  SyncEventHandler,
  SyncItemResultBase,
  SyncItemStatus,
  SyncLogLevel,
  UnreadableSource,
} from '../sync/common'

// ── Public surface ────────────────────────────────────────────────────

/** What happened to one deck during a sync run. */
export type DeckSyncStatus = SyncItemStatus

/**
 * The printing a card change is about. Set codes are lowercase (the data
 * convention); every field is absent on a line that states no printing.
 */
export type DeckSyncPrinting = DeckPrintingRef

/** Copies of a card added to a board on the destination. */
export type DeckSyncCardAdded = {
  kind: 'added'
  name: string
  quantity: number
  board: Board
  /** Present when the run synced printings: the printing the copies carry. */
  printing?: DeckSyncPrinting
}

/** Copies of a card removed from a board on the destination. */
export type DeckSyncCardRemoved = {
  kind: 'removed'
  name: string
  quantity: number
  board: Board
  printing?: DeckSyncPrinting
}

/** A card's quantity on one board changing from `from` to `to`. */
export type DeckSyncCardQuantity = {
  kind: 'quantity'
  name: string
  board: Board
  from: number
  to: number
  printing?: DeckSyncPrinting
}

/** Copies of a card moving between boards; no copies are added or removed. */
export type DeckSyncCardMove = {
  kind: 'move'
  name: string
  quantity: number
  from: Board
  to: Board
  printing?: DeckSyncPrinting
}

/** A card's copies on one board changing printing (only with `syncPrintings`). */
export type DeckSyncCardPrinting = {
  kind: 'printing'
  name: string
  board: Board
  from: DeckSyncPrinting
  to: DeckSyncPrinting
}

/** A card's categories set wholesale, primary first; empty clears them (only with `syncCategories`). */
export type DeckSyncCardCategories = {
  kind: 'categories'
  name: string
  categories: CardCategory[]
}

/**
 * One card change a sync applied to a deck (or would have, on a dry run),
 * after the `only` filter — the structured form of the per-card lines the run
 * logs under its `Changes:` summary. Lists what went through; when a push
 * itself failed (nothing was sent), what it attempted; when only the deck file
 * could not be updated, what was sent. The deck's `reason` says which.
 */
export type DeckSyncCardChange =
  | DeckSyncCardAdded
  | DeckSyncCardRemoved
  | DeckSyncCardQuantity
  | DeckSyncCardMove
  | DeckSyncCardPrinting
  | DeckSyncCardCategories

/**
 * One deck's outcome in a sync report. `outcome` is the code a script branches
 * on; `reason` is English prose, with `reasonKey` / `reasonParams` for a reader
 * that renders it in its own language (see `SyncItemResultBase`).
 */
export type DeckSyncDeckResult = SyncItemResultBase & {
  name: string
  /**
   * Printing differences the run found for this deck — applied, unless the run
   * was a dry run or the deck failed. Present only when the run synced printings, so
   * structured consumers — `--output json`, the MCP report, the admin page's
   * non-streaming fallback — see them without reading the log.
   */
  printingsChanged?: number
  /**
   * Cards the two sides hold at different printings, which a run that is not
   * syncing printings leaves alone. An advisory: present only when there is at
   * least one such card, and never on a `--sync-printings` run, which
   * reconciles them instead.
   */
  printingsUnaligned?: string[]
  /**
   * Board moves the run applied (or would have, on a dry run): how many of the
   * diff's move entries — one per card, source board and target board, however
   * many copies it carries. Moves add and remove no copies, so they pass any
   * `only` filter. Present only when there is at least one.
   */
  boardMoves?: number
  /**
   * Cards whose categories the run changed — in the local categories file on a
   * pull, on Archidekt on a push (or would have, on a dry run). Present only
   * when the run synced categories.
   */
  categoriesChanged?: number
  /**
   * Every card change the run applied to this deck (or would have, on a dry
   * run), narrowed by the `only` filter: additions, removals, quantity
   * changes, board moves, printing changes and category changes. It lists what
   * went through (a push leaves out what its plan could not send, or did not
   * need to); when the push itself failed (nothing was sent), what it
   * attempted; when only the deck file could not be updated, what was sent.
   * `reason` says which. Present only when there is at least one.
   * The log's per-card `detail` lines are rendered from this list.
   */
  changes?: DeckSyncCardChange[]
}

/** The report a run produces: per-deck results plus the failure count. */
export type DeckSyncReport = {
  direction: SyncDirection
  decks: DeckSyncDeckResult[]
  failedCount: number
  /**
   * Decks whose files hold lines the parser cannot read, with those lines.
   * Reported whether the run went ahead or refused them, so every consumer —
   * including `--output json` and the non-streaming endpoint, which never see
   * the `unreadable-lines` event — can show what accepting would delete.
   */
  unreadable: UnreadableDeck[]
  /**
   * True when the caller cancelled the run before every deck had started. The
   * decks it never reached are in {@link decks} as `skipped`; the ones it had
   * finished are reported exactly as an uncancelled run would report them.
   */
  cancelled: boolean
  /**
   * On a push, why the list of decks the account owns came back incomplete —
   * Archidekt stopped serving it part way (a next-page link Ritual would not
   * follow, a page served twice, the page cap). Absent when the list was read
   * to the end, and on a pull. While it is present, a deck missing from the
   * list is `skipped` as `domain.sync.ownershipUnknown` (nesting this message),
   * never as a deck the account does not own.
   */
  ownedDecksIncomplete?: SyncMessage
}

export type DeckSyncLogLevel = SyncLogLevel

/**
 * A deck file the parser could not fully read. Syncing re-serializes the file,
 * so every line listed in `warnings` would be deleted by the save.
 */
export type UnreadableDeck = UnreadableSource

/**
 * Decide whether decks carrying unreadable lines may sync anyway (declared on
 * {@link ConfirmUnreadable} in `sync-common`): called once, before any deck
 * syncs, with every affected deck.
 */
export type { ConfirmUnreadable }

/** One step of a deck sync run — the shared {@link SyncEvent}, carrying deck results. */
export type DeckSyncEvent = SyncEvent<DeckSyncDeckResult>

export type DeckSyncEventHandler = SyncEventHandler<DeckSyncDeckResult>

/** Answers a {@link CopyGrowth} of the deck named `deckName`. */
export type DecideGrowth = (growth: CopyGrowth, deckName: string) => Promise<GrowthTarget>

export type DeckSyncOptions = {
  direction: SyncDirection
  /** An Archidekt access token; callers obtain one from `ArchidektAuth.getToken()`. */
  token: string
  /** Deck names to sync; empty (the default) syncs every Archidekt-linked deck. */
  deckNames?: string[]
  /** Report what would sync without writing files or pushing changes. */
  dryRun?: boolean
  /**
   * Apply only one side of each deck's diff — additions or removals, relative to
   * the sync destination (local files on a pull, Archidekt on a push). Omitted,
   * every change applies. Skipped changes are still counted and logged.
   */
  only?: SyncChangeFilter
  /**
   * Push a deck whose remote copy changed since its recorded `sourceUpdatedAt`,
   * overwriting those remote changes. Without it such a deck fails; see
   * {@link checkDeckDivergence}. Meaningless on a pull, which never writes to
   * Archidekt.
   */
  force?: boolean
  /**
   * Sync a deck even when that would remove every card from its destination: a
   * pull of a deck whose Archidekt copy has no cards on any board while the
   * local deck has some, or a push of a local deck with no cards while the
   * Archidekt deck has some (the CLI's `--allow-remove-all`). Without it such a
   * deck fails — dry runs included — and the rest of the run carries on. An
   * additions-only run (`only: 'additions'`) cannot remove anything and is never
   * refused. Independent of {@link force}, which answers a different question
   * (whose edits win) and never permits emptying a deck.
   */
  allowRemoveAll?: boolean
  /**
   * Also sync each card's exact printing — set, collector number, and finish
   * (the CLI's `--sync-printings`). Off by default, matching the historical
   * name-and-quantity-only diff: a pull rewrites local printings to the
   * remote's, and a push moves remote entries to the local file's printings,
   * so it is opt-in per run. A card held at several printings at once is
   * reconciled printing by printing — copies are added, removed, or re-pinned
   * so both sides hold the same printings — which is why it is opt-in: without
   * it, a printing difference is reported and left alone. The `only` filter
   * does not apply to printing updates, which neither add nor remove cards.
   */
  syncPrintings?: boolean
  /**
   * Also sync each card's categories — its role in the deck (`Ramp`,
   * `Removal`), what Archidekt calls a category (the CLI's
   * `--sync-categories`). Off by default. A pull makes the local
   * `<deck>.categories.json` hold Archidekt's categories for every card; a
   * push makes each Archidekt card hold the local file's, keeping whichever
   * board categories (Commander, Sideboard, …) it already has. Archidekt
   * categories that name a board are never categories in Ritual: they decide
   * the card's section, with or without this option. A push from a deck with
   * no local categories at all leaves Archidekt's alone, so a first push
   * cannot wipe them. The `only` filter does not apply to category changes,
   * which neither add nor remove cards.
   */
  syncCategories?: boolean
  onEvent?: DeckSyncEventHandler
  /**
   * Confirm syncing decks whose files carry unreadable lines. Omitted, such
   * decks fail — a sync must never silently delete a line it could not parse.
   * Never consulted under `dryRun`, which writes nothing and so has nothing to
   * confirm.
   */
  confirmUnreadable?: ConfirmUnreadable
  /**
   * Decide where a pull puts new copies of a card when no line of it is exactly
   * the card Archidekt states ({@link CopyGrowth}). Omitted, and always under
   * `dryRun`, they start a line of their own.
   */
  decideGrowth?: DecideGrowth
  /**
   * Injectable for tests. By default, a paced client
   * (`createPacedArchidektClient`) whose rate-limit waits are logged as run
   * warnings.
   */
  client?: ArchidektClient
  /**
   * Cancel the run. Honoured at deck boundaries only: the deck in flight
   * finishes, every deck after it is reported `skipped` with the `cancelled`
   * outcome, and the report's `cancelled` flag is set. Nothing
   * is ever left half-synced, which is what makes a cancelled run safe to rerun.
   */
  signal?: AbortSignal
}

export type DeckSyncRun = {
  report: DeckSyncReport
  /**
   * Every file the run wrote — each synced deck, its `.sha256` sidecar, and any
   * changelog it appended to. Always empty on a dry run. Callers that commit a
   * run (the admin endpoints) stage exactly this set.
   */
  writtenFiles: string[]
}

/** A deck `deck-sync` can operate on: linked to Archidekt and carrying a source id. */
export type SyncableDeck = {
  /** File basename without `.md` — the identifier the API and UI address decks by. */
  slug: string
  name: string
  sourceId: string
  sourceUrl: string
  /** When this deck last synced, or null if it never has. */
  lastSynced: string | null
}

export type DeckTarget = {
  filePath: string
  /** The file as the run read it, which its saves check is still there. */
  text: string
  frontMatter: DeckFrontMatter
  deck: DeckData
  sourceId: string
}

/** The per-deck half of a run: results plus the files it wrote, and whether it was cut short. */
export type SyncOutcome = {
  decks: DeckSyncDeckResult[]
  writtenFiles: string[]
  cancelled: boolean
  /** A push's {@link DeckSyncReport.ownedDecksIncomplete}. */
  ownedDecksIncomplete?: SyncMessage
}

/** Everything a direction's flow needs beyond the decks it was handed. */
export type SyncFlow = {
  client: ArchidektClient
  token: string
  direction: SyncDirection
  dryRun: boolean
  only: SyncChangeFilter | undefined
  /** Overwrite a remote deck that changed since the last sync (push only). */
  force: boolean
  /** See {@link DeckSyncOptions.allowRemoveAll}. */
  allowRemoveAll: boolean
  /** See {@link DeckSyncOptions.decideGrowth}. */
  decideGrowth: DecideGrowth | undefined
  /** Also sync each card's exact printing and finish. */
  syncPrintings: boolean
  /** Also sync each card's categories. */
  syncCategories: boolean
  emit: DeckSyncEventHandler
  /** See {@link DeckSyncOptions.signal}. */
  signal: AbortSignal | undefined
}
