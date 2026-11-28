import type { JSX } from '@solidjs/web'
import { action, createSignal, Match, Switch } from 'solid-js'
import type { ArchidektLoginStatus } from '../../../auth/interfaces'
import { useT } from '../../../ui/i18n'
import { apiMessage } from '../../../api/result'
import type { SyncMessage } from '../../../sync/message'
import { call } from '../../../ui/action'
import * as api from '../api'
import { createNotice } from '../notice'
import { StatusAlerts } from './StatusAlerts'

interface SessionAlertProps {
  status: ArchidektLoginStatus
}

/**
 * The one-line verdict on the stored Archidekt session, shared by the Archidekt
 * Login page and any page that needs an account before it can act (Sync Decks).
 */
export function ArchidektSessionAlert(props: SessionAlertProps): JSX.Element {
  const t = useT()
  return (
    <Switch
      fallback={
        <div class="alert alert-success">
          {t('admin.archidekt.signedIn', {
            username: props.status.username ?? t('admin.archidekt.yourAccount'),
          })}
        </div>
      }
    >
      <Match when={!props.status.loggedIn}>
        <p class="text-muted">{t('admin.archidekt.notSignedIn')}</p>
      </Match>
      <Match when={props.status.loginRequired}>
        <div class="alert alert-error">{t('admin.archidekt.expired')}</div>
      </Match>
    </Switch>
  )
}

interface LoginFormProps {
  /**
   * Called after a successful sign-in, so the host page can reload its status.
   * The form stays busy until the returned promise settles, so its "Logging
   * in…" lasts until the new session is on screen. Must not reject.
   */
  onLoggedIn: () => Promise<void>
}

/**
 * Archidekt credential form. Credentials are posted to the admin server, which
 * performs the login and stores the token the CLI uses too.
 */
export function ArchidektLoginForm(props: LoginFormProps): JSX.Element {
  const t = useT()
  const [username, setUsername] = createSignal('')
  const [password, setPassword] = createSignal('')
  const notice = createNotice()

  const signIn = action(function* (credentials: api.ArchidektCredentials) {
    notice.begin()
    let message: SyncMessage | null
    try {
      message = yield* call(api.archidektLogin(credentials))
    } catch (error) {
      notice.fail(error, apiMessage('admin.archidekt.loginFailed'))
      return
    }
    yield props.onLoggedIn()
    notice.succeed(message)
    setPassword('')
  })

  const handleLogin = (e: Event): void => {
    e.preventDefault()
    if (notice.busy()) return
    if (!username() || !password()) return
    void signIn({ username: username(), password: password() })
  }

  return (
    <>
      <StatusAlerts status={notice.status()} error={notice.error()} />
      <form onSubmit={handleLogin} class="form-container">
        <div>
          <label class="form-label">{t('admin.archidekt.usernameLabel')}</label>
          <input
            type="text"
            class="form-input"
            value={username()}
            onInput={(e) => setUsername(e.currentTarget.value)}
          />
        </div>
        <div>
          <label class="form-label">{t('admin.archidekt.passwordLabel')}</label>
          <input
            type="password"
            class="form-input"
            value={password()}
            onInput={(e) => setPassword(e.currentTarget.value)}
          />
        </div>
        <button
          type="submit"
          class="btn btn-primary"
          disabled={notice.busy() || !username() || !password()}
        >
          {notice.busy() ? t('admin.archidekt.loggingIn') : t('admin.archidekt.login')}
        </button>
      </form>
    </>
  )
}
