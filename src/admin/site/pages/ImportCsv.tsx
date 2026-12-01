import type { JSX } from '@solidjs/web'
import {
  For,
  Match,
  Show,
  Switch,
  action,
  createDeferred,
  createMemo,
  createOptimistic,
  createSignal,
} from 'solid-js'
import { StatusAlerts } from '../components/StatusAlerts'
import { LIST_TYPES, LIST_TYPE_DISPLAY, type ListType } from '../../../list/list-type'
import { useI18n, useT, useTKey, useTSegments } from '../../../ui/i18n'
import { isParamSegment, type LocaleTag, type MessageSegment } from '../../../i18n/types'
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
  type CsvParseResult,
  type CsvRow,
  type CsvRowFailure,
} from '../../../importers/csv'
import type { CsvImportMode } from '../../../importers/csv-apply'
import type { ImportCsvRequest, ImportCsvResponse } from '../../api/import-csv'
import { PageHeading } from '../components/PageHeading'
import * as api from '../api'
import { failureMessage } from '../api-client'
import { createFilePick } from '../file-pick'
import { apiMessage } from '../../../api/result'
import type { ApiActionMessage } from '../../../api/result'
import { readSyncMessage, syncMessage, type SyncMessage } from '../../../sync/message'
import type { ParameterlessKey } from '../../../i18n/t'
import { useSyncText } from '../sync-text'
import { EXAMPLE } from '../../../util/cli-tokens'
import { call, reloaded } from '../../../ui/action'
import { sameFields } from '../../../ui/equals'
import { LoadFailed } from '../../../ui/LoadFailed'
import { LoadingNote } from '../../../ui/LoadingNote'

type SourceMethod = 'upload' | 'text'

/** One tab of the source picker; `labelKey` is a {@link MessageKey}, resolved at render time. */
type MethodOption = { id: SourceMethod; labelKey: ParameterlessKey }

const METHODS: MethodOption[] = [
  { id: 'upload', labelKey: 'admin.import.upload' },
  { id: 'text', labelKey: 'admin.import.pasteText' },
]

/** The page's mode tabs; `overwrite` is Create with its checkbox ticked. */
type ImportMode = Exclude<CsvImportMode, 'overwrite'>

/** -1 means "this field has no column in the file". */
type ColumnSelections = Record<CsvField, number>

/** One entry in a column-mapping select; value is the stringified 0-based index. */
type ColumnOption = { value: string; label: string }

/**
 * The lists an append can target, named by the list type they were loaded
 * for. Idle until Append is chosen, and also while the first answer loads. A
 * failed load is a value, so the source never rejects.
 */
type TargetLists =
  | { status: 'idle' }
  | { status: 'ready'; listType: ListType; lists: readonly api.ListIndexItem[] }
  | { status: 'failed'; listType: ListType; error: unknown }

/** A {@link TargetLists} answer for some list type. */
type LoadedTargets = Exclude<TargetLists, { status: 'idle' }>

/** A {@link TargetLists} load that failed. */
type FailedTargets = Extract<TargetLists, { status: 'failed' }>

const TARGETS_IDLE: TargetLists = { status: 'idle' }

const NO_TARGETS: readonly api.ListIndexItem[] = []

/**
 * What the last import said about the CSV it was sent. Held unrendered and
 * rendered in the JSX (see `ApiActionMessage`), so a language switch relabels
 * the result already on screen. `warnings` is the route's non-fatal news on its
 * own channel (a category value the grammar refused, a category value that
 * named a board, a categories sidecar that could not be written), held as the
 * route's messages like a row's `reason`.
 */
type CsvOutcome = {
  status: ApiActionMessage | null
  error: ApiActionMessage | null
  failures: CsvRowFailure[]
  warnings: SyncMessage[]
}

const NO_OUTCOME: CsvOutcome = { status: null, error: null, failures: [], warnings: [] }

/**
 * The column picks checked against the list type: a complete mapping, or what
 * is wrong with it (`problem` is null while there are no rows to map).
 */
type CheckedMapping =
  { ok: true; mapping: ColumnMapping } | { ok: false; problem: SyncMessage | null }

/** A CSV text parsed, trimmed first; null when it is empty. */
function parseCsvText(value: string): CsvParseResult | null {
  const trimmed = value.trim()
  return trimmed === '' ? null : parseCsv(trimmed)
}

/** The rows of a parse: none for empty text or a parse error. */
function rowsOfParse(result: CsvParseResult | null): CsvRow[] {
  return result !== null && 'rows' in result ? result.rows : []
}

/** The rows of a CSV text: none when it is empty or does not parse. */
function csvRowsOf(value: string): CsvRow[] {
  return rowsOfParse(parseCsvText(value))
}

/** Two column mappings that pick the same column for every field. */
const sameMapping = sameFields<Partial<ColumnMapping>>({
  name: Object.is,
  set: Object.is,
  collectorNumber: Object.is,
  condition: Object.is,
  finish: Object.is,
  language: Object.is,
  tags: Object.is,
  categories: Object.is,
  section: Object.is,
  quantity: Object.is,
})

/** Whether `segment` is a failure row's raw CSV line, drawn as code. */
function isRawSegment(segment: MessageSegment): boolean {
  return isParamSegment(segment) && segment.name === 'raw'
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

export function ImportCsv(): JSX.Element {
  const t = useT()
  const { locale } = useI18n()
  /**
   * The languages whose column headings the guesses recognize besides English:
   * the reader's. Read only in the handlers that make a guess (new content, a
   * source tab, the header checkbox), never tracked: a language switch must not
   * re-guess over the picks the user already adjusted.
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
  // A slug picked for one list type means nothing for another.
  const [targetSlug, setTargetSlug] = createSignal(() => {
    void listType()
    return ''
  })
  const [format, setFormat] = createSignal('commander')
  const [hasHeader, setHasHeader] = createSignal(true)
  const [selections, setSelections] = createSignal<ColumnSelections>(emptySelections())

  const content = createMemo((): string => (method() === 'upload' ? fileContent() : text()))

  // The outcome describes the CSV that was submitted, so new content retires it.
  // Otherwise a green "Imported 40 cards" (or a red failure list) stays on
  // screen above a file the user has just swapped in, describing the previous one.
  const [outcome, setOutcome] = createSignal<CsvOutcome>(() => {
    void content()
    return NO_OUTCOME
  })
  const [importing, setImporting] = createOptimistic(false)
  /** The outcome on screen: none while an import is out. */
  const shown = (): CsvOutcome => (importing() ? NO_OUTCOME : outcome())
  const messageText = useSyncText()

  const parsed = createMemo((): CsvParseResult | null => parseCsvText(content()))
  // Held unrendered, like everything the importer says: rendered in the JSX.
  const parseError = createMemo((): SyncMessage | null => {
    const result = parsed()
    return result && 'error' in result ? result.error : null
  })
  const rows = createMemo((): CsvRow[] => rowsOfParse(parsed()))

  /**
   * Guess the header flag and the column mapping for `value`, the content now
   * in force, when it has rows. Each handler that changes the content calls it
   * after its write, so manual adjustments are kept until the content changes.
   */
  const adoptContent = (value: string): void => {
    const first = csvRowsOf(value)[0]
    if (first === undefined) return
    const locales = headerLocales()
    const header = guessHasHeader(first.cells, locales)
    setHasHeader(header)
    setSelections(guessSelections(header ? first.cells : null, locales))
  }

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

  const mapping = createMemo(
    (): Partial<ColumnMapping> => {
      const result: Partial<ColumnMapping> = {}
      for (const field of visibleFields()) {
        const index = selections()[field]
        if (index >= 0) result[FIELD_TO_KEY[field]] = index
      }
      return result
    },
    { equals: sameMapping },
  )

  // A boolean, so new rows of the same content do not re-check the mapping.
  const hasRows = createMemo((): boolean => rows().length > 0)
  const checkedMapping = createMemo((): CheckedMapping => {
    if (!hasRows()) return { ok: false, problem: null }
    const { name: nameColumn, ...rest } = mapping()
    if (nameColumn === undefined) {
      return { ok: false, problem: syncMessage('admin.importCsv.chooseNameColumn') }
    }
    const complete: ColumnMapping = { ...rest, name: nameColumn }
    const problem = validateMapping(complete, listType())
    return problem === null ? { ok: true, mapping: complete } : { ok: false, problem }
  })
  const mappingProblem = (): SyncMessage | null => {
    const checked = checkedMapping()
    return checked.ok ? null : checked.problem
  }

  // Asked only once Append is chosen. Deferred, so a change of list type holds
  // nothing (the column mapping reads the type too). The value names the type
  // it was loaded for and `currentTargets` compares it with the type now
  // chosen, so lists loaded for another type are never offered.
  const targets = createDeferred<TargetLists>(
    () => {
      if (mode() !== 'append') return TARGETS_IDLE
      const type = listType()
      return api.listsOfType(type).then(
        (lists: api.ListIndexItem[]): TargetLists => ({ status: 'ready', listType: type, lists }),
        (error: unknown): TargetLists => ({ status: 'failed', listType: type, error }),
      )
    },
    { loadingValue: TARGETS_IDLE },
  )
  // Try again: an action, so its optimistic flag reads as out until the
  // re-asked lists land (a re-asked deferred source never reads as pending).
  const [retrying, setRetrying] = createOptimistic(false)
  const retryTargetsAction = action(function* () {
    setRetrying(true)
    yield reloaded(targets)
  })
  // Up from the click until the retry settles: one at a time.
  let retryOut = false
  const retryTargets = (): void => {
    if (retryOut) return
    retryOut = true
    retryTargetsAction()
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        retryOut = false
      })
  }
  /** The answer for the list type now chosen; null while it loads, or outside Append. */
  const currentTargets = (): LoadedTargets | null => {
    const state = targets()
    return state.status !== 'idle' && state.listType === listType() ? state : null
  }
  const targetsLoading = (): boolean => mode() === 'append' && currentTargets() === null
  const readyTargets = (): readonly api.ListIndexItem[] => {
    const state = currentTargets()
    return state?.status === 'ready' ? state.lists : NO_TARGETS
  }
  const failedTargets = (): FailedTargets | null => {
    const state = currentTargets()
    return state?.status === 'failed' ? state : null
  }

  /** The picked target when it is among the ready lists of the type now chosen, else `''`. */
  const pickedTarget = createMemo((): string => {
    const slug = targetSlug()
    return readyTargets().some((list) => list.slug === slug) ? slug : ''
  })

  const canSubmit = createMemo((): boolean => {
    if (parseError() !== null || dataRowCount() === 0 || !checkedMapping().ok) return false
    if (mode() === 'append') return pickedTarget() !== ''
    return name().trim() !== ''
  })

  const filePick = createFilePick((read, file) => {
    setFileContent(read)
    setFileName(file.name)
    if (name() === '') setName(file.name.replace(/\.[^.]+$/, ''))
    if (method() === 'upload') adoptContent(read)
  })

  const pickMethod = (id: SourceMethod): void => {
    // A click on the active tab changes no content, so it keeps the user's picks.
    if (method() === id) return
    setMethod(id)
    adoptContent(id === 'upload' ? fileContent() : text())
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

  const importCsv = action(function* (request: ImportCsvRequest) {
    setImporting(true)
    // Cleared with the action, so one that ends without an outcome does not
    // bring the earlier one back.
    setOutcome(NO_OUTCOME)
    // `success` is a pure envelope flag (a 2xx always carries it), so only a
    // refused request throws. The per-row report is rendered either way: a
    // partially-failed import is a success whose failures are the point.
    let imported: ImportCsvResponse
    try {
      imported = yield* call(api.importCsv(request))
    } catch (error) {
      setOutcome({
        ...NO_OUTCOME,
        error: failureMessage(error, apiMessage('admin.importCsv.failed')),
      })
      return
    }
    const carried = readSyncMessage(imported)
    // An import that wrote nothing is not a success to banner in green, even
    // though the *request* succeeded: every row failed, and the message says
    // so. Anything that landed at least one copy reads as a status.
    const nothingLanded = imported.cardCount === 0 && imported.failedCount > 0
    setOutcome({
      status: nothingLanded ? null : (carried ?? apiMessage('admin.importCsv.imported')),
      error: nothingLanded ? (carried ?? apiMessage('admin.importCsv.failed')) : null,
      failures: imported.failures,
      warnings: imported.warnings,
    })
  })

  // Up from the submit until the import settles: one at a time. A plain flag,
  // because `importing()` reads its old value for the rest of the frame that
  // raised it.
  let running = false
  const handleImport = (e: SubmitEvent): void => {
    e.preventDefault()
    if (running || filePick.reading() || !canSubmit()) return
    const checked = checkedMapping()
    if (!checked.ok) return
    const append = mode() === 'append'
    const request: ImportCsvRequest = {
      listType: listType(),
      name: append ? pickedTarget() : name().trim(),
      mode: !append && overwrite() ? 'overwrite' : mode(),
      format: listType() === 'deck' && !append ? format() : undefined,
      content: content(),
      columns: formatColumnsSpec(checked.mapping),
      hasHeader: hasHeader(),
    }
    running = true
    importCsv(request)
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        running = false
      })
  }

  return (
    <div>
      <PageHeading page="import-csv" />
      <StatusAlerts status={shown().status} error={shown().error} />
      <Show when={shown().failures.length > 0}>
        <div class="alert alert-error csv-failures">
          <p>{t('admin.importCsv.failuresLead', { count: shown().failures.length })}</p>
          <ul>
            <For each={shown().failures}>
              {/* The offending row sits mid-sentence and renders as code, so
                  the message is drawn as segments. */}
              {(failure) => (
                <li>
                  {/* Positional: the segments are rebuilt on every read. */}
                  <For
                    keyed={false}
                    each={tSegments('admin.importCsv.failureRow', {
                      line: failure.lineNumber,
                      raw: failure.raw,
                      reason: messageText(csvFailureReason(failure)),
                    })}
                  >
                    {(segment) => (
                      <Show when={isRawSegment(segment())} fallback={segment().value}>
                        <code>{segment().value}</code>
                      </Show>
                    )}
                  </For>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
      <Show when={shown().warnings.length > 0}>
        <div class="alert alert-warning csv-warnings">
          <p>{t('admin.importCsv.warningsLead', { count: shown().warnings.length })}</p>
          <ul>
            <For each={shown().warnings}>{(warning) => <li>{messageText(warning)}</li>}</For>
          </ul>
        </div>
      </Show>

      <form onSubmit={handleImport}>
        {/* Locked while an import is out: nothing changed during it can be
            lost or described by the wrong outcome when it lands. */}
        <fieldset
          class={['form-container', 'form-lock', { 'is-pending': importing() }]}
          disabled={importing()}
        >
          <div class="segmented" role="group" aria-label={t('admin.importCsv.sourceLabel')}>
            <For each={METHODS}>
              {(m) => (
                <button
                  type="button"
                  class="segmented-option"
                  data-active={method() === m.id ? 'true' : 'false'}
                  aria-pressed={method() === m.id ? 'true' : 'false'}
                  onClick={() => pickMethod(m.id)}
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
                      onChange={(e) => filePick.pick(e.currentTarget)}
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
                  onInput={(e) => {
                    const value = e.currentTarget.value
                    setText(value)
                    adoptContent(value)
                  }}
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
                        onChange={(e) => {
                          const column = Number.parseInt(e.currentTarget.value, 10)
                          setSelections((prev) => ({ ...prev, [field]: column }))
                        }}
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
                  <p class="form-hint form-hint-top csv-mapping-problem">
                    {messageText(problem())}
                  </p>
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
                  class={['form-input', 'csv-target', { 'is-pending': targetsLoading() }]}
                  value={pickedTarget()}
                  disabled={currentTargets()?.status !== 'ready'}
                  onChange={(e) => setTargetSlug(e.currentTarget.value)}
                >
                  <option value="">{t('admin.importCsv.selectList')}</option>
                  {/* Keyed by slug: a re-asked list keeps its options, so the
                      select's value stays on the one picked. */}
                  <For each={readyTargets()} keyed={(list) => list.slug}>
                    {(list) => <option value={list().slug}>{list().name}</option>}
                  </For>
                </select>
                <Show when={targetsLoading()}>
                  <LoadingNote>{t('admin.app.loading')}</LoadingNote>
                </Show>
                <Show when={failedTargets()}>
                  {(failure) => (
                    <LoadFailed
                      error={failure().error}
                      onRetry={retryTargets}
                      retrying={retrying()}
                    />
                  )}
                </Show>
                <Show when={currentTargets()?.status === 'ready' && readyTargets().length === 0}>
                  <p class="form-hint form-hint-top">
                    {t('admin.importCsv.noLists', { listType: listType() })}
                  </p>
                </Show>
              </div>
            </Match>
          </Switch>

          <button
            type="submit"
            class="btn btn-primary"
            disabled={importing() || filePick.reading() || !canSubmit()}
          >
            {importing()
              ? t('admin.import.importing')
              : mode() === 'append'
                ? t('admin.importCsv.appendCards')
                : t('admin.importCsv.import')}
          </button>
        </fieldset>
      </form>
    </div>
  )
}
