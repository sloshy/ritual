/**
 * A list's custom art inside the editor model: what the sidecar holds, the
 * session's staged edits over it. Art for a line under a placeholder has to wait
 * for the save that writes the line. Pure functions over an immutable value;
 * each returns the value it was given when it changes nothing.
 *
 * The decision-making around a save — which staged write lands on which `&N`,
 * what the sidecar holds afterwards — is in `pending-art.ts`; this module keeps
 * the three tables that feed it in step.
 */

import type { CardArtRecord, CardArtRef } from '../list/card-art'
import { cardArtRefsFrom, type CardArtRefs } from './card-art-view'
import {
  applyArtWrites,
  artDisplayRefs,
  type ArtRestore,
  type ArtStagingAction,
  type PendingArt,
  type PendingArtMap,
  type StagedArt,
} from './pending-art'

export type EditorArtState = {
  /** The art the sidecar holds, by `&N`. */
  readonly saved: CardArtRefs
  /** Session edits waiting for a save; `null` is a staged clear. */
  readonly staged: PendingArtMap
}

/** The staged-art table with nothing in it. */
export const NO_STAGED_ART: PendingArtMap = new Map()

/** The art state a load starts from: the sidecar's references, nothing staged. */
export function artStateFromLoad(record: CardArtRecord | undefined): EditorArtState {
  return { saved: cardArtRefsFrom(record), staged: NO_STAGED_ART }
}

/** What the pages render: the sidecar's art with the staged edits laid over it. */
export function artDisplay(art: EditorArtState): CardArtRefs {
  return artDisplayRefs(art.saved, art.staged)
}

/** The art the line `cardId` shows: what is staged for it, else what the sidecar holds. */
export function artOnLine(art: EditorArtState, cardId: number): CardArtRef | undefined {
  const staged = stagedArtOf(art, cardId)
  return staged === undefined ? art.saved.get(cardId) : (staged ?? undefined)
}

/** What is staged against an id: a reference, `null` (a staged clear), or `undefined` (nothing). */
export function stagedArtOf(art: EditorArtState, cardId: number): StagedArt {
  return art.staged.has(cardId) ? (art.staged.get(cardId) ?? null) : undefined
}

/**
 * Stage a reference or a clear. A clear with nothing to clear is not an edit:
 * staging it would send the save a write that changes nothing, for every card
 * added without art. Such a clear drops what was staged for the id instead.
 */
export function stageArt(
  art: EditorArtState,
  cardId: number,
  ref: CardArtRef | null,
): EditorArtState {
  const clearsNothing = ref === null && !art.saved.has(cardId)
  if (clearsNothing && !art.staged.has(cardId)) return art
  const staged = new Map(art.staged)
  if (clearsNothing) staged.delete(cardId)
  else staged.set(cardId, ref)
  return { ...art, staged }
}

/** Drop whatever is staged against an id, so the sidecar's own art applies again. */
export function resetStagedArt(art: EditorArtState, cardId: number): EditorArtState {
  if (!art.staged.has(cardId)) return art
  const staged = new Map(art.staged)
  staged.delete(cardId)
  return { ...art, staged }
}

/**
 * The sidecar now holds `ref` for `cardId`: adopt it, and drop anything staged
 * for the id earlier (an add's art), which must not overwrite it at the next
 * flush.
 */
export function artWritten(
  art: EditorArtState,
  cardId: number,
  ref: CardArtRef | null,
): EditorArtState {
  const saved = artSaved(art, cardId, ref)
  return saved.staged.has(cardId) ? resetStagedArt(saved, cardId) : saved
}

/** The sidecar now holds `ref` for `cardId`: adopt it, leaving what is staged alone. */
function artSaved(art: EditorArtState, cardId: number, ref: CardArtRef | null): EditorArtState {
  const unchanged = ref === null ? !art.saved.has(cardId) : art.saved.get(cardId) === ref
  if (unchanged) return art
  const saved = new Map(art.saved)
  if (ref === null) saved.delete(cardId)
  else saved.set(cardId, ref)
  return { ...art, saved }
}

/** Art a save's flush wrote, with the card whose line it was written for. */
export type FlushedArt = {
  readonly cardId: number
  readonly cardName: string
  readonly art: CardArtRef | null
}

/** Where a flushed write's id stands in the load it is recorded into. */
export type FlushedArtLine =
  /** A line the file holds (`lineIsInFile`), naming `cardName`. */
  | { readonly kind: 'file'; readonly cardName: string }
  /** A line this session made under the id, which is not the file's. */
  | { readonly kind: 'session' }
  /** No line holds the id. */
  | { readonly kind: 'none' }

/**
 * `art` of a load that did not see a save's flush (the list was left and
 * opened again while the save was out) with what the flush wrote recorded.
 * `lineOf` places each write's id in that load:
 *
 * - on the file's line of the write's card, the write is saved art; anything
 *   staged under the id since is newer intent and stays;
 * - on a line this session made, the server now holds art under a number this
 *   card must not inherit: with nothing staged under the id, a clear is staged
 *   ({@link stageArt}, as an add over saved art stages one); staged art stays;
 * - anywhere else (another card's file line, no line) nothing is recorded: the
 *   next load shows it.
 */
export function recordFlushedArt(
  art: EditorArtState,
  written: readonly FlushedArt[],
  lineOf: (cardId: number) => FlushedArtLine,
): EditorArtState {
  let next = art
  for (const write of written) {
    const line = lineOf(write.cardId)
    if (line.kind === 'file' && line.cardName === write.cardName) {
      next = artSaved(next, write.cardId, write.art)
    } else if (line.kind === 'session' && !next.staged.has(write.cardId)) {
      next = stageArt(artSaved(next, write.cardId, write.art), write.cardId, null)
    }
  }
  return next
}

/**
 * The art after a step that re-issued the list's ids wholesale (an import, a
 * restored session), given the `&N` → card name map of the lines before and
 * after it and of the lines on disk. A staged entry survives only when its id
 * is on a line afterwards that names the same card it named before; anything
 * else would decorate whatever card the step gave that id. The sidecar's art
 * belongs to the card its id names on disk: an id that now names another card
 * gets a staged clear when the sidecar holds art for it, so the new card does
 * not show the previous card's saved art. The sidecar's art is untouched.
 */
export function stagedArtForLines(
  art: EditorArtState,
  before: ReadonlyMap<number, string>,
  after: ReadonlyMap<number, string>,
  onDisk: ReadonlyMap<number, string>,
): EditorArtState {
  const kept = [...art.staged].filter(([cardId]) => {
    const name = after.get(cardId)
    return name !== undefined && before.get(cardId) === name
  })
  const cleared = [...after].filter(
    ([cardId, name]) => art.saved.has(cardId) && onDisk.get(cardId) !== name,
  )
  if (kept.length === art.staged.size && cleared.length === 0) return art
  const staged = new Map(kept)
  for (const [cardId] of cleared) staged.set(cardId, null)
  return { ...art, staged }
}

/**
 * The art with every staged entry moved to what `ids` calls its line now. Two
 * entries meet on one line when the save combined theirs: one line wears one
 * image, and the edit made to the line that stayed (the one `ids` does not move)
 * is the one kept, else the first. Returns the art itself when nothing moves.
 */
export function renumberStagedArt(
  art: EditorArtState,
  ids: ReadonlyMap<number, number>,
): EditorArtState {
  if (![...art.staged.keys()].some((cardId) => ids.has(cardId))) return art
  const staged = new Map([...art.staged].filter(([cardId]) => !ids.has(cardId)))
  for (const [cardId, ref] of art.staged) {
    const to = ids.get(cardId)
    if (to !== undefined && !staged.has(to)) staged.set(to, ref)
  }
  return { ...art, staged }
}

/** The art after `actions`, and what each touched id held before and after them. */
export type ArtActionsResult = { art: EditorArtState; restores: ArtRestore[] }

/**
 * Staged art follows its line: drop the entry of every id no live line holds
 * (`liveIds`), recording what each held, so an undo of the step that took the
 * line can put the art back with it. Returns the art itself when every staged
 * id is live.
 */
export function stagedArtOnLines(
  art: EditorArtState,
  liveIds: ReadonlyMap<number, string>,
): ArtActionsResult {
  const gone = [...art.staged.keys()].filter((cardId) => !liveIds.has(cardId))
  if (gone.length === 0) return { art, restores: [] }
  return applyArtActions(
    art,
    gone.map((cardId) => ({ kind: 'reset', cardId })),
  )
}

/**
 * Make `actions`, recording each touched id's staged art before and after
 * (one entry per id, in the order first touched).
 */
export function applyArtActions(
  art: EditorArtState,
  actions: readonly ArtStagingAction[],
): ArtActionsResult {
  const before = new Map<number, StagedArt>()
  for (const action of actions) {
    if (!before.has(action.cardId)) before.set(action.cardId, stagedArtOf(art, action.cardId))
  }
  let next = art
  for (const action of actions) {
    next =
      action.kind === 'reset'
        ? resetStagedArt(next, action.cardId)
        : stageArt(next, action.cardId, action.art)
  }
  const restores = [...before].map(([cardId, was]) => ({
    cardId,
    before: was,
    after: stagedArtOf(next, cardId),
  }))
  return { art: next, restores }
}

/** The writes a flush attempted and the ones that reached the sidecar. */
export type ArtFlush = { writes: readonly PendingArt[]; landed: readonly PendingArt[] }

export const NO_ART_FLUSH: ArtFlush = { writes: [], landed: [] }

/**
 * The writes of `planned` no flush has attempted yet: none of `attempted` was
 * staged under the same id with the same reference (by identity, as
 * {@link settleArtAfterSave} decides what to retire).
 */
export function unattemptedArt(
  planned: readonly PendingArt[],
  attempted: readonly PendingArt[],
): PendingArt[] {
  return planned.filter(
    (write) =>
      !attempted.some((tried) => tried.stagedId === write.stagedId && tried.art === write.art),
  )
}

/**
 * The art after a landed save and its flush. The sidecar's art stays with the
 * lines `kept` names, the file's own lines the save left in it: a line it took
 * out took its art along, and a new line given the freed number starts without
 * any. The landed writes go over that, and the staged entries the flush attempted
 * are retired — a failed write is reported, not retried. An entry re-staged while
 * the writes were in flight no longer holds the value that was written, and stays
 * for the next save.
 */
export function settleArtAfterSave(
  art: EditorArtState,
  kept: ReadonlySet<number>,
  flush: ArtFlush,
): EditorArtState {
  const gone = [...art.saved.keys()].some((cardId) => !kept.has(cardId))
  if (!gone && flush.writes.length === 0 && flush.landed.length === 0) return art
  const held = gone ? new Map([...art.saved].filter(([cardId]) => kept.has(cardId))) : art.saved
  const saved = applyArtWrites(held, flush.landed)
  const retired = flush.writes.filter(
    (write) => art.staged.has(write.stagedId) && art.staged.get(write.stagedId) === write.art,
  )
  if (retired.length === 0) return { ...art, saved }
  const staged = new Map(art.staged)
  for (const write of retired) staged.delete(write.stagedId)
  return { saved, staged }
}
