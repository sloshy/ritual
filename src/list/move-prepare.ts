/**
 * The other side of an editor save's cross-list moves: the lists a save's
 * `move-from`/`move-to` changes touch without saving them, staged in memory
 * and written on commit. Shared by the admin save routes and the CLI editor's
 * multi-list save; the virtual-state engine behind `ritual move` is
 * `move-commit.ts`.
 */

import { combineWrittenDecks } from './deck-combine-file'
import { appendChangelog } from '../changes/changelog-writer'
import {
  createAddChange,
  mirrorMoveFrom,
  mirrorMoveTo,
  movedCopyOf,
  printingOptionsFrom,
  type AddChange,
  type ChangeEvent,
  type ListRef,
  type DepartingLine,
  type MovedCopyPayload,
  type MoveFromChange,
  type MoveToChange,
  type PrintingTuple,
} from '../changes/change-event'
import type { WornArt } from '../changes/deck-changes'
import {
  createCardArtCache,
  type CardArtMap,
  type CardArtReconcileFailure,
  type CardArtRef,
} from './card-art'
import { artReconcileFor, commitArtReconciles, type ArtReconcile } from './move-commit'
import { loadAllLists, type ListEntry } from './list-info'
import { carriedLabels } from '../card/card-labels'
import type { ListType } from './list-type'
import { listRefMessage } from '../changes/change-message'
import { syncMessage, SyncMessageError } from '../sync/message'
import {
  adoptedCardId,
  applyAddToStaged,
  applyRemoveIncomingFromStaged,
  commitStagedCategoryPrunes,
  loadStagedOrThrow,
  stagedCardIds,
  stagedDefaultLabels,
  writeStagedFiles,
  type ArrivingCopy,
  type StagedFile,
} from './move-staging'
import { replayLineCopies, type LineQuantities } from '../changes/line-copies'
import type { ListFiles } from '../save/files'

/** The list a save is writing, as its cross-list moves know it. */
type SavedList = {
  ref: ListRef
  file: string
  holders: LineHolders
  /** {@link MoveBatch.movedArt}. */
  movedArt?: MoveBatch['movedArt']
}

/**
 * The custom art a departing copy wore as the save's caller knows it, `undefined`
 * inside meaning none. Wrapped, so "wore nothing" and "ask the sidecar" differ.
 */
export type MovedArt = { worn: CardArtRef | undefined }

/**
 * A move-from event paired with the list it leaves — the ref its move-to
 * changelog line records — and that list's file, the key its custom art is
 * read under.
 */
type Outgoing = { move: MoveFromChange; source: SavedList }

/**
 * A move-to event paired with the list it arrives in — the ref its move-from
 * changelog line records on the source — and that list's file, where the
 * departed copy's art is re-filed.
 */
type Incoming = {
  /** The event's place among its save's changes. */
  index: number
  move: MoveToChange
  dest: SavedList
}

/**
 * One list a save's moves touch without saving it: the copies arriving
 * (`outgoing` from the saved lists' point of view) and leaving (`incoming`).
 * One staged copy per file, whichever direction — a swap touches the same
 * other list from both sides, and two stagings would clobber each other's
 * write.
 */
type OtherList = { listEntry: ListEntry; outgoing: Outgoing[]; incoming: Incoming[] }

/** An {@link OtherList} loaded into memory, ready for its moves to be applied. */
type StagedOther = OtherList & { file: StagedFile }

/**
 * A removal applied in memory: the source line as it left, read as a
 * {@link DepartingLine} — its labels already the copy's carried labels (the
 * line's override applied to the source list's default) — plus the section it sat
 * in, where a replacement printing lands.
 */
type RemovedIncoming = Incoming & { line: DepartingLine & { section?: string } }

/** One source list's incoming removals, applied, plus the ids it still held afterwards. */
type IncomingStage = {
  removed: RemovedIncoming[]
  /**
   * The `&N` the file still carried once the removals were applied and
   * **before** the additions were: the adds allocate from the pool the
   * removals just fed, so an id read after them looks alive even when the
   * line that held it is gone.
   */
  surviving: Set<number>
}

/**
 * What a copy brings to the line a move adds: its printing tuple, the custom art
 * it wears in its source, and its move payload
 * (`MovedCopyPayload`). Each payload field is required-but-nullable on purpose, so every
 * caller says whether the copy had one — a caller that forgot one would
 * otherwise compile as "none".
 */
type MovedCopy = PrintingTuple & MovedCopyPayload & { art: WornArt }

/**
 * The {@link ArrivingCopy} `applyAddToStaged` consumes, from a printing tuple
 * the save carries: a move-from event (the copy leaving a saved list, whose
 * payload rides along exactly as `ritual move` carries it — tags unfiltered,
 * its carried labels landed against the destination on arrival) or an incoming
 * move's `replacement` (the printing its source gets back, standing in for the
 * departed line and so wearing that line's tags). The event's labels are
 * already the carried labels, so they ride as they are. The set code is
 * normalized here because this is where the event stops being an event and
 * becomes in-memory card state — admin clients may send uppercase codes in the
 * request body.
 */
function arrivingFrom(
  name: string,
  tuple: MovedCopy,
  sourceType: ListType | undefined,
): ArrivingCopy {
  const { tags, labels, note } = movedCopyOf(tuple)
  return {
    name,
    set: tuple.set?.toLowerCase(),
    collectorNumber: tuple.collectorNumber,
    finish: tuple.finish,
    condition: tuple.condition,
    language: tuple.language,
    tags,
    note,
    carriedLabels: labels,
    sourceType,
    art: tuple.art,
  }
}

/**
 * Who a save's changes put on an `&N`: the id of the `move-to` that brought the
 * card there, or `null` for a card added there, or nobody. An `&N` with no
 * holder still has the line the file had, if any.
 */
type LineHolder = string | null

/** The lines a save's changes started, for deciding whose art a number stands for. */
type LineHolders = {
  /** Per `move-from` change id: who held the line it left, when not the file's own line. */
  departing: Map<string, LineHolder>
  /** Per `&N`: who holds it once every change is applied, when not the file's own line. */
  final: Map<number, LineHolder>
}

/**
 * Replay a save's copies in order against the on-disk counts to tell the lines
 * it started from the ones that were there. A copy that merges onto a standing
 * line changes no holder, so the line keeps its own art (the rule
 * `adoptedCardId` states for the outgoing side); one landing on an emptied or
 * new `&N` holds it, and the sidecar's entry there is not its own.
 *
 * Without a baseline the copies on a line are unknown, so no departure is judged.
 */
function lineHolders(
  changes: readonly ChangeEvent[],
  baseline: LineQuantities | undefined,
): LineHolders {
  const departing = new Map<string, LineHolder>()
  const final = new Map<number, LineHolder>()
  if (baseline === undefined) return { departing, final }
  for (const { change, cardId, before, after } of replayLineCopies(changes, baseline, {
    unknownIdHolds: 0,
  })) {
    const holder = final.get(cardId)
    if (change.action === 'move-from' && holder !== undefined) departing.set(change.id, holder)
    if (after <= 0) final.set(cardId, null)
    else if (after > before && before <= 0) {
      final.set(cardId, change.action === 'move-to' ? change.id : null)
    }
  }
  return { departing, final }
}

/** What the other side of a save's moves reports back, beyond the files it wrote. */
export type MovesOutcome = {
  /**
   * Why a sidecar could not be re-filed, one raw reason per failure. The moved
   * cards' lines are in place; what did not happen is their art following
   * them, so this is reported to the caller rather than thrown — the
   * alternative is a move that looks clean while the art it was carrying was
   * quietly dropped.
   *
   * The reconcile's own refusal, not a rendered sentence: the admin save wraps
   * it in the response's wording (`unreconciledArtWarning`) and the CLI editor
   * prints its own (`warnUnreconciledArt`), so the phrasing belongs to whichever
   * surface is speaking.
   */
  artFailures: CardArtReconcileFailure[]
  /**
   * Stored card names whose categories entry this write pruned — a list lost
   * its last copy of that name, so the entry is pruned on this save. Reported
   * for the same reason `artFailures` is: it is an assignment the user made
   * that the move dropped, and every other save surface lists it
   * (`prunedCategories` on the save routes, `cli.session.categoriesPruned` in
   * the CLI editor).
   */
  prunedCategories: string[]
}

/**
 * What the other side of an editor save's moves produced: every file written
 * (list markdown + hash sidecars + changelogs + art sidecars), deduplicated for
 * git staging, the outcome notes, and the custom art arriving on each saved
 * list.
 */
export type CrossListMovesResult = MovesOutcome & {
  writtenFiles: string[]
  /**
   * Custom art that followed an incoming copy, keyed by the saved list's file
   * and then by the destination line's `&N`. Not written here: the saved
   * list's own save tail files it (`ListSaveTail.adoptedArt`), after the ids
   * its removals freed are dropped — so a copy arriving on an id this same
   * save drained keeps the arriving art rather than losing it to the drop.
   */
  adoptedArt: Map<string, CardArtMap>
}

/** {@link CrossListMovesResult} for one saved list, its own adopted art flattened out. */
export type ListMovesResult = MovesOutcome & { writtenFiles: string[]; adoptedArt: CardArtMap }

/** The outgoing-only result: nothing arrives on the saved list, so no art is adopted there. */
export type OutgoingMovesResult = MovesOutcome & { writtenFiles: string[] }

/**
 * One saved list's pending changes, with the ref its mirrored changelog
 * entries record on the other lists.
 *
 * `file` is the list's own file. Custom art is read from its sidecar, keyed by
 * path rather than resolved from `ref`: a list's display name is not the same
 * string on every surface — `loadAllLists` names a flat list by its `# Title`
 * H1, the CLI editor by its file slug — and a name lookup that missed would
 * silently carry no art while the source's own save dropped it, destroying the
 * reference instead of moving it.
 */
export type MoveBatch = {
  ref: ListRef
  file: string
  changes: readonly ChangeEvent[]
  /**
   * The saved list as it stands on disk, copies per `&N` — what tells an
   * incoming copy that merged onto a standing line (keeps that line's art)
   * from one that took an empty id (adopts the arriving art). Omitted by
   * callers whose batches carry no `move-to` (the CLI editor's outgoing path).
   */
  baseline?: LineQuantities
  /**
   * What a departing copy wore, for a caller holding art it has not saved yet
   * (the CLI editor). `undefined` for a copy leaves it to the list's sidecar.
   */
  movedArt?: (move: MoveFromChange) => MovedArt | undefined
}

/** A {@link MoveBatch} whose `move-from` changes alone are committed — the CLI editor's closed-destination path. */
export type OutgoingMoveBatch = {
  sourceRef: ListRef
  sourceFile: string
  changes: readonly ChangeEvent[]
  movedArt?: MoveBatch['movedArt']
}

/**
 * The other side of one or more lists' moves, validated and applied in memory
 * with nothing written yet. `commit` performs every write. Splitting the phases
 * lets a caller saving several lists at once (the editor's multi-list save)
 * stage every batch before the first byte lands, so a failure in any batch
 * aborts the whole save with no other list written.
 */
export type PreparedMoves = {
  /** WRITE phase: the other lists' files, their art, then one changelog entry per list. */
  commit: () => Promise<CrossListMovesResult>
}

/**
 * What a caller making several saves that name lines by `&N` (a change file's
 * import) shares between them. It has found the line each moved copy leaves: a copy
 * leaves the line its `sourceCardId` names, or the save is refused.
 */
export type SaveSeries = {
  /**
   * The decks written, the other side of a save's moves included. Their identical
   * lines are left as they are, for the caller to combine once at the end.
   */
  readonly writtenDecks: Set<string>
  /**
   * Filled by a save: the line each `move-to`'s `replacement` landed on in its
   * source, by the event's place among the save's changes.
   */
  readonly replacementLines: Map<number, number>
}

/** {@link PreparedMoves} for an outgoing-only staging. */
export type PreparedOutgoingMoves = {
  commit: () => Promise<OutgoingMovesResult>
}

/**
 * Stage the other side of a save's cross-list moves, both directions at once:
 *
 * - a `move-from {to}` in a saved list adds the card to `to` (and logs a
 *   `move-to` there); the source side — removal + `move-from` changelog — is
 *   the normal save path's;
 * - a `move-to {from}` in a saved list takes the copy out of `from` (and logs a
 *   `move-from` there); the destination side — the added line + `move-to`
 *   changelog — is, again, the normal save path's.
 *
 * Mirrors {@link import('./move-commit').commitAllMoves}'s
 * load-validate-then-write ordering: every other list is pre-loaded, removals
 * applied, then adds, all in memory, before anything is written — so a missing
 * list, a source holding no copy to take, or an invalid add (a printing-less
 * card into a collection) throws here, before any file is mutated. Other lists
 * are grouped across every batch *and both directions*, so two sources moving
 * into the same list — or a swap, which leaves and enters the same list — stage
 * against one loaded copy of its file rather than overwriting each other's
 * write. Removals go first so a swap's arriving copy can reuse the id the
 * departing one freed, exactly as `ritual move` allocates.
 *
 * Custom art follows the cards both ways. Outgoing: the destination line's
 * freshly allocated `&N` is read off the staged add and the source's reference
 * filed under it on commit (the source entry is dropped by the save tail, which
 * reconciles the source sidecar against its `removed` effects). Incoming: the
 * source line's reference is dropped from the source sidecar once no copy is
 * left on that id, and handed back (`adoptedArt`) for the saved list's tail to
 * file under the event's own `cardId` — when that copy landed on an empty id
 * (see {@link lineHolders}); a copy that merged onto a standing line
 * leaves that line's art alone, the rule `adoptedCardId` states for the
 * outgoing side.
 *
 * `series`: see {@link SaveSeries}.
 */
export async function prepareCrossListMoves(
  files: ListFiles,
  batches: readonly MoveBatch[],
  series?: SaveSeries,
): Promise<PreparedMoves> {
  const outgoing: Outgoing[] = []
  const incoming: Incoming[] = []
  for (const { ref, file, changes, baseline, movedArt } of batches) {
    const saved: SavedList = {
      ref,
      file,
      holders: lineHolders(changes, baseline),
      movedArt,
    }
    for (const [index, change] of changes.entries()) {
      if (change.action === 'move-from') outgoing.push({ move: change, source: saved })
      else if (change.action === 'move-to') incoming.push({ move: change, index, dest: saved })
    }
  }
  if (outgoing.length === 0 && incoming.length === 0) {
    return {
      commit: async () => ({
        writtenFiles: [],
        artFailures: [],
        prunedCategories: [],
        adoptedArt: new Map(),
      }),
    }
  }

  const allLists = await loadAllLists()
  const findList = (ref: ListRef): ListEntry | undefined =>
    allLists.find((l) => l.ref.type === ref.type && l.ref.name === ref.name)

  // Group by the other list's file so each is loaded, written, and logged once.
  const byFile = new Map<string, OtherList>()
  const otherFor = (listEntry: ListEntry): OtherList => {
    let group = byFile.get(listEntry.filePath)
    if (!group) {
      group = { listEntry, outgoing: [], incoming: [] }
      byFile.set(listEntry.filePath, group)
    }
    return group
  }
  for (const entry of outgoing) {
    const dest = findList(entry.move.to)
    if (!dest) {
      throw new SyncMessageError(
        syncMessage('domain.list.move.destinationNotFound', {
          name: entry.move.cardName,
          list: listRefMessage(entry.move.to),
        }),
      )
    }
    otherFor(dest).outgoing.push(entry)
  }
  for (const entry of incoming) {
    const source = findList(entry.move.from)
    if (!source) {
      throw new SyncMessageError(
        syncMessage('domain.list.move.sourceNotFound', {
          name: entry.move.cardName,
          list: listRefMessage(entry.move.from),
        }),
      )
    }
    otherFor(source).incoming.push(entry)
  }

  // LOAD: pre-read every other list (absence aborts before any mutation).
  const prepared: StagedOther[] = []
  for (const other of byFile.values()) {
    const { listEntry } = other
    const file = await loadStagedOrThrow(files, listEntry, {
      missingKey:
        other.incoming.length > 0
          ? 'domain.list.move.abortSourceUnreadable'
          : 'domain.list.move.abortDestinationMissing',
      abortKey: 'domain.list.move.abortMove',
    })
    prepared.push({ ...other, file })
  }

  // APPLY: in-memory removals (a source holding no copy to take throws here).
  const incomingByFile = new Map<string, IncomingStage>()
  for (const { listEntry, incoming: arrivals, file } of prepared) {
    if (arrivals.length === 0) continue
    const removed: RemovedIncoming[] = []
    for (const entry of arrivals) {
      const { move } = entry
      // The whole printing tuple rides along (two lines sharing a printing but
      // differing in finish or language are different physical copies) — and
      // the id is the SOURCE line's hint, never the event's own destination id.
      const copy = {
        ...printingOptionsFrom(move),
        tags: move.tags,
        labels: move.labels,
        name: move.cardName,
        cardId: move.sourceCardId,
      }
      const line = applyRemoveIncomingFromStaged(
        file,
        copy,
        series !== undefined && move.sourceCardId !== undefined,
      )
      if (line === null) {
        throw new SyncMessageError(
          syncMessage('domain.list.move.sourceCopyNotFound', {
            name: move.cardName,
            list: listRefMessage(move.from),
          }),
        )
      }
      // The source-side `move-from` records the copy's carried labels, as
      // every move event does: the line's override applied to its list's
      // default, as that list states them (`carriedLabels`).
      removed.push({
        ...entry,
        line: { ...line, labels: carriedLabels(line.labels, stagedDefaultLabels(file)) },
      })
    }
    incomingByFile.set(listEntry.filePath, { removed, surviving: stagedCardIds(file) })
  }

  // APPLY: replacements — the printing a source gets back for each copy an
  // incoming move took with `replacement` set (the swap wizard's "replace
  // taken copies"). A plain add on the source, logged there as one; it lands
  // in the section the departed line left, so the deck reads as before.
  const replacementAdds = new Map<string, AddChange[]>()
  for (const { listEntry, file } of prepared) {
    const stage = incomingByFile.get(listEntry.filePath)
    if (stage === undefined) continue
    for (const { move, index, line } of stage.removed) {
      if (!move.replacement) continue
      const added = applyAddToStaged(
        file,
        arrivingFrom(
          move.cardName,
          {
            ...move.replacement,
            tags: line.tags,
            labels: undefined,
            note: undefined,
            art: undefined,
          },
          undefined,
        ),
        listEntry.ref.type,
        line.section,
      )
      if (added.cardId !== undefined) series?.replacementLines.set(index, added.cardId)
      const adds = replacementAdds.get(listEntry.filePath) ?? []
      adds.push(
        createAddChange(move.cardName, {
          ...move.replacement,
          tags: line.tags,
          cardId: added.cardId,
          section: line.section,
        }),
      )
      replacementAdds.set(listEntry.filePath, adds)
    }
  }

  const artByFile = new Map<string, ArtReconcile>()
  // Read here, in the staging phase: a saved list's own save re-files its
  // sidecar against the ids its removal freed, and by then the departed entry
  // is gone. Other lists' sidecars are read before their own write below.
  const art = createCardArtCache(files)

  // ART (incoming): the departed copy's reference leaves the source sidecar
  // once its line is gone — left there, the next card to take that `&N` would
  // wear it — and goes to whoever has the copy when the save is done: the saved
  // destination's tail, to file on the arriving line, or the list the copy was
  // moved on to in this same save. When it cannot land (no destination id on the
  // event) the loss is reported, never swallowed: `unfiled` joins the commit's
  // `artFailures` so the save says so.
  const unfiled: CardArtReconcileFailure[] = []
  const adoptedArt = new Map<string, CardArtMap>()
  // The art each arriving copy brought, by its `move-to` event id.
  const arrivalArt = new Map<string, CardArtRef>()
  for (const { listEntry } of prepared) {
    const stage = incomingByFile.get(listEntry.filePath)
    if (stage === undefined) continue
    for (const { move, dest, line } of stage.removed) {
      if (line.cardId === undefined) continue
      // A line that still has copies left keeps its id — and its art. Recorded
      // before the art lookup because the freed id is also what re-points the
      // list's cover image, and that is filed whether or not the line wore art.
      if (!stage.surviving.has(line.cardId)) {
        artReconcileFor(artByFile, listEntry.filePath).removed.add(line.cardId)
      }
      const ref = await art.lookup(listEntry.filePath, line.cardId)
      if (ref === undefined) continue
      if (move.cardId === undefined) {
        unfiled.push({
          ok: false,
          message: syncMessage('domain.list.move.artUnfiled', {
            name: move.cardName,
            list: listRefMessage(move.from),
          }),
        })
        continue
      }
      arrivalArt.set(move.id, ref)
      // Only a copy that started its line and is still on it: one that merged
      // onto a standing line leaves that line's own art alone.
      if (dest.holders.final.get(move.cardId) !== move.id) continue
      let forDest = adoptedArt.get(dest.file)
      if (!forDest) {
        forDest = new Map()
        adoptedArt.set(dest.file, forDest)
      }
      forDest.set(move.cardId, ref)
    }
  }

  /**
   * The art a copy leaving a saved list wears: what the caller staged, else what
   * the card that holds its line brought, else what the list's sidecar has.
   */
  const departingArt = async (move: MoveFromChange, source: SavedList): Promise<WornArt> => {
    const staged = source.movedArt?.(move)
    if (staged !== undefined) return staged.worn
    const holder = source.holders.departing.get(move.id)
    if (holder === undefined) return art.worn(source.file, move.cardId)
    return holder === null ? undefined : arrivalArt.get(holder)
  }

  // APPLY: in-memory adds (a bad add — e.g. a printing-less card into a collection — throws here).
  // The destination line each departing copy landed on, by event id: the
  // `&N` its mirrored `move-to` changelog line carries (the line's own id,
  // merged-onto or fresh — `adoptedCardId` is the stricter art rule).
  const landedOn = new Map<string, number>()
  for (const { listEntry, outgoing: departures, file } of prepared) {
    for (const { move, source } of departures) {
      const worn = await departingArt(move, source)
      const added = applyAddToStaged(
        file,
        arrivingFrom(move.cardName, { ...move, ...movedCopyOf(move), art: worn }, source.ref.type),
        listEntry.ref.type,
      )
      if (added.cardId !== undefined) landedOn.set(move.id, added.cardId)
      const adopted = adoptedCardId(added)
      if (adopted === undefined) continue
      if (worn === undefined || worn === 'unknown') continue
      artReconcileFor(artByFile, listEntry.filePath).added.set(adopted, worn)
    }
  }

  // appendChangelog is not idempotent, so committing the same staging twice
  // would duplicate the mirrored blocks. Latched rather than trusted to callers.
  let committed = false
  const commit = async (): Promise<CrossListMovesResult> => {
    if (committed) throw new SyncMessageError(syncMessage('domain.list.guard.commitTwice'))
    committed = true
    // WRITE: files, then one changelog entry per other list. Each mirrored
    // line names its own counterpart, so attribution survives the merged entry.
    const written = await writeStagedFiles(
      files,
      prepared.map(({ listEntry, file }) => [listEntry.filePath, file] as const),
    )
    // A sidecar this could not read keeps its own art, and the moving cards'
    // art is what is lost — reported, never swallowed. The list's cover
    // follows the same ids and is re-pointed in the same step.
    const artCommit = await commitArtReconciles(files, artByFile)
    written.push(...artCommit.writtenFiles)
    const artFailures: CardArtReconcileFailure[] = [...unfiled, ...artCommit.failures]
    // Categories are keyed by card name, so a list that lost its last copy of a
    // name prunes that entry on this write and a destination that
    // gained one keeps whatever it already had — categories never follow a move.
    const categoryPrunes = await commitStagedCategoryPrunes(
      files,
      prepared.map(({ listEntry, file }) => [listEntry.filePath, file] as const),
    )
    written.push(...categoryPrunes.writtenFiles)
    for (const { listEntry, outgoing: departures } of prepared) {
      const arrivals = incomingByFile.get(listEntry.filePath)?.removed ?? []
      // One entry per list, the lines in the order the user made the moves.
      const events: ChangeEvent[] = [
        ...departures.map(({ move, source }) =>
          mirrorMoveTo(move, source.ref, landedOn.get(move.id)),
        ),
        ...arrivals.map(({ dest, line }) => mirrorMoveFrom(line, dest.ref)),
        ...(replacementAdds.get(listEntry.filePath) ?? []),
      ].sort((a, b) => a.timestamp - b.timestamp)
      written.push(await appendChangelog(files, listEntry.filePath, listEntry.ref.name, events))
    }
    const others = prepared.map(({ listEntry }) => listEntry)
    if (series === undefined) {
      // Not reported: a save answers for its own list, and each of these decks
      // records its combine in its own changelog.
      const logged = new Set(others.map(({ filePath }) => filePath))
      written.push(...(await combineWrittenDecks(files, others, logged)).writtenFiles)
    } else {
      for (const { ref, filePath } of others)
        if (ref.type === 'deck') series.writtenDecks.add(filePath)
    }
    return {
      writtenFiles: [...new Set(written)],
      artFailures,
      prunedCategories: categoryPrunes.pruned,
      adoptedArt,
    }
  }

  return { commit }
}

/**
 * Stage and immediately commit both directions of a single list's moves — the
 * admin save path, where there is no cross-list failure to shield against and
 * the two phases can collapse into one call. `baseline` is the list as it
 * stands on disk (see {@link MoveBatch.baseline}).
 */
export async function applyCrossListMoves(
  files: ListFiles,
  ref: ListRef,
  file: string,
  changes: readonly ChangeEvent[],
  baseline: LineQuantities,
  series?: SaveSeries,
): Promise<ListMovesResult> {
  const prepared = await prepareCrossListMoves(files, [{ ref, file, changes, baseline }], series)
  const { adoptedArt, ...result } = await prepared.commit()
  return { ...result, adoptedArt: adoptedArt.get(file) ?? new Map() }
}

/**
 * Stage the destination side of any `move-from` changes in an editor save:
 * {@link prepareCrossListMoves} restricted to the outgoing direction. The CLI
 * editor's multi-list save uses this for its closed destinations; its own
 * sessions never hold a `move-to` that a file has not already absorbed.
 */
export async function prepareOutgoingMoves(
  files: ListFiles,
  batches: readonly OutgoingMoveBatch[],
): Promise<PreparedOutgoingMoves> {
  const prepared = await prepareCrossListMoves(
    files,
    batches.map(({ sourceRef, sourceFile, changes, movedArt }): MoveBatch => ({
      ref: sourceRef,
      file: sourceFile,
      movedArt,
      changes: changes.filter((c) => c.action === 'move-from'),
    })),
  )
  return {
    commit: async (): Promise<OutgoingMovesResult> => {
      const { writtenFiles, artFailures, prunedCategories } = await prepared.commit()
      return { writtenFiles, artFailures, prunedCategories }
    },
  }
}

/** Stage and immediately commit a single source's outgoing moves. */
export async function applyOutgoingMoves(
  files: ListFiles,
  sourceRef: ListRef,
  sourceFile: string,
  changes: readonly ChangeEvent[],
): Promise<OutgoingMovesResult> {
  return (await prepareOutgoingMoves(files, [{ sourceRef, sourceFile, changes }])).commit()
}
