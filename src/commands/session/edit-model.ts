import { ask } from '../../cli/prompts'
import { t } from '../../i18n/t'
import { assertNever } from '../../util/assert-never'
import {
  consolidateSetLanguage,
  consolidateSetNote,
  consolidateTagEdits,
  tagEditChanges,
  createSetLanguageChange,
  createSetNoteChange,
  resolvedPrintingOptionsFrom,
  type ChangeEvent,
  type ConsolidateManyResult,
  type ConsolidateResult,
  type PrintingTuple,
  type PrintingTupleWithId,
} from '../../changes/change-event'
import { allocateId, createIdPool } from '../../card/card-id'
import { displayLanguage, type CardLanguage } from '../../card/card-language'
import { formatCardTags, type CardTag } from '../../card/card-tags'
import { noteArtRenumbered, noteArtSet, type SessionArtChanges } from './art'
import { logCardCategories, restoredCategories, type SessionCategories } from './categories'
import { editCardArt } from './edit-art'
import {
  changelogDelta,
  changelogDeltaMany,
  currentLineEventIds,
  listSessionChangeItems,
  replaceSessionChanges,
  sessionChangeCardId,
  type EditUndoEntry,
} from './edit-undo'
import { promptLanguageChoice, promptNoteEdit, promptTagsEdit } from './prompts'
import type {
  CardSessionContext,
  EditableEntryItem,
  SessionAddItem,
  SessionChangeEditAction,
  SessionChangeItem,
} from './strategy'

/**
 * The seam between the edit-mode operations that read the same for every list
 * type and the two in-memory models they run over: the deck (lines with
 * quantities, located inside sections) and the flat lists (one entry per copy,
 * with an explicit id pool). `deck-edit.ts` and `flat-list-edit.ts` each build
 * an {@link EditModel} over their own state and keep only what genuinely
 * differs — copy semantics, id reclaim on undo, and the move/removal middles.
 *
 * `Located` is what a lookup by card id yields (a deck card with its section;
 * a flat entry), and `Snapshot` is the session-start record consolidation
 * compares against (a purpose-built deck snapshot; the flat entry itself).
 */

/** The fields every session-start snapshot carries, which the shared edits read. */
export type EditSnapshot = {
  name: string
  note?: string
  /** The line's `[ja]`-style language token at session start. Absent means `en`. */
  language?: CardLanguage
  /** The line's `#tag` tokens, canonical; absent when it carries none. Every list type has them. */
  tags?: readonly CardTag[]
}

/** A list type's in-memory model as the shared edit-mode operations see it. */
export type EditModel<Located, Snapshot extends EditSnapshot> = {
  /** The list file the session writes, and whose `.art.json` sidecar it owns. */
  filePath: string
  /**
   * Linear undo stack for edit-mode operations, oldest first. Read live on
   * every use: a session reassigns the array when it resets its tracking.
   */
  editUndo: () => EditUndoEntry[]
  /**
   * Session-start snapshots of cards touched in edit mode, keyed by card id.
   * Only the line that holds an id now has a snapshot under it: a line that
   * leaves takes its snapshot along ({@link noteOriginalDeparted}), so a line
   * that later takes the freed id starts from its own state. Sessions reset
   * this map in place (`clear()`), never by reassignment.
   */
  readonly originals: Map<number, Snapshot>
  /**
   * The snapshots of removed lines, held by the undo entry that can restore
   * the line ({@link noteOriginalReturned}). Keyed by entry rather than id,
   * because the id may meanwhile belong to another line. Never reassigned;
   * entries go when their undo entry does.
   */
  readonly departedOriginals: WeakMap<EditUndoEntry, Snapshot>
  /** Pending custom-art edits, applied by the same save that writes the list. Never reassigned. */
  art: SessionArtChanges
  /** The list's categories on file, which the session's logged edits replay over. Never reassigned. */
  categories: SessionCategories
  /** Apply a change to the in-memory model and mark the session unsaved. */
  apply: (change: ChangeEvent) => void
  /** Mark the session unsaved without a change (an art edit touches only the sidecar). */
  markDirty: () => void
  /**
   * The cards added this session, in add order — the rows the session-changes
   * screen lists ahead of the edit-mode operations. Read live, like
   * {@link EditModel.editUndo}: a save resets the underlying list.
   */
  sessionAdds: () => SessionAddItem[]
  /** Every line of the list, in file order. */
  entries: () => Located[]
  cardId: (located: Located) => number | undefined
  find: (cardId: number) => Located | null
  /** Render a line for the edit-mode picker and the post-edit echo. */
  render: (located: Located) => string
  snapshot: (located: Located) => Snapshot
  /**
   * Called when an edit invalidated the add-mode shortcuts (the "last added"
   * card was edited or removed), for any last-add state the model keeps of its own.
   */
  onLastAddedReset?: () => void
}

/**
 * The printing tuple of a line, for consolidation comparisons and inverses.
 * The language is resolved explicitly (`en` for a bare line): a set-printing
 * built from this tuple must *restore* the line's language — an absent
 * language on a set-printing means "leave the token alone", which would let an
 * undo keep a language the forward edit had changed.
 */
export function printingTupleOf(entry: PrintingTupleWithId): PrintingTuple {
  const { cardId: _cardId, ...printing } = resolvedPrintingOptionsFrom(entry)
  return printing
}

/** The list's current lines rendered for the edit-mode picker, in file order. */
export function listEditableEntries<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
): EditableEntryItem[] {
  const items: EditableEntryItem[] = []
  for (const located of model.entries()) {
    const cardId = model.cardId(located)
    if (cardId === undefined) continue
    items.push({ label: model.render(located), cardId })
  }
  return items
}

/**
 * The session-start snapshot of a line, captured on first touch. It is trusted
 * as found: every path that frees an id moves the snapshot off it
 * ({@link noteOriginalDeparted}, {@link remapOriginals}), so a snapshot under
 * an id always belongs to the line that holds it now.
 */
function originalSnapshot<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  located: L,
  cardId: number,
): S {
  const existing = model.originals.get(cardId)
  if (existing) return existing
  const current = model.snapshot(located)
  model.originals.set(cardId, current)
  return current
}

/**
 * A removal took the line holding `cardId` out of the list and freed the id.
 * Its snapshot moves onto `undo`, the entry that can bring the line back, so
 * the next line to take the id is judged against its own state and not the
 * departed one (#47).
 */
export function noteOriginalDeparted<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  undo: EditUndoEntry,
  cardId: number,
): void {
  const snapshot = model.originals.get(cardId)
  if (snapshot === undefined) return
  model.originals.delete(cardId)
  model.departedOriginals.set(undo, snapshot)
}

/**
 * Settle `cardId`'s snapshot once `undo`'s inverse has been applied. Call it
 * after the inverse, because only then is it known whether a line holds the id.
 *
 * - A removed line restored under `cardId` gets its snapshot back. It has to:
 *   the undo also restores the line's pending edit events, and a snapshot
 *   re-taken from the edited line would read an edit back to the session-start
 *   value as a no-op and drop it from the changelog.
 * - When no line holds `cardId` afterwards, nothing may keep a snapshot under
 *   the id, or the next line to take it would inherit one. Both editors restore
 *   a line under its exact id (a deck's restoring adds land with `ownLine`), so
 *   this is a guard on that invariant rather than an expected path.
 */
export function noteOriginalReturned<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  undo: EditUndoEntry,
  cardId: number,
): void {
  const snapshot = model.departedOriginals.get(undo)
  model.departedOriginals.delete(undo)
  if (model.find(cardId) === null) {
    model.originals.delete(cardId)
    return
  }
  if (snapshot !== undefined) model.originals.set(cardId, snapshot)
}

/**
 * Follow a session-add discard's id re-pack, as `noteArtRepack` does for
 * custom art: the discarded line's snapshot is dropped, and the survivors'
 * snapshots move to the ids they were renumbered to.
 */
export function remapOriginals<S>(
  originals: Map<number, S>,
  remap: ReadonlyMap<number, number>,
  discardedId: number,
): void {
  originals.delete(discardedId)
  // Lift every moved snapshot out before setting any, since a survivor can move
  // onto an id another survivor is leaving.
  const moved: Array<[number, S]> = []
  for (const [from, to] of remap) {
    const snapshot = originals.get(from)
    if (snapshot === undefined) continue
    originals.delete(from)
    moved.push([to, snapshot])
  }
  for (const [to, snapshot] of moved) originals.set(to, snapshot)
}

/**
 * The id a line added this session moves to when an undone removal claims its
 * number back. Ids the session's changelog names are skipped as well as the ones
 * in use: the changelog is replayed over the file as it was, where a removed
 * card still holds its number, so an add moved onto that number would land on
 * the removed card's line.
 */
export function freshSessionId(
  usedIds: Iterable<number>,
  sessionChanges: readonly ChangeEvent[],
): number {
  const named = sessionChanges.flatMap((c) =>
    'cardId' in c && c.cardId !== undefined ? [c.cardId] : [],
  )
  return allocateId(createIdPool([...usedIds, ...named]))
}

/**
 * A removal is being undone, and a line added since holds the removed line's id:
 * move everything the session files under `from` for that newer line to `to`, so
 * the restored line takes back the number its history, art and cover are filed
 * under. The caller renumbers the line itself and its session-add records. Call
 * it before {@link noteArtLineRestored} and before the undo's inverse. The newer
 * line has no undo entry to renumber: {@link targetedUndoBlocker} would have
 * refused this undo.
 */
export function renumberNewerLine<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  from: number,
  to: number,
): void {
  const current = currentLineEventIds(ctx.sessionChanges, from)
  for (const change of ctx.sessionChanges) {
    if ('cardId' in change && current.has(change.id)) change.cardId = to
  }
  const snapshot = model.originals.get(from)
  if (snapshot !== undefined) {
    model.originals.delete(from)
    model.originals.set(to, snapshot)
  }
  noteArtRenumbered(model.art, from, to)
  if (ctx.lastAdded?.cardId === from) ctx.lastAdded.cardId = to
}

/**
 * Re-stage the sidecar edits an undone operation had made. Both are sidecar-only
 * effects the model's `apply`/`inverse` cannot carry — the apply engines ignore
 * category actions, and custom art is not on the line at all — so an undo puts
 * them back by staging the prior state exactly the way the action staged the
 * new one.
 *
 * One home for both branches, so the next sidecar-backed undo field is added
 * once rather than in each session's undo runner (where a miss is silent: the
 * undo looks like it worked while the sidecar keeps the new value).
 */
export function restoreUndoSidecars<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  undo: EditUndoEntry,
): void {
  if (undo.restoreArt) noteArtSet(model.art, undo.cardId, undo.restoreArt.ref)
  if (undo.restoreCategories) {
    const categories = restoredCategories(undo.restoreCategories, undo.cardName, ctx.sessionChanges)
    logCardCategories(ctx, model.categories, undo.cardName, categories)
  }
  // Nothing on a line changed, so no `apply` marked the session: the save must still run.
  if (undo.restoreArt || undo.restoreCategories) model.markDirty()
}

/**
 * Editing or removing the "last added" card invalidates the add-mode shortcuts
 * (Add Exact Copy would resurrect the pre-edit line), so they reset until the
 * next add.
 */
export function resetStaleLastAdded<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  cardId: number,
): void {
  if (ctx.lastAdded?.cardId !== cardId) return
  ctx.lastAdded = null
  ctx.lastChangeIndex = null
  ctx.lastAddedCount = 0
  model.onLastAddedReset?.()
}

/** One edit-mode field change: the model change, its inverse, and its changelog consolidation. */
export type FieldEdit<Snapshot> = {
  /** Short description for messages and the Undo menu item, e.g. `printing on Sol Ring`. */
  label: string
  /** The change applied to the in-memory model now. */
  change: ChangeEvent
  /** The change that restores the line's pre-edit state. */
  inverse: ChangeEvent
  /** Consolidate the session changelog against the session-start snapshot. */
  consolidate: (changes: ChangeEvent[], original: Snapshot) => ConsolidateResult
}

/**
 * Apply an edit-mode field change to an existing line: mutate the model, fold
 * the event into the session changelog with "latest wins" semantics (a line
 * restored to its session-start state drops out of the changelog entirely), and
 * push an undo entry.
 */
export function applyFieldEdit<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  located: L,
  cardId: number,
  edit: FieldEdit<S>,
): void {
  const original = originalSnapshot(model, located, cardId)
  model.apply(edit.change)
  const result = edit.consolidate(ctx.sessionChanges, original)
  replaceSessionChanges(ctx, result.changes)
  model.editUndo().push({
    cardId,
    cardName: original.name,
    kind: 'edit',
    label: edit.label,
    inverse: [edit.inverse],
    ...changelogDelta(result),
  })
  resetStaleLastAdded(model, ctx, cardId)
}

/**
 * One edit-mode operation recorded as *several* events — a tag-set edit is one
 * `add-tag` / `remove-tag` per changed tag. The many-event counterpart of
 * {@link FieldEdit}: `changes` mutate the model in order, `inverse` restores
 * the pre-edit state in order, and `consolidate` folds the events into the
 * session changelog. Unlike a {@link FieldEdit}, the consolidation is not
 * handed the session-start snapshot: a per-tag edit is diffed against the
 * line's *current* state and cancels against pending opposites
 * ({@link consolidateTagEdits}), which is what makes "back to the original"
 * leave no trace — comparing to the session-start tags would re-log tags
 * already added this session.
 */
export type MultiEventEdit = {
  /** Short description for messages and the Undo menu item, e.g. `tags on Sol Ring`. */
  label: string
  /** The changes applied to the in-memory model now, in order. */
  changes: ChangeEvent[]
  /** The changes that restore the line's pre-edit state, in order. */
  inverse: ChangeEvent[]
  /** Consolidate the session changelog against its pending events. */
  consolidate: (changes: ChangeEvent[]) => ConsolidateManyResult
}

/**
 * Apply a many-event edit to an existing line and record it as ONE undo entry,
 * so Undo Last Edit reverts the whole gesture ("set the tags to …") rather than
 * one tag at a time. The changelog footprint is whatever the consolidation
 * added and cancelled, exactly as {@link applyFieldEdit} records it.
 */
export function applyMultiEventEdit<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  located: L,
  cardId: number,
  edit: MultiEventEdit,
): void {
  const original = originalSnapshot(model, located, cardId)
  for (const change of edit.changes) model.apply(change)
  const result = edit.consolidate(ctx.sessionChanges)
  replaceSessionChanges(ctx, result.changes)
  model.editUndo().push({
    cardId,
    cardName: original.name,
    kind: 'edit',
    label: edit.label,
    inverse: edit.inverse,
    ...changelogDeltaMany(result),
  })
  resetStaleLastAdded(model, ctx, cardId)
}

/** Re-render a line after an edit (apply replaces the line objects). */
export function logUpdatedLine<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  cardId: number,
  fallbackName: string,
): void {
  const updated = model.find(cardId)
  console.log(t('cli.edit.changedLine', { line: updated ? model.render(updated) : fallbackName }))
}

/** Prompt for and apply a note edit on an existing line (empty input clears the note). */
export async function editNote<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  located: L,
  cardId: number,
): Promise<void> {
  const { name, note } = model.snapshot(located)
  const edit = await promptNoteEdit(note)
  if (!edit) return
  applyFieldEdit(model, ctx, located, cardId, {
    label: t('cli.editLabel.note', { name }),
    change: createSetNoteChange(name, { note: edit.note, cardId }),
    inverse: createSetNoteChange(name, { note: edit.before, cardId }),
    consolidate: (changes, original) =>
      consolidateSetNote(changes, name, edit.note, original.note ?? '', cardId),
  })
  console.log(edit.note ? t('cli.edit.noteSet', { name }) : t('cli.edit.noteCleared', { name }))
}

/**
 * Prompt for and apply a tag-set edit on an existing line (empty input clears
 * every tag). The gesture is "set the tags to …", but it is recorded as one
 * event per tag that actually changed — diffed against the line's *current*
 * tags, which already reflect this session's earlier tag events — so that
 * re-adding a tag removed earlier in the session cancels the pending removal
 * instead of logging a second event ({@link consolidateTagEdits}).
 */
export async function editTags<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  located: L,
  cardId: number,
): Promise<void> {
  const { name, tags: current } = model.snapshot(located)
  const next = await promptTagsEdit(current)
  if (next === null) return
  // The same per-tag delta the changelog consolidation records, so the model
  // and the session changelog cannot disagree; swapping the arguments is the
  // exact inverse.
  applyMultiEventEdit(model, ctx, located, cardId, {
    label: t('cli.editLabel.tags', { name }),
    changes: tagEditChanges(name, next, current, cardId),
    inverse: tagEditChanges(name, current, next, cardId),
    consolidate: (changes) => consolidateTagEdits(changes, name, next, current, cardId),
  })
  console.log(
    next.length > 0
      ? t('cli.edit.tagsSet', { name, tags: formatCardTags(next) })
      : t('cli.edit.tagsCleared', { name }),
  )
}

/** Prompt for and apply a language change on an existing line. */
export async function editLanguage<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  located: L,
  cardId: number,
): Promise<void> {
  const { name, language: current } = model.snapshot(located)
  const language = await promptLanguageChoice(current)
  if (language === null || language === displayLanguage(current)) return
  applyFieldEdit(model, ctx, located, cardId, {
    label: t('cli.editLabel.language', { name }),
    change: createSetLanguageChange(name, { language, cardId }),
    inverse: createSetLanguageChange(name, { language: displayLanguage(current), cardId }),
    consolidate: (changes, original) =>
      consolidateSetLanguage(changes, name, language, original.language, cardId),
  })
  logUpdatedLine(model, cardId, name)
}

/** Run the list type's own per-entry action menu for `cardId` — its rows differ per type. */
export type SessionChangeEditEntry = (cardId: number) => Promise<void>

/**
 * Whether `cardId` still names the card called `name`. An id is not an identity
 * on its own: a removal releases its `&N` and a later add takes it back, so the
 * session-changes screen compares the name too before offering to edit a row.
 */
function sameCardIn<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  cardId: number,
  name: string,
): boolean {
  const located = model.find(cardId)
  return located !== null && model.snapshot(located).name === name
}

/**
 * Every change made this session — adds, field edits, removals and moves — for
 * the View Session Changes screen. Indices feed {@link discardSessionChangeAt}
 * and {@link editSessionChangeAt}, which walk the same concatenation.
 */
export function listSessionChanges<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
): SessionChangeItem[] {
  return listSessionChangeItems(model.sessionAdds(), model.editUndo(), (cardId, name) =>
    sameCardIn(model, cardId, name),
  )
}

/**
 * Run one {@link SessionChangeEditAction} against the card the session change at
 * `index` targets: the language picker directly, or the list type's own
 * per-entry action menu. The id is re-resolved rather than trusted, so a row
 * whose line went away between the listing and the choice does nothing.
 */
export async function editSessionChangeAt<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  index: number,
  action: SessionChangeEditAction,
  editEntry: SessionChangeEditEntry,
): Promise<void> {
  const cardId = sessionChangeCardId(model.sessionAdds(), model.editUndo(), index)
  if (cardId === undefined || model.find(cardId) === null) return
  switch (action) {
    case 'details':
      await editEntry(cardId)
      return
    case 'language':
      await editLanguageById(model, ctx, cardId)
      return
    default:
      assertNever(action)
  }
}

/**
 * Prompt for and apply a language change on the line with `cardId`, skipping the
 * per-entry action menu. Drives the `🌐 Change Language` add-mode shortcut and
 * the session-changes review screen; a stale id is a no-op.
 */
export async function editLanguageById<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  ctx: CardSessionContext,
  cardId: number,
): Promise<void> {
  const located = model.find(cardId)
  if (!located) return
  await editLanguage(model, ctx, located, cardId)
}

/**
 * Run the Set Custom Art action on an existing line. Deferred like every other
 * session edit: the `.art.json` sidecar is written by the save that writes the
 * list, so the session is only marked dirty here.
 */
export function editArt<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  located: L,
  cardId: number,
): Promise<void> {
  return editCardArt({
    filePath: model.filePath,
    cardId,
    cardName: model.snapshot(located).name,
    art: model.art,
    editUndo: model.editUndo(),
    markDirty: model.markDirty,
  })
}

/** The confirmation gate in front of a full-line removal. */
export async function confirmRemoval<L, S extends EditSnapshot>(
  model: EditModel<L, S>,
  located: L,
): Promise<boolean> {
  const confirmed = await ask<boolean>({
    type: 'confirm',
    message: t('cli.edit.confirmRemove', { line: model.render(located) }),
    subject: 'cli.prompt.subject.removeConfirm',
    initial: false,
  })
  return confirmed === true
}

/** Label of the operation Undo Last Edit would revert, or null when the stack is empty. */
export function lastEditLabel(editUndo: EditUndoEntry[]): string | null {
  return editUndo[editUndo.length - 1]?.label ?? null
}

/**
 * Discard the session change at `index` into the View Session Changes list,
 * whose first `addCount` rows are the session adds: an add is discarded through
 * the session-add machinery, anything else through a targeted undo of its
 * edit-mode operation. Returns whether a session add was discarded (the deck
 * strategy resets its last-added shortcuts in that case).
 */
export function discardSessionChangeAt(
  addCount: number,
  index: number,
  discardAdd: (index: number) => boolean,
  undoEditAt: (index: number) => void,
): boolean {
  if (index < addCount) return discardAdd(index)
  undoEditAt(index - addCount)
  return false
}
