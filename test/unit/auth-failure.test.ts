import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { apiMessage } from '../../src/api/result'
import * as api from '../../src/admin/site/api'
import { AdminApiError } from '../../src/admin/site/api-client'
import { loginFailure, setupFailure, type AuthFailure } from '../../src/admin/site/auth-failure'
import type { SyncMessage } from '../../src/sync/message'
import { apiRejection, rejectionOf } from '../helpers/rejection'
import { stubFetch, type StubbedFetch, type StubRoute } from '../helpers/stub-fetch'

const SERVER_WORDS = apiMessage('admin.api.server.forbidden')
const CREDENTIALS: api.LoginBody = { username: 'admin', password: 'correct horse' }
const ORIGINAL_FETCH = globalThis.fetch

let stub: StubbedFetch | undefined

/** Install a stub for one request, putting back whichever was installed before. */
function serve(path: string, route: StubRoute): void {
  stub?.restore()
  stub = stubFetch({ [path]: route })
}

afterEach(() => {
  stub?.restore()
  stub = undefined
})

afterAll(() => {
  expect(globalThis.fetch).toBe(ORIGINAL_FETCH)
})

/** What the real client throws when `/api/login` is answered by `route`. */
function loginError(route: StubRoute): Promise<AdminApiError> {
  serve('/api/login', route)
  return apiRejection(api.login(CREDENTIALS))
}

/** What the real client throws when `/api/setup` is answered by `route`. */
function setupError(route: StubRoute): Promise<AdminApiError> {
  serve('/api/setup', route)
  return apiRejection(api.setup({ ...CREDENTIALS, setupToken: 'token' }))
}

/** The failure for `message`, with the code field left as it is. */
function shows(message: SyncMessage): AuthFailure {
  return { message, revealTotp: false }
}

const unreachable: StubRoute = () => {
  throw new TypeError('Failed to fetch')
}

/** The first "code required" answer: reveal the code field. */
const CODE_REQUIRED: AuthFailure = {
  message: apiMessage('admin.auth.totpRequired'),
  revealTotp: true,
}

const unworded500: StubRoute = () => Response.json({ success: false }, { status: 500 })

describe('loginFailure', () => {
  test('a request that never arrived is a connection failure', async () => {
    serve('/api/login', unreachable)
    const error = await rejectionOf(api.login(CREDENTIALS))
    expect(error).toBeInstanceOf(AdminApiError)
    expect(loginFailure(error, false)).toEqual(shows(apiMessage('admin.auth.connectionFailed')))
  })

  test('an error from outside the client is a failed request, and is logged once', () => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const bug = new Error('boom')
      expect(loginFailure(bug, false)).toEqual(shows(apiMessage('admin.app.requestFailed')))
      expect(consoleError).toHaveBeenCalledTimes(1)
      expect(consoleError).toHaveBeenCalledWith(bug)
    } finally {
      consoleError.mockRestore()
    }
  })

  test('a first "code required" reveals the code field; a second says the code was wrong', async () => {
    const error = await loginError(() => Response.json({ totpRequired: true }, { status: 401 }))
    expect(loginFailure(error, false)).toEqual(CODE_REQUIRED)
    expect(loginFailure(error, true)).toEqual(shows(apiMessage('admin.auth.totpInvalid')))
  })

  test('a "code required" answer wins over the server wording it carries', async () => {
    const error = await loginError(() =>
      Response.json({ success: false, totpRequired: true, ...SERVER_WORDS }, { status: 401 }),
    )
    expect(error.worded).toBe(true)
    expect(loginFailure(error, false)).toEqual(CODE_REQUIRED)
  })

  test('a 401 the server words shows its words; an unworded one is invalid credentials', async () => {
    const worded = await loginError(() =>
      Response.json({ success: false, ...SERVER_WORDS }, { status: 401 }),
    )
    expect(loginFailure(worded, false)).toEqual(shows(SERVER_WORDS))
    const bare = await loginError(() => new Response('not json', { status: 401 }))
    expect(loginFailure(bare, false)).toEqual(shows(apiMessage('admin.auth.invalidCredentials')))
  })

  test('a 429 says how many minutes to wait, rounding up', async () => {
    const timed = await loginError(() => Response.json({ retryAfterSeconds: 61 }, { status: 429 }))
    expect(loginFailure(timed, false)).toEqual(
      shows(apiMessage('admin.auth.rateLimited', { count: 2 })),
    )
  })

  test.each([
    ['missing', {}],
    ['a string', { retryAfterSeconds: '61' }],
    ['zero', { retryAfterSeconds: 0 }],
    ['negative', { retryAfterSeconds: -30 }],
  ])('a 429 whose wait is %s waits the default five minutes', async (_name, body) => {
    const error = await loginError(() => Response.json(body, { status: 429 }))
    expect(loginFailure(error, false)).toEqual(
      shows(apiMessage('admin.auth.rateLimited', { count: 5 })),
    )
  })

  test('a 429 without a readable body asks to try again later', async () => {
    const error = await loginError(() => new Response('slow down', { status: 429 }))
    expect(loginFailure(error, false)).toEqual(shows(apiMessage('admin.auth.rateLimitedLater')))
  })

  test('another refusal shows the server words', async () => {
    const worded = await loginError(() =>
      Response.json({ success: false, ...SERVER_WORDS }, { status: 403 }),
    )
    expect(loginFailure(worded, false)).toEqual(shows(SERVER_WORDS))
  })

  test('an unworded server error is a failed request, not invalid credentials', async () => {
    const error = await loginError(unworded500)
    expect(loginFailure(error, false)).toEqual(shows(apiMessage('admin.app.requestFailed')))
  })
})

describe('setupFailure', () => {
  test('a request that never arrived is a connection failure', async () => {
    serve('/api/setup', unreachable)
    const error = await rejectionOf(api.setup({ ...CREDENTIALS, setupToken: 'token' }))
    expect(setupFailure(error)).toEqual(shows(apiMessage('admin.auth.connectionFailed')))
  })

  test('a refusal the server words shows its words', async () => {
    const error = await setupError(() =>
      Response.json({ success: false, ...SERVER_WORDS }, { status: 400 }),
    )
    expect(setupFailure(error)).toEqual(shows(SERVER_WORDS))
  })

  test('an unworded server error is a failed request', async () => {
    const error = await setupError(unworded500)
    expect(setupFailure(error)).toEqual(shows(apiMessage('admin.app.requestFailed')))
  })

  test('an unworded refusal shows the generic failure, not the fallback the client chose', () => {
    const error = new AdminApiError(apiMessage('admin.settings.loadFailed'), {
      status: 400,
      reason: 'HTTP 400',
      body: { success: false },
      worded: false,
    })
    expect(setupFailure(error)).toEqual(shows(apiMessage('admin.app.requestFailed')))
  })
})
