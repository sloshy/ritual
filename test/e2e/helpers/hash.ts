import type { Page } from '@playwright/test'

/**
 * Reading and setting the page's hash. Two reads, for two moments:
 *
 * - {@link urlHash} is Playwright's record of the URL (`page.url()`), updated
 *   as the page's navigations are reported. Cheap and synchronous: use it
 *   inside `expect.poll`, where a late report is simply polled again.
 * - {@link liveHash} asks the page itself. Use it for a one-shot read whose
 *   expected value equals the starting one, where Playwright's record could
 *   still hold the hash from before a write the test rules out.
 */

/** The hash of the page's URL as Playwright last recorded it. */
export function urlHash(page: Page): string {
  return new URL(page.url()).hash
}

/** The page's hash as the page itself reads it now. */
export async function liveHash(page: Page): Promise<string> {
  return page.evaluate(() => window.location.hash)
}

/**
 * Set the page's hash and resolve once its `hashchange` has been handled: the
 * listener is added after the router's, so the router has handled it first.
 */
export async function setHashHandled(page: Page, hash: string): Promise<void> {
  await page.evaluate(
    (next) =>
      new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true })
        window.location.hash = next
      }),
    hash,
  )
}
