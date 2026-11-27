import type { JSX } from '@solidjs/web'
import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createDeferred,
  isPending,
  createSignal,
} from 'solid-js'
import { StatusAlerts } from '../components/StatusAlerts'
import { LIST_TYPES, LIST_TYPE_DISPLAY, type ListType } from '../../../list/list-type'
import { useI18n, useT, useTKey, useTSegments } from '../../../ui/i18n'
import type { LocaleTag } from '../../../i18n/types'
import { DECK_FORMAT_KEYS, getDeckFormatLabel } from '../../../list/deck-format'
import {
  CSV_FIELDS,
  CSV_FIELD_LABEL_KEYS,
  csvFailureReason,
  FIELD_TO_KEY,
  formatColumnsSpec,
  guessColumns,
  guessHasHeader,
  isRequiredCsvField,
  parseCsv,
  validateMapping,
  type ColumnMapping,
  type CsvField,
  type CsvRow,
  type CsvRowFailure,
} from '../../../importers/csv'
import type { ImportCsvResponse } from '../../api/import-csv'
import type { ApiErrorResponse } from '../../../api/http'
import { PageHeading } from '../components/PageHeading'
import { apiMessage } from '../../../api/result'
import { useApiText } from '../hooks/useApiAction'
import type { ApiActionMessage } from '../../../api/result'
import { readSyncMessage, syncMessage, type SyncMessage } from '../../../sync/message'
import type { ParameterlessKey } from '../../../i18n/t'
import { useSyncText } from '../sync-text'
import { EXAMPLE } from '../../../util/cli-tokens'

type SourceMethod = 'upload' | 'text'

/**
 * What `POST /api/import-csv` answers with, either way. The status decides which
 * arm it is — `success` is a pure envelope flag, so a partially-failed import is
 * a 2xx {@link ImportCsvResponse} whose `failures` are the point.
 */
type ImportCsvResult = ImportCsvResponse | ApiErrorResponse

/** One tab of the source picker; `labelKey` is a {@link MessageKey}, resolved at render time. */
type MethodOption = { id: SourceMethod; labelKey: ParameterlessKey }

const METHODS: MethodOption[] = [
  { id: 'upload', labelKey: 'admin.import.upload' },
  { id: 'text', labelKey: 'admin.import.pasteText' },
]

type ImportMode = 'create' | 'append'

/** -1 means "this field has no column in the file". */
type ColumnSelections = Record<CsvField, number>

type ListSummary = { slug: string; name: string }

/** One entry in a column-mapping select; value is the stringified 0-based index. */
type ColumnOption = { value: string; label: string }

type ListEndpoint = { url: string; key: string }

const LIST_ENDPOINTS: Record<ListType, ListEndpoint> = {
  deck: { url: '/api/decks', key: 'decks' },
  collection: { url: '/api/collections', key: 'collections' },
  wanted: { url: '/api/wanted', key: 'wantedLists' },
}

function emptySelections(): ColumnSelections {
  return {
    name: -1,
    set: -1,
    'collector-number': -1,
    condition: -1,
    finish: -1,
    language: -1,
    tags: -1,
    categories: -1,
    section: -1,
    quantity: -1,
  }
}

/**
 * The wizard's column picks guessed from the header row — English headings
 * plus the reader's language's (`locales`), English first.
 */
function guessSelections(
  headerCells: string[] | null,
  locales: readonly LocaleTag[],
): ColumnSelections {
  const selections = emptySelections()
  if (!headerCells) return selections
  const guessed = guessColumns(headerCells, locales)
  for (const field of CSV_FIELDS) {
    const index = guessed[FIELD_TO_KEY[field]]
    if (index !== undefined) selections[field] = index
  }
  return selections
}

async function fetchLists(listType: ListType): Promise<ListSummary[]> {
  const endpoint = LIST_ENDPOINTS[listType]
  const resp = await fetch(endpoint.url, { credentials: 'same-origin' })
  if (!resp.ok) return []
  const data = (await resp.json()) as Record<string, ListSummary[] | undefined>
  return data[endpoint.key] ?? []
}

export function ImportCsv(): JSX.Element {
  const t = useT()
  const { locale } = useI18n()
  /**
   * The languages whose column headings the guesses recognize besides English:
   * the reader's. Read only where a guess is made (on new content, or the
   * header checkbox), never tracked — a language switch must not re-guess over
   * the picks the user already adjusted.
   */
  const headerLocales = (): LocaleTag[] => [locale()]
  const tKey = useTKey()
  const tSegments = useTSegments()
  const [method, setMethod] = createSignal<SourceMethod>('upload')
  const [fileName, setFileName] = createSignal('')
  const [fileContent, setFileContent] = createSignal('')
  const [text, setText] = createSignal('')
  const [listType, setListType] = createSignal<ListType>('collection')
  const [mode, setMode] = createSignal<ImportMode>('create')
  const [overwrite, setOverwrite] = createSignal(false)
  const [name, setName] = createSignal('')
  const [targetSlug, setTargetSlug] = createSignal('')
  const [format, setFormat] = createSignal('commander')
  const [hasHeader, setHasHeader] = createSignal(true)
  const [selections, setSelections] = createSignal<ColumnSelections>(emptySelections())

  const content = createMemo((): string => (method() === 'upload' ? fileContent() : text()))

  // The outcome describes the CSV that was submitted, so new content retires it.
  // Otherwise a green "Imported 40 cards" (or a red failure list) stays on
  // screen above a file the user has just swapped in, describing the previous one.
  // Held unrendered and rendered in the JSX (see `ApiActionMessage`), so a
  // language switch relabels the result already on screen.
  const [status, setStatus] = createSignal<ApiActionMessage | null>(() => {
    void content()
    return null
  })
  const [error, setError] = createSignal<ApiActionMessage | null>(() => {
    void content()
    return null
  })
  const heldText = useApiText()
  const messageText = useSyncText()
  const [failures, setFailures] = createSignal<CsvRowFailure[]>(() => {
    void content()
    return []
  })
  // Non-fatal news the route reports on its own channel: a category value the
  // grammar refused, a category value that named a board, a categories sidecar
  // that could not be written. Held as the route's messages (English plus key)
  // and rendered in the JSX, like a row's `reason`, so they relabel too.
  const [warnings, setWarnings] = createSignal<SyncMessage[]>(() => {
    void content()
    return []
  })
  const [loading, setLoading] = createSignal(false)

  const parsed = createMemo(() => {
    const value = content().trim()
    return value === '' ? null : parseCsv(value)
  })
  // Held unrendered, like everything the importer says: rendered in the JSX.
  const parseError = createMemo((): SyncMessage | null => {
    const result = parsed()
    return result && 'error' in result ? result.error : null
  })
  const rows = createMemo((): CsvRow[] => {
    const result = parsed()
    return result && 'rows' in result ? result.rows : []
  })

  // Re-guess the header flag and the column mapping whenever new CSV content
  // is loaded; manual adjustments are kept until the content itself changes.
  // Deferred so the initial empty state doesn't count as a content change.
  createEffect(
    rows,
    (currentRows) => {
      if (currentRows.length === 0) return
      const header = guessHasHeader(currentRows[0]!.cells, headerLocales())
      setHasHeader(header)
      setSelections(guessSelections(header ? currentRows[0]!.cells : null, headerLocales()))
    },
    { defer: true },
  )

  const headerCells = createMemo((): string[] | null =>
    hasHeader() ? (rows()[0]?.cells ?? null) : null,
  )
  const sampleCells = createMemo(
    (): string[] => (hasHeader() ? rows()[1]?.cells : rows()[0]?.cells) ?? [],
  )
  const columnCount = createMemo((): number =>
    rows().reduce((max, row) => Math.max(max, row.cells.length), 0),
  )
  const dataRowCount = createMemo((): number =>
    hasHeader() ? Math.max(rows().length - 1, 0) : rows().length,
  )

  const visibleFields = createMemo((): CsvField[] =>
    CSV_FIELDS.filter((field) => field !== 'condition' || listType() !== 'wanted'),
  )

  const requiredFields = createMemo(
    (): ReadonlySet<CsvField> =>
      new Set(CSV_FIELDS.filter((field) => isRequiredCsvField(field, listType()))),
  )

  const mapping = createMemo((): Partial<ColumnMapping> => {
    const result: Partial<ColumnMapping> = {}
    for (const field of visibleFields()) {
      const index = selections()[field]
      if (index >= 0) result[FIELD_TO_KEY[field]] = index
    }
    return result
  })

  const mappingProblem = createMemo((): SyncMessage | null => {
    if (rows().length === 0) return null
    const partial = mapping()
    if (partial.name === undefined) return syncMessage('admin.importCsv.chooseNameColumn')
    return validateMapping(partial as ColumnMapping, listType())
  })

  // `undefined` until the first answer; a later switch of type keeps the last
  // answer on screen until the new one lands rather than holding the page.
  const existingLists = createDeferred<ListSummary[] | undefined>(
    () => (mode() === 'append' ? fetchLists(listType()) : []),
    { loadingValue: undefined },
  )

  const canSubmit = createMemo((): boolean => {
    if (rows().length === 0 || parseError() !== null) return false
    if (dataRowCount() === 0 || mappingProblem() !== null) return false
    if (mode() === 'append') return targetSlug().trim() !== ''
    return name().trim() !== ''
  })

  const handleFileChange = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    if (!file) return
    setFileContent(await file.text())
    setFileName(file.name)
    if (name() === '') setName(file.name.replace(/\.[^.]+$/, ''))
  }

  const columnOptions = createMemo((): ColumnOption[] =>
    Array.from({ length: columnCount() }, (_, index) => {
      const header = headerCells()?.[index]
      const sample = sampleCells()[index]
      const base = header
        ? t('admin.importCsv.columnWithHeader', { index: index + 1, header })
        : t('admin.importCsv.column', { index: index + 1 })
      const label = sample ? t('admin.importCsv.columnSample', { label: base, sample }) : base
      return { value: String(index), label }
    }),
  )

  const handleImport = async (e: SubmitEvent) => {
    e.preventDefault()
    if (!canSubmit() || loading()) return
    setLoading(true)
    setStatus(null)
    setError(null)
    setFailures([])
    setWarnings([])
    try {
      const requestMode = mode() === 'create' && overwrite() ? 'overwrite' : mode()
      const body = {
        listType: listType(),
        name: mode() === 'append' ? targetSlug() : name().trim(),
        mode: requestMode,
        format: listType() === 'deck' && mode() === 'create' ? format() : undefined,
        content: content(),
        columns: formatColumnsSpec(mapping() as ColumnMapping),
        hasHeader: hasHeader(),
      }
      const resp = await fetch('/api/import-csv', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      // `success` is now a pure envelope flag — a 2xx always carries it — so the
      // HTTP status is what says whether the request was accepted. The per-row
      // report is rendered either way; a partially-failed import is a success
      // whose failures are the point.
      const data = (await resp.json()) as ImportCsvResult
      const carried = readSyncMessage(data)
      if (!resp.ok) {
        setFailures([])
        setWarnings([])
        setError(carried ?? apiMessage('admin.importCsv.failed'))
        return
      }
      const imported = data as ImportCsvResponse
      setFailures(imported.failures)
      setWarnings(imported.warnings)
      // An import that wrote nothing is not a success to banner in green, even
      // though the *request* succeeded: every row failed, and the message says
      // so. Anything that landed at least one copy reads as a status.
      if (imported.cardCount === 0 && imported.failedCount > 0) {
        setError(carried ?? apiMessage('admin.importCsv.failed'))
      } else setStatus(carried ?? apiMessage('admin.importCsv.imported'))
    } catch {
      setError(apiMessage('admin.importCsv.failed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <PageHeading page="import-csv" />
      <StatusAlerts status={heldText(status())} error={heldText(error())} />
      <Show when={failures().length > 0}>
        <div class="alert alert-error csv-failures">
          <p>{t('admin.importCsv.failuresLead', { count: failures().length })}</p>
          <ul>
            <For each={failures()}>
              {/* The offending row sits mid-sentence and renders as code, so
                  the message is drawn as segments. */}
              {(failure) => (
                <li>
                  <For
                    each={tSegments('admin.importCsv.failureRow', {
                      line: failure.lineNumber,
                      raw: failure.raw,
                      reason: messageText(csvFailureReason(failure)),
                    })}
                  >
                    {(segment) =>
                      segment.kind === 'param' && segment.name === 'raw' ? (
                        <code>{segment.value}</code>
                      ) : (
                        segment.value
                      )
                    }
                  </For>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <Show when={warnings().length > 0}>
        <div class="alert alert-warning csv-warnings">
          <p>{t('admin.importCsv.warningsLead', { count: warnings().length })}</p>
          <ul>
            <For each={warnings()}>{(warning) => <li>{messageText(warning)}</li>}</For>
          </ul>
        </div>
      </Show>

      <form onSubmit={(e) => void handleImport(e)} class="form-container">
        <div class="segmented" role="group" aria-label={t('admin.importCsv.sourceLabel')}>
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
              <label class="form-label">{t('admin.importCsv.fileLabel')}</label>
              <div class="file-input-row">
                <label class="btn btn-secondary">
                  {t('admin.import.chooseFile')}
                  <input
                    type="file"
                    class="file-input-hidden"
                    accept=".csv,text/csv,text/plain"
                    onChange={(e) => void handleFileChange(e.currentTarget)}
                  />
                </label>
                <span class="file-input-name">{fileName() || t('admin.import.noFile')}</span>
              </div>
              <p class="form-hint form-hint-top">{t('admin.importCsv.fileHint')}</p>
            </div>
          </Match>
          <Match when={method() === 'text'}>
            <div>
              <label class="form-label">{t('admin.importCsv.textLabel')}</label>
              <textarea
                class="form-input form-textarea"
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
                // i18n-exempt: a CSV interchange sample (dialect header + a real card).
                placeholder={'Name,Set,Collector Number,Quantity\nSol Ring,C19,221,1'}
              />
            </div>
          </Match>
        </Switch>

        <Show when={parseError()}>
          {(parseFailure) => (
            <div class="alert alert-error">
              {t('admin.importCsv.parseFailed', { reason: messageText(parseFailure()) })}
            </div>
          )}
        </Show>

        <Show when={rows().length > 0 && !parseError()}>
          <label class="checkbox-label">
            <input
              type="checkbox"
              checked={hasHeader()}
              onChange={(e) => {
                setHasHeader(e.currentTarget.checked)
                setSelections(
                  guessSelections(
                    e.currentTarget.checked ? (rows()[0]?.cells ?? null) : null,
                    headerLocales(),
                  ),
                )
              }}
            />
            {t('admin.importCsv.hasHeader')}
          </label>

          <div>
            <label class="form-label">{t('admin.importCsv.mappingLabel')}</label>
            <div class="csv-mapping-grid">
              <For each={visibleFields()}>
                {(field) => (
                  <>
                    <span class="csv-mapping-label">
                      {tKey(CSV_FIELD_LABEL_KEYS[field])}
                      <Show when={!requiredFields().has(field)}>
                        <span class="csv-mapping-optional"> {t('admin.importCsv.optional')}</span>
                      </Show>
                    </span>
                    <select
                      class="form-input"
                      data-field={field}
                      value={String(selections()[field])}
                      onChange={(e) =>
                        setSelections({
                          ...selections(),
                          [field]: Number.parseInt(e.currentTarget.value, 10),
                        })
                      }
                    >
                      <Show when={!requiredFields().has(field)}>
                        <option value="-1">{t('admin.importCsv.notInFile')}</option>
                      </Show>
                      <Show when={requiredFields().has(field) && selections()[field] === -1}>
                        <option value="-1">{t('admin.importCsv.selectColumn')}</option>
                      </Show>
                      {/* By index, not by item: a language switch rebuilds the option
                          objects (their labels are worded), and recreating the
                          <option>s would reset the select's shown choice while
                          `value` — which did not change — never re-applies. */}
                      <For keyed={false} each={columnOptions()}>
                        {(option) => <option value={option().value}>{option().label}</option>}
                      </For>
                    </select>
                  </>
                )}
              </For>
            </div>
            <Show when={mappingProblem()}>
              {(problem) => (
                <p class="form-hint form-hint-top csv-mapping-problem">{messageText(problem())}</p>
              )}
            </Show>
            <p class="form-hint form-hint-top">
              {t('admin.importCsv.rowsHint', {
                count: dataRowCount(),
                example: EXAMPLE.importNormalization,
              })}
            </p>
          </div>
        </Show>

        <div>
          <label class="form-label">{t('admin.importCsv.importIntoLabel')}</label>
          <select
            class="form-input csv-list-type"
            value={listType()}
            onChange={(e) => setListType(e.currentTarget.value as ListType)}
          >
            <For each={LIST_TYPES}>
              {(type) => (
                <option value={type}>
                  {LIST_TYPE_DISPLAY[type].icon} {tKey(LIST_TYPE_DISPLAY[type].label)}
                </option>
              )}
            </For>
          </select>
        </div>

        <div class="segmented" role="group" aria-label={t('admin.importCsv.modeLabel')}>
          <button
            type="button"
            class="segmented-option"
            data-active={mode() === 'create' ? 'true' : 'false'}
            aria-pressed={mode() === 'create' ? 'true' : 'false'}
            onClick={() => setMode('create')}
          >
            {t('admin.importCsv.modeCreate')}
          </button>
          <button
            type="button"
            class="segmented-option"
            data-active={mode() === 'append' ? 'true' : 'false'}
            aria-pressed={mode() === 'append' ? 'true' : 'false'}
            onClick={() => setMode('append')}
          >
            {t('admin.importCsv.modeAppend')}
          </button>
        </div>

        <Switch>
          <Match when={mode() === 'create'}>
            <div>
              <label class="form-label">{t('admin.importCsv.nameLabel')}</label>
              <input
                type="text"
                class="form-input"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
                placeholder={t('admin.importCsv.namePlaceholder')}
              />
            </div>
            <Show when={listType() === 'deck'}>
              <div>
                <label class="form-label">{t('admin.importCsv.formatLabel')}</label>
                <select
                  class="form-input csv-format"
                  value={format()}
                  onChange={(e) => setFormat(e.currentTarget.value)}
                >
                  <For each={DECK_FORMAT_KEYS}>
                    {(key) => <option value={key}>{getDeckFormatLabel(key)}</option>}
                  </For>
                </select>
              </div>
            </Show>
            <label class="checkbox-label">
              <input
                type="checkbox"
                checked={overwrite()}
                onChange={(e) => setOverwrite(e.currentTarget.checked)}
              />
              {t('admin.importCsv.overwrite')}
            </label>
          </Match>
          <Match when={mode() === 'append'}>
            <div>
              <label class="form-label">{t('admin.importCsv.targetLabel')}</label>
              <select
                class="form-input csv-target"
                value={targetSlug()}
                onChange={(e) => setTargetSlug(e.currentTarget.value)}
              >
                <option value="">{t('admin.importCsv.selectList')}</option>
                <For each={existingLists() ?? []}>
                  {(list) => <option value={list.slug}>{list.name}</option>}
                </For>
              </select>
              <Show
                when={
                  existingLists() !== undefined &&
                  !isPending(() => existingLists()) &&
                  existingLists()!.length === 0
                }
              >
                <p class="form-hint form-hint-top">
                  {t('admin.importCsv.noLists', { listType: listType() })}
                </p>
              </Show>
            </div>
          </Match>
        </Switch>

        <button type="submit" class="btn btn-primary" disabled={loading() || !canSubmit()}>
          {loading()
            ? t('admin.import.importing')
            : mode() === 'append'
              ? t('admin.importCsv.appendCards')
              : t('admin.importCsv.import')}
        </button>
      </form>
    </div>
  )
}
