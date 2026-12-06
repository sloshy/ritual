import { test, expect } from '../helpers/test'
import { urlHash } from '../helpers/hash'
import { expectSameNode, markNode } from '../helpers/node-identity'
import { type Locator, type Page } from '@playwright/test'
import {
  mockPublicSiteCollectionForPriceSources,
  mockPublicSiteDeckForPriceSources,
  mockPublicSiteQuotedBinders,
  QUOTED_BINDERS_CARD,
} from '../helpers/mock-public-site'
import {
  gotoList,
  groupSelect,
  openFindPrintings,
  searchFind,
  sortSelect,
  viewAsSearchResults,
} from '../helpers/list-ui'
import type { SiteIndex } from '../../../src/list/site-data'

/**
 * The header's price-store picker on the public site: with both USD stores
 * enabled (`priceSources: ["tcgplayer", "cardkingdom"]`) the **Prices** select
 * offers each store, switching it re-prices the page from the baked Card Kingdom
 * retail quotes (with honest N/A for printings CK does not sell), and the USD
 * choice rides in the shareable URL. With `priceSources: []` every price
 * surface disappears.
 *
 * The store logic itself is pinned in test/unit/site/price-view.test.ts —
 * this spec covers the state transitions the UI performs with it. The mocked
 * collection's baked quotes give the bought card an $8 CK retail (Scryfall
 * $10) and the unlisted card no quote at all (Scryfall $30).
 */

const SOURCE_SELECT = '#price-store'

async function gotoSellBinder(page: Page): Promise<void> {
  await gotoList(page, '#/collection/sell-binder')
}

async function switchToListView(page: Page): Promise<void> {
  await page.locator('[data-view="list"]').click()
  await page.waitForSelector('.card-list', { timeout: 10_000 })
}

/** The list row for a card name. */
function row(page: Page, name: string) {
  return page.locator('.card-list', { hasText: name })
}

test.describe('header price-store picker', () => {
  test('switching to Card Kingdom re-prices from baked retail and updates the URL', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page)
    await gotoSellBinder(page)
    await switchToListView(page)

    // TCGplayer (default): Scryfall prices, no URL param.
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('$10.00')
    await expect(row(page, 'Unlisted Card').locator('.list-price')).toHaveText('$30.00')
    expect(await page.evaluate(() => window.location.hash)).not.toContain('prices=')

    const select = page.locator(SOURCE_SELECT)
    await expect(select).toBeVisible()
    await select.selectOption('cardkingdom')

    // CK retail from the baked quotes; a printing CK does not sell is N/A.
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('$8.00')
    await expect(row(page, 'Unlisted Card').locator('.list-price')).toHaveText('N/A')
    await expect
      .poll(() => page.evaluate(() => window.location.hash))
      .toContain('prices=cardkingdom')

    // The page total follows the store: 8 + 18 (paused product's retail stands).
    await expect(page.locator('.page-stats')).toContainText('$26.00')

    // Back to TCGplayer: prices restore. The pick stays in the URL — it is
    // now an explicit choice (a sell-mode link uses exactly this to pin
    // "compare vs market" against the courtesy Card Kingdom default); only
    // the untouched default stays out (see the first assertion above).
    await select.selectOption('tcgplayer')
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('$10.00')
    await expect.poll(() => page.evaluate(() => window.location.hash)).toContain('prices=tcgplayer')
  })

  test('a store pick keeps the tiles', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page)
    await gotoSellBinder(page)
    await switchToListView(page)
    const tile = page.locator('.card-item', { hasText: 'Bought Card' })
    await expect(tile.locator('.list-price')).toHaveText('$10.00')
    await markNode(tile)

    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    await expect(tile.locator('.list-price')).toHaveText('$8.00')
    await expectSameNode(tile)
  })

  test('the index tiles follow the picked store, and the pick survives navigation', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page)
    await page.goto('#/collections')
    const tile = page
      .locator('.card-grid-link', { hasText: 'Sell Binder' })
      .locator('.cover-prices')
    await expect(tile).toHaveText('$60.00')
    // An exact total reads plainly, so it carries no spelled-out copy.
    await expect(tile.locator('.visually-hidden')).toHaveCount(0)

    // The index reads the build's per-store summary figures, so the tile
    // re-prices at Card Kingdom without opening the list.
    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    // The short form is for the eye; screen readers get it spelled out.
    await expect(tile.locator('[aria-hidden="true"]')).toHaveText('$26.00+ (1 unpriced)')
    await expect(tile.locator('.visually-hidden')).toHaveText(
      'At least $26.00, 1 card has no price',
    )
    await expect(tile.locator('[title]')).toHaveAttribute(
      'title',
      'At least $26.00, 1 card has no price',
    )

    // One store for the whole app: the list page opens on it.
    await page.locator('.card-grid-link', { hasText: 'Sell Binder' }).click()
    await expect(page.locator(SOURCE_SELECT)).toHaveValue('cardkingdom')
    await expect(page.locator('.page-stats')).toContainText('$26.00')
  })

  test('a shared link to a non-USD store opens the recipient in that store’s currency', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket'],
    })
    await gotoList(page, '#/collection/sell-binder?prices=cardmarket')
    await expect(page.locator(SOURCE_SELECT)).toHaveValue('cardmarket')
    await switchToListView(page)
    // Cardmarket's own EUR figures, not the dollar amounts.
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('€7.00')
    await expect(page.locator('.page-stats')).toContainText('€42.00')
    // The pick is explicit, so it stays in the link.
    await expect
      .poll(() => page.evaluate(() => window.location.hash))
      .toContain('prices=cardmarket')
  })

  test('a shared URL restores the Card Kingdom view', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page)
    await gotoList(page, '#/collection/sell-binder?prices=cardkingdom')
    await switchToListView(page)
    await expect(page.locator(SOURCE_SELECT)).toHaveValue('cardkingdom')
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('$8.00')
  })

  test('with a single store there is no picker', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page, { priceSources: ['tcgplayer'] })
    await gotoSellBinder(page)
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect(page.locator(SOURCE_SELECT)).toHaveCount(0)
  })

  test('the picker offers each store the site offers, and hides with one', async ({ page }) => {
    const storeSelect = page.locator(SOURCE_SELECT)
    const optionValues = () =>
      storeSelect
        .locator('option')
        .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))
    const offer = async (priceSources: SiteIndex['priceSources']): Promise<void> => {
      await mockPublicSiteCollectionForPriceSources(page, { priceSources })
      await gotoSellBinder(page)
      await page.reload()
    }

    // Each store brings its currency; the two USD stores sit together, ahead
    // of the other currencies, whatever order the list names them in.
    await offer(['tcgplayer', 'cardhoarder'])
    await expect.poll(optionValues).toEqual(['tcgplayer', 'cardhoarder'])
    await offer(['cardmarket', 'tcgplayer', 'cardkingdom'])
    await expect.poll(optionValues).toEqual(['tcgplayer', 'cardkingdom', 'cardmarket'])

    // USD alone: nothing to choose, so no selector, while prices still render.
    await offer(['tcgplayer'])
    await switchToListView(page)
    await expect(row(page, 'Bought Card').locator('.list-price')).toHaveText('$10.00')
    await expect(storeSelect).toHaveCount(0)
  })

  test('an empty priceSources hides every price surface', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page, { priceSources: [] })
    await gotoSellBinder(page)
    await switchToListView(page)

    // Cards render, but without prices; totals and the store picker are gone.
    await expect(page.locator('.card-list').first()).toBeVisible()
    await expect(page.locator('.list-price')).toHaveCount(0)
    await expect(page.locator('.price-store-selector')).toHaveCount(0)
    // Visible first, so the money assertion cannot pass vacuously on a page
    // that failed to render its stats line at all.
    await expect(page.locator('.page-stats')).toBeVisible()
    await expect(page.locator('.page-stats')).not.toContainText('$')
    await expect(page.locator(SOURCE_SELECT)).toHaveCount(0)
  })

  test('a link’s price filter, grouping and sort are ignored on a site that shows no prices', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, { priceSources: [] })
    // The cards cost 10, 20 and 30: applied, the threshold would leave one.
    await gotoList(
      page,
      '#/collection/sell-binder?view=list&price=25&priceOp=%3E&noUnpriced=1&group=price&sort=price',
    )
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.filter-menu-badge')).toHaveCount(0)
    await expect(groupSelect(page)).toHaveValue('none')
    await expect(sortSelect(page)).toHaveValue('file-order')
    // The link keeps only what the page applies.
    await expect.poll(() => urlHash(page)).toBe('#/collection/sell-binder?view=list')
  })
})

test.describe('per-store representative printings', () => {
  /** The card id of the printing a tile is displaying, read off its image src. */
  function tileImage(page: Page) {
    return page.locator('.card-item').filter({ hasText: 'Split Pick' }).first().locator('img')
  }

  test('switching to Card Kingdom swaps the printing a name-only deck card displays', async ({
    page,
  }) => {
    await mockPublicSiteDeckForPriceSources(page)
    await gotoList(page, '#/deck/split-pick-deck')

    // The displayed printing itself moves, not just the figure beside it: the
    // tile's image names the card id it is rendering.
    await expect(tileImage(page)).toHaveAttribute('src', /ck-pick-scryfall/)
    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    await expect(tileImage(page)).toHaveAttribute('src', /ck-pick-kingdom/)
    await page.locator(SOURCE_SELECT).selectOption('tcgplayer')

    await switchToListView(page)

    // TCGplayer: the Scryfall-picked printing, at its Scryfall price.
    await expect(row(page, 'Split Pick').locator('.list-price')).toHaveText('$10.00')

    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')

    // CK stocks no product for the Scryfall pick, so $3.00 is only reachable by
    // displaying CK's own pick — an unswapped page would read N/A here.
    await expect(row(page, 'Split Pick').locator('.list-price')).toHaveText('$3.00')
    await expect(page.locator('.page-stats')).toContainText('$3.00')

    await page.locator(SOURCE_SELECT).selectOption('tcgplayer')
    await expect(row(page, 'Split Pick').locator('.list-price')).toHaveText('$10.00')
  })

  test('the other-printings grid prices each printing from the selected store', async ({
    page,
  }) => {
    const watch = await mockPublicSiteDeckForPriceSources(page)
    await gotoList(page, '#/deck/split-pick-deck')
    await page.locator('.card-item').first().locator('.card-binder').click()
    await expect(page.locator('.card-modal')).toBeVisible({ timeout: 5000 })
    await page.getByRole('button', { name: /Other Printings/ }).click()

    // Anchored: a printing numbered 14 or 41 would otherwise satisfy `DFN:4`.
    const tile = (label: string) =>
      page.locator('.modal-printing-card').filter({ hasText: new RegExp(`\\b${label}\\b`) })

    // TCGplayer: Scryfall money, with the dual-finish printing's foil listed
    // underneath its nonfoil price.
    await expect(tile('TST:1').locator('.printing-price-main')).toHaveText('$10.00')
    await expect(tile('DFN:4').locator('.printing-price-main')).toHaveText('$5.00')
    await expect(tile('DFN:4').locator('.printing-price-alt')).toHaveText('$20.00 (foil)')

    // The dialog carries its own copy of the one selector; switching it here is
    // switching it everywhere.
    const modalSource = page.locator('#card-modal-price-source')
    await expect(modalSource).toHaveValue('tcgplayer')
    await modalSource.selectOption('cardkingdom')

    // CK retail, per finish. The printing CK does not stock reads N/A rather
    // than falling back to its TCGplayer price.
    await expect(tile('CKP:2').locator('.printing-price-main')).toHaveText('$3.00')
    await expect(tile('DFN:4').locator('.printing-price-main')).toHaveText('$4.00')
    await expect(tile('DFN:4').locator('.printing-price-alt')).toHaveText('$15.00 (foil)')
    await expect(tile('TST:1').locator('.printing-price-main')).toHaveText('N/A')

    // One store, one signal: the header's picker moved with it.
    await page.locator('.modal-close').click()
    await expect(page.locator(SOURCE_SELECT)).toHaveValue('cardkingdom')

    // All of that came from the detail's baked quotes. A static site has no
    // backend to ask, so quoting on demand here would 500 and price nothing.
    expect(watch.requests).toEqual([])
  })

  test('with prices switched off the grid shows no money at all', async ({ page }) => {
    await mockPublicSiteDeckForPriceSources(page, { priceSources: [] })
    await gotoList(page, '#/deck/split-pick-deck')
    await page.locator('.card-item').first().locator('.card-binder').click()
    await page.getByRole('button', { name: /Other Printings/ }).click()

    // The positive control first: the grid rendered, it is simply priceless.
    await expect(page.locator('.modal-printing-card')).toHaveCount(4)
    await expect(page.locator('.printing-prices')).toHaveCount(0)
    await expect(page.locator('#card-modal-price-source')).toHaveCount(0)
  })

  test('"Lowest Price" under Card Kingdom uses the cheapest printing CK sells', async ({
    page,
  }) => {
    await mockPublicSiteDeckForPriceSources(page)
    await gotoList(page, '#/deck/split-pick-deck')
    await switchToListView(page)
    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    await expect(row(page, 'Split Pick').locator('.list-price')).toHaveText('$3.00')

    // A third printing again: $1.50 is CK's cheapest, and is reachable only
    // through the CK lowest-price map — the Scryfall one points at a printing
    // CK does not stock, which would read N/A.
    await page.locator('.toolbar button.toolbar-toggle', { hasText: 'Lowest Price' }).click()
    await expect(row(page, 'Split Pick').locator('.list-price')).toHaveText('$1.50')
  })
})

test.describe('Card Kingdom prices away from a list page', () => {
  /** The list row, within `scope`, of the copy whose printing label is `printing` (`TST:1`, `TST:2`). */
  function copyRow(scope: Page | Locator, printing: string): Locator {
    return scope.locator('.card-list').filter({ hasText: new RegExp(`\\b${printing}\\b`) })
  }

  /**
   * Pick TCGplayer again and wait for its price: a round trip after the Card
   * Kingdom checks, so a request or a notice they set off has had time to show.
   */
  async function backToTcgplayer(page: Page): Promise<void> {
    await page.locator(SOURCE_SELECT).selectOption('tcgplayer')
    await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$10.00')
  }

  test.describe('Search Results', () => {
    test('prices from its lists’ quotes and asks no API', async ({ page }) => {
      const watch = await mockPublicSiteQuotedBinders(page)
      await viewAsSearchResults(page, QUOTED_BINDERS_CARD, 2)
      await switchToListView(page)
      const tile = page.locator('.card-item').filter({ has: copyRow(page, 'TST:1') })
      await markNode(tile)

      await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
      await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$8.00')
      await expect(copyRow(page, 'TST:2').locator('.list-price')).toHaveText('$18.00')
      await backToTcgplayer(page)
      // More picks: each rebuilds the page's cards with the same lists, so the
      // gates on the header's source links and the selection scope
      // (`sources` and `selectionLists` in SearchResultsPage) are what keep
      // their outputs; without one, the report names it after these runs.
      for (let pick = 0; pick < 2; pick++) {
        await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
        await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$8.00')
        await backToTcgplayer(page)
      }
      // The tile is kept through every pick.
      await expectSameNode(tile)
      await expect(page.locator('.page-stats-warning')).toHaveCount(0)
      expect(watch.requests).toEqual([])
    })

    test('over lists built without quotes explains itself and asks no API', async ({ page }) => {
      const watch = await mockPublicSiteQuotedBinders(page, { baked: false })
      await viewAsSearchResults(page, QUOTED_BINDERS_CARD, 2)
      await switchToListView(page)

      await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
      await expect(page.locator('.page-stats-warning')).toContainText(
        'this list was built without buylist data',
      )
      await backToTcgplayer(page)
      expect(watch.requests).toEqual([])
    })
  })

  test('Find Other Printings prices a copy from a list that was never opened', async ({ page }) => {
    const watch = await mockPublicSiteQuotedBinders(page)
    await gotoList(page, '#/collection/quote-binder-a')
    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    const modal = await openFindPrintings(page, QUOTED_BINDERS_CARD)
    await expect(modal.locator('.find-printings-summary')).toHaveText('2 copies across 2 lists')
    await modal.locator('.view-toggle button', { hasText: 'List' }).click()

    await expect(copyRow(modal, 'TST:1').locator('.list-price')).toHaveText('$8.00')
    await expect(copyRow(modal, 'TST:2').locator('.list-price')).toHaveText('$18.00')
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await switchToListView(page)
    await backToTcgplayer(page)
    expect(watch.requests).toEqual([])
  })

  test('the Find page’s results follow a pick of Card Kingdom made after the search', async ({
    page,
  }) => {
    const watch = await mockPublicSiteQuotedBinders(page)
    await searchFind(page, QUOTED_BINDERS_CARD, 2)
    await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$10.00')

    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$8.00')
    await expect(copyRow(page, 'TST:2').locator('.list-price')).toHaveText('$18.00')
    await backToTcgplayer(page)
    expect(watch.requests).toEqual([])
  })

  test('a combined view prices each copy from its own list’s quotes', async ({ page }) => {
    const watch = await mockPublicSiteQuotedBinders(page)
    await page.goto('#/combined?lists=collection:quote-binder-a,collection:quote-binder-b')
    await expect(page.locator('.page-title')).toHaveText('Combined List', { timeout: 15_000 })
    await switchToListView(page)

    await page.locator(SOURCE_SELECT).selectOption('cardkingdom')
    await expect(copyRow(page, 'TST:1').locator('.list-price')).toHaveText('$8.00')
    await expect(copyRow(page, 'TST:2').locator('.list-price')).toHaveText('$18.00')

    await backToTcgplayer(page)
    await expect(copyRow(page, 'TST:2').locator('.list-price')).toHaveText('$20.00')
    expect(watch.requests).toEqual([])
  })
})
