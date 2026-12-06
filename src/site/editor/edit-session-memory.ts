import type { Accessor } from 'solid-js'
import { cardNamesById, deckCardNamesById } from '../../card/card-id'
import type { ChangeEvent } from '../../changes/change-event'
import type { EditorConfig } from '../../editor/editor-config'
import type { EndedLine, RememberedSession } from '../../editor/editor-model'
import { t } from '../../i18n/t'
import type { DeckData } from '../../list/deck'
import type { ListType } from '../../list/list-type'
import type { CollectionCardEntry, WantedListCardEntry } from '../../list/site-data'

/** The data each list type's editor holds: what its remembered baseline is. */
export type EditorDataByType = {
  deck: DeckData
  collection: CollectionCardEntry[]
  wanted: WantedListCardEntry[]
}

/**
 * One list's remembered edits (plus its display name, for export labels): the
 * whole pending list, which a resume replays, and the live changes, which are
 * what an export writes and what counts as work to lose. They differ by the
 * dormant category events (a `set-categories` whose card has no line), which
 * a resume keeps and nothing exports. Beside them, the list the changes were
 * recorded against (its baseline, held untyped here and typed again by the
 * list type in {@link baselineOf}) and its default labels; a null
 * baseline for edits appended to a list that was not open.
 */
type EditSession = RememberedSession<unknown> & {
  readonly name: string
  readonly live: readonly ChangeEvent[]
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
 * list and back while edit mode stays on. The open editor remembers its whole
 * session here, with the list it stands on, and resumes it on remount; the
 * cross-list "Remove all selected" and "Move all to list" append to lists that are
 * not currently open in an editor. Turning edit mode off clears every session, and a
 * reload drops them all (edit mode itself does not survive a reload).
 */
const sessions = new Map<string, EditSession>()

const keyOf = (kind: ListType, slug: string): string => `${kind}:${slug}`

/** A remembered list as its session key names it. */
type SessionKey = { kind: ListType; slug: string }

/** The list type and slug a session key names: the inverse of {@link keyOf}. */
function listOfKey(key: string): SessionKey {
  const separator = key.indexOf(':')
  return { kind: key.slice(0, separator) as ListType, slug: key.slice(separator + 1) }
}

/**
 * A session's baseline, typed again by its list type (`kind`, the key's, picks
 * `K`). The one place the stored baseline is typed: sound because the key's list type fixes the data type, as
 * only `rememberEditSession` with the same `K` writes under it (an append
 * writes a null baseline). A baseline of another shape would make `sameLines`
 * throw, not answer false.
 */
function baselineOf<K extends ListType>(
  _kind: K,
  session: EditSession,
): EditorDataByType[K] | null {
  return session.baseline as EditorDataByType[K] | null
}

/**
 * Replace a list's remembered edits: `session` the whole pending list with
 * the list it stands on, `live` the pending changes without the dormant ones.
 */
export function rememberEditSession<K extends ListType>(
  kind: K,
  slug: string,
  name: string,
  session: RememberedSession<EditorDataByType[K]>,
  live: readonly ChangeEvent[],
): void {
  sessions.set(keyOf(kind, slug), {
    name,
    changes: [...session.changes],
    live: [...live],
    baseline: session.baseline,
    listLabels: session.listLabels,
  })
}

/**
 * Whether a list has a remembered session: it was opened in an editor (or
 * targeted by a cross-list removal) this session, with or without edits.
 */
export function hasRememberedSession(kind: ListType, slug: string): boolean {
  return sessions.has(keyOf(kind, slug))
}

/** What a public editor's config takes from this memory: how a list resumes, and how its edits are remembered. */
export type SessionMemory<K extends ListType> = Required<
  Pick<EditorConfig<EditorDataByType[K]>, 'resume' | 'remember'>
>

/**
 * The session memory of one list type, for an editor's config: `resume`
 * recalls a list's remembered session (what a resume replays), and
 * `remember` records it under `name()`, read when it is remembered.
 */
export function sessionMemoryFor<K extends ListType>(
  kind: K,
  name: Accessor<string>,
): SessionMemory<K> {
  return {
    resume: (slug) => {
      const session = sessions.get(keyOf(kind, slug))
      if (session === undefined) return undefined
      const { changes, listLabels } = session
      return { changes, baseline: baselineOf(kind, session), listLabels }
    },
    remember: (slug, session, live) => rememberEditSession(kind, slug, name(), session, live),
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
  // An existing entry keeps the list its changes were recorded against; a
  // new one has none, so its changes are re-aimed by card name when resumed.
  sessions.set(keyOf(kind, slug), {
    name,
    changes: [...(existing?.changes ?? []), ...changes],
    live: [...(existing?.live ?? []), ...changes],
    baseline: existing?.baseline ?? null,
    listLabels: existing?.listLabels,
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
    snapshots.push({
      ...listOfKey(key),
      name: session.name,
      changes: [...session.live],
    })
  }
  return snapshots
}

/** A remembered list (its type and display name) and the lines its pending changes made. */
export type MadeLines = {
  readonly list: { readonly kind: ListType; readonly name: string }
  readonly lines: readonly EndedLine[]
}

/**
 * The lines each remembered session's pending changes made: the `&N` and card
 * of each `add` / `move-to` whose `&N` the session's baseline does not hold
 * under that card. A `+` on a line the baseline holds made no line, and a
 * session without a baseline (edits appended to a list that was not open) made
 * none. One entry per session that made a line, in insertion order.
 */
export function rememberedMadeLines(): MadeLines[] {
  const made: MadeLines[] = []
  for (const [key, session] of sessions) {
    const { kind } = listOfKey(key)
    const names = baselineNamesById(kind, session)
    if (names === null) continue
    const lines: EndedLine[] = []
    for (const change of session.changes) {
      if (change.action !== 'add' && change.action !== 'move-to') continue
      if (change.cardId === undefined || names.get(change.cardId) === change.cardName) continue
      lines.push({ name: change.cardName, cardId: change.cardId })
    }
    if (lines.length > 0) made.push({ list: { kind, name: session.name }, lines })
  }
  return made
}

/** The card each `&N` of a session's baseline names, by the list type's own lookup; null without a baseline. */
function baselineNamesById(kind: ListType, session: EditSession): Map<number, string> | null {
  if (kind === 'deck') {
    const deck = baselineOf(kind, session)
    return deck === null ? null : deckCardNamesById(deck)
  }
  const entries = baselineOf(kind, session)
  return entries === null ? null : cardNamesById(entries)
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
