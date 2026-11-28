import type { JSX } from '@solidjs/web'
import { action, affects, createMemo, isPending, Show, For } from 'solid-js'
import { useT, useTKey } from '../../../ui/i18n'
import { auditReasonKey } from '../../audit-reasons'
import { reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import * as api from '../api'
import { PageHeading } from '../components/PageHeading'
import { formatDateTime } from '../../../ui/format'

/** How many of the newest entries the page shows. */
const AUDIT_LOG_LIMIT = 200

function formatDate(ts: string): string {
  try {
    return formatDateTime(ts)
  } catch {
    return ts
  }
}

export function AuditLog(): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  /** A stored reason in the reader's language; one this version does not know, as stored. */
  const reasonText = (reason: string): string => {
    const key = auditReasonKey(reason)
    return key === undefined ? reason : tKey(key)
  }
  const entries = createMemo(() => api.auditLog(AUDIT_LOG_LIMIT))
  // Pended, so the table dims until the new rows land instead of holding silently.
  const reload = action(function* () {
    affects(entries)
    yield reloaded(entries)
  })

  return (
    <div>
      <div class="audit-header">
        <PageHeading page="audit-log" />
        <button class="btn btn-secondary" onClick={() => void reload()}>
          {t('admin.auditLog.refresh')}
        </button>
      </div>

      <LoadBoundary fallback={<LoadingNote>{t('admin.auditLog.loading')}</LoadingNote>}>
        <Show
          when={entries().length > 0}
          fallback={<p class="text-muted">{t('admin.auditLog.empty')}</p>}
        >
          <div class={['audit-scroll', { 'is-pending': isPending(() => entries()) }]}>
            <table class="audit-table">
              <thead>
                <tr>
                  <th>{t('admin.auditLog.colTime')}</th>
                  <th>{t('admin.auditLog.colStatus')}</th>
                  <th>{t('admin.auditLog.colUsername')}</th>
                  <th>{t('admin.auditLog.colIp')}</th>
                  <th class="audit-responsive-md">{t('admin.auditLog.colReason')}</th>
                  <th class="audit-responsive-lg">{t('admin.auditLog.colUserAgent')}</th>
                </tr>
              </thead>
              <tbody>
                {/* Positional: an entry has no id, a row holds no state of its own,
                    and a reload rewrites the rows in place. */}
                <For each={entries()} keyed={false}>
                  {(entry) => (
                    <tr class={{ 'audit-row-failed': !entry().success }}>
                      <td class="audit-cell-nowrap">{formatDate(entry().timestamp)}</td>
                      <td>
                        <span class={['badge', entry().success ? 'badge-success' : 'badge-error']}>
                          {entry().success
                            ? t('admin.auditLog.success')
                            : t('admin.auditLog.failed')}
                        </span>
                      </td>
                      <td>{entry().username}</td>
                      <td class="audit-cell-mono">{entry().ip}</td>
                      <td class="audit-responsive-md">{reasonText(entry().reason)}</td>
                      <td class="audit-responsive-lg text-ellipsis-sm">{entry().userAgent}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </LoadBoundary>
    </div>
  )
}
