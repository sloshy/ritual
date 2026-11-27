import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { PAGE_ERROR } from '../helpers/solid-diagnostics'

/**
 * A self-test of the Solid diagnostics fixture (`test/e2e/helpers/test.ts`):
 * every other spec only shows that it does not fail, this one shows that it
 * hears. It provokes a Solid-coded console report and an uncaught error in
 * each kind of page the fixture watches — the test's own page, a popup it
 * opens, and a page of a context it opens with `browser.newContext()` — and
 * asserts through the collector the fixture yields.
 *
 * It lives in the `public-site` project so it runs exactly once (the admin
 * projects would run it twice, and it needs neither server: the pages are
 * `about:blank`). It allows the two codes it provokes for itself, so the
 * project allowlist plays no part and the guard stays whole for every other
 * test.
 */

test.use({ allowDiagnostics: ['STRICT_READ_UNTRACKED', PAGE_ERROR] })

/** Make `page` report one Solid-coded warning and one uncaught error, both labelled. */
async function provoke(page: Page, label: string): Promise<void> {
  await page.evaluate((source) => {
    console.warn(`[STRICT_READ_UNTRACKED] self-test from ${source}`)
    setTimeout(() => {
      throw new Error(`self-test boom from ${source}`)
    })
  }, label)
}

test('the fixture collects from the page, a popup and a page of a new context', async ({
  page,
  browser,
  solidDiagnostics,
}) => {
  await page.goto('about:blank')
  await provoke(page, 'the default page')

  const popupOpened = page.waitForEvent('popup')
  await page.evaluate(() => {
    window.open('about:blank')
  })
  const popup = await popupOpened
  await provoke(popup, 'a popup')

  const other = await browser.newContext()
  try {
    const otherPage = await other.newPage()
    await otherPage.goto('about:blank')
    await provoke(otherPage, 'a new context')

    const sources = ['the default page', 'a popup', 'a new context']
    const keysOf = (code: string): string[] =>
      solidDiagnostics
        .findings()
        .find((found) => found.code === code)
        ?.locations.map((location) => location.key) ?? []
    await expect
      .poll(() =>
        sources.every(
          (source) =>
            keysOf('STRICT_READ_UNTRACKED').some((key) => key.includes(`from ${source}`)) &&
            keysOf(PAGE_ERROR).some((key) => key.includes(`boom from ${source}`)),
        ),
      )
      .toBe(true)
  } finally {
    await other.close()
  }
})
