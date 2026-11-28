import type { Page, Route } from '@playwright/test'
import type { HttpMethod } from './fulfill'

/** A route whose requests wait until the test releases them. */
export type HeldRoute = {
  /** Let every held request, and every later one, through. */
  release: () => void
  /** How many matching requests have arrived so far. */
  requests: () => number
  /** Resolves when the first matching request is being held. */
  arrived: Promise<void>
}

/** Options for {@link holdRoute}. */
export type HoldOptions = {
  /** Hold only requests using this HTTP method; others fall back to the next handler. */
  method?: HttpMethod
  /** How a released request is answered. Defaults to `route.fallback()`, the next handler. */
  respond?: (route: Route) => Promise<void> | void
}

/**
 * Hold every request matching `url` until `release()`; `respond` then answers
 * it. Two preconditions:
 *
 * - Call it after every mock for that URL. Playwright runs the handler
 *   registered last first, so the hold sees the request before the mocks do.
 * - A matching mock must already be installed (unless `respond` answers the
 *   request itself): `route.fallback()` hands a released request to the next
 *   handler, and with none it goes to the real server.
 *
 * Releasing after the page has closed is harmless: the answer to a request
 * whose page is gone is dropped.
 */
export async function holdRoute(
  page: Page,
  url: string | RegExp,
  options: HoldOptions = {},
): Promise<HeldRoute> {
  const { method, respond = (route: Route) => route.fallback() } = options
  let count = 0
  const released = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  await page.route(url, async (route) => {
    if (method !== undefined && route.request().method() !== method) {
      await route.fallback()
      return
    }
    count += 1
    arrived.resolve()
    await released.promise
    try {
      await respond(route)
    } catch (error) {
      // The page closed while the request was held: nothing is left to answer.
      if (!page.isClosed()) throw error
    }
  })
  return { release: () => released.resolve(), requests: () => count, arrived: arrived.promise }
}
