import type { JSX } from '@solidjs/web'
import {
  For,
  Match,
  Show,
  Switch,
  action,
  createMemo,
  createOptimistic,
  createSignal,
} from 'solid-js'
import { StatusAlerts } from '../components/StatusAlerts'
import { IMPORT_CONFLICT_REASON_KEY } from '../../../editor/import-changes'
import { formatChange } from '../../../changes/change-message'
import { LIST_TYPE_DISPLAY } from '../../../list/list-type'
import {
  type ChangeBundle,
  bundleChangeCount,
  bundleListCount,
  moveFromEventOf,
  replacementAddEventOf,
  parseChangeBundle,
} from '../../../changes/change-bundle'
import { useT, useTKey } from '../../../ui/i18n'
import type { ChangeProblem, ChangeProblemResult } from '../../../changes/change-problem'
import { renderChangeProblem } from '../../../changes/change-problem-message'
import type { BundleImportResponse, BundleImportResult } from '../../api/import-changes'
import { PageHeading } from '../components/PageHeading'
import { apiMessage } from '../../../api/result'
import { useApiText } from '../api-text'
import type { ApiActionMessage } from '../../../api/result'
import { prefixedMessage, readSyncMessage } from '../../../sync/message'
import type { ParameterlessKey } from '../../../i18n/t'
import * as api from '../api'
import { failureMessage } from '../api-client'
import { createFilePick } from '../file-pick'
import { call } from '../../../ui/action'

type SourceMethod = 'upload' | 'text'

/** One tab of the source picker; `labelKey` is a {@link MessageKey}, resolved at render time. */
type MethodOption = { id: SourceMethod; labelKey: ParameterlessKey }

const METHODS: MethodOption[] = [
  { id: 'upload', labelKey: 'admin.import.upload' },
  { id: 'text', labelKey: 'admin.import.pasteText' },
]

/**
 * What the last apply said about the bundle it was sent: the summary line and
 * the per-list report. Held unrendered and rendered in the JSX (see
 * `ApiActionMessage`), so a language switch relabels the summary, and each
 * list's failure, on screen.
 */
type BundleApplyOutcome = {
  status: ApiActionMessage | null
  error: ApiActionMessage | null
  result: BundleImportResult | null
}

const NO_OUTCOME: BundleApplyOutcome = { status: null, error: null, result: null }

/**
 * Admin page to apply a change bundle exported from the public site's
 * edit mode. The JSON is parsed locally for a full per-list preview of every
 * pending change (plus the bundle's cross-list moves, which it records once
 * rather than per list); applying POSTs the raw text to `/api/import-changes`,
 * which re-targets and saves each list's changes and reports per-list outcomes.
 */
export function ImportChanges(): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  const [method, setMethod] = createSignal<SourceMethod>('upload')
  const [fileName, setFileName] = createSignal('')
  const [fileContent, setFileContent] = createSignal('')
  const [text, setText] = createSignal('')
  const heldText = useApiText()

  const content = createMemo((): string => (method() === 'upload' ? fileContent() : text()))

  // The outcome describes the bundle that was applied, so new content retires
  // it, a change of tab to different content included.
  const [outcome, setOutcome] = createSignal<BundleApplyOutcome>(() => {
    void content()
    return NO_OUTCOME
  })
  const [applying, setApplying] = createOptimistic(false)
  /** The outcome on screen: none while an apply is out. */
  const shown = (): BundleApplyOutcome => (applying() ? NO_OUTCOME : outcome())

  const parsed = createMemo((): ChangeProblemResult<ChangeBundle> | null => {
    const value = content().trim()
    return value === '' ? null : parseChangeBundle(value)
  })
  // Held as the structured problem and worded in the JSX, so a language
  // switch relabels it.
  const parseError = createMemo((): ChangeProblem | null => {
    const result = parsed()
    return result !== null && !result.ok ? result.problem : null
  })
  const bundle = createMemo((): ChangeBundle | null => {
    const result = parsed()
    return result !== null && result.ok ? result.value : null
  })
  const totalChanges = createMemo((): number => {
    const value = bundle()
    return value ? bundleChangeCount(value) : 0
  })

  const filePick = createFilePick((read, file) => {
    setFileContent(read)
    setFileName(file.name)
  })

  /** A bundle with at least one change, and no file still being read. */
  const canApply = createMemo((): boolean => totalChanges() > 0 && !filePick.reading())

  const apply = action(function* (bundleJson: string) {
    setApplying(true)
    // Cleared with the action, so one that ends without an outcome does not
    // bring the earlier one back.
    setOutcome(NO_OUTCOME)
    // A partial import answers 200 with a non-zero `failedCount`, so the
    // per-list report survives to be rendered; only a refused bundle throws.
    let data: BundleImportResponse
    try {
      data = yield* call(api.importChanges(bundleJson))
    } catch (error) {
      setOutcome({
        ...NO_OUTCOME,
        error: failureMessage(error, apiMessage('admin.importChanges.applyFailed')),
      })
      return
    }
    const carried = readSyncMessage(data)
    // A list that failed to load or save still leaves a report worth showing,
    // so the banner is the only thing that changes.
    setOutcome(
      data.failedCount > 0
        ? {
            status: null,
            error: carried ?? apiMessage('admin.importChanges.partlyFailed'),
            result: data,
          }
        : {
            status: carried ?? apiMessage('admin.importChanges.applied'),
            error: null,
            result: data,
          },
    )
  })

  // Up from the click until the apply settles: one at a time. A plain flag,
  // because `applying()` reads its old value for the rest of the frame that
  // raised it.
  let running = false
  const handleApply = (): void => {
    if (running || !canApply()) return
    running = true
    apply(content())
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        running = false
      })
  }

  return (
    <div>
      <PageHeading page="import-changes" />
      <p class="text-muted">{t('admin.importChanges.desc')}</p>
      <StatusAlerts status={shown().status} error={shown().error} />

      <Show when={shown().result}>
        {(r) => (
          <div class="import-changes-results">
            <For each={r().lists}>
              {(list) => (
                <div class="import-changes-result" data-error={list.error ? 'true' : undefined}>
                  <span class="import-changes-result-heading">
                    {list.error ? '✗' : '✓'} {LIST_TYPE_DISPLAY[list.listType].icon} {list.name}
                  </span>
                  <Show
                    when={!list.error}
                    fallback={
                      <span class="import-changes-result-error">
                        {heldText(prefixedMessage('error', list) ?? null)}
                      </span>
                    }
                  >
                    <span>{t('admin.importChanges.appliedCount', { count: list.applied })}</span>
                  </Show>
                  <Show when={list.droppedNotes.length > 0}>
                    <ul class="import-changes-conflicts import-changes-dropped-notes">
                      <For each={list.droppedNotes}>
                        {(dropped) => (
                          <li>
                            ⚠{' '}
                            {t('admin.importChanges.droppedNote', {
                              name: dropped.cardName,
                              note: dropped.note,
                            })}
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                  <Show when={list.conflicts.length > 0}>
                    <ul class="import-changes-conflicts">
                      <For each={list.conflicts}>
                        {(c) => (
                          <li>
                            ⚠{' '}
                            {t('admin.importChanges.skipped', {
                              reason: t(IMPORT_CONFLICT_REASON_KEY[c.reason]),
                              change: formatChange(c.change),
                            })}
                          </li>
                        )}
                      </For>
                    </ul>
                  </Show>
                </div>
              )}
            </For>
          </div>
        )}
      </Show>

      {/* Locked while an apply is out: nothing changed during it can be
          described by the wrong outcome when it lands. */}
      <fieldset
        class={['form-container', 'form-lock', { 'is-pending': applying() }]}
        disabled={applying()}
      >
        <div class="segmented" role="group" aria-label={t('admin.importChanges.sourceLabel')}>
          <For each={METHODS}>
            {(m) => (
              <button
                type="button"
                class="segmented-option"
                data-active={method() === m.id ? 'true' : 'false'}
                aria-pressed={method() === m.id ? 'true' : 'false'}
                onClick={() => setMethod(m.id)}
              >
                {tKey(m.labelKey)}
              </button>
            )}
          </For>
        </div>

        <Switch>
          <Match when={method() === 'upload'}>
            <div>
              <label class="form-label">{t('admin.importChanges.fileLabel')}</label>
              <div class="file-input-row">
                <label class="btn btn-secondary">
                  {t('admin.import.chooseFile')}
                  <input
                    type="file"
                    class="file-input-hidden"
                    accept="application/json,.json"
                    onChange={(e) => filePick.pick(e.currentTarget)}
                  />
                </label>
                <span class="file-input-name">{fileName() || t('admin.import.noFile')}</span>
              </div>
              <p class="form-hint form-hint-top">{t('admin.importChanges.fileHint')}</p>
            </div>
          </Match>
          <Match when={method() === 'text'}>
            <div>
              <label class="form-label">{t('admin.importChanges.textLabel')}</label>
              <textarea
                class="form-input form-textarea"
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
                // i18n-exempt: the bundle's own JSON shape, a machine contract.
                placeholder='{"format": "ritual-change-bundle", ...}'
              />
            </div>
          </Match>
        </Switch>

        <Show when={parseError()}>
          {(problem) => (
            <div class="alert alert-error">
              {t('admin.importChanges.invalid', { reason: renderChangeProblem(problem()) })}
            </div>
          )}
        </Show>

        <Show when={bundle()}>
          {(b) => (
            <>
              <div>
                <label class="form-label">
                  {t('admin.importChanges.pendingLabel', {
                    changes: t('domain.count.changes', { count: totalChanges() }),
                    lists: t('domain.count.lists', { count: bundleListCount(b()) }),
                  })}
                </label>
                <div class="import-changes-preview">
                  <For each={b().lists}>
                    {(list) => (
                      <div class="import-changes-preview-group">
                        <div class="import-changes-preview-list">
                          {LIST_TYPE_DISPLAY[list.kind].icon}{' '}
                          {t('admin.importChanges.previewList', {
                            listType: list.kind,
                            name: list.name,
                            slug: list.slug,
                            changes: t('domain.count.changes', { count: list.changes.length }),
                          })}
                        </div>
                        <ul class="import-changes-preview-changes">
                          <For each={list.changes}>
                            {(change) => <li>{formatChange(change)}</li>}
                          </For>
                        </ul>
                      </div>
                    )}
                  </For>
                  <Show when={b().moves.length > 0}>
                    <div class="import-changes-preview-group">
                      <div class="import-changes-preview-list">
                        {t('admin.importChanges.previewMoves', {
                          moves: t('domain.count.moves', { count: b().moves.length }),
                        })}
                      </div>
                      <ul class="import-changes-preview-changes">
                        <For each={b().moves}>
                          {(move) => (
                            <li>
                              {LIST_TYPE_DISPLAY[move.from.kind].icon}{' '}
                              {t('admin.importChanges.previewMove', {
                                from: move.from.name,
                                change: formatChange(moveFromEventOf(move)),
                              })}
                              <Show when={replacementAddEventOf(move)}>
                                {(replacement) => (
                                  <span class="import-changes-preview-replacement">
                                    {' — '}
                                    {t('admin.importChanges.previewReplacement', {
                                      list: move.from.name,
                                      change: formatChange(replacement()),
                                    })}
                                  </span>
                                )}
                              </Show>
                            </li>
                          )}
                        </For>
                      </ul>
                    </div>
                  </Show>
                </div>
              </div>

              <button
                type="button"
                class="btn btn-primary"
                disabled={applying() || !canApply()}
                onClick={handleApply}
              >
                {applying()
                  ? t('admin.importChanges.applying')
                  : t('admin.importChanges.applyButton', {
                      changes: t('domain.count.changes', { count: totalChanges() }),
                      lists: t('domain.count.lists', { count: bundleListCount(b()) }),
                    })}
              </button>
            </>
          )}
        </Show>
      </fieldset>
    </div>
  )
}
