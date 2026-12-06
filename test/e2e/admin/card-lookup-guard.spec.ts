import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { mockCardLookups } from '../helpers/mock-admin'
import { makeMockScryfallCard } from '../helpers/mock-cards'

/**
 * A self-test of the card-lookup guard (`unmockedCardLookups` in
 * `test/e2e/helpers/test.ts`): every other admin spec only shows that it does
 * not trip it, this one shows that it hears. The page is a blank document
 * served by a route, but on the admin origin: a lookup the guard let through
 * would be answered by the suite's admin server, which for a name its cache
 * lacks (every name here) asks Scryfall.
 *
 * The expected failure is a teardown throw, and the test cannot tell the
 * guard's from the diagnostics fixture's: a Solid diagnostic on this blank page
 * would satisfy it too.
 */

/** Every route the guard covers, each asked for a name no cache holds. */
const GUARDED_LOOKUPS = [
  '/api/card-price?name=Self%20Test',
  '/api/card-printings?name=Self%20Test',
  '/api/card-details?name=Self%20Test',
  '/api/card-search?q=Self%20Test',
  '/api/autocomplete?q=Self%20Test',
]

/** Open a blank page on the admin origin, answered by a route rather than the server. */
async function openBlankAdminPage(page: Page): Promise<void> {
  await page.route('**/card-lookup-guard-self-test', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>guard</title>' }),
  )
  await page.goto('/card-lookup-guard-self-test')
}

/** Fetch `path` from the page: its status, or `failed` when the request did not complete. */
function fetchFromPage(page: Page, path: string): Promise<number | 'failed'> {
  return page.evaluate(
    (url) =>
      fetch(url).then(
        (response) => response.status,
        () => 'failed' as const,
      ),
    path,
  )
}

test('a mocked lookup is answered by its mock and does not trip the guard', async ({
  page,
  unmockedCardLookups,
}) => {
  await mockCardLookups(page, [makeMockScryfallCard({ name: 'Self Test' })])
  await openBlankAdminPage(page)
  expect(await fetchFromPage(page, '/api/card-price?name=Self%20Test')).toBe(200)
  expect(await fetchFromPage(page, '/api/card-printings?name=Self%20Test')).toBe(200)
  expect(unmockedCardLookups).toEqual([])
})

test('a name with no printings is refused by the price lookup, as the server refuses it', async ({
  page,
  unmockedCardLookups,
}) => {
  await mockCardLookups(page, () => [])
  await openBlankAdminPage(page)
  expect(await fetchFromPage(page, '/api/card-price?name=Self%20Test')).toBe(404)
  expect(await fetchFromPage(page, '/api/card-printings?name=Self%20Test')).toBe(200)
  expect(unmockedCardLookups).toEqual([])
})

test('an unmocked lookup is aborted and fails the test at teardown', async ({
  page,
  unmockedCardLookups,
}) => {
  await openBlankAdminPage(page)
  for (const path of GUARDED_LOOKUPS) expect(await fetchFromPage(page, path)).toBe('failed')
  expect(unmockedCardLookups).toEqual(GUARDED_LOOKUPS.map((path) => expect.stringContaining(path)))
  // Last, so only the guard's teardown throw can meet it: a failed assertion
  // above fails the test before the expectation is set.
  test.fail()
})
