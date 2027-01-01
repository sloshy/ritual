import type { JSX } from '@solidjs/web'
import {
  isListIdentityKey,
  listIdentityKey,
  type ListIdentityKey,
} from '../../../list/list-identity'
import { Show, For, createSignal, createMemo, onCleanup, onFlush, Errored, Loading } from 'solid-js'
import { canCombineSets, isValidIso8601 } from '../../../changes/changelog-blocks'
import { useT, useTKey, useTSegments } from '../../../ui/i18n'
import { formatChangeTimestamp } from '../../../ui/format'
import { groupListsByType } from '../list-grouping'
import { useHistorySession } from '../hooks/useHistorySession'
import { useNavigationGuard, type NavigationAttempt } from '../../../editor/navigation-guard'
import { useApiText } from '../api-text'
import { StatusAlerts } from '../components/StatusAlerts'
import { ConfirmDialog } from '../../../ui/ConfirmDialog'
import { CombineSetDialog, type CombineCandidate } from '../components/CombineSetDialog'
import { TextPromptDialog } from '../../../editor/components/TextPromptDialog'
import { PageHeading } from '../components/PageHeading'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'

/** A queued confirmation prompt routed through the shared {@link ConfirmDialog}. */
type PendingConfirm = {
  title: string
  message: string
  confirmLabel: string
  destructive: boolean
  onConfirm: () => void
  /** Runs when the prompt is dismissed, for confirmations that undo something on refusal. */
  onCancel?: () => void
}

/** Strip the leading `- ` marker so a raw change line renders as a plain list item. */
function lineText(line: string): string {
  return line.replace(/^-\s+/, '')
}

export function History(): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  const tSegments = useTSegments()
  const apiText = useApiText()
  const session = useHistorySession()
  const guard = useNavigationGuard()

  const [expanded, setExpanded] = createSignal<ReadonlySet<number>>(new Set())
  const [confirm, setConfirm] = createSignal<PendingConfirm | null>(null)
  const [combineFor, setCombineFor] = createSignal<number | null>(null)
  const [retimeFor, setRetimeFor] = createSignal<number | null>(null)

  const collapseAll = () => setExpanded(new Set<number>())

  const toggleExpanded = (index: number) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })

  // Route a navigation (page change, list switch or reload) through a discard confirmation
  // when there are unsaved edits; run it immediately otherwise. `onCancel` lets the
  // caller undo a navigation that already happened — the router restores the URL
  // when a Back/Forward is refused. Answers whether `proceed` ran at once.
  const guardedNavigate = (...[proceed, onCancel]: Parameters<NavigationAttempt>): boolean => {
    if (!session.dirty()) {
      proceed()
      return true
    }
    // A second attempt supersedes the first, which still has to undo whatever it
    // did to get here (the router restores the URL a refused Back moved off of).
    confirm()?.onCancel?.()
    setConfirm({
      title: t('admin.history.discardTitle'),
      message: t('admin.history.discardMessage'),
      confirmLabel: t('admin.history.discardConfirm'),
      destructive: true,
      onConfirm: () => {
        setConfirm(null)
        proceed()
      },
      onCancel,
    })
    return false
  }

  // Expose this page's guard so leaving it (or the unload prompt) confirms first.
  // Registered in the body, not at settle: settle waits for the page's pending
  // reads, and a navigation attempted meanwhile must already be guarded.
  onCleanup(guard.register({ attempt: guardedNavigate, isDirty: session.dirty }))

  const listsByType = createMemo(() => groupListsByType(session.lists()))

  const onSelectChange = (e: Event) => {
    const target = e.currentTarget as HTMLSelectElement
    const id: ListIdentityKey | null = isListIdentityKey(target.value) ? target.value : null
    const shown = session.selectedIdNow()
    if (id === shown) return
    const switched = guardedNavigate(() => {
      collapseAll()
      session.selectList(id)
    })
    // The switch waits for confirmation: show the current list until it is given.
    if (!switched) target.value = shown ?? ''
  }

  const requestRewrite = () =>
    setConfirm({
      title: t('admin.history.rewriteTitle'),
      message: t('admin.history.rewriteMessage'),
      confirmLabel: t('admin.history.rewriteConfirm'),
      destructive: false,
      onConfirm: () => {
        setConfirm(null)
        collapseAll()
        session.rewriteWithDefaults()
      },
    })

  const requestReload = () => {
    guardedNavigate(() => {
      collapseAll()
      // On its own frame: writes in the frame that starts the action are held with
      // it, which would keep the confirmation open until the history has loaded.
      onFlush(() => session.reload())
    })
  }

  const requestDiscard = () => {
    // What was loaded is out of date after a conflict, so go back to what is stored.
    if (session.conflict() !== null) {
      requestReload()
      return
    }
    setConfirm({
      title: t('admin.history.discardAllTitle'),
      message: t('admin.history.discardAllMessage'),
      confirmLabel: t('admin.history.discardConfirm'),
      destructive: true,
      onConfirm: () => {
        setConfirm(null)
        collapseAll()
        session.discard()
      },
    })
  }

  const doDelete = (index: number) => {
    collapseAll()
    session.deleteSet(index)
  }

  const doUndo = () => {
    collapseAll()
    session.undo()
  }

  const combineCandidates = createMemo<CombineCandidate[]>(() => {
    const target = combineFor()
    if (target === null) return []
    const targetSet = session.sets()[target]
    if (!targetSet) return []
    // Only sets whose prose and events can merge in lockstep are offered.
    return session
      .sets()
      .map((s, index) => ({ index, set: s }))
      .filter(({ index, set }) => index !== target && canCombineSets(targetSet, set))
      .map(({ index, set }) => ({ index, timestamp: set.timestamp, changeCount: set.lines.length }))
  })

  const onCombineSelect = (otherIndex: number) => {
    const target = combineFor()
    if (target === null) return
    collapseAll()
    session.combineSets(target, otherIndex)
    setCombineFor(null)
  }

  const retimeInitial = createMemo(() => {
    const index = retimeFor()
    return index === null ? '' : (session.sets()[index]?.timestamp ?? '')
  })

  const onRetimeConfirm = (value: string) => {
    const index = retimeFor()
    if (index === null) return
    collapseAll()
    session.retimeSet(index, value.trim())
    setRetimeFor(null)
  }

  const hasList = createMemo(() => session.selectedList() !== null)
  const showSummary = createMemo(
    () => session.dirty() || session.sets().length !== session.originalSetCount(),
  )
  return (
    <div class="history-page">
      <PageHeading page="history" />

      <LoadBoundary fallback={<LoadingNote>{t('admin.history.loadingLists')}</LoadingNote>}>
        <div class="history-toolbar">
          <div class="deck-selector-container history-toolbar-select">
            <label class="deck-selector-label" for="history-list-select">
              {t('admin.history.selectorLabel')}
            </label>
            <select
              id="history-list-select"
              class="deck-selector"
              value={session.selectedIdNow() ?? ''}
              disabled={session.busy()}
              onChange={onSelectChange}
            >
              <option value="">{t('admin.select.chooseList')}</option>
              {/* The index is read once per visit, so these rows do not change
                  today; keyed as the move page's picker is, so a re-read would
                  keep the options under the bound value. */}
              <For each={listsByType()} keyed={(group) => group.type}>
                {(group) => (
                  <optgroup label={tKey(group().labelKey)}>
                    <For each={group().lists} keyed={(list) => listIdentityKey(list)}>
                      {(list) => <option value={listIdentityKey(list())}>{list().name}</option>}
                    </For>
                  </optgroup>
                )}
              </For>
            </select>
          </div>

          <Show when={hasList()}>
            <div class="history-toolbar-actions">
              {/* Rewrite reads the list's history, so it waits for it with the
                  panel below. A failed load hides it; the panel shows the failure
                  and its Try again, which brings it back. */}
              <Errored fallback={null}>
                <Loading on={session.selectedId()} fallback={null}>
                  <button
                    type="button"
                    class="btn-defaults"
                    disabled={session.busy() || !session.canRewrite()}
                    title={session.canRewrite() ? undefined : t('admin.history.rewriteDisabled')}
                    onClick={requestRewrite}
                  >
                    🔄 {t('admin.history.rewriteButton')}
                  </button>
                </Loading>
              </Errored>
              <button
                type="button"
                class="btn-changes"
                disabled={session.busy() || !session.canUndo()}
                onClick={doUndo}
              >
                {t('admin.history.undo')}
                <Show when={session.canUndo()}>
                  <span class="changes-badge">{session.undoCount()}</span>
                </Show>
              </button>
              <button
                type="button"
                class="btn-save"
                disabled={session.busy() || !session.dirty()}
                onClick={() => session.save()}
              >
                {session.saving() ? t('admin.history.saving') : t('admin.history.save')}
              </button>
              <button
                type="button"
                class="btn btn-danger"
                disabled={session.busy() || !session.dirty()}
                onClick={requestDiscard}
              >
                {t('admin.history.discard')}
              </button>
            </div>
          </Show>
        </div>

        <StatusAlerts status={session.status()} error={session.error()} />
        <Show when={session.conflict()}>
          {(message) => (
            <div class="alert alert-error history-conflict" role="alert">
              <span>{apiText(message())}</span>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                disabled={session.busy()}
                onClick={requestReload}
              >
                {t('admin.history.reload')}
              </button>
            </div>
          )}
        </Show>

        <Show
          when={hasList()}
          fallback={<p class="text-muted history-empty">{t('admin.history.chooseList')}</p>}
        >
          <LoadBoundary
            on={session.selectedId()}
            fallback={<LoadingNote>{t('admin.history.loading')}</LoadingNote>}
          >
            <Show when={showSummary()}>
              <p class="history-summary text-muted">
                {t('admin.history.summary', {
                  originalSets: session.originalSetCount(),
                  sets: session.sets().length,
                  originalLines: session.originalLineCount(),
                  lines: session.lineCount(),
                })}
              </p>
            </Show>

            <Show
              when={session.sets().length > 0}
              fallback={
                <p class="text-muted history-empty">
                  {t('admin.history.noHistory')}
                  {/* The button's own name sits mid-sentence and is bolded, so
                      the hint renders as segments and only that parameter gets
                      markup. */}
                  <Show when={session.canRewrite()}>
                    {' '}
                    <For
                      each={tSegments('admin.history.noHistoryHint', {
                        action: t('admin.history.rewriteButton'),
                      })}
                    >
                      {(segment) =>
                        segment.kind === 'param' ? <strong>{segment.value}</strong> : segment.value
                      }
                    </For>
                  </Show>
                </p>
              }
            >
              <div class="history-sets">
                {/* Positional: a row is addressed by its index (expansion, delete,
                    combine, retime), and a save or undo rebuilds the sets. */}
                <For each={session.sets()} keyed={false}>
                  {(set, index) => (
                    <div class="history-set">
                      <div class="history-set-header">
                        <button
                          type="button"
                          class="history-set-main"
                          aria-expanded={expanded().has(index) ? 'true' : 'false'}
                          onClick={() => toggleExpanded(index)}
                        >
                          <span class="history-set-caret">{expanded().has(index) ? '▾' : '▸'}</span>
                          <span class="history-set-time" title={set().timestamp}>
                            {formatChangeTimestamp(set().timestamp)}
                          </span>
                          <span class="history-set-count">
                            {t('domain.count.changes', { count: set().lines.length })}
                          </span>
                        </button>
                        <div class="history-set-actions">
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            disabled={session.busy() || session.sets().length < 2}
                            onClick={() => setCombineFor(index)}
                          >
                            {t('admin.history.combine')}
                          </button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            disabled={session.busy()}
                            onClick={() => setRetimeFor(index)}
                          >
                            {t('admin.history.editTime')}
                          </button>
                          <button
                            type="button"
                            class="btn btn-danger btn-xs"
                            disabled={session.busy()}
                            onClick={() => doDelete(index)}
                          >
                            {t('admin.history.delete')}
                          </button>
                        </div>
                      </div>
                      <Show when={expanded().has(index)}>
                        <ul class="history-set-lines">
                          <For each={set().lines}>
                            {(line) => <li class="history-line">{lineText(line)}</li>}
                          </For>
                        </ul>
                        <Show when={(set().trailing?.length ?? 0) > 0}>
                          <ul class="history-set-trailing">
                            <For each={set().trailing}>
                              {(line) => <li class="history-trailing-line">{line}</li>}
                            </For>
                          </ul>
                        </Show>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </LoadBoundary>
        </Show>
      </LoadBoundary>

      <CombineSetDialog
        open={combineFor() !== null}
        targetTimestamp={
          combineFor() === null ? '' : (session.sets()[combineFor()!]?.timestamp ?? '')
        }
        candidates={combineCandidates()}
        onSelect={onCombineSelect}
        onCancel={() => setCombineFor(null)}
      />

      <TextPromptDialog
        open={retimeFor() !== null}
        title={t('admin.history.retimeTitle')}
        label={t('admin.history.retimeLabel')}
        initialValue={retimeInitial()}
        confirmLabel={t('admin.history.retimeConfirm')}
        validate={(value) =>
          isValidIso8601(value.trim()) ? null : t('admin.history.retimeInvalid')
        }
        onConfirm={onRetimeConfirm}
        onCancel={() => setRetimeFor(null)}
      />

      <Show when={confirm()}>
        {(c) => (
          <ConfirmDialog
            open={true}
            title={c().title}
            message={c().message}
            confirmLabel={c().confirmLabel}
            destructive={c().destructive}
            onConfirm={c().onConfirm}
            onCancel={() => {
              const onCancel = c().onCancel
              setConfirm(null)
              onCancel?.()
            }}
          />
        )}
      </Show>
    </div>
  )
}
