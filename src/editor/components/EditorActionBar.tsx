import type { JSX } from '@solidjs/web'
import { type Component, For, Show, createSignal, createMemo, onCleanup } from 'solid-js'
import type { UseEditorDefaultsResult } from '../useEditorDefaults'
import { swapNeighbour } from '../../util/array'
import type { ManagerRow, SectionInfo } from '../editor-config'
import { EditorDefaultsForm } from './EditorDefaultsForm'
import { Modal } from '../../ui/Modal'
import { MenuButton, type MenuButtonItem } from '../../ui/MenuButton'
import { useMobileLayout } from '../../ui/useMediaQuery'
import { useT } from '../../ui/i18n'
import { sectionDisplayNames } from '../../list/deck-format'
import { canonicalSection } from '../section-edits'
import { sameItems } from '../../ui/equals'

type EditorActionBarProps = {
  changeCount: number
  canUndo: boolean
  saving: boolean
  defaults: UseEditorDefaultsResult
  sections: SectionInfo[]
  onAddCard: () => void
  onShowChanges: () => void
  onUndo: () => void
  onSave: () => void
  onDiscard: () => void
  onAddSection: (name: string) => void
  onRequestRename: (name: string) => void
  onRemoveSection: (name: string) => void
  /** The list's categories in display order, with the number of cards holding each. */
  categories: readonly CategoryManagerRow[]
  /** Replace the list's declared vocabulary order (one `set-category-order`). */
  onSetCategoryOrder: (order: string[]) => void
  /** Ask the shell's text prompt to rename a category across the whole list. */
  onRequestRenameCategory: (name: string) => void
  /** Remove a category from the list and from every card holding it. */
  onRemoveCategory: (name: string) => void
  /** Opens the keyboard shortcuts reference (also bound to `?`). */
  onShowShortcuts: () => void
  /** When provided, shows an "Import…" button (admin only) to load an exported change file. */
  onImport?: () => void
  /**
   * When provided, shows a "Swap Printings…" button opening the batch swap
   * wizard over the whole list (admin deck/collection editors; the public
   * editor offers it from the navbar's edit row instead).
   */
  onSwapPrintings?: () => void
  /**
   * When provided, shows a "Labels" button opening the list-default label
   * editor (admin collection editor only).
   */
  onEditLabels?: () => void
  /**
   * When provided, shows a "Cover Image…" button opening the list's cover-image
   * editor (admin editors only — the public editor has no metadata route to
   * write it through).
   */
  onEditImage?: () => void
  /** Show the primary Save button. Defaults to true; the public editor exports via its banner instead. */
  showSave?: boolean
  /** Show the Discard button. Defaults to true; the public editor discards via its banner instead. */
  showDiscard?: boolean
  /**
   * Ref for the bar element itself — used by the Ctrl+B shortcut to focus its
   * first button. Called with `undefined` when the bar unmounts (the editor
   * hides it while a list loads), so the owner never holds a detached node.
   */
  barRef?: (el: HTMLDivElement | undefined) => void
}

/** The dock's secondary actions; each also names its inline `btn-<action>` button class. */
type SecondaryAction =
  'sections' | 'categories' | 'labels' | 'cover-image' | 'import' | 'swap-printings'

/** Every action the phone layout's "⋯" menu can hold. */
type DockAction = SecondaryAction | 'defaults' | 'shortcuts'

/** A secondary action: always named, since its id picks the inline button's class. */
type DockItem = MenuButtonItem<SecondaryAction> & { action: SecondaryAction }

/** One row of the Manage-categories modal — the shared manager-row model. */
export type CategoryManagerRow = ManagerRow

/** The bar's enabled buttons, in visual order. */
function barButtons(bar: HTMLElement): HTMLButtonElement[] {
  return [...bar.querySelectorAll<HTMLButtonElement>('button:not([disabled])')]
}

/**
 * Move focus to the first enabled button of `bar`. Exported so the editor shell
 * can drive it from a keyboard shortcut without reaching into the bar's markup.
 */
export function focusActionBar(bar: HTMLElement | undefined): void {
  if (!bar) return
  barButtons(bar)[0]?.focus()
}

/** The row names, in display order — the array a reorder swaps within. */
function namesOf(rows: readonly CategoryManagerRow[]): string[] {
  return rows.map((row) => row.name)
}

export const EditorActionBar: Component<EditorActionBarProps> = (props) => {
  const t = useT()
  const [defaultsOpen, setDefaultsOpen] = createSignal(false)
  const [sectionsOpen, setSectionsOpen] = createSignal(false)
  const [categoriesOpen, setCategoriesOpen] = createSignal(false)
  const [newSectionName, setNewSectionName] = createSignal('')
  // Condition is tracked for every list kind except wanted lists; derive it
  // from the defaults discriminant rather than threading a separate prop.
  const showCondition = () => props.defaults.kind !== 'wanted'

  // The phone layout keeps the bar to one row: the everyday actions stay
  // inline and the rest move into a "⋯" menu.
  const compact = useMobileLayout()
  const toggleDefaults = () => setDefaultsOpen((v) => !v)
  // The inline button leads with an open/closed caret; a menu row has no use for one.
  const defaultsLabel = (caret: boolean) => (
    <>
      <Show when={caret}>
        <span class="btn-defaults-caret">{defaultsOpen() ? '▾' : '▴'}</span>
      </Show>
      {t('ui.editor.addCardDefaults')}
      <Show when={props.defaults.hasActive()}>
        <span class="btn-defaults-dot" aria-label={t('ui.editor.defaultsActive')} />
      </Show>
    </>
  )
  // The secondary actions that share one button style inline, in visual order.
  // Inline, each renders as a `btn-<action>` button.
  const secondaryActions = (): DockItem[] => {
    const actions: DockItem[] = [
      {
        action: 'sections',
        label: t('ui.editor.sections'),
        onSelect: () => setSectionsOpen(true),
      },
      {
        action: 'categories',
        label: t('ui.editor.categories'),
        onSelect: () => setCategoriesOpen(true),
      },
    ]
    // The last column: locked while a save is out. The list's metadata
    // dialogs are, so no re-read of the list is out while their answer is
    // written.
    const optional = [
      ['labels', 'ui.editor.labels', props.onEditLabels, true],
      ['cover-image', 'ui.editor.coverImage', props.onEditImage, true],
      ['import', 'ui.editor.import', props.onImport, false],
      ['swap-printings', 'ui.editor.swapPrintings', props.onSwapPrintings, false],
    ] as const
    for (const [action, label, onSelect, lockedWhileSaving] of optional) {
      if (!onSelect) continue
      actions.push({
        action,
        label: t(label),
        onSelect,
        disabled: lockedWhileSaving && props.saving,
      })
    }
    return actions
  }
  const overflowActions = (): MenuButtonItem<DockAction>[] => [
    { action: 'defaults', label: defaultsLabel(false), onSelect: toggleDefaults },
    ...secondaryActions(),
    {
      action: 'shortcuts',
      label: t('ui.editor.shortcutsLabel'),
      onSelect: () => props.onShowShortcuts(),
    },
  ]

  const trimmedName = () => newSectionName().trim()
  // The existing section whose name matches the draft case-insensitively (its canonical casing),
  // or undefined when the draft is free. Drives the duplicate highlight and the disabled state.
  const duplicateOf = createMemo(() => {
    const typed = trimmedName()
    if (!typed) return undefined
    return canonicalSection(
      props.sections.map((s) => s.name),
      typed,
    )
  })
  // What each row reads as: a known board in the UI language, or the raw
  // heading when two of them are the same board.
  const sectionLabels = createMemo(() => sectionDisplayNames(props.sections.map((s) => s.name)), {
    equals: sameItems,
  })
  const canAddSection = () => trimmedName() !== '' && !duplicateOf()

  const submitNewSection = () => {
    if (!canAddSection()) return
    props.onAddSection(trimmedName())
    setNewSectionName('')
  }

  const closeSections = () => {
    setNewSectionName('')
    setSectionsOpen(false)
  }

  /**
   * Roving keyboard navigation once focus is in the bar (typically via Ctrl+B):
   * ←/→ wrap between buttons, Esc gives focus back to the page. Tab still walks
   * the buttons natively.
   */
  const handleBarKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (e) => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !e.currentTarget.contains(active)) return
    if (e.key === 'Escape') {
      e.preventDefault()
      active.blur()
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const buttons = barButtons(e.currentTarget)
    const index = buttons.findIndex((button) => button === active)
    if (index === -1) return
    e.preventDefault()
    const delta = e.key === 'ArrowRight' ? 1 : buttons.length - 1
    buttons[(index + delta) % buttons.length]?.focus()
  }

  // The bar is handed out by a ref callback during render, so only its release
  // is registered here.
  onCleanup(() => props.barRef?.(undefined))

  return (
    <div class="editor-action-dock">
      <Show when={defaultsOpen()}>
        <div class="editor-action-defaults">
          <EditorDefaultsForm defaults={props.defaults} showCondition={showCondition()} />
        </div>
      </Show>
      <div class="editor-action-bar" ref={(el) => props.barRef?.(el)} onKeyDown={handleBarKeyDown}>
        <button
          type="button"
          class="btn-add"
          title={t('ui.editor.addCardTitle')}
          onClick={() => props.onAddCard()}
        >
          {t('ui.editor.addCard')}
        </button>
        <Show when={!compact()}>
          <button
            type="button"
            class="btn-defaults"
            aria-expanded={defaultsOpen() ? 'true' : 'false'}
            onClick={toggleDefaults}
          >
            {defaultsLabel(true)}
          </button>
          {/* Keyed by action: a save that locks or unlocks a row keeps its
              button, and the keyboard focus on it. */}
          <For each={secondaryActions()} keyed={(item: DockItem) => item.action}>
            {(action) => (
              <button
                type="button"
                class={`btn-${action().action}`}
                disabled={action().disabled}
                onClick={() => action().onSelect()}
              >
                {action().label}
              </button>
            )}
          </For>
        </Show>
        <button type="button" class="btn-changes" onClick={() => props.onShowChanges()}>
          {t('ui.editor.changes')}
          <Show when={props.changeCount > 0}>
            <span class="changes-badge">{props.changeCount}</span>
          </Show>
        </button>
        <button
          type="button"
          class="btn-undo"
          disabled={!props.canUndo || props.saving}
          onClick={() => props.onUndo()}
        >
          {t('ui.editor.undo')}
        </button>
        <Show when={props.showSave ?? true}>
          <button
            type="button"
            class="btn-save"
            disabled={props.changeCount === 0 || props.saving}
            onClick={() => props.onSave()}
          >
            {props.saving ? t('ui.editor.saving') : t('ui.editor.saveChanges')}
          </button>
        </Show>
        <Show when={props.showDiscard ?? true}>
          <button
            type="button"
            class="btn btn-danger"
            disabled={props.changeCount === 0 || props.saving}
            onClick={() => props.onDiscard()}
          >
            {t('ui.editor.discardChanges')}
          </button>
        </Show>
        <Show
          when={compact()}
          fallback={
            <button
              type="button"
              class="btn-shortcuts"
              title={t('ui.editor.shortcutsTitle')}
              aria-label={t('ui.editor.shortcutsLabel')}
              onClick={() => props.onShowShortcuts()}
            >
              ?
            </button>
          }
        >
          <MenuButton
            items={overflowActions()}
            buttonClass="btn-editor-more"
            trigger={() => <span aria-hidden="true">⋯</span>}
            title={t('ui.editor.moreActions')}
            ariaLabel={t('ui.editor.moreActions')}
          />
        </Show>
      </div>

      <Modal
        open={sectionsOpen()}
        onClose={closeSections}
        size="md"
        panelClass="modal-panel--prompt section-manager"
      >
        <h3>{t('ui.editor.manageSections')}</h3>
        <p class="dialog-message">{t('ui.editor.sectionsHelp')}</p>

        <div class="section-manager-add">
          <input
            type="text"
            class={[
              'form-input',
              'section-manager-input',
              { 'form-input--invalid': Boolean(duplicateOf()) },
            ]}
            placeholder={t('ui.editor.newSectionName')}
            aria-invalid={duplicateOf() ? 'true' : undefined}
            value={newSectionName()}
            onInput={(e) => setNewSectionName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submitNewSection()
              }
            }}
          />
          <button
            type="button"
            class="btn section-manager-add-btn"
            disabled={!canAddSection()}
            onClick={submitNewSection}
          >
            {t('ui.editor.addSection')}
          </button>
        </div>
        <Show when={duplicateOf()}>
          {(name) => <p class="form-error">{t('ui.editor.sectionExists', { name: name() })}</p>}
        </Show>

        <ul class="section-manager-list">
          <For each={props.sections} keyed={(section) => section.name}>
            {(section, index) => (
              <li
                class={[
                  'section-manager-row',
                  { 'section-manager-row--clash': duplicateOf() === section().name },
                ]}
              >
                <span class="section-manager-name">
                  {sectionLabels()[index()] ?? section().name}
                </span>
                <span class="section-manager-count">{section().count}</span>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm section-manager-rename"
                  onClick={() => props.onRequestRename(section().name)}
                >
                  {t('ui.editor.rename')}
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm section-manager-delete"
                  disabled={section().count > 0}
                  title={section().count > 0 ? t('ui.editor.deleteSectionDisabled') : undefined}
                  onClick={() => props.onRemoveSection(section().name)}
                >
                  {t('ui.editor.delete')}
                </button>
              </li>
            )}
          </For>
        </ul>

        <div class="confirm-dialog-actions">
          <button type="button" class="btn btn-secondary" onClick={closeSections}>
            {t('ui.dialog.done')}
          </button>
        </div>
      </Modal>

      <Modal
        open={categoriesOpen()}
        onClose={() => setCategoriesOpen(false)}
        size="md"
        panelClass="modal-panel--prompt category-manager"
      >
        <h3>{t('ui.editor.manageCategories')}</h3>
        <p class="dialog-message">{t('ui.editor.categoriesHelp')}</p>

        <Show when={props.categories.length === 0}>
          <p class="dialog-message">{t('ui.editor.noCategories')}</p>
        </Show>

        <ul class="section-manager-list">
          <For each={props.categories} keyed={(category) => category.name}>
            {(category, i) => (
              <li class="section-manager-row category-manager-row">
                <span class="section-manager-name">{category().name}</span>
                <span class="section-manager-count">{category().count}</span>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm category-manager-up"
                  title={t('ui.editor.moveCategoryUp')}
                  aria-label={t('ui.editor.moveCategoryUp')}
                  disabled={i() === 0}
                  onClick={() =>
                    props.onSetCategoryOrder(swapNeighbour(namesOf(props.categories), i(), -1))
                  }
                >
                  ▲
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm category-manager-down"
                  title={t('ui.editor.moveCategoryDown')}
                  aria-label={t('ui.editor.moveCategoryDown')}
                  disabled={i() === props.categories.length - 1}
                  onClick={() =>
                    props.onSetCategoryOrder(swapNeighbour(namesOf(props.categories), i(), 1))
                  }
                >
                  ▼
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm category-manager-rename"
                  onClick={() => props.onRequestRenameCategory(category().name)}
                >
                  {t('ui.editor.rename')}
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm category-manager-remove"
                  onClick={() => props.onRemoveCategory(category().name)}
                >
                  {t('ui.editor.removeCategory')}
                </button>
              </li>
            )}
          </For>
        </ul>

        <div class="confirm-dialog-actions">
          <button type="button" class="btn btn-secondary" onClick={() => setCategoriesOpen(false)}>
            {t('ui.dialog.done')}
          </button>
        </div>
      </Modal>
    </div>
  )
}
