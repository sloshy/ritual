import type { JSX } from '@solidjs/web'
import { Show, createSignal, onSettled, useContext } from 'solid-js'
import type { ChangeEvent } from '../../changes/change-event'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { useT } from '../../ui/i18n'
import {
  type ChangeBundleList,
  CHANGE_BUNDLE_FILENAME,
  bundleFromChangeGroups,
  serializeChangeBundle,
} from '../../changes/change-bundle'
import type { ListType } from '../../list/list-type'
import type { ImportResult } from '../../editor/editor-config'
import type { RememberedSession } from '../../editor/editor-model'
import { ImportChangesDialog } from '../../editor/components/ImportChangesDialog'
import type { BulkEditBundle } from '../../list-view/selection-edit-actions'
import { type EditView, useEditChrome } from './edit-chrome'
import { SiteSessionContext } from '../site-session'
import {
  ExportPanel,
  type ExportListGroup,
  type ExportSnapshot,
  type ListFileExport,
} from './ExportPanel'
import {
  saveEditSession,
  loadEditSession,
  clearEditSession,
  hasEditSession,
} from './edit-session-storage'
import {
  listEditSessions,
  needsDiscardConfirm,
  rememberEditSession,
  hasRememberedSession,
  type EditorDataByType,
} from './edit-session-memory'

type EditViewFrameProps<K extends ListType> = {
  changeCount: number
  onDiscard: () => void
  onExit: () => void
  /** Filename for the downloaded change JSON when exporting just this list. */
  jsonFilename: string
  /** The list's kind, keying its sessions and change-bundle entries. */
  kind: K
  slug: string
  /** Display name of the list, labelling its edits in exports and sessions. */
  listName: string
  /**
   * Apply a change list (re-targeted to current card IDs) into the live editor,
   * returning the import outcome. Backs both restoring a session saved to the
   * browser and the Load Changes dialog.
   */
  onImport: (changes: readonly ChangeEvent[]) => ImportResult
  /**
   * How many pending changes importing `changes` would add to the list as it
   * is loaded: what the restore prompt offers. Zero offers nothing.
   */
  countRestorable: (changes: readonly ChangeEvent[]) => number
  /** The editor's bulk-edit bundle, registered as the active session for cross-list removal. */
  bulkEdit: BulkEditBundle
  /** The editor's pending changes: what the export writes. */
  changes: readonly ChangeEvent[]
  /**
   * The editor's session as its memory takes it: the whole pending list,
   * dormant category events included, with the list it stands on. Written
   * into the in-memory session; its changes are what a save to the browser
   * keeps, so a restore brings every edit back.
   */
  remembered: RememberedSession<EditorDataByType[K]>
  fileExports?: ListFileExport[]
  /**
   * Open the "Swap Printings" wizard over the whole list, published to the
   * navbar's edit row. Deck and collection editors only.
   */
  onSwapPrintings?: () => void
  /** The editor (edit mode) — shown for the 'edited' view. */
  edited: JSX.Element
  /** The read-only published view — shown for the 'original' view. */
  original: JSX.Element
}

/** A session saved to the browser that the restore prompt offers, with how many changes it would add. */
type RestorableSession = { list: ChangeBundleList; count: number }

/**
 * Shared shell for the public list editors (deck/collection/wanted). It owns the
 * Original/Edited view toggle, the export panel, the restore-saved-session prompt,
 * and opt-in browser persistence — but the visible controls live in the navbar's
 * edit row: this frame registers them via the {@link useEditChrome} store on mount
 * and clears them on unmount. The editor's state lives here (in the caller's
 * controller), so toggling to Original and back preserves pending edits.
 */
export function EditViewFrame<K extends ListType>(props: EditViewFrameProps<K>): JSX.Element {
  const [view, setView] = createSignal<EditView>('edited')
  // The export panel's view of the edits, taken by the click that opens it.
  const [exportSnapshot, setExportSnapshot] = createSignal<ExportSnapshot | null>(null)
  const [importOpen, setImportOpen] = createSignal(false)
  const [savedExists, setSavedExists] = createSignal(false)
  const [exitConfirmOpen, setExitConfirmOpen] = createSignal(false)
  const [restorable, setRestorable] = createSignal<RestorableSession | null>(null)

  const editChrome = useEditChrome()
  const session = useContext(SiteSessionContext)
  const t = useT()

  /**
   * Leaving edit mode, confirming first when edits would be lost. The frame owns
   * the confirmation (rather than each editor calling `window.confirm`) because
   * it is the one component mounted for every public editor and it can host a
   * real dialog — a blocking browser prompt has no string a catalog can reach.
   */
  const requestExit = (): void => {
    if (needsDiscardConfirm(props.changeCount)) setExitConfirmOpen(true)
    else props.onExit()
  }

  // Publish the edit controls to the navbar while this editor is mounted, then
  // decide what (if anything) to offer for restoring. The editor has already
  // resumed this list's in-memory edits (its `resume`), on its first paint.
  onSettled(() => {
    editChrome.setCurrent({
      changeCount: () => props.changeCount,
      view,
      setView,
      onDiscard: () => props.onDiscard(),
      onExport: openExport,
      onLoadChanges: () => setImportOpen(true),
      // Presence decided at mount like kind/slug/bulkEdit below: whether a
      // host offers the swap is a property of the list type, fixed per mount.
      onSwapPrintings: props.onSwapPrintings ? () => props.onSwapPrintings?.() : undefined,
      onExit: requestExit,
    })
    // kind/slug/bulkEdit are stable per mount (one editor per list); remount the
    // frame to change them. The cross-list navbar reads this to apply removals live.
    const releaseEditSession = session.editSession.register({
      kind: props.kind,
      slug: props.slug,
      bulkEdit: props.bulkEdit,
    })

    setSavedExists(hasEditSession(props.kind, props.slug))
    if (!hasRememberedSession(props.kind, props.slug)) {
      // First time opening this list this session: offer to restore a session
      // previously saved to the browser (opt-in localStorage), if restoring it
      // would add anything.
      const saved = loadEditSession(props.kind, props.slug)
      const count = saved === null ? 0 : props.countRestorable(saved.changes)
      if (saved !== null && count > 0) setRestorable({ list: saved, count })
    }
    // The list is open: its memory is what the editor resumed. Unmounting
    // (navigation) leaves the last write in place; exiting edit mode clears
    // every session (see app's exitEditMode).
    rememberEditSession(props.kind, props.slug, props.listName, props.remembered, props.changes)

    return () => {
      editChrome.setCurrent(null)
      releaseEditSession()
    }
  })

  /** The open list's live pending edits, always fresher than its remembered session. */
  const currentGroup = (): ExportListGroup => ({
    kind: props.kind,
    slug: props.slug,
    name: props.listName,
    // A copy: the group is a bundle's list, which takes an array of its own.
    changes: [...props.changes],
  })

  /**
   * Every list with pending edits this session, with `current` (the open list's
   * live changes) standing in for its remembered session.
   */
  const allEditedGroups = (current: ExportListGroup): ExportListGroup[] => {
    const others = listEditSessions().filter(
      (s) => !(s.kind === current.kind && s.slug === current.slug),
    )
    return current.changes.length > 0 ? [current, ...others] : others
  }

  /** Open the export panel on the edits as they stand at the click. */
  function openExport(): void {
    const current = currentGroup()
    setExportSnapshot({ current, all: allEditedGroups(current), combined: null })
  }

  const buildJson = (lists: readonly ExportListGroup[]): string =>
    serializeChangeBundle(
      bundleFromChangeGroups(lists, new Date().toISOString(), session.resolveListSlug),
    )

  const handleSaveToBrowser = (): void => {
    saveEditSession(
      { ...currentGroup(), changes: [...props.remembered.changes] },
      new Date().toISOString(),
      session.resolveListSlug,
    )
    setSavedExists(true)
  }

  const handleClearSaved = (): void => {
    clearEditSession(props.kind, props.slug)
    setSavedExists(false)
    setRestorable(null)
  }

  const handleRestore = (saved: RestorableSession): void => {
    props.onImport(saved.list.changes)
    setRestorable(null)
  }

  return (
    <div>
      {/* Offered only while the list has no unsaved changes: a restore
          replaces the pending list, so it would wipe edits just made. Undoing
          back to none offers it again. `changeCount` reads the editor's
          session from above the editor's boundary; that is sound only because
          the public editors' loads are synchronous and never pend or fail. */}
      <Show when={props.changeCount === 0 && restorable()}>
        {(saved) => (
          <div class="edit-restore-bar" role="status">
            <span>{t('site.editor.restorePrompt', { count: saved().count })}</span>
            <div class="edit-restore-actions">
              <button type="button" class="btn btn-export" onClick={() => handleRestore(saved())}>
                {t('site.editor.restore')}
              </button>
              <button type="button" class="btn btn-secondary" onClick={() => setRestorable(null)}>
                {t('site.editor.dismiss')}
              </button>
            </div>
          </div>
        )}
      </Show>

      <Show when={view() === 'edited'} fallback={props.original}>
        {props.edited}
      </Show>

      <ExportPanel
        snapshot={exportSnapshot()}
        onClose={() => setExportSnapshot(null)}
        jsonFilename={props.jsonFilename}
        bundleFilename={CHANGE_BUNDLE_FILENAME}
        buildJson={buildJson}
        fileExports={props.fileExports}
        onSaveToBrowser={handleSaveToBrowser}
        onClearSaved={handleClearSaved}
        hasSavedSession={savedExists()}
      />

      <ImportChangesDialog
        open={importOpen()}
        onClose={() => setImportOpen(false)}
        expectedKind={props.kind}
        expectedSlug={props.slug}
        expectedName={props.listName}
        onImport={(changes) => props.onImport(changes)}
      />

      <ConfirmDialog
        open={exitConfirmOpen()}
        title={t('site.editor.exitTitle')}
        message={t('site.editor.exitMessage')}
        confirmLabel={t('site.editor.exitConfirm')}
        destructive
        onConfirm={() => {
          setExitConfirmOpen(false)
          props.onExit()
        }}
        onCancel={() => setExitConfirmOpen(false)}
      />
    </div>
  )
}
