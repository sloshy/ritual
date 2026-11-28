/**
 * What the sign-in and create-account forms say when the server refuses them.
 * Plain module: each function reads a caught request error and returns the
 * message to show, held unrendered so it relabels on a language switch.
 */

import { apiMessage } from '../../api/result'
import type { SyncMessage } from '../../sync/message'
import { isAbortError } from '../../util/errors'
import { isRecord } from '../../util/json'
import { AdminApiError, failureMessage } from './api-client'

/** A refused sign-in or setup: the message to show, and whether to reveal the TOTP field. */
export type AuthFailure = { message: SyncMessage; revealTotp: boolean }

/** How long the server asks a rate-limited client to wait when it does not say. */
const DEFAULT_RETRY_AFTER_SECONDS = 300

/** A request that never got a response. */
const CONNECTION_FAILED: AuthFailure = {
  message: apiMessage('admin.auth.connectionFailed'),
  revealTotp: false,
}

/** An error from outside the client is a bug: logged (an abort aside) and worded as a failed request. */
function outsideClient(error: unknown): AuthFailure {
  if (!isAbortError(error)) console.error(error)
  return { message: apiMessage('admin.app.requestFailed'), revealTotp: false }
}

/** How many seconds a 429's body asks the client to wait, else the default. */
function retryAfterSeconds(body: Record<string, unknown>): number {
  const seconds = body.retryAfterSeconds
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? seconds
    : DEFAULT_RETRY_AFTER_SECONDS
}

/**
 * A refused `POST /api/login`. `totpShown`: whether the form already shows the
 * code field, so a second "code required" answer means the code was wrong.
 */
export function loginFailure(error: unknown, totpShown: boolean): AuthFailure {
  if (!(error instanceof AdminApiError)) return outsideClient(error)
  if (error.status === 0) return CONNECTION_FAILED
  const body = error.body
  if (error.status === 401) {
    if (isRecord(body) && body.totpRequired === true) {
      return totpShown
        ? { message: apiMessage('admin.auth.totpInvalid'), revealTotp: false }
        : { message: apiMessage('admin.auth.totpRequired'), revealTotp: true }
    }
    return {
      message: failureMessage(error, apiMessage('admin.auth.invalidCredentials')),
      revealTotp: false,
    }
  }
  if (error.status === 429) {
    const message = isRecord(body)
      ? apiMessage('admin.auth.rateLimited', { count: Math.ceil(retryAfterSeconds(body) / 60) })
      : apiMessage('admin.auth.rateLimitedLater')
    return { message, revealTotp: false }
  }
  // A refusal the server words itself (a missing field, an address its
  // allow/deny lists turn away) says so in its own words; anything else is a
  // failed request, not a credentials failure.
  return {
    message: failureMessage(error, apiMessage('admin.app.requestFailed')),
    revealTotp: false,
  }
}

/** A refused `POST /api/setup` (a wrong token, an account that already exists). */
export function setupFailure(error: unknown): AuthFailure {
  if (!(error instanceof AdminApiError)) return outsideClient(error)
  if (error.status === 0) return CONNECTION_FAILED
  return {
    message: failureMessage(error, apiMessage('admin.app.requestFailed')),
    revealTotp: false,
  }
}
