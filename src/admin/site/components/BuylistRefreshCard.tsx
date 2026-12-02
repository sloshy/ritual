import type { JSX } from '@solidjs/web'
import { action, createMemo, createOptimistic, createSignal, For, Show } from 'solid-js'
import type { SellRefreshResponse } from '../../api/sell'
import { usePricing } from '../../../list-view/pricing'
import { formatDateTime, formatNumber } from '../../../ui/format'
import { useT, useTSegments } from '../../../ui/i18n'
import { call, reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import { apiMessage } from '../../../api/result'
import { readSyncMessage, type SyncMessage } from '../../../sync/message'
import * as api from '../api'
import { failureMessage } from '../api-client'
import { useApiText } from '../api-text'
import { COMMAND, commandLine } from '../../../util/cli-tokens'

/**
 * The Card Kingdom buylist's explicit refresh control.
 *
 * The buylist is never refreshed by a page load: the feed is a ~70 MB download,
 * and every read path (the sell endpoints, the site's sell mode) is strictly
 * cache-backed. The *first* download is always a deliberate act — this button,
 * `ritual sell --refresh auto`, or the `refresh_buylist` tool — after which the
 * admin server refreshes a day-old copy at its own startup (unless started with
 * `--refresh no-bulk`/`never`), and this button forces one mid-session
 * (`?force=true`, so it downloads even when the copy is still fresh).
 */

/** A refresh the server refused, or that never got an answer. */
type RefreshFailed = { kind: 'failed'; message: SyncMessage }

/**
 * A refresh that ran: the outcome line, the failed download a stale feed stands
 * in for, and the feed rows the download skipped.
 */
type RefreshDone = {
  kind: 'done'
  message: SyncMessage
  staleFallback: SyncMessage | null
  skippedRows: SyncMessage[]
}

/**
 * What the last refresh reported. Every message is held unrendered, so it
 * renders in the reader's language at display time.
 */
type RefreshOutcome = RefreshFailed | RefreshDone

/** The outcome when the refresh ran, for the warnings only a run can report. */
function doneOutcome(outcome: RefreshOutcome): RefreshDone | null {
  return outcome.kind === 'done' ? outcome : null
}

export function BuylistRefreshCard(): JSX.Element {
  const t = useT()
  const tSegments = useTSegments()
  const heldText = useApiText()
  const pricing = usePricing()
  // `null` is a workspace with no feed downloaded yet: an empty state offering
  // the button, not an error.
  const feed = createMemo(() => api.buylistStatus())
  const [outcome, setOutcome] = createSignal<RefreshOutcome | null>(null)
  const [refreshing, setRefreshing] = createOptimistic(false)
  // The previous outcome hides while a download is running.
  const shown = (): RefreshOutcome | null => (refreshing() ? null : outcome())

  const refreshFeed = action(function* () {
    setRefreshing(true)
    let data: SellRefreshResponse
    try {
      data = yield* call(api.refreshBuylist())
    } catch (error) {
      setOutcome({
        kind: 'failed',
        message: failureMessage(error, apiMessage('admin.buylist.refreshFailed')),
      })
      return
    }
    // That fallback answers 200 with `refreshed: false` — reading only
    // `refreshed` would report it as "already fresh". Both fields are read as
    // wire data: a message only when it is one.
    const fallback = readSyncMessage(data.staleFallback)
    setOutcome({
      kind: 'done',
      message:
        fallback !== null
          ? apiMessage('admin.buylist.notUpdated')
          : apiMessage('admin.buylist.updated', { count: data.productCount }),
      staleFallback: fallback,
      skippedRows: (data.skippedRows ?? []).flatMap((row) => readSyncMessage(row) ?? []),
    })
    yield reloaded(feed)
    // A new feed is on disk, so every quote the admin's client-side store
    // already resolved is now against the *old* one — and that store marks an
    // answered printing resolved forever, so an editor opened next would keep
    // showing yesterday's offers for anything it had asked about before.
    // Dropping the store is the whole point of a refresh; pages request on
    // mount, so nothing else has to be told. The store is the app's, so this
    // runs whatever page is open by the time the download is done.
    //
    // Only on `refreshed: true`. The other two outcomes changed no feed: a
    // still-fresh copy (`refreshed: false`) and a failed download that fell
    // back to the stale cached one (`refreshed: false` + `staleFallback`)
    // both leave the store quoting exactly the feed it already quoted, so
    // clearing it would only buy a pointless round of re-requests.
    //
    // Last, after the final yield: earlier, the write would wait for the status re-read.
    if (data.refreshed) pricing.quotes.invalidate()
  })

  return (
    <section class="cache-card">
      <h2 class="cache-card-title">{t('admin.buylist.title')}</h2>
      {/* The command sits mid-sentence and has to render as code, so the message
          is drawn as segments and only the {command} parameter gets markup —
          which leaves a translator free to move it. */}
      <p class="page-desc">
        <For
          each={tSegments('admin.buylist.desc', {
            command: commandLine(COMMAND.sell),
          })}
        >
          {(segment) => (segment.kind === 'param' ? <code>{segment.value}</code> : segment.value)}
        </For>
      </p>

      <LoadBoundary
        fallback={<LoadingNote>{t('admin.app.loading')}</LoadingNote>}
        failedClass="cache-card-error"
      >
        <Show when={feed()} fallback={<p class="cache-card-empty">{t('admin.buylist.empty')}</p>}>
          {(status) => (
            <dl class="cache-card-facts">
              <dt>{t('admin.buylist.downloadedLabel')}</dt>
              <dd>
                {formatDateTime(status().feedRetrievedAt)}
                <Show when={status().stale}>
                  <span class="cache-card-stale"> {t('admin.buylist.stale')}</span>
                </Show>
              </dd>
              <dt>{t('admin.buylist.stampLabel')}</dt>
              <dd>{status().feedCreatedAt || '—'}</dd>
              <dt>{t('admin.buylist.productsLabel')}</dt>
              <dd>{formatNumber(status().productCount)}</dd>
            </dl>
          )}
        </Show>
      </LoadBoundary>

      <Show when={shown()}>
        {(current) => (
          <>
            <p class="cache-card-status">{heldText(current().message)}</p>
            <Show when={doneOutcome(current())}>
              {(done) => (
                <>
                  <Show when={done().staleFallback}>
                    {(held) => (
                      <ul class="cache-card-warnings">
                        <li>{heldText(held())}</li>
                      </ul>
                    )}
                  </Show>
                  <Show when={done().skippedRows.length > 0}>
                    <p class="cache-card-skipped-label">{t('admin.buylist.skippedRowsLabel')}</p>
                    <ul class="cache-card-warnings cache-card-skipped">
                      <For each={done().skippedRows}>{(row) => <li>{heldText(row)}</li>}</For>
                    </ul>
                  </Show>
                </>
              )}
            </Show>
          </>
        )}
      </Show>

      {/* Outside the boundary, so it never reads the feed: a refresh is offered
          while the status loads and after it failed to. */}
      <button class="btn btn-secondary" onClick={() => void refreshFeed()} disabled={refreshing()}>
        {refreshing() ? t('admin.buylist.downloading') : t('admin.buylist.refresh')}
      </button>
    </section>
  )
}
