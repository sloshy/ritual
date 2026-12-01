/**
 * The list an editor edits, as a request: an async memo keyed by the host's
 * selection. The editor's session is a writable derivation over it, so a new
 * load (another list, or the same list re-read with `refresh`) replaces the
 * session when it lands.
 */

import { createMemo, onCleanup, type Accessor, type SourceAccessor } from 'solid-js'
import type { LoadMarker } from './editor-model'

/**
 * Loads one list. Returns the load or a promise for it, or throws / rejects
 * with a `SyncMessageError` the boundary words. **Every call returns a fresh
 * object**: the editor's session is re-derived when the load's identity
 * changes, which is how a re-read replaces it.
 */
export type ListLoader<TLoad> = (slug: string, signal: AbortSignal) => Promise<TLoad> | TLoad

/** A list's load as the editor reads it: null with nothing selected, pending while it loads, throwing when it failed. */
export type ListSource<TLoad> = SourceAccessor<TLoad | null>

/**
 * The load of the list `slug` names, re-asked when the slug's value changes
 * (and only then: the session holding the user's edits is replaced whenever
 * the load re-runs, so the source gates its own key). A request still out
 * when the slug moves on (or the source is re-asked) is aborted. `TLoad` is
 * an object a load creates afresh, never null: null means nothing selected.
 */
export function createListSource<TLoad extends LoadMarker>(
  load: ListLoader<TLoad>,
  slug: Accessor<string | null>,
): ListSource<TLoad> {
  const key = createMemo(slug)
  return createMemo<TLoad | null>((): Promise<TLoad> | TLoad | null => {
    const selected = key()
    if (selected === null) return null
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return load(selected, controller.signal)
  })
}
