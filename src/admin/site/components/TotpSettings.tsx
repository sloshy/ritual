import type { Component } from 'solid-js'
import { action, createMemo, createSignal, Match, Switch, useContext } from 'solid-js'
import { useT } from '../../../ui/i18n'
import { apiMessage } from '../../../api/result'
import { call, reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import * as api from '../api'
import { AdminSessionContext } from '../admin-session'
import { createNotice } from '../notice'
import { StatusAlerts } from './StatusAlerts'

/**
 * The second factor: set it up, confirm it with a code, or turn it off. Its
 * status is read under its own boundary, so a status that cannot be read shows
 * the failure with Try again rather than reading as off.
 */
export const TotpSettings: Component = () => {
  const t = useT()
  const session = useContext(AdminSessionContext)
  const enabled = createMemo(() => api.totpStatus())
  const [totpSetup, setTotpSetup] = createSignal<api.TotpSetupData | null>(null)
  const [totpCode, setTotpCode] = createSignal('')
  const notice = createNotice()

  const beginSetup = action(function* () {
    notice.begin()
    let setup: api.TotpSetupData
    try {
      setup = yield* call(api.totpSetup())
    } catch (error) {
      notice.fail(error, apiMessage('admin.totp.startFailed'))
      return
    }
    setTotpSetup(setup)
  })

  const verify = action(function* (code: string) {
    notice.begin()
    try {
      yield* call(api.totpVerify(code))
    } catch (error) {
      notice.fail(error, apiMessage('admin.totp.verifyFailed'))
      return
    }
    // The session status carries `totpEnabled` too; the sign-in form reads it.
    yield reloaded(enabled, session.status)
    setTotpSetup(null)
    setTotpCode('')
    notice.succeed(apiMessage('admin.totp.enabled'))
  })

  const disable = action(function* () {
    notice.begin()
    try {
      yield* call(api.totpDisable())
    } catch (error) {
      notice.fail(error, apiMessage('admin.totp.disableFailed'))
      return
    }
    // The session status carries `totpEnabled` too; the sign-in form reads it.
    yield reloaded(enabled, session.status)
    notice.succeed(apiMessage('admin.totp.disabled'))
  })

  const handleSetup = (): void => {
    if (!notice.busy()) void beginSetup()
  }

  const handleVerify = (): void => {
    const code = totpCode()
    if (code.length >= 6 && !notice.busy()) void verify(code)
  }

  const handleDisable = (): void => {
    if (!notice.busy()) void disable()
  }

  return (
    <>
      <StatusAlerts status={notice.status()} error={notice.error()} />

      <LoadBoundary fallback={<LoadingNote>{t('admin.app.loading')}</LoadingNote>}>
        <Switch>
          <Match when={enabled()}>
            <div>
              <p class="totp-status text-success">✓ {t('admin.totp.statusEnabled')}</p>
              <button class="btn btn-danger" onClick={handleDisable} disabled={notice.busy()}>
                {notice.busy() ? t('admin.totp.disabling') : t('admin.totp.disable')}
              </button>
            </div>
          </Match>
          <Match when={totpSetup()}>
            {(setup) => (
              <div class="totp-setup">
                <p class="totp-instruction">{t('admin.totp.addAccount')}</p>
                <div class="code-container">
                  <p class="form-hint">{t('admin.totp.secretLabel')}</p>
                  <code class="code-display">{setup().secret}</code>
                </div>
                <div class="code-container">
                  <p class="form-hint">{t('admin.totp.uriLabel')}</p>
                  <code class="code-display-sm">{setup().uri}</code>
                </div>
                <div>
                  <label class="form-label">{t('admin.totp.enterCode')}</label>
                  <div class="totp-verify-row">
                    <input
                      type="text"
                      inputmode="numeric"
                      pattern="[0-9]*"
                      maxlength={6}
                      class="form-input input-code-wide"
                      value={totpCode()}
                      disabled={notice.busy()}
                      onInput={(e) => setTotpCode(e.currentTarget.value)}
                      placeholder="000000"
                    />
                    <button
                      class="btn btn-primary"
                      onClick={handleVerify}
                      disabled={notice.busy() || totpCode().length < 6}
                    >
                      {notice.busy() ? t('admin.totp.verifying') : t('admin.totp.verify')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </Match>
          <Match when={!enabled()}>
            <button class="btn btn-primary" onClick={handleSetup} disabled={notice.busy()}>
              {notice.busy() ? t('admin.totp.settingUp') : t('admin.totp.setUp')}
            </button>
          </Match>
        </Switch>
      </LoadBoundary>
    </>
  )
}
