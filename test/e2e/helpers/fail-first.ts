import type { Page } from '@playwright/test'
import { fulfillJsonRoute, type HttpMethod } from './fulfill'

/** A route that fails its first matching requests and lets the later ones through. */
export type FailedFirst = {
  /** How many matching requests have arrived so far, the failed ones included. */
  reads: () => number
}

/** Options for {@link failFirst}. */
export type FailFirstOptions = {
  /** Fail only requests using this HTTP method; others fall back to the next handler. Defaults to GET. */
  method?: HttpMethod
  /** The HTTP status of the failure. Defaults to 500. */
  status?: number
  /** The failure's JSON body. Defaults to `{ success: false }`, which carries no wording. */
  body?: unknown
  /** Abort the request (a network failure) instead of answering it. */
  abort?: boolean
  /** How many requests fail before the rest fall back. Defaults to 1. */
  times?: number
  /**
   * How many matching requests fall back before the failures start. Defaults
   * to 0. The admin shell's session probe is the first read of the deck
   * index, so the selector's own read is failed with `skip: 1`.
   */
  skip?: number
}

/**
 * Fail the first matching request to `url` (after `skip` let through) and hand
 * every later one to the next handler. Call it after the mock for that URL: Playwright runs the
 * handler registered last first, so this sees the request before the mock
 * does. `reads()` counts every matching request, so a test can assert that
 * exactly one retry was made.
 */
export async function failFirst(
  page: Page,
  url: string | RegExp,
  options: FailFirstOptions = {},
): Promise<FailedFirst> {
  const {
    method = 'GET',
    status = 500,
    body = { success: false },
    abort = false,
    times = 1,
    skip = 0,
  } = options
  let count = 0
  await page.route(url, async (route) => {
    if (route.request().method() !== method) {
      await route.fallback()
      return
    }
    count += 1
    if (count <= skip || count > skip + times) await route.fallback()
    else if (abort) await route.abort()
    else await fulfillJsonRoute(route, body, status)
  })
  return { reads: () => count }
}
