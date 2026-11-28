import type { JSX } from '@solidjs/web'
import { createMemo, Show } from 'solid-js'
import { ArchidektLoginForm, ArchidektSessionAlert } from '../components/ArchidektSession'
import { formatDuration } from '../../../util/duration'
import { formatDateTime } from '../../../ui/format'
import { useT } from '../../../ui/i18n'
import type { TranslateFn } from '../../../i18n/t'
import { reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import * as api from '../api'
import { PageHeading } from '../components/PageHeading'

/**
 * How a stored token's lifetime reads. Takes the translator rather than calling
 * `t` module-side, so the sentence is rebuilt when the locale changes.
 */
function describeExpiry(t: TranslateFn, expiration: string | null, valid: boolean): string {
  if (!expiration) {
    return valid ? t('admin.archidektPage.expiryValid') : t('admin.archidektPage.expiryUnknown')
  }
  const expiresAt = new Date(expiration)
  const when = formatDateTime(expiresAt)
  const diff = expiresAt.getTime() - Date.now()
  if (diff > 0) {
    return t('admin.archidektPage.expiresIn', { duration: formatDuration(diff), when })
  }
  return t('admin.archidektPage.expiredAgo', { duration: formatDuration(-diff), when })
}

export function ArchidektLogin(): JSX.Element {
  const t = useT()
  const status = createMemo(() => api.archidektStatus())

  return (
    <div>
      <PageHeading page="archidekt-login" />
      <p class="page-desc">{t('admin.archidektPage.desc')}</p>

      {/* Only the status waits on the request: the form below works even when
          the status cannot be read. */}
      <LoadBoundary fallback={<LoadingNote>{t('admin.archidektPage.checking')}</LoadingNote>}>
        <div class="archidekt-status">
          <ArchidektSessionAlert status={status()} />
          <Show when={status().loggedIn}>
            <dl class="archidekt-status-list">
              <div class="archidekt-status-row">
                <dt>{t('admin.archidektPage.accessToken')}</dt>
                <dd class={status().accessTokenValid ? 'text-secondary' : 'text-muted'}>
                  {describeExpiry(t, status().accessTokenExpiration, status().accessTokenValid)}
                </dd>
              </div>
              <div class="archidekt-status-row">
                <dt>{t('admin.archidektPage.refreshToken')}</dt>
                <dd class={status().refreshTokenValid ? 'text-secondary' : 'text-muted'}>
                  {describeExpiry(t, status().refreshTokenExpiration, status().refreshTokenValid)}
                </dd>
              </div>
            </dl>
            <Show when={!status().accessTokenValid && status().refreshTokenValid}>
              <p class="text-muted">{t('admin.archidektPage.willRefresh')}</p>
            </Show>
          </Show>
        </div>
      </LoadBoundary>

      <ArchidektLoginForm onLoggedIn={() => reloaded(status)} />
    </div>
  )
}
