import { listIdentityKey, type ListIdentityKey, type ListInfo } from '../../../list/list-identity'
import { type Accessor, action, createMemo, createOptimistic, createSignal, latest } from 'solid-js'
import {
  changeSetFromEvents,
  cloneSets,
  combineSetsInto,
  deleteSetAt,
  retimeSetAt,
  serializeChangeSets,
  sortNewestFirst,
  type ChangeSet,
} from '../../../changes/changelog-blocks'
import type { ChangeEvent } from '../../../changes/change-event'
import type { HistoryLoadResponse } from '../../api/history'
import { apiMessage } from '../../../api/result'
import type { ApiActionMessage } from '../../../api/result'
import type { SyncMessage } from '../../../sync/message'
import { call, reloaded } from '../../../ui/action'
import * as api from '../api'
import { errorText, failureMessage, isSaveConflict } from '../api-client'
import { createNotice } from '../notice'

export type UseHistorySessionResult = {
  /** Held unrendered; render with `useApiText()` so a language switch relabels it. */
  error: Accessor<ApiActionMessage | null>
  /** Held unrendered, like {@link UseHistorySessionResult.error}. */
  status: Accessor<ApiActionMessage | null>
  /** True while a save is in flight, until the re-read of what it stored has landed. */
  saving: Accessor<boolean>
  /** True while a save or a {@link UseHistorySessionResult.reload} is in flight: nothing may be edited. */
  busy: Accessor<boolean>
  /**
   * Why the last save was refused, when the history had changed since it was
   * loaded. Stays up, whatever is edited, until the stored history is loaded.
   */
  conflict: Accessor<ApiActionMessage | null>

  /** Every list, async: read it inside the page's boundary. */
  lists: Accessor<ListInfo[]>
  /** The selected list's key as committed; what the detail boundary is keyed on. */
  selectedId: Accessor<ListIdentityKey | null>
  /** The selected list's key including a pick still loading: what the picker shows. */
  selectedIdNow: Accessor<ListIdentityKey | null>
  /** The selected list, async (it reads {@link UseHistorySessionResult.lists}). */
  selectedList: Accessor<ListInfo | null>
  /** Choose (or clear) the list whose change history is being edited; drops any edits. */
  selectList: (id: ListIdentityKey | null) => void

  /** Current change sets in display order (newest first). Async: read inside the detail boundary. */
  sets: Accessor<ChangeSet[]>
  /** Whether the edits differ from what was loaded. Reads only the edits, so it never pends. */
  dirty: Accessor<boolean>
  canUndo: Accessor<boolean>
  undoCount: Accessor<number>
  /** Whether a "rewrite with defaults" would produce any events. Async, like `sets`. */
  canRewrite: Accessor<boolean>

  originalSetCount: Accessor<number>
  originalLineCount: Accessor<number>
  lineCount: Accessor<number>

  deleteSet: (index: number) => void
  combineSets: (targetIndex: number, otherIndex: number) => void
  retimeSet: (index: number, timestamp: string) => void
  rewriteWithDefaults: () => void
  undo: () => void
  discard: () => void
  /** Drop the edits and load the history as it is stored now. */
  reload: () => void
  /** Save the edits, then re-read the list so the page shows what the server stored. */
  save: () => void
}

/**
 * The user's unsaved edits to the selected list's change history (choosing a
 * list drops them). `baseline` is the loaded history serialized, so `dirty`
 * compares without reading the detail. `contentHash` is the loaded file's, so a
 * save names the version the edits were made on.
 */
type HistoryEdits = {
  contentHash: string
  header: string
  baseline: string
  sets: ChangeSet[]
  undoStack: ChangeSet[][]
}

const lineTotal = (sets: readonly ChangeSet[]): number =>
  sets.reduce((n, s) => n + s.lines.length, 0)

export function useHistorySession(): UseHistorySessionResult {
  const notice = createNotice()
  const [conflict, setConflict] = createSignal<ApiActionMessage | null>(null)
  const [reloading, setReloading] = createOptimistic(false)
  const busy = (): boolean => notice.busy() || reloading()

  const lists = createMemo(() =>
    api.lists({
      fallback: ({ reason }) => apiMessage('admin.history.loadListsFailed', { reason }),
    }),
  )
  const [selectedId, setSelectedId] = createSignal<ListIdentityKey | null>(null)
  const selectedList = createMemo(() => {
    const id = selectedId()
    return id ? (lists().find((l) => listIdentityKey(l) === id) ?? null) : null
  })
  const detail = createMemo((): Promise<HistoryLoadResponse> | null => {
    const list = selectedList()
    return list ? api.history(list) : null
  })
  // A plain signal on purpose: `dirty` reads it in the navigation guard and the
  // unload prompt, where a read of the detail could still be pending.
  const [edits, setEdits] = createSignal<HistoryEdits | null>(null)

  const loadedSets = createMemo(() => sortNewestFirst(detail()?.sets ?? []))
  const sets = createMemo(() => edits()?.sets ?? loadedSets())
  const lineCount = createMemo(() => lineTotal(sets()))
  const originalSetCount = createMemo(() => loadedSets().length)
  const originalLineCount = createMemo(() => lineTotal(loadedSets()))
  const defaultEvents = (): ChangeEvent[] => detail()?.defaultEvents ?? []
  const canRewrite = createMemo(() => defaultEvents().length > 0)

  const dirty = createMemo(() => {
    const current = edits()
    return (
      current !== null &&
      serializeChangeSets({ header: current.header, sets: current.sets }) !== current.baseline
    )
  })
  const undoCount = createMemo(() => edits()?.undoStack.length ?? 0)
  const canUndo = createMemo(() => undoCount() > 0)

  /**
   * The edits to build on: the current ones, or a fresh copy of what was
   * loaded. Handlers only, and only from controls inside the detail boundary,
   * so the detail has loaded when this reads it.
   */
  const working = (): HistoryEdits | null => {
    const current = edits()
    if (current !== null) return current
    const loaded = detail()
    if (loaded === null) return null
    const base = loadedSets()
    return {
      contentHash: loaded.contentHash,
      header: loaded.header,
      baseline: serializeChangeSets({ header: loaded.header, sets: base }),
      sets: base,
      undoStack: [],
    }
  }

  /** Snapshot the current sets for undo, then apply what `compute` returns (`null`: nothing to do). */
  const applyMutation = (compute: (current: ChangeSet[]) => ChangeSet[] | null): void => {
    const current = working()
    if (current === null) return
    const next = compute(current.sets)
    if (next === null) return
    setEdits({
      ...current,
      undoStack: [...current.undoStack, cloneSets(current.sets)],
      sets: sortNewestFirst(next),
    })
    notice.clear()
  }

  const deleteSet = (index: number): void => applyMutation((current) => deleteSetAt(current, index))

  const combineSets = (targetIndex: number, otherIndex: number): void =>
    applyMutation((current) =>
      targetIndex === otherIndex ? null : combineSetsInto(current, targetIndex, otherIndex),
    )

  const retimeSet = (index: number, timestamp: string): void =>
    applyMutation((current) => {
      const target = current[index]
      return !target || target.timestamp === timestamp
        ? null
        : retimeSetAt(current, index, timestamp)
    })

  const rewriteWithDefaults = (): void => {
    const events = defaultEvents()
    if (events.length === 0) return
    applyMutation(() => [changeSetFromEvents(new Date().toISOString(), events)])
  }

  const undo = (): void => {
    const current = edits()
    const previous = current?.undoStack.at(-1)
    if (!current || !previous) return
    // The edits object stays, so `dirty` turns false once the sets are back at the baseline.
    setEdits({
      ...current,
      sets: sortNewestFirst(previous),
      undoStack: current.undoStack.slice(0, -1),
    })
    notice.clear()
  }

  const discard = (): void => {
    setEdits(null)
    notice.clear()
  }

  const selectList = (id: ListIdentityKey | null): void => {
    setSelectedId(id)
    setEdits(null)
    setConflict(null)
    notice.clear()
  }

  /**
   * Save the selected list's edits, then re-read it. The page locks the list
   * picker while this runs, so the result applies to the selected list without
   * a check.
   */
  const saveSets = action(function* (list: ListInfo, toSave: HistoryEdits) {
    notice.begin()
    let message: SyncMessage | null
    try {
      message = yield* call(api.saveHistory(list, toSave.sets, toSave.contentHash))
    } catch (error) {
      const fallback = apiMessage('admin.history.saveFailed', { reason: errorText(error) })
      if (isSaveConflict(error)) setConflict(failureMessage(error, fallback))
      else notice.fail(error, fallback)
      return
    }
    setEdits(null)
    setConflict(null)
    notice.succeed(message ?? apiMessage('admin.history.saved'))
    yield reloaded(detail)
  })

  const save = (): void => {
    const list = selectedList()
    const current = edits()
    if (!list || current === null || !dirty() || busy()) return
    void saveSets(list, current)
  }

  // The edits and the conflict go in the frame that shows the stored history.
  const reloadStored = action(function* () {
    setReloading(true)
    setEdits(null)
    setConflict(null)
    notice.clear()
    yield reloaded(detail)
  })

  const reload = (): void => {
    if (!busy()) void reloadStored()
  }

  return {
    error: notice.error,
    status: notice.status,
    saving: notice.busy,
    busy,
    conflict,
    lists,
    selectedId,
    selectedIdNow: () => latest(selectedId),
    selectedList,
    selectList,
    sets,
    dirty,
    canUndo,
    undoCount,
    canRewrite,
    originalSetCount,
    originalLineCount,
    lineCount,
    deleteSet,
    combineSets,
    retimeSet,
    rewriteWithDefaults,
    undo,
    discard,
    reload,
    save,
  }
}
