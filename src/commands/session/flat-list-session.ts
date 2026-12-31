import type { WornArt } from '../../changes/deck-changes'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import {
  createAddChange,
  createRemoveChange,
  createSetNoteChange,
  createSetPrintingChange,
  type AddRemoveOptions,
  type ChangeEvent,
  type MoveToChange,
} from '../../changes/change-event'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'
import { DEFAULT_SECTION } from '../../list/deck'
import type { ScryfallCard } from '../../scryfall/types'
import { writeFileWithHash } from '../../changes/content-hash'
import {
  allocateId,
  createIdPool,
  releaseId,
  repackSessionIds,
  type CardIdPool,
} from '../../card/card-id'
import { applyChangeToCollection } from '../../changes/collection-changes'
import { applyChangeToWantedList } from '../../changes/wanted-changes'
import { collectionToMarkdown, wantedToMarkdown } from '../../list/list-export'
import { getCardPrintings } from '../../scryfall'
import {
  findCheapestPrinting,
  formatCheapestPrintingDisplay,
  formatSpecificPrintingPrice,
} from '../../pricing/price-currency'
import { getDefaultPriceCurrency } from '../../config/ritual-config'
import { t } from '../../i18n/t'
import { renderSyncMessage } from '../../sync/message'
import { trackAdd, trackAnotherCopy, trackEdit } from '../../changes/session-changelog'
import type { FlatListFrontMatter } from '../../list/flat-list-front-matter'
import { dumpFrontMatterBlock } from '../../list/front-matter-write'
import { serializeListImageRef } from '../../list/list-image'
import type { ListImageReconcileFileResult } from '../../list/list-image-file'
import {
  commitSessionArt,
  createSessionArtChanges,
  noteArtArrival,
  noteArtRepack,
  warnUnreconciledArt,
  type SessionArtChanges,
} from './art'
import {
  commitSessionCategories,
  createSessionCategories,
  warnUnreconciledCategories,
  type CategoryMenuDeps,
  type SessionCategories,
} from './categories'
import { foldedCardNameSet } from '../../list/card-names'
import type { CardSessionContext, SessionAddItem } from './strategy'
import { currentLineEventIds, repackableIds, type EditUndoEntry } from './edit-undo'
import { remapOriginals } from './edit-model'
import type { ApplyChange, ApplyChangeOptions } from '../../changes/apply-batch'
import { listDefaultLabels, type CardLabel } from '../../card/card-labels'
import type { ListType } from '../../list/list-type'
import type { FlatListEntry, ParsedFlatListFile } from '../../list/flat-list-read'
import { readCollectionFile, readWantedFile } from '../../list/flat-list-read'
import { directFiles } from '../../save/files'

/**
 * In-memory session model for the flat list types (collections and wanted
 * lists), mirroring how the admin editor works: parse the file into entries
 * once, apply each edit as a {@link ChangeEvent} in memory, and re-serialize the
 * whole file in canonical form when the session is explicitly saved. Card IDs
 * come from a {@link CardIdPool} seeded at load, so removals' IDs are reused and
 * the file is never re-read mid-session.
 */
export type FlatListSession<E extends FlatListEntry> = {
  filePath: string
  /** The `# Title` H1, preserved on every save. */
  title: string
  entries: E[]
  /** Section names in file order, including empty sections. */
  sectionOrder: string[]
  /** The file's front-matter block (a collection's `labels:` default), preserved on every save. */
  frontMatter?: FlatListFrontMatter
  pool: CardIdPool
  /** Whether the in-memory entries differ from what was last written to disk. */
  dirty: boolean
  /**
   * Pending `<list>.art.json` edits, applied by the same save that writes the
   * entries — the sidecar is keyed by `&N`, and this session reuses the ids its
   * removals free.
   */
  art: SessionArtChanges
  /** The list's categories on file, which the session's logged edits replay over. */
  categories: SessionCategories
  apply: ApplyChange<E[], ChangeEvent>
  serialize: FlatListSerialize<E>
}

/** A flat list's whole-file serializer: title + entries + sections + preserved front matter. */
type FlatListSerialize<E> = (
  title: string,
  entries: E[],
  sectionOrder: string[],
  frontMatter?: FlatListFrontMatter,
) => string

export type CollectionSession = FlatListSession<CollectionCardEntry>
export type WantedSession = FlatListSession<WantedListCardEntry>

/**
 * An empty session for a flat list that does not exist on disk yet. It starts
 * dirty, so the list's creation is itself a pending change: saving the session
 * writes the file, exiting without saving never creates it.
 */
export function newCollectionSession(filePath: string, title: string): CollectionSession {
  return newFlatListSession(filePath, title, applyChangeToCollection, collectionToMarkdown)
}

/** An empty session for a wanted list that does not exist on disk yet. */
export function newWantedSession(filePath: string, title: string): WantedSession {
  return newFlatListSession(filePath, title, applyChangeToWantedList, wantedToMarkdown)
}

function newFlatListSession<E extends FlatListEntry>(
  filePath: string,
  title: string,
  apply: ApplyChange<E[], ChangeEvent>,
  serialize: FlatListSerialize<E>,
): FlatListSession<E> {
  return {
    filePath,
    title,
    entries: [],
    sectionOrder: [],
    pool: createIdPool([]),
    dirty: true,
    art: createSessionArtChanges(),
    categories: createSessionCategories(),
    apply,
    serialize,
  }
}

/** The parse notices of a read list file. */
type ParsedFlatListMessages = Pick<
  ParsedFlatListFile<FlatListEntry>,
  'warningMessages' | 'advisoryMessages'
>

/** A parsed list's warnings and advisories, printed in the CLI's language. */
function warnParseNotices(file: ParsedFlatListMessages): void {
  for (const message of [...file.warningMessages, ...file.advisoryMessages]) {
    console.warn(renderSyncMessage(message))
  }
}

/** Load a collection file into a session model, surfacing any parse warnings. */
export async function loadCollectionSession(filePath: string): Promise<CollectionSession> {
  const file = await readCollectionFile(filePath)
  warnParseNotices(file)
  return {
    filePath,
    title: file.title,
    entries: file.entries,
    sectionOrder: file.sectionOrder,
    frontMatter: file.frontMatter,
    pool: file.pool,
    dirty: false,
    art: createSessionArtChanges(),
    categories: createSessionCategories(),
    apply: applyChangeToCollection,
    serialize: collectionToMarkdown,
  }
}

/** Load a wanted-list file into a session model, surfacing any parse warnings. */
export async function loadWantedSession(filePath: string): Promise<WantedSession> {
  const file = await readWantedFile(filePath)
  warnParseNotices(file)
  return {
    filePath,
    title: file.title,
    entries: file.entries,
    sectionOrder: file.sectionOrder,
    frontMatter: file.frontMatter,
    pool: file.pool,
    dirty: false,
    art: createSessionArtChanges(),
    categories: createSessionCategories(),
    apply: applyChangeToWantedList,
    serialize: wantedToMarkdown,
  }
}

/**
 * The section new cards are added to: the file's last section, preserving the
 * historical append-at-end-of-file behavior of the CLI commands.
 */
export function flatListTargetSection<E extends FlatListEntry>(
  session: FlatListSession<E>,
): string {
  return session.sectionOrder[session.sectionOrder.length - 1] ?? DEFAULT_SECTION
}

/**
 * Apply a change to the session's in-memory entries. The file is not touched —
 * call {@link persistFlatListSession} (the session's Save or save-and-exit actions) to write it.
 *
 * Note: `remove` changes shrink the entry array but do not release the entry's ID
 * back to {@link FlatListSession.pool} — the edit-mode removal flow
 * (`removeFlatListEntry` in `flat-list-edit.ts`) owns that bookkeeping.
 */
export function applyFlatListChange<E extends FlatListEntry>(
  session: FlatListSession<E>,
  change: ChangeEvent,
  options?: ApplyChangeOptions,
): void {
  session.entries = session.apply(session.entries, change, options)
  session.dirty = true
}

/**
 * A flat session's current default labels, read from its in-memory
 * front-matter block — which the session's own `Edit List Labels` rewrites, so
 * this is the default as of now, saved or not. A wanted list carries none.
 */
export function flatListDefaultLabels<E extends FlatListEntry>(
  session: FlatListSession<E>,
  type: Exclude<ListType, 'deck'>,
): CardLabel[] | undefined {
  return listDefaultLabels(type, session.frontMatter?.data)
}

/**
 * Receive the destination side of a cross-list move on an open flat-list
 * session: the moved card arrives as a fresh entry — its tags, its note, and
 * the minimal override for the labels this type accepts, measured against
 * `listLabels` (the session's default) — with an id from this list's own pool
 * (the event's cardId is the source list's, kept for its changelog only) in the
 * session's target section — the same placement a regular add gets. Shared by the collection and wanted strategies so the
 * "how a moved card lands" rule exists once.
 *
 * `art` is the moved card's custom art in the source list, which follows it onto
 * the id allocated here — the in-memory counterpart of what `applyAddToStaged`'s
 * reported id lets the on-disk move paths do.
 */
export function receiveFlatListMove<E extends FlatListEntry>(
  session: FlatListSession<E>,
  change: MoveToChange,
  listLabels: readonly CardLabel[] | undefined,
  art: WornArt,
): number {
  const cardId = allocateId(session.pool)
  // Applied as the move-to itself, so the list's own reducer lands the copy
  // exactly as a save would.
  applyFlatListChange(
    session,
    { ...change, cardId, section: flatListTargetSection(session) },
    { listLabels },
  )
  if (art !== undefined && art !== 'unknown') noteArtArrival(session.art, cardId, art)
  return cardId
}

/** The folded names of the cards in a flat list: what its categories are kept for. */
export function flatListCardNames<E extends NamedFlatListEntry>(
  session: FlatListSession<E>,
): ReadonlySet<string> {
  return foldedCardNameSet(session.entries.map((entry) => entry.name))
}

/**
 * Write the session's in-memory entries back to its file in canonical form,
 * creating the list directory when the session is a new one whose file has
 * never existed. The list's custom-art sidecar is re-filed in the same step, so
 * the ids the session freed never carry their art onto the cards that take them.
 */
export async function persistFlatListSession<E extends NamedFlatListEntry>(
  session: FlatListSession<E>,
  ctx: CardSessionContext,
): Promise<void> {
  await fs.mkdir(path.dirname(session.filePath), { recursive: true })
  await writeFileWithHash(
    directFiles,
    session.filePath,
    session.serialize(session.title, session.entries, session.sectionOrder, session.frontMatter),
  )
  const refs = await commitSessionArt(session.filePath, session.art)
  warnUnreconciledArt(refs.art)
  adoptCover(session, refs.image)
  // Categories are keyed by card name, so the save's own entries are the
  // surviving-name set: a name the session removed loses its entry here.
  warnUnreconciledCategories(
    await commitSessionCategories(
      session.filePath,
      session.categories,
      ctx,
      flatListCardNames(session),
    ),
  )
  // Last, so a save that failed partway is still a pending one.
  session.dirty = false
}

/** Take over a cover the save re-pointed on disk, or the next save would write the old one back. */
function adoptCover<E extends FlatListEntry>(
  session: FlatListSession<E>,
  cover: ListImageReconcileFileResult,
): void {
  if (!cover.ok || !cover.changed) return
  const { image: _, ...data } = session.frontMatter?.data ?? {}
  if (cover.image !== null) data.image = serializeListImageRef(cover.image)
  const raw = dumpFrontMatterBlock(data)
  session.frontMatter = raw === undefined ? undefined : { raw, data }
}

/**
 * The two list-level category rows' dependencies for a flat-list session. Both
 * flat strategies hand over the identical trio, so the literal is written once.
 */
export function flatListCategoryDeps<E extends FlatListEntry>(
  session: FlatListSession<E>,
): CategoryMenuDeps {
  return {
    filePath: session.filePath,
    categories: session.categories,
    markDirty: () => {
      session.dirty = true
    },
  }
}

// ── Shared strategy operations ──────────────────────────────────────

/** Everything needed to render and re-add the last added entry. */
export type LastAddSnapshot = { options: AddRemoveOptions; note?: string }

/** Mutable holder for the last added entry's snapshot, owned by each strategy. */
export type LastAddState = { snapshot: LastAddSnapshot | null }

/** How to report the price of a fresh add: the cheapest printing, or a specific one. */
export type PriceDisplay = { kind: 'cheapest' } | { kind: 'specific'; printing: ScryfallCard }

/** The printing fields of an add, before the session fills in the card ID and section. */
export type FlatListPrintingOptions = Omit<AddRemoveOptions, 'cardId' | 'section'>

/** Ties a flat-list session to its strategy-local snapshot state and line renderer. */
export type FlatListStrategyContext<E extends FlatListEntry> = {
  session: FlatListSession<E>
  state: LastAddState
  /** Render a freshly-added card's canonical line from its add snapshot (pre-persistence). */
  renderLine: (name: string, snapshot: LastAddSnapshot, cardId: number) => string
  /** Render an already-persisted entry as its canonical line, for the discard picker. */
  renderEntry: (entry: E) => string
  /** Card ids added this session, in add order (drives the undo/discard menu). */
  sessionAdds: number[]
  /** Linear undo stack for edit-mode operations, oldest first. */
  editUndo: EditUndoEntry[]
  /**
   * The list's current default labels (see {@link flatListDefaultLabels}): what
   * an entry without an override inherits, what a move out of the list carries
   * for it, and what a move arriving here is measured against.
   */
  listLabels: () => CardLabel[] | undefined
  /**
   * Session-start snapshots of entries touched in edit mode, keyed by card id.
   * Used so an entry edited back to its original state drops out of the
   * changelog entirely (the consolidate* "latest wins" comparisons).
   */
  readonly originals: Map<number, E>
  /** Removed entries' snapshots, held by the undo entry that restores them. Never reassigned. */
  readonly departedOriginals: WeakMap<EditUndoEntry, E>
}

/**
 * Reset the per-session tracking after a mid-session save: everything so far is
 * committed to disk and the changelog, so the undo/discard menus must not be
 * able to claw it back, and edit consolidation baselines restart from the saved state.
 */
export function resetFlatListSessionTracking<E extends FlatListEntry>(
  list: FlatListStrategyContext<E>,
): void {
  list.sessionAdds = []
  list.editUndo = []
  list.originals.clear()
  list.state.snapshot = null
}

/**
 * The shared add/edit tail of a flat-list card entry, once the command-specific
 * prompts have resolved the printing details. A fresh add appends a new entry
 * (and reports its price); an edit re-targets the just-added entry by card ID
 * and updates its changelog event in place so the log shows the final state.
 */
export async function applyFlatListCardEntry<E extends FlatListEntry>(
  list: FlatListStrategyContext<E>,
  ctx: CardSessionContext,
  cardName: string,
  printingOptions: FlatListPrintingOptions,
  isEditing: boolean,
  price: PriceDisplay,
): Promise<void> {
  const { session, state } = list
  // When editing, preserve the card's existing ID. Only allocate a new one for a fresh add.
  const cardId: number =
    isEditing && ctx.lastAdded?.cardId !== undefined
      ? ctx.lastAdded.cardId
      : allocateId(session.pool)
  const options: AddRemoveOptions = {
    ...printingOptions,
    cardId,
    section: flatListTargetSection(session),
  }
  // The changelog records the entry's final state as an add in both flows.
  const addEvent = createAddChange(cardName, options)

  if (isEditing && ctx.lastAdded) {
    applyFlatListChange(
      session,
      createSetPrintingChange(cardName, {
        set: options.set,
        collectorNumber: options.collectorNumber,
        finish: options.finish,
        condition: options.condition,
        // Explicit, `en` included: an absent language would leave the previous
        // add's token alone, but an edit replaces the entry's options wholesale.
        language: options.language ?? 'en',
        cardId,
      }),
    )
    ctx.lastChangeIndex = trackEdit(ctx.sessionChanges, ctx.lastChangeIndex, addEvent, true)
    state.snapshot = { options, note: state.snapshot?.note }
    ctx.lastAdded = { name: cardName, hasNote: ctx.lastAdded.hasNote, cardId }
    console.log(
      t('cli.edit.editedLine', { line: list.renderLine(cardName, state.snapshot, cardId) }),
    )
  } else {
    applyFlatListChange(session, addEvent)
    ctx.lastChangeIndex = trackAdd(ctx.sessionChanges, addEvent)
    list.sessionAdds.push(cardId)
    state.snapshot = { options }
    ctx.lastAdded = { name: cardName, hasNote: false, cardId }
    console.log(
      t('cli.edit.addedLine', { line: list.renderLine(cardName, state.snapshot, cardId) }),
    )
    if (price.kind === 'cheapest') {
      const printings = await getCardPrintings(cardName)
      const currency = getDefaultPriceCurrency()
      console.log(
        formatCheapestPrintingDisplay(findCheapestPrinting(printings, currency), currency),
      )
    } else {
      console.log(
        formatSpecificPrintingPrice(price.printing, options.finish, getDefaultPriceCurrency()),
      )
    }
  }
  ctx.lastAddedCount = 1
}

/**
 * Add another copy of the last added entry: a new entry with a fresh card ID and
 * an otherwise identical line, including the previous entry's note.
 */
export async function addAnotherFlatListCopy<E extends FlatListEntry>(
  list: FlatListStrategyContext<E>,
  ctx: CardSessionContext,
): Promise<void> {
  const { session, state } = list
  if (!ctx.lastAdded || !state.snapshot) return
  const cardId = allocateId(session.pool)
  applyFlatListChange(
    session,
    createAddChange(ctx.lastAdded.name, { ...state.snapshot.options, cardId }),
  )
  list.sessionAdds.push(cardId)
  const newIdx = trackAnotherCopy(ctx.sessionChanges, ctx.lastChangeIndex, cardId)
  if (newIdx !== null) ctx.lastChangeIndex = newIdx
  // Copies inherit the previous entry's note, mirroring the rest of its line.
  if (state.snapshot.note) {
    const noteChange = createSetNoteChange(ctx.lastAdded.name, {
      note: state.snapshot.note,
      cardId,
    })
    applyFlatListChange(session, noteChange)
    ctx.sessionChanges.push(noteChange)
  }
  ctx.lastAddedCount++
  ctx.lastAdded = { ...ctx.lastAdded, cardId }
  console.log(
    t('cli.edit.addedLineTotal', {
      line: list.renderLine(ctx.lastAdded.name, state.snapshot, cardId),
      count: ctx.lastAddedCount,
    }),
  )
}

/**
 * A flat-list entry carries a card name (both collection and wanted entries do).
 * The discard picker renders it, and the categories sidecar is keyed by it.
 */
type NamedFlatListEntry = FlatListEntry & { name: string }

// ── Discarding session adds ─────────────────────────────────────────

/**
 * The cards added this session, in add order, rendered for the discard picker.
 * Indices align 1:1 with {@link FlatListStrategyContext.sessionAdds} so the engine
 * can pass a chosen index straight back to {@link discardFlatListAdd}.
 */
export function listFlatListSessionAdds<E extends NamedFlatListEntry>(
  list: FlatListStrategyContext<E>,
): SessionAddItem[] {
  return list.sessionAdds.map((cardId) => {
    const entry = list.session.entries.find((e) => e.cardId === cardId)
    return entry
      ? { label: list.renderEntry(entry), name: entry.name, cardId }
      : { label: t('cli.edit.removedPlaceholder', { id: cardId }), name: `&${cardId}` }
  })
}

/**
 * Discard the session add at `index` (into {@link listFlatListSessionAdds}): remove
 * its entry, drop its changelog events, and re-pack the surviving session ids so they
 * stay dense and in add order (the highest session id returns to the pool). An id an
 * earlier entry left this session is outside that ({@link repackableIds}): nothing moves
 * onto it, and discarding its holder frees that id. Pre-existing (non-session) entries
 * and their ids are never touched.
 * Returns false when `index` names no discardable add.
 */
export function discardFlatListAdd<E extends NamedFlatListEntry>(
  list: FlatListStrategyContext<E>,
  ctx: CardSessionContext,
  index: number,
): boolean {
  const { session } = list
  const targetId = list.sessionAdds[index]
  if (targetId === undefined) return false
  const entry = session.entries.find((e) => e.cardId === targetId)
  if (!entry) return false

  // Remove the discarded entry and forget its changelog events.
  session.entries = session.apply(
    session.entries,
    createRemoveChange(entry.name, { cardId: targetId }),
  )
  session.dirty = true
  // A `set-categories` names no `&N` and stays, as after a removal.
  const own = currentLineEventIds(ctx.sessionChanges, targetId)
  ctx.sessionChanges = ctx.sessionChanges.filter((c) => !own.has(c.id))

  // Re-pack: survivors take the smallest of the session ids in add order; the top frees up.
  // An id an earlier line left stays out of it, and is freed itself when discarded.
  const survivorIds = list.sessionAdds.filter((_, i) => i !== index)
  const repackable = repackableIds(list.sessionAdds, ctx.sessionChanges)
  const { remap, releasedId } = repackSessionIds(
    repackable,
    repackableIds(survivorIds, ctx.sessionChanges),
  )
  for (const e of session.entries) {
    if (e.cardId !== undefined && remap.has(e.cardId)) e.cardId = remap.get(e.cardId)!
  }
  for (const c of ctx.sessionChanges) {
    if ('cardId' in c && c.cardId !== undefined && remap.has(c.cardId)) {
      c.cardId = remap.get(c.cardId)!
    }
  }
  list.sessionAdds = survivorIds.map((id) => remap.get(id) ?? id)
  releaseId(session.pool, repackable.includes(targetId) ? releasedId : targetId)
  // So do the edit snapshots: an add that takes a freed id must not inherit one.
  remapOriginals(list.originals, remap, targetId)
  // Pending custom art is keyed by the same ids, so it follows the re-pack —
  // otherwise art staged for a card added this session would land on whichever
  // card inherited its number.
  noteArtRepack(session.art, remap, targetId)

  // The re-pack may have renumbered ids that pending edit-undo entries reference,
  // so the edit history can no longer be replayed safely. Dropping it is the
  // conservative move; the discarded card's own edit events were filtered above.
  if (list.editUndo.length > 0) {
    list.editUndo = []
    console.log(t('cli.edit.undoHistoryCleared'))
  }

  // The discarded card may have been the "last added"; reset so the copy/edit
  // shortcuts don't point at a stale entry until the next add.
  ctx.lastAdded = null
  ctx.lastChangeIndex = null
  ctx.lastAddedCount = 0
  list.state.snapshot = null
  console.log(t('cli.edit.discardedCard', { name: entry.name }))
  return true
}
