import type { JSX } from '@solidjs/web'
import { Show, createSignal, onSettled, useContext } from 'solid-js'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { useT } from '../../ui/i18n'
import {
  type ChangeBundleList,
  CHANGE_BUNDLE_FILENAME,
  bundleFromChangeGroups,
  serializeChangeBundle,
} from '../../changes/change-bundle'
import type { ListType } from '../../list/list-type'
import type { UseEditorResult } from '../../editor/editor-config'
import { ImportChangesDialog } from '../../editor/components/ImportChangesDialog'
import { statusMessage } from '../../editor/editor-status'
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

/**
 * What the frame reads of the editor: its pending changes and remembered
 * session (what the export, the session memory and a save to the browser
 * take), its import (a restored session, the Load Changes dialog), its
 * Discard dialog, and `raise` (what a restore left out). Read above the editor's boundary: sound only because the
 * public editors' loads are synchronous.
 */
type FrameEditor<K extends ListType> = Pick<
  UseEditorResult<EditorDataByType[K], unknown>,
  | 'changeCount'
  | 'liveChanges'
  | 'remembered'
  | 'importChanges'
  | 'importableCount'
  | 'dialogs'
  | 'raise'
>

type EditViewFrameProps<K extends ListType> = {
  /** The list's editor. */
  editor: FrameEditor<K>
  onExit: () => void
  /** Filename for the downloaded change JSON when exporting just this list. */
  jsonFilename: string
  /** The list's kind, keying its sessions and change-bundle entries. */
  kind: K
  slug: string
  /** Display name of the list, labelling its edits in exports and sessions. */
  listName: string
  /** The editor's bulk-edit bundle, registered as the active session for cross-list removal. */
  bulkEdit: BulkEditBundle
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
    if (needsDiscardConfirm(props.editor.changeCount())) setExitConfirmOpen(true)
    else props.onExit()
  }

  // Publish the edit controls to the navbar while this editor is mounted, then
  // decide what (if anything) to offer for restoring. The editor has already
  // resumed this list's in-memory edits (its `resume`), on its first paint.
  onSettled(() => {
    editChrome.setCurrent({
      changeCount: () => props.editor.changeCount(),
      view,
      setView,
      onDiscard: () => props.editor.dialogs.openDiscard(),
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
      if (saved === 'too-old') props.editor.raise(statusMessage('site.editor.savedTooOld'))
      else if (saved !== null) {
        const count = props.editor.importableCount(saved.changes)
        if (count > 0) setRestorable({ list: saved, count })
      }
    }
    // The list is open: its memory is what the editor resumed. Unmounting
    // (navigation) leaves the last write in place; exiting edit mode clears
    // every session (see app's exitEditMode).
    rememberEditSession(
      props.kind,
      props.slug,
      props.listName,
      props.editor.remembered(),
      props.editor.liveChanges(),
    )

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
    changes: [...props.editor.liveChanges()],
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
      { ...currentGroup(), changes: [...props.editor.remembered().changes] },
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
    const result = props.editor.importChanges(saved.list.changes)
    setRestorable(null)
    // Say what the restore left out, as a resumed session does.
    if (result.kind === 'imported' && result.conflicts.length > 0) {
      props.editor.raise(
        statusMessage('ui.editor.resumeDropped', { count: result.conflicts.length }),
      )
    }
  }

  return (
    <div>
      {/* Offered only while the list has no unsaved changes: a restore
          replaces the pending list, so it would wipe edits just made. Undoing
          back to none offers it again. `changeCount` reads the editor's
          session from above the editor's boundary; that is sound only because
          the public editors' loads are synchronous and never pend or fail. */}
      <Show when={props.editor.changeCount() === 0 && restorable()}>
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
        onImport={(changes) => props.editor.importChanges(changes)}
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
