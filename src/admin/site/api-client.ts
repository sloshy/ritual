/**
 * The admin SPA's one HTTP transport. Every admin request goes through
 * {@link adminGet}, {@link adminSend} or {@link adminSendWorded}: each returns
 * what the response's JSON body says or throws an {@link AdminApiError} that
 * carries the message unrendered, so an error on screen relabels on a language
 * switch. Plain module, no Solid.
 */

import { apiMessage } from '../../api/result'
import { readSyncMessage, SyncMessageError, type SyncMessage } from '../../sync/message'
import { getErrorMessage, isAbortError } from '../../util/errors'
import { isRecord } from '../../util/json'
import { reportGitWarning } from './git-warning'

/** What an {@link AdminApiError} knows about the failure besides its message. */
export type AdminApiErrorDetails = AdminFailureCause & {
  body: unknown
  worded: boolean
}

/** A request the admin API refused, or that never got an answer. */
export class AdminApiError extends SyncMessageError {
  /** The HTTP status of the response; 0 when no response arrived. */
  readonly status: number
  /** The browser's own text for a request that never arrived, else `HTTP <status>`. */
  readonly reason: string
  /** The parsed JSON body when there was one, for the few callers that read extra failure fields. */
  readonly body: unknown
  /** Whether `syncMessage` is the server's own wording (false: it is the caller's fallback). */
  readonly worded: boolean

  constructor(message: SyncMessage, details: AdminApiErrorDetails, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AdminApiError'
    this.status = details.status
    this.reason = details.reason
    this.body = details.body
    this.worded = details.worded
  }
}

/** Why a request failed without the server wording it. */
export type AdminFailureCause = {
  /** The HTTP status; 0 when no response arrived. */
  status: number
  /** The browser's own text for a request that never arrived, else `HTTP <status>`. For a `{reason}` parameter. */
  reason: string
}

/** The wording of a failure the server did not word, fixed or built from its cause. */
export type AdminFallback = SyncMessage | ((cause: AdminFailureCause) => SyncMessage)

/**
 * Per-request options for {@link adminGet} and {@link adminSend}. `T` is what
 * `accept` proves; the default `never` is options without a guard, which fit
 * a request for any body type.
 */
export type AdminRequestOptions<T = never> = {
  /** Wording for a failure the server did not word. Defaults to `apiMessage('admin.app.requestFailed')`. */
  fallback?: AdminFallback
  signal?: AbortSignal
  /** Validates a success body; a body it rejects fails with the fallback. Without it the body is taken on trust. */
  accept?: (body: unknown) => body is T
}

/** The methods {@link adminSend} sends. */
export type AdminSendMethod = 'POST' | 'PUT' | 'DELETE'

/** The request method {@link request} issues. */
type AdminMethod = 'GET' | AdminSendMethod

/** A failure the server did not word: the fallback's message, built from its cause. */
function unworded(
  fallback: AdminFallback | undefined,
  cause: AdminFailureCause,
  body: unknown,
  error?: unknown,
): AdminApiError {
  const message =
    fallback === undefined
      ? apiMessage('admin.app.requestFailed')
      : typeof fallback === 'function'
        ? fallback(cause)
        : fallback
  const details: AdminApiErrorDetails = { ...cause, body, worded: false }
  return new AdminApiError(message, details, error === undefined ? undefined : { cause: error })
}

function requestInit(
  method: AdminMethod,
  body: unknown,
  signal: AbortSignal | undefined,
): RequestInit {
  const init: RequestInit = { method, credentials: 'same-origin', signal }
  if (body === undefined) return init
  init.headers = { 'Content-Type': 'application/json' }
  init.body = typeof body === 'string' ? body : JSON.stringify(body)
  return init
}

async function request<T>(
  method: AdminMethod,
  url: string,
  body: unknown,
  options: AdminRequestOptions<T> = {},
): Promise<T> {
  const { fallback, signal, accept } = options
  let resp: Response
  try {
    resp = await fetch(url, requestInit(method, body, signal))
  } catch (error) {
    if (isAbortError(error)) throw error
    throw unworded(fallback, { status: 0, reason: getErrorMessage(error) }, undefined, error)
  }
  // i18n-exempt: protocol notation for a status code, the same in every language
  const answered: AdminFailureCause = { status: resp.status, reason: `HTTP ${resp.status}` }
  let parsed: unknown
  try {
    parsed = await resp.json()
  } catch (error) {
    if (isAbortError(error)) throw error
    throw unworded(fallback, answered, undefined, error)
  }
  if (!resp.ok || (isRecord(parsed) && parsed.success === false)) {
    const carried = readSyncMessage(parsed)
    if (carried === null) throw unworded(fallback, answered, parsed)
    throw new AdminApiError(carried, { ...answered, body: parsed, worded: true })
  }
  reportGitWarning(parsed)
  if (accept !== undefined && !accept(parsed)) throw unworded(fallback, answered, parsed)
  // Without `accept`, the single trusted boundary: the request functions in
  // `api.ts` pass a guard for the bodies whose shape they cannot take on trust.
  return parsed as T
}

/** GET `url` and return its JSON body as `T`; throws {@link AdminApiError}. */
export function adminGet<T>(url: string, options?: AdminRequestOptions<T>): Promise<T> {
  return request<T>('GET', url, undefined, options)
}

/**
 * Send `body` as JSON (`undefined`: no body; a `string`: sent as is). Returns
 * the JSON body as `T`; throws {@link AdminApiError}.
 */
export function adminSend<T>(
  method: AdminSendMethod,
  url: string,
  body?: unknown,
  options?: AdminRequestOptions<T>,
): Promise<T> {
  return request<T>(method, url, body, options)
}

/** {@link adminSend}, resolving the server's success sentence (`null` when it gave none). */
export async function adminSendWorded(
  method: AdminSendMethod,
  url: string,
  body?: unknown,
  options?: AdminRequestOptions,
): Promise<SyncMessage | null> {
  return readSyncMessage(await adminSend<unknown>(method, url, body, options))
}

/** Whether the server refused a save because what it was based on has changed since. */
export function isSaveConflict(error: unknown): boolean {
  if (!(error instanceof AdminApiError)) return false
  return error.status === 409 || (isRecord(error.body) && error.body.conflict === true)
}

/** The message to show for a caught mutation error: the server's own words when it gave any, else `fallback`. */
export function failureMessage(error: unknown, fallback: SyncMessage): SyncMessage {
  if (error instanceof AdminApiError) return error.worded ? error.syncMessage : fallback
  // Not a refusal: a bug on this side of the wire. An abort is not a failure.
  if (!isAbortError(error)) console.error(error)
  return fallback
}

/**
 * A caught error's own text, for a `{reason}` parameter: an {@link AdminApiError}'s
 * {@link AdminApiError.reason}, never its worded message.
 */
export function errorText(error: unknown): string {
  return error instanceof AdminApiError ? error.reason : getErrorMessage(error)
}
