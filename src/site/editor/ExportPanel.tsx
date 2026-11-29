import {
  type Component,
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
} from 'solid-js'
import type { ChangeEvent } from '../../changes/change-event'
import { formatChange } from '../../changes/change-message'
import { useT, useTSegments } from '../../ui/i18n'
import type { ListType } from '../../list/list-type'
import { LIST_TYPE_DISPLAY } from '../../list/list-type'
import { downloadTextFile } from './download'

/**
 * A "download the updated list file" action (deck .txt, collection .md/.csv, etc.).
 *
 * `label` is an accessor, not a string: the actions are built once when the
 * editor mounts, so a rendered label would be stuck in the language that was
 * active then. Reading it inside the panel's JSX makes it locale-reactive.
 */
export type ListFileExport = {
  label: () => string
  filename: string
  /** Built lazily so it reflects the latest edits when clicked. */
  build: () => string
  mime?: string
}

/** One list's pending edits, as offered by the export panel's scope picker. */
export type ExportListGroup = {
  kind: ListType
  slug: string
  name: string
  changes: ChangeEvent[]
}

/**
 * Which edits an export covers: the open list only, the lists that make up the
 * combined view currently being browsed, or every list edited this session.
 */
export type ExportScope = 'current' | 'combined' | 'all'

/**
 * The edits the panel shows, taken by the opener in the click that opens it:
 * the panel must not reshuffle if a change count moves while it is up.
 */
export type ExportSnapshot = {
  /**
   * The list currently open in the editor, with its pending changes, or `null`
   * when exporting off a list page (a combined view or a directory). When null,
   * the "This list" scope is shown disabled and the default scope is "all".
   */
  readonly current: ExportListGroup | null
  /** Every list with pending edits this session (including the current one). */
  readonly all: ExportListGroup[]
  /**
   * When browsing a combined view, the edited member lists that make it up (the
   * intersection of the combined selection with the lists edited this session);
   * `null` off a combined view, which hides the "Current lists" scope.
   */
  readonly combined: ExportListGroup[] | null
}

type ExportPanelProps = {
  /** The edits to export; the panel is open while it is non-null. */
  snapshot: ExportSnapshot | null
  onClose: () => void
  /**
   * Filename for the downloaded change-list JSON (current-list scope). Optional
   * because the "This list" scope is unreachable off a list page (no `current`);
   * falls back to {@link bundleFilename} if omitted.
   */
  jsonFilename?: string
  /** Filename for the downloaded multi-list bundle JSON (all-lists scope). */
  bundleFilename: string
  /** Filename for the downloaded combined-view bundle JSON (current-lists scope). */
  combinedFilename?: string
  /**
   * Serialize the change list of `lists`: the snapshot's groups for the active
   * scope, so the file holds what the panel shows.
   */
  buildJson: (lists: readonly ExportListGroup[]) => string
  /**
   * Optional "download updated file" actions specific to the list type. Each
   * builds from the editor as it is when clicked: an updated file needs the
   * list's data, which the snapshot does not hold.
   */
  fileExports?: ListFileExport[]
  /**
   * Persist the current edits to this browser (opt-in localStorage), read from
   * the editor when clicked: a saved session holds the whole pending list,
   * dormant category events included, which the snapshot does not.
   */
  onSaveToBrowser?: () => void
  /** Remove any saved session for this list. */
  onClearSaved?: () => void
  /** Whether a saved session currently exists (shows the Clear action). */
  hasSavedSession?: boolean
}

/** Whether a list other than the open one has edits in `snapshot`. */
function hasOtherLists(snapshot: ExportSnapshot): boolean {
  const c = snapshot.current
  return snapshot.all.some((g) => !(c && g.kind === c.kind && g.slug === c.slug))
}

/**
 * The scope a snapshot opens on. Off a list page there is no "this list" to
 * export, so the broadest scope; on a list, that list unless it has no edits
 * of its own while other lists do (exporting them is then the only useful
 * action, so the visitor isn't staring at "0 changes").
 */
function initialScope(snapshot: ExportSnapshot | null): ExportScope {
  if (!snapshot?.current) return 'all'
  return snapshot.current.changes.length === 0 && hasOtherLists(snapshot) ? 'all' : 'current'
}

/** The groups of `snapshot` that `scope` covers: what an export of that scope writes. */
function groupsInScope(snapshot: ExportSnapshot | null, scope: ExportScope): ExportListGroup[] {
  if (!snapshot) return []
  if (scope === 'current') return snapshot.current ? [snapshot.current] : []
  if (scope === 'combined') return snapshot.combined ?? []
  return snapshot.all
}

/**
 * The public editor's "commit" surface. Instead of saving to a server, it lets the
 * visitor download or copy their edits: a change-list JSON (which can be imported
 * via the admin site or `ritual import-changes`) and/or an updated list file with
 * the edits applied. When other lists were also edited this session, a scope
 * toggle switches between exporting just the open list's changes and a bundle of
 * every list's changes, and the pending changes can be reviewed before exporting.
 */
export const ExportPanel: Component<ExportPanelProps> = (props) => {
  const t = useT()
  const tSegments = useTSegments()
  const open = createMemo(() => props.snapshot !== null)
  const snapshot = (): ExportSnapshot | null => props.snapshot
  // The per-open values start again with each snapshot the opener installs:
  // the transient feedback, the review toggle and the snapshot's own scope.
  const [copied, setCopied] = createSignal<'copied' | 'failed' | null>(() => {
    void props.snapshot
    return null
  })
  let copiedTimer: ReturnType<typeof setTimeout> | null = null
  onCleanup(() => {
    if (copiedTimer !== null) clearTimeout(copiedTimer)
  })
  const [saved, setSaved] = createSignal<boolean>(() => {
    void props.snapshot
    return false
  })
  const [scope, setScope] = createSignal<ExportScope>(() => initialScope(props.snapshot))
  const [reviewOpen, setReviewOpen] = createSignal<boolean>(() => {
    void props.snapshot
    return false
  })

  // Plain accessors projecting off the snapshot (which only changes when the
  // panel opens) — no createMemo needed for these trivial reads.
  const currentGroup = (): ExportListGroup | null => snapshot()?.current ?? null
  const snapshotAllGroups = (): ExportListGroup[] => snapshot()?.all ?? []
  const snapshotCombinedGroups = (): ExportListGroup[] | null => snapshot()?.combined ?? null

  const hasCurrent = (): boolean => currentGroup() != null
  const isCombinedView = (): boolean => snapshotCombinedGroups() != null

  /** Whether any list other than the open one has edits (drives the scope picker). */
  const otherListsExist = (): boolean => {
    const taken = snapshot()
    return taken !== null && hasOtherLists(taken)
  }

  const currentCount = (): number => currentGroup()?.changes.length ?? 0
  const allCount = (): number => snapshotAllGroups().reduce((sum, g) => sum + g.changes.length, 0)
  const allListCount = (): number => snapshotAllGroups().length
  const combinedCount = (): number =>
    (snapshotCombinedGroups() ?? []).reduce((sum, g) => sum + g.changes.length, 0)
  const combinedListCount = (): number => (snapshotCombinedGroups() ?? []).length

  // The effective scope, guarding against a stale selection when the available
  // scopes change (e.g. "current" with no open list falls back to "all").
  const activeScope = createMemo((): ExportScope => {
    const s = scope()
    if (s === 'current' && !hasCurrent()) return 'all'
    if (s === 'combined' && !isCombinedView()) return 'all'
    return s
  })

  const scopeCount = (): number =>
    activeScope() === 'current'
      ? currentCount()
      : activeScope() === 'combined'
        ? combinedCount()
        : allCount()

  /** Whether to show the scope picker: off a list, or when there's an alternative. */
  const showScope = (): boolean => !hasCurrent() || otherListsExist() || isCombinedView()

  /** The list groups covered by the active scope, for the review section. */
  const scopedGroups = createMemo((): ExportListGroup[] => {
    const active = activeScope()
    if (active === 'current') {
      const current = currentGroup()
      return current && current.changes.length > 0 ? [current] : []
    }
    const groups = active === 'combined' ? (snapshotCombinedGroups() ?? []) : snapshotAllGroups()
    return groups.filter((g) => g.changes.length > 0)
  })

  // Close on Escape, matching the site's other dialogs.
  createEffect(open, (isOpen) => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const downloadJson = () => {
    const filename =
      activeScope() === 'current'
        ? (props.jsonFilename ?? props.bundleFilename)
        : activeScope() === 'combined'
          ? (props.combinedFilename ?? props.bundleFilename)
          : props.bundleFilename
    downloadTextFile(
      filename,
      props.buildJson(groupsInScope(snapshot(), activeScope())),
      'application/json',
    )
  }

  const copyJson = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(props.buildJson(groupsInScope(snapshot(), activeScope())))
      setCopied('copied')
    } catch {
      setCopied('failed')
    }
    if (copiedTimer !== null) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      setCopied(null)
      copiedTimer = null
    }, 2000)
  }

  return (
    <Show when={open()}>
      <div
        class="export-panel-backdrop"
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose()
        }}
      >
        <div
          class="export-panel"
          role="dialog"
          aria-modal="true"
          aria-label={t('site.editor.exportTitle')}
        >
          <div class="export-panel-header">
            <h3 class="export-panel-title">{t('site.editor.exportTitle')}</h3>
            <button
              type="button"
              class="export-panel-close"
              aria-label={t('ui.dialog.close')}
              onClick={() => props.onClose()}
            >
              ×
            </button>
          </div>

          <Show when={showScope()}>
            <div class="export-panel-scope" role="group" aria-label={t('site.editor.exportScope')}>
              <button
                type="button"
                class="export-panel-scope-option"
                data-active={activeScope() === 'current' ? 'true' : 'false'}
                aria-pressed={activeScope() === 'current' ? 'true' : 'false'}
                disabled={!hasCurrent()}
                title={hasCurrent() ? undefined : t('site.editor.scopeThisListHint')}
                onClick={() => setScope('current')}
              >
                {t('site.editor.scopeThisList', { count: currentCount() })}
              </button>
              <Show when={isCombinedView()}>
                <button
                  type="button"
                  class="export-panel-scope-option"
                  data-active={activeScope() === 'combined' ? 'true' : 'false'}
                  aria-pressed={activeScope() === 'combined' ? 'true' : 'false'}
                  onClick={() => setScope('combined')}
                >
                  {t('site.editor.scopeCurrentLists', { count: combinedCount() })}
                </button>
              </Show>
              <button
                type="button"
                class="export-panel-scope-option"
                data-active={activeScope() === 'all' ? 'true' : 'false'}
                aria-pressed={activeScope() === 'all' ? 'true' : 'false'}
                onClick={() => setScope('all')}
              >
                {t('site.editor.scopeAllLists', { count: allCount() })}
              </button>
            </div>
          </Show>

          <p class="export-panel-count">
            <Switch
              fallback={t('site.editor.exporting', {
                changes: t('domain.count.changes', { count: currentCount() }),
              })}
            >
              <Match when={activeScope() === 'all'}>
                {t('site.editor.exportingAcross', {
                  changes: t('domain.count.changes', { count: allCount() }),
                  lists: t('domain.count.lists', { count: allListCount() }),
                })}
              </Match>
              <Match when={activeScope() === 'combined'}>
                {t('site.editor.exportingAcross', {
                  changes: t('domain.count.changes', { count: combinedCount() }),
                  lists: t('domain.count.lists', { count: combinedListCount() }),
                })}
              </Match>
            </Switch>
          </p>

          <Show when={scopeCount() > 0}>
            <button
              type="button"
              class="btn btn-secondary export-panel-review-toggle"
              aria-expanded={reviewOpen() ? 'true' : 'false'}
              onClick={() => setReviewOpen(!reviewOpen())}
            >
              {reviewOpen() ? t('site.editor.reviewHide') : t('site.editor.reviewShow')}
            </button>
            <Show when={reviewOpen()}>
              <div class="export-panel-review" data-scope={activeScope()}>
                <For each={scopedGroups()}>
                  {(group) => (
                    <div class="export-panel-review-group">
                      <div class="export-panel-review-list">
                        {t('site.editor.reviewGroup', {
                          icon: LIST_TYPE_DISPLAY[group.kind].icon,
                          name: group.name,
                          changes: t('domain.count.changes', { count: group.changes.length }),
                        })}
                      </div>
                      <ul class="export-panel-review-changes">
                        <For each={group.changes}>
                          {(change) => <li>{formatChange(change)}</li>}
                        </For>
                      </ul>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>

          <div class="export-panel-actions">
            <button
              type="button"
              class="btn btn-secondary"
              disabled={scopeCount() === 0}
              onClick={downloadJson}
            >
              {t('site.editor.downloadJson')}
            </button>
            <button
              type="button"
              class="btn btn-secondary"
              disabled={scopeCount() === 0}
              onClick={() => void copyJson()}
            >
              {copied() === 'copied'
                ? t('site.editor.copied')
                : copied() === 'failed'
                  ? t('site.export.copyFailed')
                  : t('site.editor.copyJson')}
            </button>
            <For each={props.fileExports ?? []}>
              {(fx) => (
                <button
                  type="button"
                  class="btn btn-secondary"
                  onClick={() => downloadTextFile(fx.filename, fx.build(), fx.mime)}
                >
                  {fx.label()}
                </button>
              )}
            </For>
          </div>

          <p class="export-panel-hint">
            <For
              each={tSegments('site.editor.applyHint', {
                // i18n-exempt: a command line for the user to type, spelled as the CLI parses it
                command: 'ritual import-changes',
              })}
            >
              {(segment) =>
                segment.kind === 'param' ? <code>{segment.value}</code> : segment.value
              }
            </For>
          </p>

          <Show when={props.onSaveToBrowser != null}>
            <div class="export-panel-persist">
              <div class="export-panel-actions">
                <button
                  type="button"
                  class="btn btn-secondary"
                  disabled={currentCount() === 0}
                  onClick={() => {
                    props.onSaveToBrowser?.()
                    setSaved(true)
                    setTimeout(() => setSaved(false), 2000)
                  }}
                >
                  {saved() ? t('site.editor.savedToBrowser') : t('site.editor.saveToBrowser')}
                </button>
                <Show when={props.hasSavedSession}>
                  <button
                    type="button"
                    class="btn btn-secondary"
                    onClick={() => props.onClearSaved?.()}
                  >
                    {t('site.editor.clearSaved')}
                  </button>
                </Show>
              </div>
              <p class="export-panel-hint">{t('site.editor.browserOnlyHint')}</p>
            </div>
          </Show>
        </div>
      </div>
    </Show>
  )
}
