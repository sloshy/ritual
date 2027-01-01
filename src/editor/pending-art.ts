import type { CardArtRef } from '../list/card-art'
import type { CardArtRefs } from './card-art-view'
import type { EntryWithCardId } from '../card/card-id'
import type { CopyModel } from './copy-model'

/**
 * Custom art an editor holds until the list it belongs to has been saved.
 *
 * Art is written by its own route (`PUT /api/art/:type/:slug`), which refuses an
 * `&N` no card line carries — and a card added during an editing session has no
 * line on disk until the save writes one. So art picked at add time is *staged*
 * here against the line's placeholder, and flushed once the save reports the
 * `&N` the line got.
 *
 * Everything here is a pure function of its inputs; the editor model keeps
 * the tables they work on (`editor-art.ts`).
 */

/** One art write waiting on a save: the id it was staged under, and the reference. */
export type PendingArt = {
  /** The id to write to: the line's `&N` in the saved file. */
  cardId: number
  /**
   * The key the reference was staged under: {@link cardId}, or the placeholder of a
   * line the save wrote for the first time. Carried so the caller can retire exactly the
   * staged entries this save resolved, and leave alone anything staged while it
   * was in flight.
   */
  stagedId: number
  /** `null` clears whatever the sidecar holds for the id — see {@link PendingArtMap}. */
  art: CardArtRef | null
}

/**
 * A staged-art table, keyed by the line's id or placeholder. A `null` value is a
 * staged *clear* of the art the sidecar holds for the line.
 */
export type PendingArtMap = ReadonlyMap<number, CardArtRef | null>

/**
 * The staged art a completed save can now write, each entry aimed at the `&N` its
 * line has in the saved file: `ids` maps what the save gave a new `&N` (or folded
 * into another line), and anything else keeps its id. Ascending id order, so a
 * failure reports the same first offender every time.
 *
 * `liveCardIds` are the ids the file holds after the save. Art staged for a line
 * that is not among them (still unsaved, or gone) is not written: the art route
 * refuses an id the list does not have.
 */
export function resolvePendingArt(
  pending: PendingArtMap,
  ids: ReadonlyMap<number, number>,
  liveCardIds: ReadonlySet<number>,
): PendingArt[] {
  const writes: PendingArt[] = []
  for (const [stagedId, art] of pending) {
    const cardId = ids.get(stagedId) ?? stagedId
    if (liveCardIds.has(cardId)) writes.push({ cardId, stagedId, art })
  }
  return writes.sort((a, b) => a.cardId - b.cardId)
}

/**
 * What the pages render: the list's on-disk art with the staged edits laid over
 * it, so a card added with art shows it before the save that writes it.
 *
 * `baseline` is returned by identity when nothing is staged, which keeps the
 * editors' art memos from re-cloning every entry on an unrelated edit.
 */
export function artDisplayRefs(baseline: CardArtRefs, pending: PendingArtMap): CardArtRefs {
  if (pending.size === 0) return baseline
  const refs = new Map(baseline)
  for (const [cardId, ref] of pending) {
    if (ref === null) refs.delete(cardId)
    else refs.set(cardId, ref)
  }
  return refs
}

/**
 * The list's art with a set of writes laid over it — the ones that actually
 * reached the sidecar, so what the editor renders and what is on disk agree
 * even when some of a save's writes failed.
 *
 * The writes are already aimed at post-save ids by {@link resolvePendingArt}.
 */
export function applyArtWrites(baseline: CardArtRefs, writes: readonly PendingArt[]): CardArtRefs {
  if (writes.length === 0) return baseline
  const refs = new Map(baseline)
  for (const write of writes) {
    if (write.art === null) refs.delete(write.cardId)
    else refs.set(write.cardId, write.art)
  }
  return refs
}

/** One thing an add does to the staged-art table. */
export type ArtStagingAction =
  /** Take back whatever is staged for this id — it belongs to no card the save will write. */
  | { kind: 'reset'; cardId: number }
  /** Stage this reference (or, with `null`, a clear) against the id. */
  | { kind: 'set'; cardId: number; art: CardArtRef | null }

/** What one added copy came to: its event recorded, or a pending removal cancelled instead. */
export type AddedCopyOutcome =
  | {
      kind: 'recorded'
      /** The id the copy's event carries (`undefined` on a merge onto an id-less line). */
      cardId: number | undefined
    }
  | {
      kind: 'cancelled'
      cardId: number | undefined
      /**
       * The `&N` of the line that survives, from the cancelled removal — and
       * `undefined` when that removal named no id, which is a removal whose line
       * this session cannot identify.
       */
      survivorId: number | undefined
    }

/** One Add Card, as far as its custom art is concerned. */
export type AddCardArt = {
  /**
   * The line the copies join because the list already has one they merge
   * onto (a deck quantity bump), or `null` when they start a line. A line may
   * have no id yet, which is why this is not just a number.
   */
  mergeTarget: EntryWithCardId | null
  /** The art the add carried, `null` when it named none. */
  art: CardArtRef | null
  /** Each copy's outcome, in the order the copies were added. */
  copies: readonly AddedCopyOutcome[]
  /**
   * How the list holds copies. On a `quantity` list (a deck) the copies after
   * one that restored its line join that line; on a `per-entry` list each is
   * a line of its own.
   */
  copyModel: CopyModel
}

/**
 * Where an Add Card's custom art belongs, as the ordered edits to make —
 * planned across all its copies at once, because a copy changes what the next
 * one lands on.
 *
 * - **The copies join an existing line** (`mergeTarget`, or, on a `quantity`
 *   list, the line a copy before them restored by cancelling its removal; on a
 *   `per-entry` list every later copy is a new line). That line has its own
 *   art, so only an explicit reference has anything to say; adding without art
 *   must never clear what the line wears — staging a clear there would delete
 *   its art from the sidecar on save. A line with no id yet cannot take art
 *   (the art route keys on `&N`), so art aimed at one is refused the way a
 *   cancellation with no surviving line refuses it: nothing is staged, and the
 *   tile shows none rather than art no save would write.
 * - **A copy cancelled a pending removal.** The session now touches nothing, so
 *   the id it carried gives up its staging — but an add that *named art* is
 *   one of the two ways art legitimately returns to a card after a removal (the
 *   other being undo), so that art is staged against the surviving line
 *   instead. With no `survivorId` there is no line to aim at: staging against
 *   the carried id would name no saved line, which the save's liveness filter
 *   drops silently — so that art is refused here, visibly, instead.
 * - **A new line.** The art is staged against its placeholder.
 *
 * Each distinct edit appears once, under the copy that first makes it — the
 * plan is one list per copy, so undoing a copy reverts exactly its own edits.
 */
export function addCardArtPlan(add: AddCardArt): ArtStagingAction[][] {
  const plan: ArtStagingAction[][] = []
  let mine: ArtStagingAction[] = []
  // Every `set` in one plan stages the same `add.art`, so kind and id say
  // whether an edit was already made.
  const made = new Set<string>()
  const push = (action: ArtStagingAction): void => {
    const key = `${action.kind}:${action.cardId}`
    if (made.has(key)) return
    made.add(key)
    mine.push(action)
  }
  let joins = add.mergeTarget
  for (const copy of add.copies) {
    mine = []
    plan.push(mine)
    if (joins !== null) {
      if (add.art !== null && joins.cardId !== undefined) {
        push({ kind: 'set', cardId: joins.cardId, art: add.art })
      }
      continue
    }
    if (copy.kind === 'cancelled') {
      const { cardId, survivorId } = copy
      // An increment of a line that is still there cancels a removal under the
      // line's own id, and the reset would undo the write beside it.
      if (cardId !== undefined && (add.art === null || survivorId !== cardId)) {
        push({ kind: 'reset', cardId })
      }
      if (survivorId !== undefined) {
        if (add.art !== null) push({ kind: 'set', cardId: survivorId, art: add.art })
        // The line is back: on a deck the copies after this one join it.
        if (add.copyModel === 'quantity') joins = { cardId: survivorId }
      }
      continue
    }
    if (copy.cardId !== undefined) push({ kind: 'set', cardId: copy.cardId, art: add.art })
  }
  return plan
}

/** What is staged against an id: a reference, `null` (a staged clear), or `undefined` (nothing). */
export type StagedArt = CardArtRef | null | undefined

/**
 * What an action did to one staged-art id: what the id held before it, and
 * what it held right after — so an undo can put back `before`, and only while
 * the id still holds `after`.
 */
export type ArtRestore = { cardId: number; before: StagedArt; after: StagedArt }

/**
 * The edits that undo an action's art: each id it touched goes back to what it
 * held before — and nothing else. Art is never inferred from which lines came
 * and went: that would wipe art a still-pending add staged on a line when an
 * unrelated decrement of it is undone, and would leave the art a merged add
 * staged when the add itself is undone.
 *
 * An id that no longer holds what the action left there was changed since (the
 * art dialog, on a line the session added), and that later edit stands.
 */
export function artUndoActions(
  restores: readonly ArtRestore[],
  staged: (cardId: number) => StagedArt,
): ArtStagingAction[] {
  const actions: ArtStagingAction[] = []
  for (const { cardId, before, after } of restores) {
    if (staged(cardId) !== after) continue
    actions.push(
      before === undefined ? { kind: 'reset', cardId } : { kind: 'set', cardId, art: before },
    )
  }
  return actions
}
