import type { JSX } from '@solidjs/web'
import { type Accessor, Show, For, createMemo, createSignal, onSettled } from 'solid-js'
import type { ScryfallCard } from '../../scryfall/types'
import type { UseEditorResult, ListItem } from '../editor-config'
import type { UseEditorDefaultsResult } from '../useEditorDefaults'
import type { SearchProvider } from '../search-provider'
import type { ListType } from '../../list/list-type'
import type { CardLabel } from '../../card/card-labels'

import { ChangesDialog } from './ChangesDialog'
import { ImportChangesDialog } from './ImportChangesDialog'
import { DiscardConfirmDialog } from './DiscardConfirmDialog'
import { CardSearchModal } from './CardSearchModal'
import type { AddCardOptionsConfig } from './AddCardOptions'
import { ChangePrintingQuantityDialog } from './ChangePrintingQuantityDialog'
import { EditorActionBar, focusActionBar } from './EditorActionBar'
import { SwapPrintingsWizard, type SwapPrintingsWizardProps } from './SwapPrintingsWizard'
import { TextPromptDialog } from './TextPromptDialog'
import { TagsEditDialog } from './TagsEditDialog'
import { CategoriesEditDialog } from './CategoriesEditDialog'
import { categoryUsageCount } from '../card-categories-edit'
import { categoryManagerOrder } from '../category-edits'
import { sameManagerRow } from '../manager-row'
import { sameItems } from '../../ui/equals'
import type { CategoryManagerRow } from './EditorActionBar'
import { ShortcutsDialog } from './ShortcutsDialog'
import { StatusToast } from '../../ui/StatusToast'
import { useEditorShortcuts } from '../useEditorShortcuts'
import { renderStatus } from '../editor-status'
import { hasSpecificPrinting } from '../../card/card-printing'
import { useT, useTDynamic } from '../../ui/i18n'
import { LoadBoundary } from '../../ui/LoadBoundary'
import { LoadFailed } from '../../ui/LoadFailed'

type BaseCardData = {
  cards: Record<string, ScryfallCard | null>
  printings: Record<string, ScryfallCard[]>
  symbolMap: Record<string, string>
}

export type EditorShellProps<TData, TCardEntry> = {
  /** Which kind of list is being edited; names it in the loading placeholder. */
  listType: ListType
  selectorId: string
  editor: UseEditorResult<TData, TCardEntry>
  cardData: BaseCardData
  /** Backend resolving card search (admin API or Scryfall), forwarded to the search modals. */
  search: SearchProvider
  requirePrinting?: boolean
  /**
   * Defaults state for batch card entry. The `kind` field also drives whether
   * condition is tracked (wanted lists do not).
   */
  defaults: UseEditorDefaultsResult
  /** Show the action bar's Save button. Defaults to true; the public editor exports via its banner. */
  showSave?: boolean
  /** Show the action bar's Discard button. Defaults to true; the public editor discards via its banner. */
  showDiscard?: boolean
  /** Enable the admin-only "Import…" button + dialog for loading exported change files. */
  enableImport?: boolean
  /** The list kind for import validation; required when `enableImport` is set. */
  importKind?: ListType
  /** Open the list-default label editor (the admin deck and collection editors). */
  onEditLabels?: () => void
  /** Open the list's cover-image editor (admin editors only). */
  onEditImage?: () => void
  /**
   * Offer custom art in the add dialog. Set by the hosts that can actually write
   * it — the admin editors, whose art route the staged reference is flushed to.
   * The label row needs no flag: labels ride the `add` event, so they travel in
   * the public editor's exported changes too.
   */
  enableAddArt?: boolean
  /**
   * The list's live default labels: what the add dialog's label row measures
   * a picked state against, and whether it offers "No labels".
   */
  listLabels?: readonly CardLabel[]
  /**
   * Open the "Swap Printings" wizard over the whole list from the action bar.
   * Admin hosts pass it; the public editor reaches the wizard from the navbar's
   * edit row and leaves this unset.
   */
  onSwapPrintings?: () => void
  /** The swap wizard's props; the wizard is mounted only when present (deck and collection editors). */
  swap?: SwapPrintingsWizardProps
  contextMenu?: JSX.Element
  /**
   * Host dialogs that read the list (cover image, default labels), rendered
   * inside the editor's boundary.
   */
  overlays?: JSX.Element
  /**
   * The page, rendered once the list is loaded (an empty list included) with
   * the data it shows — non-null by construction, so no body has to assert it.
   */
  children: (data: Accessor<TData>) => JSX.Element
}

/**
 * The list editor's chrome: the list selector, and under one boundary keyed
 * on the selected list everything that reads the list (the page, its dialogs,
 * the action bar, the status toasts). A switch shows the boundary's loading
 * line; a load that fails shows the failure with Try again in place.
 */
export function EditorShell<TData, TCardEntry>(
  props: EditorShellProps<TData, TCardEntry>,
): JSX.Element {
  const t = useT()
  return (
    <div>
      {/* Selector dropdown (hidden for the public single-item editor) */}
      <Show when={props.editor.showSelector}>
        <ListSelector
          editor={props.editor}
          listType={props.listType}
          selectorId={props.selectorId}
        />
      </Show>
      <LoadBoundary
        on={props.editor.slug()}
        fallback={<p class="text-muted">{t('ui.editor.loading', { listType: props.listType })}</p>}
      >
        <EditorLoaded {...props} />
      </LoadBoundary>
    </div>
  )
}

/** What the list selector reads of the editor: the selection, the selector's items, and how to pick. */
type SelectorEditor = Pick<
  UseEditorResult<unknown, unknown>,
  'slug' | 'list' | 'listFailure' | 'listRetrying' | 'retryList' | 'handleSelect'
>

type ListSelectorProps = {
  editor: SelectorEditor
  listType: ListType
  selectorId: string
}

/**
 * The list picker. Outside the editor's boundary: it reads the selection and
 * the selector's own items, never the list, and shows the items' failure
 * under itself.
 */
function ListSelector(props: ListSelectorProps): JSX.Element {
  const t = useT()
  return (
    <div class="deck-selector-container">
      <label class="deck-selector-label" for={props.selectorId}>
        {t('ui.editor.selectorLabel', { listType: props.listType })}
      </label>
      <select
        id={props.selectorId}
        class="deck-selector"
        value={props.editor.slug() ?? ''}
        onChange={(event) => props.editor.handleSelect(event)}
      >
        <option value="">
          — {t('ui.editor.selectorPlaceholder', { listType: props.listType })} —
        </option>
        {/* Keyed by slug: a re-asked list keeps its option nodes, so the
            select's value stays applied. */}
        <For each={props.editor.list()} keyed={(item: ListItem) => item.slug}>
          {(item) => <option value={item().slug}>{item().name}</option>}
        </For>
      </select>
      <Show when={props.editor.listFailure()}>
        {(failure) => (
          <LoadFailed
            error={failure().error}
            retrying={props.editor.listRetrying()}
            onRetry={() => props.editor.retryList()}
          />
        )}
      </Show>
    </div>
  )
}

/**
 * Everything that reads the list, under the shell's boundary. Constructed
 * once with the editor (not per load), so its dialogs keep their state; the
 * page is keyed on the load and constructed once per load that lands.
 */
function EditorLoaded<TData, TCardEntry>(props: EditorShellProps<TData, TCardEntry>): JSX.Element {
  const t = useT()
  const tDyn = useTDynamic()
  const listType = (): ListType => props.listType
  let actionBarEl: HTMLDivElement | undefined
  // Closed whenever another list is selected, as the editor's own dialogs are.
  const [showShortcuts, setShowShortcuts] = createSignal(() => {
    props.editor.slug()
    return false
  })

  /** The Manage-categories rows: the list's vocabulary with each name's usage count. */
  const categoryRows = createMemo(
    (): CategoryManagerRow[] => {
      const record = props.editor.categoriesRecord()
      return categoryManagerOrder(record).map((name) => ({
        name,
        count: categoryUsageCount(record, name),
      }))
    },
    { equals: (a, b) => sameItems(a, b, sameManagerRow) },
  )

  // Whether the change-printing flow's target already pins a printing — false
  // both when it does not and when no flow is running (the dialogs are closed).
  const changePrintingTargetPinned = createMemo(() => {
    const target = props.editor.changePrinting()?.target
    return target !== undefined && hasSpecificPrinting(target)
  })

  // The add dialog's per-card options, derived from what this list is: only the
  // add flow gets them, so the change-printing modal below is left without.
  const addOptions = createMemo<AddCardOptionsConfig>(() => ({
    listType: listType(),
    listDefault: props.listLabels,
    enableArt: props.enableAddArt === true,
  }))

  // The session has been derived by now (the content below reads it): say
  // what its resume could not place.
  onSettled(() => props.editor.reportResume())

  // Live with no list selected (`?` opens the reference) and with a list on
  // screen; off while a load is out or failed, when the dialogs they open are
  // not in the document. Each handler also decides for itself, so a listener
  // that outlives a switch opens nothing: the reference only with no list
  // selected or a list on screen, the add dialog only with a list on screen.
  useEditorShortcuts(
    {
      onAddCard: () => {
        if (props.editor.isLoaded()) props.editor.dialogs.openSearchModal()
      },
      onFocusActionBar: () => focusActionBar(actionBarEl),
      onShowShortcuts: () => {
        if (props.editor.slug() === null || props.editor.isLoaded()) setShowShortcuts(true)
      },
    },
    () => props.editor.slug() === null || props.editor.hasContent(),
  )

  return (
    <>
      {/* Status messages. Floated over the viewport rather than left at the top
          of the page: a list is long, and a save result the reader has to scroll
          up to find is a save result they never see. */}
      <StatusToast
        error={props.editor.error()}
        status={props.editor.saveStatus()}
        notice={props.editor.loadWarning()}
        render={(message) => renderStatus(tDyn, message)}
      />
      {/* A list being re-read (a discard in place, a renumbering save); a
          switch shows the boundary's own loading line. */}
      <Show when={props.editor.shown() === null && props.editor.slug() !== null}>
        <p class="text-muted">{t('ui.editor.loading', { listType: listType() })}</p>
      </Show>

      {/* Content slot: the page, constructed once per load. */}
      <Show when={props.editor.shown()} keyed>
        <Show when={props.editor.data()}>{(data) => props.children(data)}</Show>
      </Show>

      {/* Context menu slot: no menu over a list being re-read. */}
      <Show when={props.editor.hasContent()}>{props.contextMenu}</Show>

      {/* Card search modal */}
      <CardSearchModal
        open={props.editor.dialogs.showSearchModal()}
        onClose={() => props.editor.dialogs.closeSearchModal()}
        onAddCard={(...args) => void props.editor.handleAddCardFromSearch(...args)}
        search={props.search}
        requirePrinting={props.requirePrinting}
        defaults={props.defaults.defaults()}
        addOptions={addOptions()}
      />

      {/* Change-printing flow: optional quantity prompt, then the printing picker
          (the add-card dialog reused at its printing step). */}
      <ChangePrintingQuantityDialog
        open={props.editor.changePrinting()?.step === 'quantity'}
        cardName={props.editor.changePrinting()?.target.cardName ?? ''}
        hasPrinting={changePrintingTargetPinned()}
        total={props.editor.changePrinting()?.target.quantity ?? 1}
        onConfirm={(count) => props.editor.confirmChangePrintingCount(count)}
        onCancel={() => props.editor.cancelChangePrinting()}
      />
      <CardSearchModal
        open={props.editor.changePrinting()?.step === 'printing'}
        initialCardName={props.editor.changePrinting()?.target.cardName}
        subject={props.editor.changePrinting()?.target}
        targetHasPrinting={changePrintingTargetPinned()}
        onClose={() => props.editor.cancelChangePrinting()}
        onAddCard={(_cardName, options, scryfallCard, allPrintings) =>
          props.editor.handleChangePrintingSelect(options, scryfallCard, allPrintings)
        }
        search={props.search}
        requirePrinting={props.requirePrinting}
        defaults={props.defaults.defaults()}
      />

      {/* Changes dialog */}
      <ChangesDialog
        open={props.editor.dialogs.showChanges()}
        changes={props.editor.liveChanges()}
        cards={props.cardData.cards}
        printings={props.cardData.printings}
        symbolMap={props.cardData.symbolMap}
        currency={props.editor.currency()}
        onClose={() => props.editor.dialogs.closeChanges()}
      />

      {/* Discard confirm dialog */}
      <DiscardConfirmDialog
        open={props.editor.dialogs.showDiscard()}
        changes={props.editor.liveChanges()}
        onConfirm={() => props.editor.handleDiscard()}
        onCancel={() => props.editor.handleCancelDiscard()}
      />

      {/* Import changes dialog (admin only) */}
      <Show when={props.enableImport && props.importKind}>
        {(kind) => (
          <ImportChangesDialog
            open={props.editor.dialogs.showImport()}
            onClose={() => props.editor.dialogs.closeImport()}
            expectedKind={kind()}
            expectedSlug={props.editor.slug() ?? undefined}
            expectedName={
              props.editor.list().find((item) => item.slug === props.editor.slug())?.name
            }
            onImport={(changes) => props.editor.importChanges(changes)}
          />
        )}
      </Show>

      {/* Batch "Swap Printings" wizard (deck and collection editors). The
          host's props object carries getters (see `createSwapController`), and
          a component spread is reactive — `merge` reads its keys lazily —
          so `request` keeps updating while the wizard is mounted. */}
      <Show when={props.swap}>{(swap) => <SwapPrintingsWizard {...swap()} />}</Show>

      {/* Keyboard shortcuts reference */}
      <ShortcutsDialog open={showShortcuts()} onClose={() => setShowShortcuts(false)} />

      {/* Section-naming prompt (new section / rename), replacing native window.prompt */}
      <TextPromptDialog
        open={props.editor.textPrompt() !== null}
        title={props.editor.textPrompt()?.title ?? ''}
        label={props.editor.textPrompt()?.label ?? ''}
        initialValue={props.editor.textPrompt()?.initialValue ?? ''}
        confirmLabel={props.editor.textPrompt()?.confirmLabel ?? ''}
        validate={props.editor.textPrompt()?.validate}
        onConfirm={(v) => props.editor.textPrompt()?.onConfirm(v)}
        onCancel={() => props.editor.closeTextPrompt()}
      />

      {/* "Edit Tags…" dialog, driven by the `tags-prompt` singleton the card
          context menus open (they unmount as they act, so the request lives
          outside them) */}
      <TagsEditDialog />

      {/* "Edit Categories…" dialog, driven by the `categories-prompt` singleton
          the same card context menus open */}
      <CategoriesEditDialog />

      {/* The host's own dialogs that read the list */}
      {props.overlays}

      {/* Action bar */}
      <Show when={props.editor.hasContent()}>
        <EditorActionBar
          changeCount={props.editor.changeCount()}
          canUndo={props.editor.canUndo()}
          saving={props.editor.saving()}
          defaults={props.defaults}
          sections={props.editor.sectionInfo()}
          onAddCard={() => props.editor.dialogs.openSearchModal()}
          onShowChanges={() => props.editor.dialogs.openChanges()}
          onUndo={() => props.editor.handleUndo()}
          onSave={() => void props.editor.handleSave()}
          onDiscard={() => props.editor.dialogs.openDiscard()}
          onAddSection={(name) => props.editor.handleAddSection(name)}
          onRequestRename={(name) => props.editor.promptRenameSection(name)}
          onRemoveSection={(name) => props.editor.handleRemoveSection(name)}
          categories={categoryRows()}
          onSetCategoryOrder={(order) => props.editor.handleSetCategoryOrder(order)}
          onRequestRenameCategory={(name) => props.editor.promptRenameCategory(name)}
          onRemoveCategory={(name) => props.editor.handleRemoveCategory(name)}
          onShowShortcuts={() => setShowShortcuts(true)}
          onImport={props.enableImport ? () => props.editor.dialogs.openImport() : undefined}
          onSwapPrintings={props.onSwapPrintings}
          onEditLabels={props.onEditLabels}
          onEditImage={props.onEditImage}
          showSave={props.showSave}
          showDiscard={props.showDiscard}
          barRef={(el) => (actionBarEl = el)}
        />
      </Show>
    </>
  )
}
