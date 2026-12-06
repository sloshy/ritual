import type { JSX } from '@solidjs/web'
import { createMemo, createSignal, For, onCleanup, onFlush, Show } from 'solid-js'
import type { ArchidektLoginStatus } from '../../../auth/interfaces'
import type {
  CollectionSyncDoneEvent,
  CollectionSyncErrorEvent,
  CollectionSyncList,
  CollectionSyncRequest,
} from '../../api/collection-sync'
import type {
  CollectionSyncCsv,
  CollectionSyncEvent,
  CollectionSyncListResult,
  CollectionSyncReport,
  UnreadableList,
} from '../../../collection-sync/engine'
import {
  collectionChangePlace,
  collectionListLines,
  collectionRunLines,
  describeAmbiguousRemoval,
  describeCollectionCardChange,
  type AmbiguousRemoval,
} from '../../../collection-sync/describe'
import { normalizeListName } from '../../../list/list-file-name'
import { useT, useTKey, useTSegments } from '../../../ui/i18n'
import type { TranslateFn } from '../../../i18n/t'
import { PAGE_DISPLAY } from '../routing'
import { unreadableConsequence, type SyncDirection } from '../../../sync/common'
import { reasonMessage, syncRef, type SyncText } from '../../../sync/message'
import { apiMessage } from '../../../api/result'
import { reloaded } from '../../../ui/action'
import { sameItems } from '../../../ui/equals'
import { keepingLast } from '../../../ui/keeping-last'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import * as api from '../api'
import { failureMessage } from '../api-client'
import { doneNotice, noticeMessage, useRunNotice, type RunNotice } from '../sync-text'
import { AmbiguousRemovalsPanel, RemovalPriorityPicker } from '../components/AmbiguousRemovals'
import { ArchidektLoginForm, ArchidektSessionAlert } from '../components/ArchidektSession'
import { NavLink } from '../components/NavLink'
import { PageHeading } from '../components/PageHeading'
import { StatusAlerts } from '../components/StatusAlerts'
import {
  ChangeFilterPicker,
  ChoicePicker,
  SyncToggle,
  changeFilterParam,
  type ChangeFilterChoice,
  type SyncChoice,
} from '../components/SyncControls'
import { CsvOutcomePanel, CsvUploadToggle } from '../components/SyncCsv'
import { SyncRunLog } from '../components/SyncRunLog'
import { UnreadableLinesPanel } from '../components/UnreadableLinesPanel'
import {
  applySyncEvent,
  relativeTime,
  replayDescribe,
  replayResultMessages,
  upsertRunItem,
  type SyncRunItem,
  type SyncRunMessage,
  type SyncRunPhase,
} from '../sync-run'
import { openSyncStream, type SyncStream } from '../sync-stream'
import { CONFIG_KEY } from '../../../util/cli-tokens'

/**
 * Sync Collection — the browser form of `ritual collection-sync`.
 *
 * The page differs from Sync Decks in the two ways the feature itself does: an
 * Archidekt account has one collection while Ritual has many collection lists,
 * so a run is scoped to *all* of them or to a chosen few rather than matched
 * file-by-file; and a pull has to be told which list new cards belong in, since
 * only the user knows which binder a card that appeared remotely went into.
 */

const DIRECTIONS: SyncChoice<SyncDirection>[] = [
  { id: 'pull', labelKey: 'admin.sync.pull', descriptionKey: 'admin.collectionSync.pullDesc' },
  { id: 'push', labelKey: 'admin.sync.push', descriptionKey: 'admin.collectionSync.pushDesc' },
]

/** Which verb the run button uses: a dry run previews, otherwise the direction. */
type SyncAction = 'preview' | 'pull' | 'push'

/**
 * The run button's label. One key per verb — see the twin in `DeckSync.tsx` for
 * why a `{verb}` parameter is not an option.
 */
function runLabel(t: TranslateFn, action: SyncAction, whole: boolean, count: number): string {
  if (whole) return t('admin.sync.wholeCollectionAction', { action })
  if (action === 'preview') return t('admin.sync.previewLists', { count })
  return action === 'pull'
    ? t('admin.sync.pullLists', { count })
    : t('admin.sync.pushLists', { count })
}

/** Which local lists a run compares against the account's collection. */
type ScopeChoice = 'all' | 'lists'

const SCOPES: SyncChoice<ScopeChoice>[] = [
  {
    id: 'all',
    labelKey: 'admin.collectionSync.scopeAll',
    descriptionKey: 'admin.collectionSync.scopeAllDesc',
  },
  {
    id: 'lists',
    labelKey: 'admin.collectionSync.scopeLists',
    descriptionKey: 'admin.collectionSync.scopeListsDesc',
  },
]

/** An option of the pull-target picker: the list a pull adds new cards to. */
type TargetOption = {
  /** The name sent as `into`, which the server resolves the way any list name is. */
  value: string
  label: string
}

/**
 * Whether two names would name the same list, folded exactly as the server folds
 * them — so a target configured as `Blue Binder` is recognized as the
 * `blue-binder` list rather than as a list that does not exist yet. The fold is
 * *imported*, not mirrored: `normalizeListName` lives in the browser-safe
 * `list-file-name.ts` precisely so this picker cannot drift from the resolver.
 */
function sameListTarget(a: string, b: string): boolean {
  return normalizeListName(a) === normalizeListName(b)
}

/** Whether an option stands for `name`, by the slug it sends or the heading it shows. */
function isTargetOption(option: TargetOption, name: string): boolean {
  return sameListTarget(option.value, name) || sameListTarget(option.label, name)
}

/** Whether a chosen target is still one the picker offers — a real list, or the configured one. */
function offeredTarget(
  chosen: string,
  lists: readonly CollectionSyncList[],
  pullTarget: string,
): boolean {
  if (sameListTarget(chosen, pullTarget)) return true
  return lists.some(
    (list) => sameListTarget(list.slug, chosen) || sameListTarget(list.name, chosen),
  )
}

/**
 * A completed list's tally, shown beside its row, held as a message so the row
 * relabels on a language switch like the lines under it. Nothing to say when it
 * changed nothing.
 */
function resultMeta(result: CollectionSyncListResult): SyncText | undefined {
  if (result.added === 0 && result.removed === 0) return undefined
  return syncRef('admin.collectionSync.resultMeta', {
    added: result.added,
    removed: result.removed,
  })
}

export function CollectionSync(): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  const tSegments = useTSegments()
  // Keeps its last value on a failed re-read: the boundary holds the run's log.
  const sync = createMemo(keepingLast(() => api.collectionSyncStatus()))
  const lists = (): CollectionSyncList[] => sync().lists
  const archidekt = (): ArchidektLoginStatus => sync().archidekt
  const lastSynced = (): string | null => sync().lastSynced
  const pullTarget = (): string => sync().pullTarget
  // How many new printings a push would add one at a time; the server owns the
  // number, and the CSV control explains itself with it.
  const csvThreshold = (): number => sync().csvThreshold

  const [direction, setDirection] = createSignal<SyncDirection>('pull')
  const [scope, setScope] = createSignal<ScopeChoice>('all')
  const [changeFilter, setChangeFilter] = createSignal<ChangeFilterChoice>('all')
  // The user's own picks. What a run uses is derived from them and the latest
  // status below, so a list that has since gone away drops out of each.
  /** The lists the user ticked; `[]` is none (the scope signal carries "all"). */
  const [chosenLists, setChosenLists] = createSignal<string[]>([])
  /** The pull target the user picked; null until they pick one. */
  const [chosenInto, setChosenInto] = createSignal<string | null>(null)
  // The lists an ambiguous removal may take copies from, in priority order. The
  // browser cannot be prompted mid-run, so this is the only way a pull places
  // one — without it such a removal stops the run.
  const [chosenPriority, setChosenPriority] = createSignal<string[]>([])

  /** The chosen lists that still exist. */
  const selected = createMemo(
    (): string[] => {
      const slugs = lists().map((list) => list.slug)
      return chosenLists().filter((slug) => slugs.includes(slug))
    },
    { equals: sameItems },
  )
  /**
   * The removal priority, minus lists that are gone: a list that is gone can
   * hand over no copies, and leaving it in would fail every later run on an
   * unknown name.
   */
  const removalPriority = createMemo(
    (): string[] => {
      const slugs = lists().map((list) => list.slug)
      return chosenPriority().filter((slug) => slugs.includes(slug))
    },
    { equals: sameItems },
  )
  /**
   * The pull target. The configured one until the user picks another, and again
   * when their pick is gone (a renamed or deleted list), which would otherwise
   * leave the control showing one destination while the next run used another.
   */
  const into = createMemo((): string => {
    const own = chosenInto()
    return own === null || !offeredTarget(own, lists(), pullTarget()) ? pullTarget() : own
  })
  // How a push's new cards reach Archidekt. On by default: a browser cannot be
  // asked mid-run, and the alternative refuses outright above the threshold
  // rather than spending a search per card.
  const [csvUpload, setCsvUpload] = createSignal(true)
  const [dryRun, setDryRun] = createSignal(false)

  const [phase, setPhase] = createSignal<SyncRunPhase>('idle')
  const [runLists, setRunLists] = createSignal<SyncRunItem[]>([])
  const [runLog, setRunLog] = createSignal<SyncRunMessage[]>([])
  // Held unrendered and rendered in the banner, so a language switch relabels
  // a finished run's summary and error too.
  const [summary, setSummary] = createSignal<RunNotice | null>(null)
  const [runError, setRunError] = createSignal<RunNotice | null>(null)
  const notice = useRunNotice()
  // Lists the last run refused to touch because their files hold lines the
  // parser cannot read; cleared when the user accepts the loss and re-runs.
  const [unreadable, setUnreadable] = createSignal<UnreadableList[]>([])
  // Removals the last run could not place — the run that therefore wrote
  // nothing. Empty when a removal priority placed them all.
  const [ambiguous, setAmbiguous] = createSignal<AmbiguousRemoval[]>([])
  // What the last run's CSV import did with a push's new cards; null when the run
  // did not take that path (every pull, and a push that added nothing new).
  const [csvOutcome, setCsvOutcome] = createSignal<CollectionSyncCsv | null>(null)

  let stream: SyncStream | null = null
  onCleanup(() => stream?.close())

  const isSelected = (slug: string): boolean => selected().includes(slug)
  const loginRequired = (): boolean => archidekt().loginRequired
  const running = (): boolean => phase() === 'running'
  /** A run needs somewhere to sync from: every list, or at least one chosen one. */
  const scopeEmpty = (): boolean => scope() === 'lists' && selected().length === 0

  const toggleList = (slug: string): void => {
    const next = setChosenLists((own) =>
      own.includes(slug) ? own.filter((s) => s !== slug) : [...own, slug],
    )
    // A list the run no longer compares can hold no ambiguous copies, so
    // leaving it ranked would offer an answer that resolves nothing and fails
    // the run instead.
    if (!next.includes(slug)) setChosenPriority((own) => own.filter((s) => s !== slug))
  }

  /** Narrowing the scope narrows the priority with it, for the same reason. */
  const chooseScope = (next: ScopeChoice): void => {
    setScope(next)
    if (next === 'lists') {
      const scoped = selected()
      setChosenPriority((own) => own.filter((slug) => scoped.includes(slug)))
    }
  }

  /**
   * The lists an ambiguous removal could actually take copies from: the run's
   * scope. An ambiguity only arises between lists being compared, and a priority
   * naming a list outside the scope places nothing — which fails the whole run
   * with nothing written, having looked like a valid answer.
   */
  const priorityLists = createMemo((): CollectionSyncList[] =>
    scope() === 'lists' ? lists().filter((list) => selected().includes(list.slug)) : lists(),
  )

  /**
   * The lists a pull can add cards to: every collection list, plus the
   * configured target when no list answers to that name yet — a pull creates it
   * on first use, so offering it is not offering something impossible.
   */
  const targetOptions = createMemo((): TargetOption[] => {
    const options = lists().map((list): TargetOption => ({ value: list.slug, label: list.name }))
    const configured = pullTarget()
    // A target configured as "Blue Binder" is already offered by the
    // `blue-binder` row — the server folds case and separators the same way —
    // so matching only the raw slug would list it twice, once as a phantom new
    // list. `chosenTargetValue` below has to ask the same question, or the control
    // shows one destination while the run uses another.
    const exists = options.some((option) => isTargetOption(option, configured))
    if (configured !== '' && !exists) {
      options.unshift({
        value: configured,
        label: t('admin.collectionSync.willBeCreated', { name: configured }),
      })
    }
    return options
  })

  /**
   * The value of the option that stands for `into()`, which the select binds.
   * `into()` matches the configured name or a list by slug or heading, so the
   * option's own value is what the control has to name.
   */
  const chosenTargetValue = createMemo(
    (): string => targetOptions().find((option) => isTargetOption(option, into()))?.value ?? '',
  )

  const actionLabel = createMemo(() => {
    const action: SyncAction = dryRun() ? 'preview' : direction()
    return runLabel(t, action, scope() === 'all', selected().length)
  })

  /** Create or update one list's row, preserving arrival order. */
  const updateList = (name: string, apply: (item: SyncRunItem) => SyncRunItem): void => {
    setRunLists((current) => upsertRunItem(current, name, apply))
  }

  const handleSyncEvent = (event: CollectionSyncEvent, confirmed: boolean): void => {
    applySyncEvent(event, {
      update: updateList,
      appendLog: (message) => setRunLog((current) => [...current, message]),
      setUnreadable,
      confirmed,
      meta: resultMeta,
    })
  }

  /**
   * Close out a finished run. Ambiguous removals are raised as a panel only when
   * the run also reported an error: a run whose removal priority placed them all
   * applied them like any other change, and has nothing to confess.
   *
   * A run that reported a run-level error completed but settled nothing — it
   * wrote no file at all — so its tally is shown as a failure rather than under
   * a green "Pulled …", which would announce a sync directly above the panel
   * saying nothing was written. A wholesale CSV failure is the same kind of
   * outcome without being a run-level error (the engine fails the lists whose
   * cards the import lost), so it demotes the summary too.
   */
  const finishRun = (message: RunNotice, report?: CollectionSyncReport): void => {
    const failed =
      report !== undefined && (report.errors.length > 0 || report.csv?.status === 'failed')
    setPhase(failed ? 'error' : 'done')
    if (failed) setRunError(message)
    else setSummary(message)
    // The engine's own verdict, not a guess from `errors`: the census is
    // replayed only for the run that actually stopped on it.
    if (report?.unresolvedAmbiguity) setAmbiguous(report.ambiguous)
    // Whether the new cards were uploaded, previewed, or lost to a failed
    // import is the one thing a push's per-list tallies cannot show.
    setCsvOutcome(report?.csv ?? null)
    // Refresh the status so "last synced" — and any list a pull created —
    // reflects the run.
    // Started after this frame's flush, so the run's result is not held until
    // the status re-read lands.
    onFlush(() => void reloaded(sync))
  }

  const failRun = (message: RunNotice, needsLogin: boolean): void => {
    setPhase('error')
    setRunError(message)
    // Started after this frame's flush, so the run's result is not held until
    // the status re-read lands.
    if (needsLogin) onFlush(() => void reloaded(sync))
  }

  /** The lists a run is scoped to; empty means the whole collection, server-side. */
  const scopedLists = (): string[] => (scope() === 'lists' ? selected() : [])

  /** The removal priority as the request carries it; a push has no removals to place. */
  const scopedPriority = (): string[] => (direction() === 'pull' ? removalPriority() : [])

  /**
   * The `csv` flag as the request carries it: only a push creates records, and
   * only the asked-for case is sent — `false` and absent are the same run, and an
   * absent field keeps a pull's request to what a pull is about.
   */
  const csvRequested = (): true | undefined =>
    direction() === 'push' && csvUpload() ? true : undefined

  /**
   * The request a run issues, snapshotted once in {@link handleSync} and handed
   * to both transports, so the streamed run and the JSON fallback that fires
   * when the stream never connects cannot read the controls at two different
   * moments and issue two different runs. Typed against the endpoint's own
   * contract, so a renamed field is a compile error here rather than a 400 at
   * runtime.
   */
  const buildRequest = (ignoreUnreadableLines: boolean): CollectionSyncRequest => {
    const priority = scopedPriority()
    const target = into()
    return {
      direction: direction(),
      lists: scopedLists(),
      only: changeFilterParam(changeFilter()),
      // A push writes nothing locally, so it has no target to be told about;
      // an empty target leaves the choice to the configured one.
      into: direction() === 'pull' && target !== '' ? target : undefined,
      // Omitted when empty, so the request says "no strategy" rather than
      // naming an empty one.
      removalPriority: priority.length > 0 ? priority : undefined,
      csv: csvRequested(),
      dryRun: dryRun(),
      ignoreUnreadableLines,
      // `allowRemoveAll` is not offered here: emptying every list (or the
      // account) stays a deliberate CLI or API call, and the refusal's reason
      // names the flag that allows it.
    }
  }

  /**
   * Sync without progress streaming, used when `EventSource` cannot connect.
   * Its outcome is the run's phase, shared with the stream path, which
   * `finishRun` and `failRun` write.
   */
  const runWithoutStream = async (request: CollectionSyncRequest): Promise<void> => {
    try {
      const data = await api.runCollectionSync(request)
      // One render for the whole report rather than one per list.
      const report = data.report
      const describe = replayDescribe(describeCollectionCardChange)
      for (const result of report.lists) {
        // The lines the stream logs for the list, in its order — the count
        // line, the per-card lines (CSV cards are the run's) — rendered from
        // the report, then its reason.
        const lines = collectionListLines(
          result.changes ?? [],
          collectionChangePlace(report.direction, result.name),
          describe,
        )
        updateList(result.name, (item) => ({
          ...item,
          status: result.status,
          meta: resultMeta(result),
          messages: [...item.messages, ...replayResultMessages(lines, reasonMessage(result))],
        }))
      }
      // This path never saw the run's own log lines, so the two things it
      // would otherwise silently drop are replayed from the report.
      // `report.ambiguous` is a census of what the planner found, not a list
      // of failures — a removal priority may well have placed them, and the
      // engine's "Removing … (removal priority)" line has no equivalent here.
      // So they are replayed only for the run that actually stopped on them,
      // which is the same signal the panel below uses.
      const unplaced = data.report.unresolvedAmbiguity ? data.report.ambiguous : []
      // In the stream's order: a push's CSV cards and its removals of cards no
      // list holds any more (a pull has neither), a pull's unplaced removals
      // (a push has none), then the errors the run ended on.
      setRunLog((current) => [
        ...current,
        ...replayResultMessages(
          collectionRunLines(report.lists, report.unlisted ?? [], describe),
          undefined,
        ),
        ...unplaced.map((entry): SyncRunMessage => ({
          level: 'warn',
          text: describeAmbiguousRemoval(entry),
        })),
        ...report.errorMessages.map((error): SyncRunMessage => ({ level: 'error', text: error })),
      ])
      // The report carries the unreadable lists too, so this path offers the
      // same confirmation the streamed one does.
      if (!request.ignoreUnreadableLines) setUnreadable(data.report.unreadable)
      finishRun(data.summary, data.report)
    } catch (error) {
      failRun(
        noticeMessage(failureMessage(error, apiMessage('admin.collectionSync.failed'))),
        api.syncRunNeedsLogin(error),
      )
    }
  }

  const streamUrl = (request: CollectionSyncRequest): string => {
    const params = new URLSearchParams({ direction: request.direction })
    // No `list` params means "every collection list" server-side, which also
    // covers lists created since this page loaded.
    for (const slug of request.lists) params.append('list', slug)
    if (request.only) params.set('only', request.only)
    if (request.into !== undefined) params.set('into', request.into)
    // One param per list, appended in order: `getAll` on the server reads them
    // back in exactly this order, which is what makes it a priority.
    for (const slug of request.removalPriority ?? []) params.append('removalPriority', slug)
    if (request.csv) params.set('csv', 'true')
    if (request.dryRun) params.set('dryRun', 'true')
    if (request.ignoreUnreadableLines) params.set('ignoreUnreadableLines', 'true')
    return `/api/collection-sync/stream?${params.toString()}`
  }

  /**
   * Start a run. `ignoreUnreadableLines` is the user's answer to the
   * confirmation panel — the browser's stand-in for the CLI's prompt — and is
   * false for the first attempt, so a list whose file has lines Ritual cannot
   * read is never rewritten (nor treated as the truth) without being shown first.
   */
  const handleSync = (ignoreUnreadableLines = false): void => {
    // An empty list scope on the wire means every list, so an empty selection
    // never starts a run (the unreadable-lines confirm can be reached with one).
    if (scopeEmpty()) return
    setPhase('running')
    setRunLists([])
    setRunLog([])
    setSummary(null)
    setRunError(null)
    setUnreadable([])
    setAmbiguous([])
    setCsvOutcome(null)

    const request = buildRequest(ignoreUnreadableLines)
    stream = openSyncStream<CollectionSyncEvent, CollectionSyncDoneEvent, CollectionSyncErrorEvent>(
      streamUrl(request),
      {
        progress: (event) => handleSyncEvent(event, ignoreUnreadableLines),
        done: (event) =>
          finishRun(event ? doneNotice(event) : apiMessage('admin.sync.complete'), event?.report),
        failed: (event) =>
          failRun(
            event ? noticeMessage(event) : apiMessage('admin.collectionSync.failed'),
            event?.loginRequired === true,
          ),
        disconnected: (received) => {
          stream = null
          if (received) {
            // The run is already in flight server-side; re-issuing it could push
            // a second time. Report the drop and let the user reload to see
            // where it landed.
            failRun(apiMessage('admin.sync.connectionDropped'), false)
            return
          }
          // Never connected: retry once over plain JSON so a proxy that buffers
          // server-sent events doesn't make the page unusable.
          void runWithoutStream(request)
        },
      },
    )
    // `EventSource` could not even be constructed — the same fallback applies.
    if (!stream) void runWithoutStream(request)
  }

  return (
    <div>
      <PageHeading page="collection-sync" />
      <p class="page-desc">{t('admin.collectionSync.desc')}</p>

      <LoadBoundary fallback={<LoadingNote>{t('admin.collectionSync.loading')}</LoadingNote>}>
        <div class="archidekt-status">
          <ArchidektSessionAlert status={archidekt()} />
          <Show when={loginRequired()}>
            <ArchidektLoginForm onLoggedIn={() => reloaded(sync)} />
          </Show>
        </div>

        <p class="sync-last-run">
          {t('admin.sync.lastSyncedLabel')}{' '}
          <span class="sync-last-run-value">
            {relativeTime(lastSynced()) ?? t('admin.collectionSync.neverAny')}
          </span>
        </p>

        <ChoicePicker
          heading={t('admin.sync.directionHeading')}
          label={t('admin.sync.directionLabel')}
          class="sync-direction"
          options={DIRECTIONS}
          value={direction()}
          onSelect={setDirection}
          disabled={running()}
        />

        <ChoicePicker
          heading={t('admin.collectionSync.scopeHeading')}
          label={t('admin.collectionSync.scopeLabel')}
          class="sync-scope"
          options={SCOPES}
          value={scope()}
          onSelect={chooseScope}
          disabled={running()}
        />

        <Show when={scope() === 'lists'}>
          <Show
            when={lists().length > 0}
            fallback={<p class="text-muted">{t('admin.collectionSync.noLists')}</p>}
          >
            <ul class="sync-select-list sync-scope-lists">
              {/* Keyed by slug: every status reload hands back fresh objects for the same lists. */}
              <For each={lists()} keyed={(list) => list.slug}>
                {(list) => (
                  <li class="sync-select-row">
                    <label class="sync-select-label">
                      <input
                        type="checkbox"
                        checked={isSelected(list().slug)}
                        disabled={running()}
                        onChange={() => toggleList(list().slug)}
                      />
                      <span class="sync-select-name">{list().name}</span>
                    </label>
                    <span class="sync-select-meta">{list().slug}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>

        <ChangeFilterPicker
          value={changeFilter()}
          onSelect={setChangeFilter}
          disabled={running()}
        />

        {/* A push writes nothing locally, so it has nowhere to put anything. */}
        <Show when={direction() === 'pull'}>
          <h3 class="section-subheading">{t('admin.collectionSync.intoHeading')}</h3>
          {/* Two marked-up spans mid-sentence, so the message renders as segments
              and each parameter takes its own markup. */}
          <p class="sync-choice-desc">
            <For
              each={tSegments('admin.collectionSync.intoDesc', {
                emphasis: t('admin.collectionSync.intoDescEmphasis'),
                setting: CONFIG_KEY.collectionSyncPullTarget,
              })}
            >
              {(segment) =>
                segment.kind === 'param' && segment.name === 'emphasis' ? (
                  <em>{segment.value}</em>
                ) : segment.kind === 'param' ? (
                  <code>{segment.value}</code>
                ) : (
                  segment.value
                )
              }
            </For>
          </p>
          <select
            class="form-input sync-pull-target"
            aria-label={t('admin.collectionSync.intoLabel')}
            disabled={running()}
            value={chosenTargetValue()}
            onChange={(e) => setChosenInto(e.currentTarget.value)}
          >
            {/* The select's `value` owns the selection; no option marks itself.
                Every status reload rebuilds the option list, so the rows are
                keyed by the slug they send: an option keeps its element across
                the reload, and the bound value is always one of the options. */}
            <For each={targetOptions()} keyed={(option) => option.value}>
              {(option) => <option value={option().value}>{option().label}</option>}
            </For>
          </select>

          {/* Only a pull removes local copies, so only a pull can meet an
              ambiguous one. */}
          <RemovalPriorityPicker
            lists={priorityLists()}
            value={removalPriority()}
            onChange={setChosenPriority}
            disabled={running()}
            dryRun={dryRun()}
          />
        </Show>

        {/* Only a push creates records, so only a push has new cards to route. */}
        <Show when={direction() === 'push'}>
          <CsvUploadToggle
            value={csvUpload()}
            onChange={setCsvUpload}
            disabled={running()}
            threshold={csvThreshold()}
            dryRun={dryRun()}
          />
        </Show>

        <SyncToggle
          class="sync-dry-run"
          labelKey="admin.collectionSync.dryRun"
          value={dryRun()}
          onChange={setDryRun}
          disabled={running()}
        />

        {/* Held apart from the Archidekt session banner above, which is also an alert. */}
        <div class="sync-run-status">
          <StatusAlerts status={notice(summary())} error={notice(runError())} />
        </div>

        <button
          class="btn btn-primary btn-lg sync-run-btn"
          disabled={running() || loginRequired() || scopeEmpty()}
          onClick={() => handleSync()}
        >
          {running() ? t('admin.sync.syncing') : actionLabel()}
        </button>
        {/* Only when a login form is actually rendered above. */}
        <Show when={loginRequired()}>
          {/* The link sits mid-sentence, so the message renders as segments and
              only the {link} parameter becomes an anchor. */}
          <p class="text-muted">
            <For
              each={tSegments('admin.collectionSync.signInPrompt', {
                link: tKey(PAGE_DISPLAY['archidekt-login'].label),
              })}
            >
              {(segment) =>
                segment.kind === 'param' ? (
                  <NavLink page="archidekt-login" class="sync-login-link">
                    {segment.value}
                  </NavLink>
                ) : (
                  segment.value
                )
              }
            </For>
          </p>
        </Show>

        {/* What became of a push's new cards, which no per-list tally shows: the
            import covers every list at once, before the first list is reported. */}
        <Show when={csvOutcome()}>{(csv) => <CsvOutcomePanel csv={csv()} />}</Show>

        {/* The run stopped before writing anything because it could not tell
            which list lost a card; the priority control above is the answer. */}
        <Show when={ambiguous().length > 0}>
          <AmbiguousRemovalsPanel removals={ambiguous()} />
        </Show>

        {/* The browser's stand-in for the CLI's confirmation prompt: the run
            refused these lists, and re-running is the explicit yes. */}
        <Show when={unreadable().length > 0}>
          <UnreadableLinesPanel
            sources={unreadable()}
            leadKey="admin.sync.unreadableLists"
            consequence={unreadableConsequence('collection', direction())}
            confirmLabel={t('admin.collectionSync.confirmUnreadable')}
            disabled={running() || scopeEmpty()}
            onConfirm={() => handleSync(true)}
          />
        </Show>

        <SyncRunLog notes={runLog()} items={runLists()} />
      </LoadBoundary>
    </div>
  )
}
