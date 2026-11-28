import { afterEach, describe, expect, test } from 'bun:test'
import { apiMessage } from '../../src/api/result'
import {
  AdminApiError,
  adminGet,
  adminSend,
  adminSendWorded,
  errorText,
  failureMessage,
  type AdminFailureCause,
} from '../../src/admin/site/api-client'
import { createNotice } from '../../src/admin/site/notice'
import { captureConsole } from '../helpers/capture'
import { apiRejection, rejectionOf } from '../helpers/rejection'
import { stubFetch, type StubbedFetch, type StubRoute } from '../helpers/stub-fetch'

const FALLBACK = apiMessage('admin.settings.loadFailed')
const SERVER_WORDS = apiMessage('admin.list.nowHidden', { name: 'Burn' })

let stub: StubbedFetch | undefined

/** Serve every request under `/api` with `route`. */
function serve(route: StubRoute): StubbedFetch {
  stub = stubFetch({ '/api': route })
  return stub
}

afterEach(() => {
  stub?.restore()
  stub = undefined
})

/** A function fallback that records the causes it is handed. */
function recordingFallback(): [(cause: AdminFailureCause) => typeof FALLBACK, AdminFailureCause[]] {
  const causes: AdminFailureCause[] = []
  return [
    (cause) => {
      causes.push(cause)
      return FALLBACK
    },
    causes,
  ]
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

describe('adminGet / adminSend', () => {
  test('a success returns the parsed body and sends the session cookie', async () => {
    const sent = serve(() => Response.json({ success: true, lists: ['a'] }))
    expect(await adminGet('/api/lists')).toEqual({ success: true, lists: ['a'] })
    expect(sent.sent[0]?.init).toMatchObject({ method: 'GET', credentials: 'same-origin' })
  })

  test.each([null, [1, 2]])('a %p success body is returned as it is', async (body) => {
    serve(() => Response.json(body))
    expect(await adminGet<unknown>('/api/x')).toEqual(body)
  })

  test('success: false with a keyed message throws the server words, worded', async () => {
    serve(() => Response.json({ success: false, ...SERVER_WORDS }, { status: 409 }))
    const error = await apiRejection(adminGet('/api/x', { fallback: FALLBACK }))
    expect(error.worded).toBe(true)
    expect(error.status).toBe(409)
    expect(error.reason).toBe('HTTP 409')
    expect(error.syncMessage.messageKey).toBe('admin.list.nowHidden')
    expect(error.syncMessage.messageParams).toEqual({ name: 'Burn' })
    expect(error.body).toEqual({ success: false, ...SERVER_WORDS })
  })

  test('an unkeyed server refusal is still the server words', async () => {
    serve(() => Response.json({ success: false, message: 'Unauthorized' }, { status: 401 }))
    const error = await apiRejection(adminGet('/api/x', { fallback: FALLBACK }))
    expect(error.worded).toBe(true)
    expect(error.syncMessage.message).toBe('Unauthorized')
  })

  test('success: false on a 200 is a failure too', async () => {
    serve(() => Response.json({ success: false, ...SERVER_WORDS }))
    const error = await apiRejection(adminGet('/api/x'))
    expect(error.status).toBe(200)
    expect(error.worded).toBe(true)
  })

  test('a non-2xx without a message throws the fallback, not worded', async () => {
    serve(() => Response.json({ success: false }, { status: 500 }))
    const error = await apiRejection(adminGet('/api/x', { fallback: FALLBACK }))
    expect(error.worded).toBe(false)
    expect(error.status).toBe(500)
    expect(error.syncMessage).toEqual(FALLBACK)
  })

  test('with no fallback the default wording is used', async () => {
    serve(() => Response.json({}, { status: 500 }))
    const error = await apiRejection(adminGet('/api/x'))
    expect(error.syncMessage.messageKey).toBe('admin.app.requestFailed')
  })

  test('a function fallback receives the status and HTTP reason', async () => {
    serve(() => Response.json({}, { status: 502 }))
    const [fallback, causes] = recordingFallback()
    await apiRejection(adminGet('/api/x', { fallback }))
    expect(causes).toEqual([{ status: 502, reason: 'HTTP 502' }])
  })

  test('a rejected fetch throws status 0 with the cause, its text as the reason', async () => {
    const network = new TypeError('Failed to fetch')
    serve(() => {
      throw network
    })
    const [fallback, causes] = recordingFallback()
    const error = await apiRejection(adminGet('/api/x', { fallback }))
    expect(error.status).toBe(0)
    expect(error.worded).toBe(false)
    expect(error.cause).toBe(network)
    expect(error.reason).toBe('Failed to fetch')
    expect(causes).toEqual([{ status: 0, reason: 'Failed to fetch' }])
  })

  test("the request's signal reaches fetch, and its abort is rethrown untouched", async () => {
    const controller = new AbortController()
    controller.abort(abortError())
    const sent = serve((request) => {
      if (request.init?.signal?.aborted) throw request.init.signal.reason
      return Response.json({ success: true })
    })
    const error = await rejectionOf(adminGet('/api/x', { signal: controller.signal }))
    expect(error).toBe(controller.signal.reason)
    expect(sent.sent[0]?.init?.signal).toBe(controller.signal)
  })

  test('an abort while the body is read is rethrown untouched', async () => {
    const abort = abortError()
    serve(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(abort)
            },
          }),
        ),
    )
    expect(await rejectionOf(adminGet('/api/x'))).toBe(abort)
  })

  test('a body that is not JSON throws the fallback with the response status and the cause', async () => {
    serve(() => new Response('<html>', { status: 200 }))
    const error = await apiRejection(adminGet('/api/x', { fallback: FALLBACK }))
    expect(error.syncMessage).toEqual(FALLBACK)
    expect(error.status).toBe(200)
    expect(error.body).toBeUndefined()
    expect(error.cause).toBeInstanceOf(Error)
  })

  test('a body that is not JSON on a 502 is unworded, and the fallback gets the HTTP reason', async () => {
    serve(() => new Response('Bad Gateway', { status: 502 }))
    const [fallback, causes] = recordingFallback()
    const error = await apiRejection(adminGet('/api/x', { fallback }))
    expect(error.worded).toBe(false)
    expect(causes).toEqual([{ status: 502, reason: 'HTTP 502' }])
  })

  test('a body the guard rejects throws the fallback with the real status and the body', async () => {
    serve(() => Response.json({ shape: 'wrong' }, { status: 200 }))
    const isRight = (body: unknown): body is { shape: 'right' } =>
      typeof body === 'object' && body !== null && 'shape' in body && body.shape === 'right'
    const error = await apiRejection(adminGet('/api/x', { fallback: FALLBACK, accept: isRight }))
    expect(error.worded).toBe(false)
    expect(error.status).toBe(200)
    expect(error.body).toEqual({ shape: 'wrong' })
    expect(error.syncMessage).toEqual(FALLBACK)
  })

  test('a request without a body sends no Content-Type', async () => {
    const sent = serve(() => Response.json({ success: true }))
    await adminSend('POST', '/api/logout')
    expect(sent.sent[0]?.init?.body).toBeUndefined()
    expect(sent.sent[0]?.init?.headers).toBeUndefined()
  })

  test('an object body is sent as JSON', async () => {
    const sent = serve(() => Response.json({ success: true }))
    await adminSend('PUT', '/api/config', { a: 1 })
    expect(sent.sent[0]?.init).toMatchObject({
      method: 'PUT',
      body: '{"a":1}',
      headers: { 'Content-Type': 'application/json' },
    })
  })

  test('a string body is sent verbatim', async () => {
    const sent = serve(() => Response.json({ success: true }))
    await adminSend('POST', '/api/import-changes', '{"version": 2}')
    expect(sent.sent[0]?.init?.body).toBe('{"version": 2}')
  })
})

describe('adminSendWorded', () => {
  test("resolves the server's success sentence", async () => {
    serve(() => Response.json({ success: true, ...SERVER_WORDS }))
    expect(await adminSendWorded('POST', '/api/x')).toEqual(SERVER_WORDS)
  })

  test('resolves null when the server said nothing', async () => {
    serve(() => Response.json({ success: true }))
    expect(await adminSendWorded('POST', '/api/x')).toBeNull()
  })
})

describe('failureMessage', () => {
  test('prefers the server words', () => {
    const error = new AdminApiError(SERVER_WORDS, {
      status: 400,
      reason: 'HTTP 400',
      body: null,
      worded: true,
    })
    expect(failureMessage(error, FALLBACK)).toEqual(SERVER_WORDS)
  })

  test("uses the caller's fallback over the request's own", () => {
    const own = apiMessage('admin.app.requestFailed')
    const error = new AdminApiError(own, {
      status: 500,
      reason: 'HTTP 500',
      body: null,
      worded: false,
    })
    expect(failureMessage(error, FALLBACK)).toEqual(FALLBACK)
  })

  test('logs an error from outside the family once and uses the fallback', async () => {
    const run = await captureConsole(['error'], () => failureMessage(new Error('bug'), FALLBACK))
    expect(run.result).toEqual(FALLBACK)
    expect(run.lines.error).toHaveLength(1)
  })

  test('does not log an abort', async () => {
    const run = await captureConsole(['error'], () => failureMessage(abortError(), FALLBACK))
    expect(run.result).toEqual(FALLBACK)
    expect(run.lines.error).toEqual([])
  })
})

describe('Notice.fail', () => {
  test('shows the failure, but nothing for an abort', () => {
    const notice = createNotice()
    notice.fail(abortError(), FALLBACK)
    expect(notice.error()).toBeNull()
    notice.fail(
      new AdminApiError(SERVER_WORDS, {
        status: 400,
        reason: 'HTTP 400',
        body: null,
        worded: true,
      }),
      FALLBACK,
    )
    expect(notice.error()).toEqual(SERVER_WORDS)
  })
})

describe('errorText', () => {
  test("reads an AdminApiError's reason, never its worded message", () => {
    const error = new AdminApiError(
      FALLBACK,
      { status: 0, reason: 'Failed to fetch', body: undefined, worded: false },
      { cause: new TypeError('Failed to fetch') },
    )
    expect(errorText(error)).toBe('Failed to fetch')
  })

  test('reads the HTTP reason of an AdminApiError without a cause', () => {
    const error = new AdminApiError(FALLBACK, {
      status: 503,
      reason: 'HTTP 503',
      body: null,
      worded: false,
    })
    expect(errorText(error)).toBe('HTTP 503')
  })

  test("reads any other error's message, and anything else as a string", () => {
    expect(errorText(new Error('boom'))).toBe('boom')
    expect(errorText('plain')).toBe('plain')
  })
})
