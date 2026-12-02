import { test, expect } from '../helpers/test'
import { fulfillJson } from '../helpers/fulfill'
import { makeDeckSummary, makeSiteIndex } from '../helpers/mock-public-site'

test.describe('Header price-store picker', () => {
  test('the picked store persists when navigating to a deck page', async ({ page }) => {
    await page.goto('/')
    const picker = page.locator('#price-store')
    // The synthetic workspace offers TCGplayer and Cardmarket and opens on the
    // first, since it configures no defaultPriceSource.
    await expect(picker).toHaveValue('tcgplayer')
    await picker.selectOption('cardmarket')
    await page.locator('a[href^="#/deck/"]').first().click()
    await expect(page.locator('#price-store')).toHaveValue('cardmarket')
    await expect(page.locator('.page-stats')).toContainText('€')
  })

  test('the picker keeps the picked store when the live index gains a store ahead of it', async ({
    page,
  }) => {
    let gained = false
    // Same-origin live, as `ritual serve --api` emits it: a tab focus re-asks it.
    await fulfillJson(page, '**/index.json', () =>
      makeSiteIndex({
        decks: [makeDeckSummary({ totalPrice: 5, totalPriceEur: 4 })],
        apiBaseUrl: '',
        // Card Kingdom sorts ahead of Cardmarket in the picker (USD first).
        priceSources: gained
          ? ['tcgplayer', 'cardkingdom', 'cardmarket']
          : ['tcgplayer', 'cardmarket'],
      }),
    )
    await page.goto('#/')
    const picker = page.locator('#price-store')
    await picker.selectOption('cardmarket')
    await expect(page.locator('.cover-prices')).toHaveText('€4.00')

    gained = true
    const response = page.waitForResponse((r) => r.url().endsWith('/index.json'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await (await response).finished()
    await expect(picker.locator('option')).toHaveCount(3)
    await expect(picker).toHaveValue('cardmarket')
    await expect(page.locator('.cover-prices')).toHaveText('€4.00')
  })
})
