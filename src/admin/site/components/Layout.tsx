import type { JSX } from '@solidjs/web'
import type { ParentComponent } from 'solid-js'
import { useApiText } from '../api-text'
import type { ApiActionMessage } from '../../../api/result'
import { readSyncMessage } from '../../../sync/message'
import { usePriceView } from '../hooks/usePriceView'
import { PriceStoreSelect } from '../../../list-view/PriceStoreSelect'
import { useDefaultLanguage } from '../hooks/useDefaultLanguage'
import { createEffect, createMemo, createSignal, For, Show, useContext } from 'solid-js'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import { AdminConfigContext } from '../admin-config'
import { useT, useTKey } from '../../../ui/i18n'
import { PAGE_DISPLAY, type Page, useRouting } from '../routing'
import { NavLink } from './NavLink'
import { AdminAbout } from './AdminAbout'
import type { SourceOffer } from '../../../config/source-offer'
import { FlameIcon } from '../../../site/FlameIcon'
import { Modal } from '../../../ui/Modal'
import { ConfirmDialog } from '../../../ui/ConfirmDialog'
import { LanguageSwitcher } from '../../../site/LanguageSwitcher'
import { availableLocales, switchAdminLocale, useAdminLocale } from '../hooks/useAdminLocale'
import { SelectionMenu } from '../../../site/SelectionMenu'
import { SelectionModal } from '../../../site/SelectionModal'
import type { NamedListRef } from '../../../list-view/combined-list'
import {
  CardSelectionContext,
  useAllSelections,
  type RemoveAllTarget,
  snapshotRemoval,
  type SelectedCard,
  type SelectionBulkActions,
} from '../../../list-view/useCardSelection'
import { moveSelectedAdmin, removeSelectedAdmin } from '../remove-selected'
import { PromptHostContext } from '../../../ui/prompt-host'
import { useAdminLists, listInfosToNamedRefs } from '../move-targets'
import type { DroppedNote } from '../../../list/move-staging'
import { apiMessage } from '../../../api/result'
import { prunedCategoriesMessage } from '../../../editor/save-notices'
import type { ParameterlessKey } from '../../../i18n/t'

/** Sidebar order. Names and icons come from {@link PAGE_DISPLAY}. */
const NAV_PAGES: readonly Page[] = [
  'dashboard',
  'list-editor',
  'move-cards',
  'list-manager',
  'history',
  'import-deck',
  'import-csv',
  'import-changes',
  'build-site',
  'cache-refresh',
  'deck-sync',
  'collection-sync',
  'archidekt-login',
  'audit-log',
  'settings',
]

/** Pages whose content spans the full window rather than the reading-width column. */
const FULL_WIDTH_PAGES: readonly Page[] = ['list-editor', 'move-cards']

interface LayoutProps {
  onLogout: () => void
  /** True while signing out; the logout buttons are disabled meanwhile. */
  signingOut: boolean
  /** The running Ritual's source offer, shown at the foot of the navigation. */
  about: SourceOffer
}

/**
 * Something the shell has to tell the user after the fact — a refused move, a
 * note that could not travel. Held as data rather than passed to `window.alert`,
 * which cannot be styled, cannot be translated by the app, and blocks the whole
 * tab.
 */
type LayoutNotice = {
  /** Every part is held unrendered and rendered in the dialog, so a language switch relabels it. */
  title: ParameterlessKey
  message: ApiActionMessage
  /** Extra lines listed under the message, one per row. */
  details?: ApiActionMessage[]
}

type NoticeDialogProps = {
  notice: LayoutNotice
  onClose: () => void
}

/**
 * The acknowledge-only counterpart of {@link ConfirmDialog}, built from the same
 * `Modal` primitive. A confirmation's two buttons would both do the same thing
 * here, and "Cancel" on a message that has already happened reads as an offer to
 * undo it.
 */
function NoticeDialog(props: NoticeDialogProps): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  const heldText = useApiText()
  return (
    <Modal open onClose={props.onClose} size="md" panelClass="modal-panel--prompt">
      <h3>{tKey(props.notice.title)}</h3>
      <p class="dialog-message">{heldText(props.notice.message)}</p>
      {/* Reuses the editor's scrolling change-list chrome, so a long list of
          dropped notes is bounded rather than pushing the buttons off screen. */}
      <Show when={props.notice.details}>
        {(details) => (
          <div class="changes-dialog changes-list-box">
            <For each={details()}>{(line) => <div class="change-item">{heldText(line)}</div>}</For>
          </div>
        )}
      </Show>
      <div class="confirm-dialog-actions">
        <button type="button" class="btn btn-primary" onClick={() => props.onClose()}>
          {t('ui.dialog.close')}
        </button>
      </div>
    </Modal>
  )
}

export const Layout: ParentComponent<LayoutProps> = (props) => {
  const t = useT()
  const prompts = useContext(PromptHostContext)
  const tKey = useTKey()
  const [menuOpen, setMenuOpen] = createSignal(false)
  // The header's store picker and the navbar selection surfaces share the
  // admin's one price view, seeded from the configured default store.
  const priceView = usePriceView()
  // Deliberately wired here rather than per page: Layout is the logged-in shell
  // (`/api/config` requires auth, so the app root would fetch too early), it
  // mounts before any editor page, and the editors' shared add/printing dialogs
  // read the non-reactive runtime holder this hook primes. Settings pushes
  // later changes directly, so a once-only fetch at the shell is enough.
  useDefaultLanguage()
  const uiLocale = useAdminLocale()
  const routing = useRouting()
  const admin = useContext(AdminConfigContext)
  // Every arrival at a page re-reads the saved config, quietly, keeping the
  // shell's configuration source current; nothing below the shell reads it yet.
  createEffect(
    () => routing.navKey(),
    () => admin.reload(),
    { defer: true },
  )
  // Memoized: the editor rewrites the route as its list selection changes, which
  // must not re-run the active state of all 14 nav links.
  const currentPage = createMemo((): Page => routing.route().page)

  // Cross-list selection button: always present (self-hides when nothing is
  // selected). The admin site has no trade page, so it offers copy/clear plus a
  // server-backed "Remove all selected" that deletes the cards from their lists.
  const selection = useContext(CardSelectionContext)
  const allSelections = useAllSelections()
  const lists = useAdminLists()

  // Both prompts were `window.confirm`/`window.alert`, which cannot be
  // translated by the app (the browser supplies the button words in the *OS*
  // language) and block the tab while open.
  //
  // The dialog holds the *cards* as well as the count: it does not block the
  // tab the way `window.confirm` did, so re-reading the selection at confirm
  // time would let the removal act on something other than what the title named.
  const [removeConfirm, setRemoveConfirm] = createSignal<RemoveAllTarget | null>(null)
  const [notice, setNotice] = createSignal<LayoutNotice | null>(null)

  const handleRemoveAll = (cards: SelectedCard[]) => {
    const target = snapshotRemoval(cards)
    if (target !== null) setRemoveConfirm(target)
  }

  /**
   * Say what a navbar move/remove did beyond moving cards. Neither action has a
   * status surface, so a dropped note — or a set of categories dropped because
   * the list lost its last line of that name — would otherwise be silent data
   * loss. The CLI warns about both (`ritual move`), and so does the editor's
   * save tail; this is the third client of the same channel.
   */
  const reportSideEffects = (
    droppedNotes: readonly DroppedNote[],
    prunedCategories: readonly string[] | undefined,
  ) => {
    const pruned = prunedCategoriesMessage(prunedCategories ?? [])
    if (droppedNotes.length > 0) {
      setNotice({
        title: 'admin.layout.notesDroppedTitle',
        message: apiMessage('admin.layout.notesDropped', { count: droppedNotes.length }),
        details: [
          ...droppedNotes.map((d) =>
            apiMessage('admin.layout.droppedNote', { name: d.cardName, note: d.note }),
          ),
          ...(pruned ? [pruned] : []),
        ],
      })
      return
    }
    if (pruned) setNotice({ title: 'admin.layout.categoriesPrunedTitle', message: pruned })
  }

  const confirmRemoveAll = () => {
    const target = removeConfirm()
    setRemoveConfirm(null)
    if (target === null) return
    void removeSelectedAdmin(target.cards).then((res) => {
      if (!res.success) {
        setNotice({
          title: 'admin.layout.actionFailedTitle',
          message: readSyncMessage(res) ?? apiMessage('admin.app.requestFailed'),
        })
        return
      }
      selection.deselect(target.cards)
      reportSideEffects([], res.prunedCategories)
    })
  }

  const handleMoveAll = (dest: NamedListRef, cards: SelectedCard[]) => {
    void moveSelectedAdmin(prompts, cards, dest).then((res) => {
      if (!res.success) {
        setNotice({
          title: 'admin.layout.actionFailedTitle',
          message: readSyncMessage(res) ?? apiMessage('admin.app.requestFailed'),
        })
        return
      }
      selection.deselect(cards)
      reportSideEffects(res.droppedNotes, res.prunedCategories)
    })
  }

  const moveAllTargets = (): NamedListRef[] => listInfosToNamedRefs(lists())

  const bulkActions: SelectionBulkActions = {
    removeAll: handleRemoveAll,
    moveAll: handleMoveAll,
    moveTargets: moveAllTargets,
  }

  const navList = () => (
    <For each={NAV_PAGES}>
      {(page) => (
        <NavLink
          page={page}
          class="admin-nav-item"
          active={currentPage() === page}
          onNavigate={() => setMenuOpen(false)}
        >
          <span class="nav-icon">{PAGE_DISPLAY[page].icon}</span>
          {tKey(PAGE_DISPLAY[page].label)}
        </NavLink>
      )}
    </For>
  )

  return (
    <div class="layout-root">
      {/* Header */}
      <header class="admin-header">
        <span class="admin-logo">
          <FlameIcon class="admin-logo-icon" />
          {t('admin.layout.title')}
        </span>
        <div class="admin-header-actions">
          {/* Beside the other header controls, exactly as on the public site.
              Each hides itself when there is nothing to choose: a single
              offered store, or a build shipping a single locale. */}
          <PriceStoreSelect />
          <LanguageSwitcher
            locale={uiLocale()}
            available={availableLocales()}
            onChange={switchAdminLocale}
          />
          <SelectionMenu
            selection={allSelections}
            currency={priceView.currency()}
            label={t('admin.layout.allSelected')}
            clearLabel={t('admin.layout.clearSelections')}
            buttonClass="selection-menu-btn--navbar"
            viewScope="all"
            bulk={bulkActions}
          />
          <button
            class="btn btn-secondary btn-xs desktop-only"
            disabled={props.signingOut}
            onClick={() => props.onLogout()}
          >
            {t('admin.layout.logout')}
          </button>
          <button
            class="btn-mobile-menu mobile-only"
            onClick={() => setMenuOpen(!menuOpen())}
            aria-label={t('admin.layout.toggleMenu')}
          >
            {menuOpen() ? '✕' : '☰'}
          </button>
        </div>
      </header>
      <div class="layout-body">
        {/* Desktop sidebar */}
        <nav class="admin-sidebar admin-sidebar-panel desktop-only">
          {navList()}
          <div class="sidebar-divider" />
          <AdminAbout about={props.about} />
        </nav>
        {/* Mobile nav overlay */}
        <Show when={menuOpen()}>
          <div>
            <div class="mobile-backdrop mobile-only" onClick={() => setMenuOpen(false)} />
            <nav class="mobile-nav mobile-only">
              <div class="mobile-nav-header">
                <FlameIcon class="admin-logo-icon" />
                {t('admin.layout.title')}
              </div>
              {navList()}
              <div class="nav-divider">
                <button
                  class="admin-nav-item"
                  disabled={props.signingOut}
                  onClick={() => {
                    setMenuOpen(false)
                    props.onLogout()
                  }}
                >
                  <span class="nav-icon">🚪</span>
                  {t('admin.layout.logout')}
                </button>
              </div>
              <AdminAbout about={props.about} />
            </nav>
          </div>
        </Show>
        {/* Main content */}
        <main
          class={
            FULL_WIDTH_PAGES.includes(currentPage()) ? 'main-content' : 'main-content-constrained'
          }
        >
          {/* A safety net, not the design: pages declare their own boundaries.
              A read one left uncovered blanks only this column, shows the
              loading note again on each navigation rather than holding the old
              page, and an error shows Try again rather than a white screen. */}
          <LoadBoundary
            on={routing.navKey()}
            fallback={<LoadingNote>{t('admin.app.loading')}</LoadingNote>}
          >
            {props.children}
          </LoadBoundary>
        </main>
      </div>
      <SelectionModal
        selection={allSelections}
        currency={priceView.currency()}
        bulk={bulkActions}
      />
      {/* `!== null` rather than a truthiness test: a zero count is a real state. */}
      <Show when={removeConfirm() !== null}>
        <ConfirmDialog
          open
          title={t('admin.layout.removeSelectedTitle')}
          message={t('ui.selection.confirmRemoveAll', { count: removeConfirm()?.count ?? 0 })}
          confirmLabel={t('admin.layout.removeSelectedConfirm')}
          destructive
          onConfirm={confirmRemoveAll}
          onCancel={() => setRemoveConfirm(null)}
        />
      </Show>
      <Show when={notice()}>
        {(current) => <NoticeDialog notice={current()} onClose={() => setNotice(null)} />}
      </Show>
    </div>
  )
}
