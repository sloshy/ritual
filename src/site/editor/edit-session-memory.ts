import type { Accessor } from 'solid-js'
import type { ChangeEvent } from '../../changes/change-event'
import type { EditorConfig } from '../../editor/editor-config'
import { t } from '../../i18n/t'
import type { ListType } from '../../list/list-type'

/**
 * One list's remembered edits (plus its display name, for export labels): the
 * whole pending list, which a restore replays, and the live changes, which are
 * what an export writes and what counts as work to lose. They differ by the
 * dormant category events (a `set-categories` whose card has no line), which
 * a restore keeps and nothing exports.
 */
type EditSession = {
  name: string
  changes: ChangeEvent[]
  live: ChangeEvent[]
}

/** A list's remembered live changes, as surfaced by {@link listEditSessions}. */
export type EditSessionSnapshot = {
  kind: ListType
  slug: string
  name: string
  changes: ChangeEvent[]
}

/**
 * In-memory store of each list's pending edits for the current page session.
 *
 * Where {@link './edit-session-storage'} is opt-in localStorage that survives a
 * reload, this is plain module state that lives only as long as the page. It backs
 * persistent edit mode: a visitor's edits to one list survive navigating to another
 * list and back while edit mode stays on. The open editor mirrors its live changes
 * here and restores them on remount; the cross-list "Remove all selected" and "Move
 * all to list" append to lists that are not currently open in an editor. Turning edit mode off clears every
 * session, and a reload drops them all (edit mode itself does not survive a reload).
 */
const sessions = new Map<string, EditSession>()

const keyOf = (kind: ListType, slug: string): string => `${kind}:${slug}`

/**
 * Replace a list's remembered edits: `changes` the whole pending list, `live`
 * the pending changes without the dormant ones.
 */
export function rememberEditSession(
  kind: ListType,
  slug: string,
  name: string,
  changes: readonly ChangeEvent[],
  live: readonly ChangeEvent[],
): void {
  sessions.set(keyOf(kind, slug), { name, changes: [...changes], live: [...live] })
}

/**
 * The whole pending list remembered for a list this session (what a restore
 * replays), or undefined if the list
 * has not been opened in an editor (nor targeted by a cross-list removal) yet. An
 * empty array means the list was opened but currently has no edits.
 */
export function recallEditSession(kind: ListType, slug: string): ChangeEvent[] | undefined {
  return sessions.get(keyOf(kind, slug))?.changes
}

/** What a public editor's config takes from this memory: how a list resumes, and how its edits are remembered. */
export type SessionMemory = Required<Pick<EditorConfig<unknown>, 'resume' | 'remember'>>

/**
 * The session memory of one list type, for an editor's config: `resume`
 * recalls a list's remembered edits, and `remember` records them under
 * `name()`, read when they are remembered.
 */
export function sessionMemoryFor(kind: ListType, name: Accessor<string>): SessionMemory {
  return {
    resume: (slug) => recallEditSession(kind, slug),
    remember: (slug, changes, live) => rememberEditSession(kind, slug, name(), changes, live),
  }
}

/**
 * Append changes onto a list's remembered session, creating one if none exists.
 * Used by the cross-list "Remove all selected" and "Move all to list" for lists that
 * are not the one currently open in an editor, so the removals and moves apply when
 * that list is next opened.
 */
export function appendEditSession(
  kind: ListType,
  slug: string,
  name: string,
  changes: readonly ChangeEvent[],
): void {
  if (changes.length === 0) return
  const existing = sessions.get(keyOf(kind, slug))
  sessions.set(keyOf(kind, slug), {
    name,
    changes: [...(existing?.changes ?? []), ...changes],
    live: [...(existing?.live ?? []), ...changes],
  })
}

/** Whether any remembered session currently holds at least one pending change (a live one). */
export function hasAnyEditSession(): boolean {
  for (const session of sessions.values()) {
    if (session.live.length > 0) return true
  }
  return false
}

/**
 * Every remembered session that currently holds at least one pending edit, in
 * insertion order. Backs the export panel's "all lists" scope, so the visitor can
 * export the edits accumulated across every list touched this session.
 */
export function listEditSessions(): EditSessionSnapshot[] {
  const snapshots: EditSessionSnapshot[] = []
  for (const [key, session] of sessions) {
    if (session.live.length === 0) continue
    const separator = key.indexOf(':')
    snapshots.push({
      kind: key.slice(0, separator) as ListType,
      slug: key.slice(separator + 1),
      name: session.name,
      changes: [...session.live],
    })
  }
  return snapshots
}

/** Forget every remembered session — called when edit mode is turned off. */
export function clearEditSessions(): void {
  sessions.clear()
}

/**
 * Whether leaving edit mode would lose work, and therefore has to be confirmed.
 * Because edits to other lists this session also persist in memory, this is true
 * when the current list has pending changes OR any other session does — not just
 * the list currently open. Shared by every public list editor's exit.
 *
 * Answering "is confirmation needed?" rather than running the prompt is what
 * lets the confirmation be a real dialog: `window.confirm` is a blocking browser
 * string that no catalog can reach and no theme can style.
 * {@link EditViewFrame} owns the dialog.
 */
export function needsDiscardConfirm(currentChangeCount: number): boolean {
  return currentChangeCount > 0 || hasAnyEditSession()
}

/**
 * The blocking-prompt form of {@link needsDiscardConfirm}, for the one caller
 * that has no editor mounted and therefore no dialog to open: the navbar's
 * Edit/Done toggle on a non-list page (`src/site/app.tsx`). It is the last
 * `window.confirm` on this path and goes away when that toggle grows a
 * `ConfirmDialog` of its own.
 */
export function confirmDiscardOnExit(currentChangeCount: number): boolean {
  if (!needsDiscardConfirm(currentChangeCount)) return true
  return window.confirm(t('site.editor.exitTitle'))
}
