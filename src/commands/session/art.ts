import {
  loadCardArt,
  type CardArtMap,
  type CardArtReconcileInput,
  type CardArtReconcileResult,
  type CardArtRef,
} from '../../list/card-art'
import type { ChangeEvent } from '../../changes/change-event'
import type { LandingArt, WornArt } from '../../changes/deck-changes'
import type { MovedArt } from '../../list/move-prepare'
import { t } from '../../i18n/t'
import { renderSyncMessage } from '../../sync/message'
import { reconcileListRefs, type ListRefsReconcile } from '../../list/list-refs'
import { diskFiles, type ListFiles, type ReadFiles } from '../../save/files'

/** What the Set Custom Art prompt resolved to: a reference, or `null` to clear. */
export type CardArtEdit = { ref: CardArtRef | null }

/**
 * A CLI edit session's pending custom-art bookkeeping.
 *
 * The `<list>.art.json` sidecar is keyed by a card line's `&N`, and an edit
 * session hands released ids straight back out: removing a line frees its id to
 * the session pool, which gives it to the next card added. Art left filed under
 * that id does not merely go stale — it reappears on a different card. Since
 * nothing is written until the session is saved, the operations record what
 * happened here and {@link commitSessionArt} re-files the sidecar in the same
 * step that writes the list file. The Set Custom Art edit action
 * ({@link noteArtSet}) is deferred through the same channel, for the same
 * reason: it is one more edit the session's save commits and its undo takes
 * back.
 *
 * Ids are in the sidecar's own key space, i.e. the ids as the file on disk has
 * them.
 *
 * There is deliberately no `renumbered` channel, unlike the admin save tail
 * (which derives one from the lines it combined). Session edits never renumber an
 * existing line: ids come from a pool seeded at load (flat lists) or from the
 * ids the deck already carries, an arriving move is stripped of the source's id
 * before it is applied, and a discard's re-pack and an undone removal
 * ({@link noteArtRenumbered}) only renumber lines the session itself created. The one exception is the deck save's combine of identical
 * lines, which folds a line onto another's id at save time; its folded →
 * survivor map is re-filed by the deck strategy's `stage` in a second
 * reconcile, after {@link commitSessionArt}, so this type still carries none.
 */
export type SessionArtChanges = {
  /**
   * Ids whose line the session removed or moved out. An id stays here when a new
   * line takes it: whatever the file held under it (its art, its place as the
   * list's cover) was the departed card's. The new line's own art is filed after
   * the removal, so the two never compete.
   */
  removed: Set<number>
  /** Art arriving with a card this session received from a cross-list move. */
  added: Map<number, CardArtRef>
  /**
   * Art the user set (or cleared, as `null`) with the Set Custom Art edit
   * action, keyed by the line's id.
   *
   * A separate channel from `added` rather than a second writer of it, because
   * the two are undone differently. A line that leaves takes its pending edit
   * along ({@link DepartedArt}), and undoing that brings the edit back with it.
   */
  edited: Map<number, CardArtRef | null>
  /**
   * What each card moved to another list wore, by the `id` of its `move-from`
   * event, where the session knows better than the file ({@link MovedArt}). The
   * save hands it to the destination. An undone move's entry is left behind: its
   * event is never saved, so nothing asks for it.
   */
  moved: Map<string, MovedArt>
  /**
   * The sidecar as it is on disk, read at most once per save cycle by
   * {@link currentSessionArt} and dropped again once the session is saved. Null
   * before the first read — a session that never touches art never reads it.
   */
  baseline: CardArtMap | null
}

/** A session's art bookkeeping, empty. */
export function createSessionArtChanges(): SessionArtChanges {
  return {
    removed: new Set(),
    added: new Map(),
    edited: new Map(),
    moved: new Map(),
    baseline: null,
  }
}

/**
 * What the session held under a line's id when the line left, kept on the undo
 * entry that can bring the line back. The id may be reused in the meantime, so
 * none of it can stay filed under the number.
 */
export type DepartedArt = {
  /** The art the line had arrived with from another list. */
  added?: CardArtRef
  /** The line's pending Set Custom Art edit. */
  edited?: CardArtEdit
  /** Whether an earlier line's removal already held the id: this line had reused it. */
  removed: boolean
}

/**
 * Record that a line is gone — a full removal or the source side of a move. A
 * decremented deck line keeps its `&N`, and its art, so it is not reported here.
 *
 * Everything staged under the id leaves with the line: the next line to take
 * the number must neither wear it nor lose it on the departed line's behalf.
 * The caller keeps the result on its undo entry for {@link noteArtLineRestored}.
 */
export function noteArtLineRemoved(art: SessionArtChanges, cardId: number): DepartedArt {
  const added = art.added.get(cardId)
  const edited = art.edited.get(cardId)
  const departed: DepartedArt = {
    ...(added === undefined ? {} : { added }),
    ...(edited === undefined ? {} : { edited: { ref: edited } }),
    removed: art.removed.has(cardId),
  }
  art.added.delete(cardId)
  art.edited.delete(cardId)
  art.removed.add(cardId)
  return departed
}

/**
 * Record that a line moved to another list, as the `move-from` events `moves`
 * (one per copy). Like {@link noteArtLineRemoved}, plus what the card wore: the
 * sidecar on disk cannot say that for art staged this session, nor for a line on
 * a number an earlier one left, whose art the file still holds.
 */
export function noteArtLineMoved(
  art: SessionArtChanges,
  cardId: number,
  moves: readonly ChangeEvent[],
): DepartedArt {
  const departed = noteArtLineRemoved(art, cardId)
  const known = departed.edited !== undefined || departed.added !== undefined || departed.removed
  if (known) {
    const worn = departed.edited ? (departed.edited.ref ?? undefined) : departed.added
    for (const move of moves) art.moved.set(move.id, { worn })
  }
  return departed
}

/**
 * Undo {@link noteArtLineRemoved}: the line is back under its own id, with the
 * art it left with. A line that had itself reused the id gets the earlier
 * line's removal back too, or it would wear that card's art from the sidecar.
 */
export function noteArtLineRestored(
  art: SessionArtChanges,
  cardId: number,
  departed: DepartedArt,
): void {
  if (!departed.removed) art.removed.delete(cardId)
  if (departed.added) art.added.set(cardId, departed.added)
  else art.added.delete(cardId)
  if (departed.edited) art.edited.set(cardId, departed.edited.ref)
  else art.edited.delete(cardId)
}

/**
 * Move a line's staged art from `from` to `to`, the fresh id the line takes when
 * an undone removal claims its number back.
 */
export function noteArtRenumbered(art: SessionArtChanges, from: number, to: number): void {
  const remap = new Map([[from, to]])
  art.added = remapArtKeys(art.added, remap)
  art.edited = remapArtKeys(art.edited, remap)
}

/** Record art arriving with a card the session received from another list. */
export function noteArtArrival(art: SessionArtChanges, cardId: number, ref: CardArtRef): void {
  // The arriving card's own art wins over anything staged under the id.
  art.edited.delete(cardId)
  art.added.set(cardId, ref)
}

/** Record the Set Custom Art edit action: `ref` for a new image, `null` to clear the card's art. */
export function noteArtSet(art: SessionArtChanges, cardId: number, ref: CardArtRef | null): void {
  art.edited.set(cardId, ref)
}

/**
 * Follow a session-add discard's id re-pack: the discarded line's pending art
 * is dropped, and the survivors' art moves to the ids they were renumbered to.
 * Without this the re-pack would leave art filed under a number another card in
 * the same session now carries.
 *
 * `removed` is not remapped: it names lines that left the file, which a re-pack
 * never touches.
 */
export function noteArtRepack(
  art: SessionArtChanges,
  remap: ReadonlyMap<number, number>,
  discardedId: number,
): void {
  art.added.delete(discardedId)
  art.edited.delete(discardedId)
  if (remap.size === 0) return
  art.added = remapArtKeys(art.added, remap)
  art.edited = remapArtKeys(art.edited, remap)
}

/** One art channel with its keys moved through `remap` (unlisted keys stay put). */
function remapArtKeys<V>(
  entries: Map<number, V>,
  remap: ReadonlyMap<number, number>,
): Map<number, V> {
  const next = new Map<number, V>()
  for (const [cardId, value] of entries) next.set(remap.get(cardId) ?? cardId, value)
  return next
}

/** One card's custom art as the session currently has it, or why it cannot be read. */
export type SessionArtLookup = { ok: true; ref: CardArtRef | null } | { ok: false; message: string }

/**
 * The art a card wears right now in an unsaved session: the session's own
 * pending state where it has one, and otherwise the sidecar on disk (read once
 * and remembered until the session saves).
 *
 * An unreadable sidecar is reported rather than treated as "no art" — the
 * editor refuses the art action instead of offering to overwrite a file it
 * cannot read.
 */
export async function currentSessionArt(
  listFilePath: string,
  art: SessionArtChanges,
  cardId: number,
): Promise<SessionArtLookup> {
  if (art.edited.has(cardId)) return { ok: true, ref: art.edited.get(cardId) ?? null }
  const arrived = art.added.get(cardId)
  if (arrived !== undefined) return { ok: true, ref: arrived }
  if (art.removed.has(cardId)) return { ok: true, ref: null }
  if (art.baseline === null) {
    const loaded = await loadCardArt(diskFiles, listFilePath)
    // Rendered for the session's own console, in the CLI's language.
    if (!loaded.ok) return { ok: false, message: renderSyncMessage(loaded.message) }
    art.baseline = loaded.art
  }
  return { ok: true, ref: art.baseline.get(cardId) ?? null }
}

/**
 * The session's custom art as a landing copy is judged by it: what each line
 * wears now, pending edits included, and `arriving` on the copy itself. Reads
 * the sidecar like {@link currentSessionArt}; one that cannot be read leaves a
 * line's art unknown, so a copy lands on a line of its own.
 */
export async function sessionLandingArt(
  files: ReadFiles,
  listFilePath: string,
  art: SessionArtChanges,
  arriving?: WornArt,
): Promise<LandingArt> {
  if (art.baseline === null) {
    const loaded = await loadCardArt(files, listFilePath)
    if (loaded.ok) art.baseline = loaded.art
  }
  return {
    onLine: (cardId) => {
      if (art.edited.has(cardId)) return art.edited.get(cardId) ?? undefined
      const arrived = art.added.get(cardId)
      if (arrived !== undefined) return arrived
      if (art.removed.has(cardId)) return undefined
      return art.baseline === null ? 'unknown' : art.baseline.get(cardId)
    },
    onArrival: () => arriving,
  }
}

/** What {@link commitSessionArt} did to the sidecar and to the list's cover. */
export type SessionRefsCommit = Pick<ListRefsReconcile, 'art' | 'image'>

/**
 * Re-file a saved session's art sidecar in `files`.
 *
 * The list's cover image is re-pointed in the same step ({@link reconcileListRefs}):
 * it is filed under an `&N` exactly as the sidecar's entries are. The result is
 * returned rather than swallowed so the caller can tell the user that a sidecar it
 * could not read was left as it is, and can bring its own copy of the front matter
 * up to date with the cover: the next save writes that copy.
 */
export async function commitSessionArt(
  files: ListFiles,
  listFilePath: string,
  art: SessionArtChanges,
): Promise<SessionRefsCommit> {
  const pending = art.removed.size > 0 || art.added.size > 0 || art.edited.size > 0
  if (!pending) return { art: { ok: true, changed: false }, image: { ok: true, changed: false } }
  return reconcileListRefs(files, listFilePath, pendingSessionArt(art))
}

/**
 * The bookkeeping as a save works on it: the save adds the art of arriving cards,
 * which the session must not hold until the save stands. Without the remembered
 * sidecar, so the save reads the one it is about to change.
 */
export function copySessionArt(art: SessionArtChanges): SessionArtChanges {
  return {
    removed: new Set(art.removed),
    added: new Map(art.added),
    edited: new Map(art.edited),
    moved: new Map(art.moved),
    baseline: null,
  }
}

/**
 * Empty the bookkeeping once a save stands. Replayed against the next save, the
 * removals would target ids the list has since handed to other cards; and the
 * remembered sidecar goes even when nothing was pending, or it would go on
 * answering for a file another surface (`set-card --art`, the admin route) may
 * have rewritten in the meantime.
 */
export function resetSessionArt(art: SessionArtChanges): void {
  Object.assign(art, createSessionArtChanges())
}

/**
 * The session's pending art as one reconcile input.
 *
 * Edits fold in last, so a card whose art the user set after it arrived from a
 * move keeps what they set. A removal takes the line's edit out of `edited`
 * ({@link noteArtLineRemoved}), so an edit under a removed id is always about
 * the line that has the number now.
 */
export function pendingSessionArt(art: SessionArtChanges): CardArtReconcileInput {
  const added = new Map(art.added)
  const cleared = new Set<number>()
  for (const [cardId, ref] of art.edited) {
    if (ref === null) {
      added.delete(cardId)
      cleared.add(cardId)
    } else {
      added.set(cardId, ref)
    }
  }
  return { removed: new Set(art.removed), cleared, added }
}

/**
 * Report a sidecar the save could not re-file. The card lines were written
 * correctly, so this is a warning rather than a failure — but it must not be
 * silent: the ids the save freed still carry their old art, which the next card
 * to take one of those numbers would wear.
 */
export function warnUnreconciledArt(result: CardArtReconcileResult): void {
  if (result.ok) return
  console.warn(t('cli.session.artSidecarUnreadable', { reason: renderSyncMessage(result.message) }))
}
