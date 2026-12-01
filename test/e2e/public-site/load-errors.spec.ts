import { test, expect } from '../helpers/test'
import { failFirst } from '../helpers/fail-first'
import { holdRoute } from '../helpers/hold'
import { mockPublicSiteForQuickSwitch } from '../helpers/mock-public-site'
import { fulfillJson } from '../helpers/fulfill'
import { expectPseudo, PSEUDO_LOCALE, pseudoCatalog, rememberLocale } from '../helpers/i18n'

/**
 * What the public site shows while a load is out and when one fails: the boot
 * frame (spinner, or the failure with Try again) while the site's own index is
 * not in, and a list route's spinner or failure inside the page frame while one
 * list's detail is not.
 */
test.describe('Load errors', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteForQuickSwitch(page)
  })

  test('a list that fails to load says so, and Try again loads it', async ({ page }) => {
    const detail = await failFirst(page, '**/decks/azorius-control.json')

    await page.goto('#/deck/azorius-control')
    const failure = page.locator('main .load-failed')
    await expect(failure).toContainText('Failed to load data.')
    // The failure sits inside the page frame: the header is still there.
    await expect(page.locator('.site-header .quick-switch-trigger')).toBeVisible()

    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('h1.page-title')).toHaveText('Azorius Control')
    await expect(failure).toHaveCount(0)
    expect(detail.reads()).toBe(2)
  })

  test('another list loads after one failed, and the failed one loads on return', async ({
    page,
  }) => {
    await failFirst(page, '**/decks/azorius-control.json')

    await page.goto('#/deck/azorius-control')
    await expect(page.locator('main .load-failed')).toContainText('Failed to load data.')

    await page.evaluate(() => {
      window.location.hash = '#/deck/mono-red-aggro'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Mono Red Aggro')
    await expect(page.locator('main .load-failed')).toHaveCount(0)

    // A failed detail is kept nowhere: going back asks again.
    await page.evaluate(() => {
      window.location.hash = '#/deck/azorius-control'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Azorius Control')
    await expect(page.locator('main .load-failed')).toHaveCount(0)
  })

  test('moving to another list shows its loading state at once', async ({ page }) => {
    await page.goto('#/deck/azorius-control')
    await expect(page.locator('h1.page-title')).toHaveText('Azorius Control')

    const held = await holdRoute(page, '**/decks/mono-red-aggro.json')
    await page.evaluate(() => {
      window.location.hash = '#/deck/mono-red-aggro'
    })
    await held.arrived
    await expect(page.locator('main .loading-spinner')).toBeVisible()
    await expect(page.locator('h1.page-title')).toHaveCount(0)

    held.release()
    await expect(page.locator('h1.page-title')).toHaveText('Mono Red Aggro')
    await expect(page.locator('main .loading-spinner')).toHaveCount(0)
  })

  test('a slow index shows the boot frame until it lands', async ({ page }) => {
    const held = await holdRoute(page, '**/index.json')

    await page.goto('/')
    await held.arrived
    await expect(page.locator('.site-nav-link').first()).toBeVisible()
    await expect(page.locator('main .loading-spinner')).toBeVisible()
    // Only the frame: the app is not built yet.
    await expect(page.locator('.quick-switch-trigger')).toHaveCount(0)
    await expect(page.locator('footer.site-footer')).toHaveCount(0)

    held.release()
    await expect(page.locator('h1')).toContainText('My Decks')
    await expect(page.locator('footer.site-footer')).toBeVisible()
  })

  test('a site whose index fails to load says so, and Try again boots it', async ({ page }) => {
    const index = await failFirst(page, '**/index.json')

    await page.goto('/')
    const failure = page.locator('.load-failed')
    await expect(failure).toContainText('Failed to load the site.')
    // The failure is the boot frame's: the app is not built behind it.
    await expect(page.locator('.site-nav-link').first()).toBeVisible()
    await expect(page.locator('.quick-switch-trigger')).toHaveCount(0)

    // Held after the failure, so it holds the retry.
    const retry = await holdRoute(page, '**/index.json')
    await failure.getByRole('button', { name: 'Try again' }).click()
    await retry.arrived
    await expect(page.locator('main .loading-spinner')).toBeVisible()
    await expect(failure).toHaveCount(0)

    retry.release()
    await expect(page.locator('h1')).toContainText('My Decks')
    expect(index.reads()).toBe(2)
  })

  test('a site whose index fails with a remembered language says so, and Try again boots in it', async ({
    page,
  }) => {
    await rememberLocale(page, PSEUDO_LOCALE)
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
    const index = await failFirst(page, '**/index.json')

    await page.goto('/')
    // The failure frame appearing, and Try again booting the app below, is
    // what shows the failed index did not halt the app: the i18n store above
    // the boot boundary reads nothing the failed load could throw into.
    const failure = page.locator('.load-failed')
    await expect(failure).toContainText('Failed to load the site.')
    // Worded in English: the remembered language's dictionary is asked for
    // once the index has said what the site speaks.
    const nav = page.locator('.site-nav-link').first()
    await expect(nav).toHaveText('Decks')

    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.quick-switch-trigger')).toBeVisible()
    await expectPseudo(nav, true)
    await expectPseudo(page.locator('h1'), true)
    expect(index.reads()).toBe(2)
  })
})
