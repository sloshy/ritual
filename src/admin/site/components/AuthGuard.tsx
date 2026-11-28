import type { Component } from 'solid-js'
import { action, createMemo, createSignal, Show } from 'solid-js'
import { FlameIcon } from '../../../site/FlameIcon'
import { useT } from '../../../ui/i18n'
import { apiMessage } from '../../../api/result'
import { useApiText } from '../api-text'
import { createNotice } from '../notice'
import * as api from '../api'
import { loginFailure, setupFailure } from '../auth-failure'
import { MIN_PASSWORD_LENGTH, SETUP_TOKEN_PARAM } from '../../validation'
import { COMMAND, commandLine } from '../../../util/cli-tokens'

/** Which form the guard shows: create the first account, or sign in. */
export type AuthMode = 'setup' | 'login'

type AuthGuardProps = {
  mode: AuthMode
  /** Whether the server expects a second factor, so the code field shows from the start. */
  totpEnabled: boolean
  /** Called inside the submit action once the session exists; the action waits for its promise, which must not reject. */
  onSignedIn: () => Promise<void>
  /**
   * Called inside the submit action when the account was created but the
   * sign-in after it failed; the action waits for its promise, which must not
   * reject. It re-reads the status, so the same form turns into the sign-in form.
   */
  onAccountCreated: () => Promise<void>
}

/** The form's values, read in the submit handler and handed to the action. */
type AuthForm = {
  mode: AuthMode
  username: string
  password: string
  totpCode: string
  setupToken: string
  totpShown: boolean
}

/**
 * The setup token from the link `ritual admin` printed, removed from the address
 * bar once read so it does not linger in history or get shared with a
 * screenshot of the URL.
 */
function takeSetupTokenFromUrl(): string {
  const url = new URL(window.location.href)
  const token = url.searchParams.get(SETUP_TOKEN_PARAM) ?? ''
  if (token) {
    url.searchParams.delete(SETUP_TOKEN_PARAM)
    window.history.replaceState(window.history.state, '', url.toString())
  }
  return token
}

export const AuthGuard: Component<AuthGuardProps> = (props) => {
  const t = useT()
  const heldText = useApiText()
  const [username, setUsername] = createSignal('')
  const [password, setPassword] = createSignal('')
  const [totpCode, setTotpCode] = createSignal('')
  // Taken in either mode, so the link opened after an account exists does not
  // leave the (now useless) token sitting in the address bar either.
  const urlSetupToken = takeSetupTokenFromUrl()
  const [setupToken, setSetupToken] = createSignal(() =>
    props.mode === 'setup' ? urlSetupToken : '',
  )
  // Gated on the flag's value, so a status re-read that leaves it unchanged
  // keeps a code field the server already asked for.
  const totpEnabled = createMemo(() => props.totpEnabled)
  const [showTotp, setShowTotp] = createSignal(() => totpEnabled())
  // Its lines are held unrendered and rendered in the JSX, so a language switch
  // relabels an error already on screen: the server's (keyed) refusal and the
  // form's own.
  const notice = createNotice()

  const submit = action(function* (form: AuthForm) {
    notice.begin()
    try {
      if (form.mode === 'login') {
        yield api.login({
          username: form.username,
          password: form.password,
          ...(form.totpCode ? { totpCode: form.totpCode } : {}),
        })
      } else {
        yield api.setup({
          username: form.username,
          password: form.password,
          setupToken: form.setupToken,
        })
        // The account exists now; signing in creates the session. A failure
        // here is not the setup's refusal: it is worded on its own, and the
        // status re-read turns this form into the sign-in form, keeping what
        // was typed.
        try {
          yield api.login({ username: form.username, password: form.password })
        } catch {
          notice.failWith(apiMessage('admin.auth.setupLoginFailed'))
          yield props.onAccountCreated()
          return
        }
      }
    } catch (error) {
      const refused =
        form.mode === 'login' ? loginFailure(error, form.totpShown) : setupFailure(error)
      if (refused.revealTotp) setShowTotp(true)
      notice.failWith(refused.message)
      return
    }
    yield props.onSignedIn()
  })

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    if (notice.busy()) return

    if (!username() || !password()) {
      notice.failWith(apiMessage('admin.auth.credentialsRequired'))
      return
    }

    const mode = props.mode
    if (mode === 'setup' && !setupToken().trim()) {
      notice.failWith(apiMessage('admin.auth.setupTokenRequired'))
      return
    }

    if (mode === 'setup' && password().length < MIN_PASSWORD_LENGTH) {
      notice.failWith(apiMessage('admin.auth.passwordTooShort', { count: MIN_PASSWORD_LENGTH }))
      return
    }

    void submit({
      mode,
      username: username(),
      password: password(),
      totpCode: totpCode(),
      setupToken: setupToken().trim(),
      totpShown: showTotp(),
    })
  }

  return (
    <div class="login-page">
      <div class="login-card">
        <h1 class="login-title">
          <FlameIcon class="login-title-icon" />
          {t('admin.layout.title')}
        </h1>
        <p class="login-subtitle">
          {props.mode === 'login' ? t('admin.auth.signInSubtitle') : t('admin.auth.createSubtitle')}
        </p>
        <Show when={notice.error()}>
          {(current) => (
            <div class="alert alert-error" role="alert">
              {heldText(current())}
            </div>
          )}
        </Show>
        <form onSubmit={handleSubmit}>
          <div class="form-group">
            <label class="form-label" for="auth-username">
              {t('admin.auth.username')}
            </label>
            <input
              id="auth-username"
              type="text"
              class="form-input"
              value={username()}
              onInput={(e) => setUsername(e.currentTarget.value)}
              autocomplete="username"
              autofocus
            />
          </div>
          <div class="form-group">
            <label class="form-label" for="auth-password">
              {t('admin.auth.password')}
            </label>
            <input
              id="auth-password"
              type="password"
              class="form-input"
              value={password()}
              onInput={(e) => setPassword(e.currentTarget.value)}
              autocomplete={props.mode === 'login' ? 'current-password' : 'new-password'}
              aria-describedby={props.mode === 'login' ? undefined : 'auth-password-hint'}
            />
            <Show when={props.mode === 'setup'}>
              <p id="auth-password-hint" class="form-hint auth-hint">
                {t('admin.auth.passwordHint', { count: MIN_PASSWORD_LENGTH })}
              </p>
            </Show>
          </div>
          <Show when={props.mode === 'setup'}>
            <div class="form-group">
              <label class="form-label" for="setup-token">
                {t('admin.auth.setupToken')}
              </label>
              <input
                id="setup-token"
                type="text"
                class="form-input"
                value={setupToken()}
                onInput={(e) => setSetupToken(e.currentTarget.value)}
                aria-describedby="setup-token-hint"
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
              />
              <p id="setup-token-hint" class="form-hint">
                {t('admin.auth.setupTokenHint', { command: commandLine(COMMAND.admin) })}
              </p>
            </div>
          </Show>
          <Show when={showTotp()}>
            <div class="form-group">
              <label class="form-label" for="auth-totp">
                {t('admin.auth.totpCode')}
              </label>
              <input
                id="auth-totp"
                type="text"
                inputmode="numeric"
                pattern="[0-9]*"
                maxlength={6}
                class="form-input input-code"
                value={totpCode()}
                onInput={(e) => setTotpCode(e.currentTarget.value)}
                placeholder="000000"
                autocomplete="one-time-code"
              />
            </div>
          </Show>
          <button type="submit" class="btn btn-primary btn-full" disabled={notice.busy()}>
            {notice.busy()
              ? t('admin.auth.pleaseWait')
              : props.mode === 'login'
                ? t('admin.auth.signIn')
                : t('admin.auth.createAccount')}
          </button>
        </form>
      </div>
    </div>
  )
}
