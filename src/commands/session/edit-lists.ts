import * as fs from 'node:fs/promises'
import path from 'node:path'
import { newDeckSections, type DeckFormatKey } from '../../list/deck-format'
import type { MessageKey } from '../../i18n/messages/en'
import { t } from '../../i18n/t'
import type { ListType } from '../../list/list-type'
import { isListMarkdownFile } from '../../list/list-file-name'
import { dirForType, normalizeListName } from '../../list/resolve-list'
import type { DeckData } from '../../list/deck'
import {
  createCardSessionContext,
  type CardSessionContext,
  type CardSessionStrategy,
  type MoveArrival,
  type SessionChangeEditAction,
  type SessionChangeItem,
} from './strategy'
import { hasPendingSave, stageCardSession } from './loop'
import {
  mirrorMoveTo,
  sameListRef,
  type ListRef,
  type MoveFromChange,
} from '../../changes/change-event'
import {
  prepareOutgoingMoves,
  type OutgoingMoveBatch,
  type OutgoingMovesResult,
  type PreparedOutgoingMoves,
} from '../../list/move-prepare'
import { getErrorMessage } from '../../util/errors'
import { createCardArtCache } from '../../list/card-art'
import { type MoveTargetsProvider } from './edit-move'
import { createCollectionStrategy } from './collection-strategy'
import { createDeckStrategy } from './deck-strategy'
import { listExistingDecks, loadDeck } from '../../list/deck-io'
import type { SessionConfig } from './config'
import { newDeckFrontMatter } from '../../list/deck-file'
import {
  loadCollectionSession,
  loadWantedSession,
  newCollectionSession,
  newWantedSession,
} from './flat-list-session'
import { warnUnreconciledArt } from './art'
import { createWantedStrategy } from './wanted-strategy'
import { saveDraftRetrying } from '../../save/draft'
import { diskFiles, type ListFiles, type ReadFiles } from '../../save/files'
import { sameFileContent } from '../../changes/content-hash'
import { ask } from '../../cli/prompts'
import { backUpFiles } from '../../util/safekeeping'
import { workspaceRelative } from '../../config/base-dir'
import {
  NO_FILES,
  restoredPaths,
  restoreList,
  sameSnapshot,
  snapshotList,
  type ListSnapshot,
} from './outside-edits'

/**
 * The list inventory shared by the unified `edit` command and its multi-list
 * modes: enumerating every list on disk, and opening one into a live editing
 * session. Sessions are kept open (with their unsaved changes) for as long as
 * the editor runs, so edits can span several lists before a single save.
 */

/** One list offered in the unified selection menu. `name` is its display name. */
export type UnifiedListRef = { type: ListType; name: string; file: string }

/** An opened list's live editing state, kept while the user is in other lists. */
export type OpenList = {
  ref: UnifiedListRef
  strategy: CardSessionStrategy
  ctx: CardSessionContext
  /**
   * Whether the list was created this session and its file does not exist yet.
   * Turns false on the first save that writes it. Such a list starts out
   * unsaved, so exiting without saving discards the creation along with
   * everything else.
   */
  isNew: () => boolean
  /** The list's files as this session last read or wrote them. */
  snapshot: ListSnapshot
}

/**
 * The list created *earlier in this session* that a new `name` would fold onto,
 * if any — the in-session twin of `listNameCollision`.
 *
 * A list created in the editor exists in memory until the session is saved, so
 * the on-disk check cannot see it. Without this, two lists created in one
 * session whose names fold together would both be written on save, leaving the
 * pair mutually unaddressable by every name-resolving command — the very trap
 * the creation refusal exists to prevent.
 */
export function pendingListCollision(
  open: Iterable<OpenList>,
  type: ListType,
  name: string,
): OpenList | undefined {
  const normalized = normalizeListName(name)
  for (const list of open) {
    if (!list.isNew() || list.ref.type !== type) continue
    if (normalizeListName(list.ref.name) === normalized) return list
  }
  return undefined
}

/**
 * The create-new menu items, shared by the selection menu and the add-target
 * prompt. Message keys rather than rendered rows — this table is evaluated once
 * at module load. The `➕` marker is layout, not wording, so it stays here.
 */
const NEW_LIST_TITLES = {
  deck: 'domain.newList.deck',
  collection: 'domain.newList.collection',
  wanted: 'domain.newList.wanted',
} as const satisfies Record<ListType, MessageKey>

/** The create-new menu row for a list type, in the active UI locale. */
export function newListTitle(type: ListType): string {
  return `➕ ${t(NEW_LIST_TITLES[type])}`
}

/** List the `.md` files in a flat-list directory (excluding change files), as bare names. */
async function listMarkdownNames(dir: string): Promise<string[]> {
  await fs.mkdir(dir, { recursive: true })
  const files = await fs.readdir(dir)
  return files.filter(isListMarkdownFile).map((f) => f.replace('.md', ''))
}

/** Enumerate every list on disk for the selection menu (decks by display name). */
export async function collectListRefs(): Promise<UnifiedListRef[]> {
  const decks = await listExistingDecks()
  const collections = await listMarkdownNames(dirForType('collection'))
  const wanted = await listMarkdownNames(dirForType('wanted'))
  return [
    ...decks.map((d): UnifiedListRef => ({ type: 'deck', name: d.name, file: d.file })),
    ...collections.map((name): UnifiedListRef => ({
      type: 'collection',
      name,
      file: path.join(dirForType('collection'), `${name}.md`),
    })),
    ...wanted.map((name): UnifiedListRef => ({
      type: 'wanted',
      name,
      file: path.join(dirForType('wanted'), `${name}.md`),
    })),
  ]
}

/** Load a list into a fresh session and build its type-specific strategy. */
export async function openListSession(
  ref: UnifiedListRef,
  sessionConfig: SessionConfig,
  excludeDigitalOnly: boolean,
  moveTargets?: MoveTargetsProvider,
): Promise<OpenList> {
  while (true) {
    const snapshot = await snapshotList(diskFiles, ref.file)
    const list = await loadListSession(
      ref,
      snapshot,
      sessionConfig,
      excludeDigitalOnly,
      moveTargets,
    )
    // Read twice, so make sure both reads saw the same list.
    if ((await diskFiles.read(ref.file)) === snapshot.text) return list
  }
}

async function loadListSession(
  ref: UnifiedListRef,
  snapshot: ListSnapshot,
  sessionConfig: SessionConfig,
  excludeDigitalOnly: boolean,
  moveTargets?: MoveTargetsProvider,
): Promise<OpenList> {
  const ctx = createCardSessionContext()
  if (ref.type === 'deck') {
    const loaded = await loadDeck(ref.file)
    return {
      ref,
      ctx,
      isNew: () => false,
      snapshot,
      strategy: createDeckStrategy({
        deckFile: ref.file,
        deckName: ref.name,
        initialDeck: loaded.deck,
        frontMatter: loaded.frontMatter,
        sessionConfig,
        excludeDigitalOnly,
        moveTargets,
      }),
    }
  }
  if (ref.type === 'collection') {
    const session = await loadCollectionSession(ref.file)
    return {
      ref,
      ctx,
      isNew: () => false,
      snapshot,
      strategy: createCollectionStrategy(
        session,
        sessionConfig,
        ref.name,
        excludeDigitalOnly,
        moveTargets,
      ),
    }
  }
  const session = await loadWantedSession(ref.file)
  return {
    ref,
    ctx,
    isNew: () => false,
    snapshot,
    strategy: createWantedStrategy(
      session,
      sessionConfig,
      ref.name,
      excludeDigitalOnly,
      moveTargets,
    ),
  }
}

/** A wrapped strategy plus the flag telling whether its list is still uncreated. */
export type TrackedCreation = { strategy: CardSessionStrategy; isNew: () => boolean }

/**
 * Wrap a not-yet-created list's strategy so the creation itself shows up as a
 * session change, ahead of any card change made to the list. Discarding it takes
 * the whole list back out of the session (`onDiscard`); saving commits it, and
 * the entry disappears. The creation cannot be discarded while the list still
 * has card changes of its own — those must be discarded first, so the entry can
 * never strand changes that no longer have a list to belong to. It is likewise
 * blocked while another open list holds a pending move *into* this one
 * (`inboundMoves`): dropping the list would leave that move with nowhere to
 * deliver, failing the source list's save later.
 */
export function trackListCreation(
  inner: CardSessionStrategy,
  ref: UnifiedListRef,
  onDiscard: () => void,
  inboundMoves: () => number = () => 0,
): TrackedCreation {
  let isNew = true
  let discarded = false
  const creationLabel = t('cli.edit.creationChange', { type: ref.type })

  const strategy: CardSessionStrategy = {
    ...inner,
    discarded: () => discarded,
    sessionSaved: () => {
      inner.sessionSaved()
      // The list is on disk now, so its creation is no longer pending.
      isNew = false
    },
    listSessionChanges: (): SessionChangeItem[] => {
      if (discarded) return []
      const changes = inner.listSessionChanges()
      if (!isNew) return changes
      const inbound = inboundMoves()
      const blocked =
        changes.length > 0
          ? t('cli.edit.discardCardChangesFirst', {
              type: ref.type,
              changes: t('cli.edit.cardChangeCount', { count: changes.length }),
            })
          : inbound > 0
            ? t('cli.edit.discardInboundMovesFirst', {
                type: ref.type,
                moves: t('cli.edit.pendingMoveCount', { count: inbound }),
              })
            : undefined
      // The creation is not a card change, so there is nothing on it to edit.
      return [{ label: creationLabel, blocked, editable: false }, ...changes]
    },
    editSessionChange: async (
      ctx: CardSessionContext,
      index: number,
      action: SessionChangeEditAction,
    ): Promise<void> => {
      // Index 0 is the creation row while the list is still pending; the card
      // changes it leads are the inner strategy's, shifted by one.
      if (!isNew) return inner.editSessionChange(ctx, index, action)
      if (index > 0) return inner.editSessionChange(ctx, index - 1, action)
    },
    discardSessionChange: async (ctx: CardSessionContext, index: number): Promise<void> => {
      if (!isNew) return inner.discardSessionChange(ctx, index)
      if (index > 0) return inner.discardSessionChange(ctx, index - 1)
      // The engine blocks this in the picker; enforce it here too, so the list
      // can never be dropped out from under card changes that belong to it —
      // or out from under another list's pending move into it.
      if (inner.listSessionChanges().length > 0 || inboundMoves() > 0) return
      discarded = true
      onDiscard()
      console.log(t('cli.edit.discardedList', { type: ref.type, name: ref.name }))
    },
  }
  return { strategy, isNew: () => isNew }
}

/**
 * Build a session for a list that does not exist on disk. Nothing is written:
 * the session starts unsaved, so the list's file (and its changelog) appear only
 * when the editor is saved, and never if the session is discarded. `onDiscard`
 * removes the list from the editor when its creation is taken back.
 */
export function newListSession(
  ref: UnifiedListRef,
  format: DeckFormatKey | null,
  sessionConfig: SessionConfig,
  excludeDigitalOnly: boolean,
  onDiscard: () => void,
  moveTargets?: MoveTargetsProvider,
  inboundMoves?: () => number,
): OpenList {
  const inner = newListStrategy(ref, format, sessionConfig, excludeDigitalOnly, moveTargets)
  const { strategy, isNew } = trackListCreation(inner, ref, onDiscard, inboundMoves)
  return { ref, ctx: createCardSessionContext(), strategy, isNew, snapshot: NO_FILES }
}

/** The type-specific strategy for a list with no file yet: an empty in-memory model. */
function newListStrategy(
  ref: UnifiedListRef,
  format: DeckFormatKey | null,
  sessionConfig: SessionConfig,
  excludeDigitalOnly: boolean,
  moveTargets?: MoveTargetsProvider,
): CardSessionStrategy {
  if (ref.type === 'deck') {
    // `format` is always given for a deck (the caller prompts for it), but fall
    // back rather than write a deck with no format at all.
    const deckFormat: DeckFormatKey = format ?? 'commander'
    const initialDeck: DeckData = {
      name: ref.name,
      format: deckFormat,
      sections: newDeckSections(deckFormat),
    }
    return createDeckStrategy({
      deckFile: ref.file,
      deckName: ref.name,
      initialDeck,
      frontMatter: newDeckFrontMatter(deckFormat),
      sessionConfig,
      excludeDigitalOnly,
      initiallyDirty: true,
      moveTargets,
    })
  }
  if (ref.type === 'collection') {
    const session = newCollectionSession(ref.file, ref.name)
    return createCollectionStrategy(
      session,
      sessionConfig,
      ref.name,
      excludeDigitalOnly,
      moveTargets,
    )
  }
  const session = newWantedSession(ref.file, ref.name)
  return createWantedStrategy(session, sessionConfig, ref.name, excludeDigitalOnly, moveTargets)
}

/** Whether an open list has anything unsaved. */
export function hasUnsavedChanges(open: OpenList): boolean {
  return hasPendingSave(open.strategy, open.ctx)
}

/** One list's pending moves, split by whether their destination is open in the editor. */
type PendingMoveCommit = {
  source: OpenList
  sourceRef: ListRef
  /** Moves whose destination is not open. */
  offline: MoveFromChange[]
  /** Moves whose destination is an open session, which lands them itself. */
  openDest: OpenDestMove[]
}

/** A pending move headed for a list that is open in the editor. */
type OpenDestMove = { dest: OpenList; move: MoveFromChange }

/** Split a list's pending move-from events by destination. Mutates nothing. */
function planMoveCommit(source: OpenList, everyOpen: OpenList[]): PendingMoveCommit {
  const plan: PendingMoveCommit = {
    source,
    sourceRef: { type: source.ref.type, name: source.ref.name },
    offline: [],
    openDest: [],
  }
  for (const change of source.ctx.sessionChanges) {
    if (change.action !== 'move-from') continue
    const dest = everyOpen.find((other) => other !== source && sameListRef(other.ref, change.to))
    if (dest) plan.openDest.push({ dest, move: change })
    else plan.offline.push(change)
  }
  return plan
}

/** An open list in a save, with the cards the save delivers to it. */
type SavedList = { list: OpenList; arrivals: MoveArrival[] }

/** Why a save of moved cards was refused, worded for the user. */
class MoveDeliveryError extends Error {}

/** A list of the save whose file is not as its session last saw it. */
type OutsideEdit = { list: OpenList; onDisk: ListSnapshot }

/** Files a save would overwrite that something else changed while they were open. */
class OutsideEditsError extends Error {
  constructor(readonly edits: OutsideEdit[]) {
    super()
  }
}

/** The versions on disk the user agreed to replace. */
type Replaceable = Map<OpenList, ListSnapshot>

/** The lists of a save that something else changed, less those the user has agreed to replace. */
async function findOutsideEdits(
  files: ReadFiles,
  lists: readonly OpenList[],
  replaceable: Replaceable,
): Promise<OutsideEdit[]> {
  const edits: OutsideEdit[] = []
  for (const list of lists) {
    if (sameText(await files.read(list.ref.file), list.snapshot.text)) {
      // Changed back since it was asked about: there is nothing to replace now.
      replaceable.delete(list)
      continue
    }
    const onDisk = await snapshotList(files, list.ref.file)
    // The answer was about the version backed up then, and no later one.
    const agreed = replaceable.get(list)
    if (agreed !== undefined && sameSnapshot(agreed, onDisk)) continue
    edits.push({ list, onDisk })
  }
  return edits
}

function sameText(a: string | null, b: string | null): boolean {
  return a === b || (a !== null && b !== null && sameFileContent(a, b))
}

/** Ask about each changed list, and keep a copy of what the save replaces. False to not save. */
async function agreeToReplace(
  edits: readonly OutsideEdit[],
  replaceable: Replaceable,
): Promise<boolean> {
  for (const { list } of edits) {
    const choice = await ask<'replace' | 'cancel'>({
      type: 'select',
      message: t('cli.edit.changedOnDisk', { name: list.ref.name }),
      subject: 'cli.prompt.subject.replaceChangedList',
      choices: [
        { title: `← ${t('cli.menu.cancelKeepEditing')}`, value: 'cancel' },
        { title: `💾 ${t('cli.edit.replaceChanged')}`, value: 'replace' },
      ],
    })
    if (choice !== 'replace') return false
  }
  for (const { list, onDisk } of edits) {
    // What is copied may be newer than `onDisk`; the next look then asks again.
    const folder = await backUpFiles(restoredPaths(list.ref.file), 'edit-replaced')
    if (folder !== null) {
      console.log(t('cli.edit.replacedBackup', { folder: workspaceRelative(folder) }))
    }
    replaceable.set(list, onDisk)
  }
  return true
}

/**
 * Save one open list together with every list its pending cross-list moves
 * involve, in one commit: a saved `move-from` is never missing its `move-to` half.
 *
 * - A destination that is *not* open in the editor is written through
 *   {@link prepareOutgoingMoves}, exactly as an admin-editor save does.
 * - A destination that *is* open lands the card through its own session and is
 *   saved in the same commit, any unrelated pending changes it carried included. A
 *   receiving list's *own* pending moves are saved too, so a chain (A→B while B→C)
 *   or a swap resolves fully.
 *
 * Returns false when the save could not be made (a deleted destination, a
 * printing-less card headed into a collection, a write that failed). Every file
 * and every session is then as it was, so the save can be tried again.
 *
 * A list whose file something else changed since it was opened is only saved over
 * once the user agrees; declining returns false too.
 */
export async function saveOpenList(
  open: OpenList,
  allOpen: () => Iterable<OpenList>,
): Promise<boolean> {
  const everyOpen = [...allOpen()]

  // An arrival only ever adds move-to events, never new move-from ones, so the
  // lists involved are known before any is delivered.
  const lists: OpenList[] = [open]
  const plans: PendingMoveCommit[] = []
  for (const list of lists) {
    const plan = planMoveCommit(list, everyOpen)
    plans.push(plan)
    for (const { dest } of plan.openDest) {
      if (!lists.includes(dest)) lists.push(dest)
    }
  }

  const replaceable: Replaceable = new Map()
  try {
    while (true) {
      try {
        const committed = await saveDraftRetrying((files) =>
          stageLists(files, lists, plans, replaceable),
        )
        committed()
        return true
      } catch (error) {
        if (!(error instanceof OutsideEditsError)) throw error
        if (!(await agreeToReplace(error.edits, replaceable))) {
          console.log(t('cli.edit.notSaved', { name: open.ref.name }))
          return false
        }
      }
    }
  } catch (error) {
    const failure = { name: open.ref.name, error: getErrorMessage(error) }
    console.error(
      error instanceof MoveDeliveryError
        ? t('cli.edit.moveCommitFailed', failure)
        : t('cli.edit.saveFailed', failure),
    )
    return false
  }
}

/** Write every list of a save, and the closed lists it moves cards to, to its files. */
async function stageLists(
  files: ListFiles,
  lists: readonly OpenList[],
  plans: readonly PendingMoveCommit[],
  replaceable: Replaceable,
): Promise<() => void> {
  const edits = await findOutsideEdits(files, lists, replaceable)
  if (edits.length > 0) throw new OutsideEditsError(edits)
  for (const list of lists) {
    if (replaceable.has(list)) await restoreList(files, list.ref.file, list.snapshot)
  }

  // First, while the sidecars still hold what the departing cards wore.
  const deliveries = await planDeliveries(files, lists, plans)
  const closed = await stageClosedDestinations(files, plans)

  const committed: (() => void)[] = []
  // Destinations before their sources, the list being saved last.
  for (const { list, arrivals } of [...deliveries].reverse()) {
    const { strategy, ctx, ref } = list
    const done = await stageCardSession(files, strategy, ctx, arrivals)
    const snapshot = await snapshotList(files, ref.file)
    committed.push(() => {
      list.snapshot = snapshot
      if (list !== lists[0]) console.log(t('cli.edit.savedMoveDest', { name: ref.name }))
      done()
    })
  }
  return () => {
    // The lines landed even where a closed destination's sidecar could not be
    // re-filed; the art its cards were carrying did not, so that is said.
    for (const failure of closed.artFailures) warnUnreconciledArt(failure)
    for (const done of committed) done()
  }
}

/** Each list of a save with the cards the others deliver to it. */
async function planDeliveries(
  files: ReadFiles,
  lists: readonly OpenList[],
  plans: readonly PendingMoveCommit[],
): Promise<SavedList[]> {
  const saved = lists.map((list): SavedList => ({ list, arrivals: [] }))
  // Keyed by file path, so a list whose display name differs from its slug still
  // finds its art.
  const sourceArt = createCardArtCache(files)
  for (const { source, sourceRef, openDest } of plans) {
    for (const { dest, move } of openDest) {
      if (move.to.type === 'collection' && (!move.set || !move.collectorNumber)) {
        throw new MoveDeliveryError(
          t('domain.changes.collectionPrinting.add', { name: move.cardName }),
        )
      }
      const known = source.strategy.movedArt(move)
      const art = known ? known.worn : await sourceArt.worn(source.ref.file, move.cardId)
      const change = mirrorMoveTo(move, sourceRef)
      saved.find(({ list }) => list === dest)?.arrivals.push({ change, art })
    }
  }
  return saved
}

/** Deliver the moves whose destination is not open in the editor. */
async function stageClosedDestinations(
  files: ListFiles,
  plans: readonly PendingMoveCommit[],
): Promise<OutgoingMovesResult> {
  // One staging across every source, so two of them moving into the same closed
  // list stack on one loaded copy of its file.
  const batches = plans.map(({ source, sourceRef, offline }): OutgoingMoveBatch => ({
    sourceRef,
    sourceFile: source.ref.file,
    changes: offline,
    movedArt: source.strategy.movedArt,
  }))
  let prepared: PreparedOutgoingMoves
  try {
    prepared = await prepareOutgoingMoves(files, batches)
  } catch (error) {
    throw new MoveDeliveryError(getErrorMessage(error))
  }
  return prepared.commit()
}
