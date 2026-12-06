import { test, expect } from '../helpers/test'
import { urlHash } from '../helpers/hash'
import { type Locator, type Page } from '@playwright/test'
import { mockPublicSiteCollectionForSell, type BuylistApiWatch } from '../helpers/mock-public-site'
import { openFilterMenu } from '../helpers/filter-menu'
import {
  expectVisibleCards,
  gotoList,
  openSelectionMenu,
  selectCard,
  switchToListView,
  viewAsSearchResults,
} from '../helpers/list-ui'
import { fulfillJson } from '../helpers/fulfill'
import { holdFrames, releaseFrames, runFramesOnly } from '../helpers/frames'
import {
  expectNotReloaded,
  expectPseudo,
  languageSelect,
  pickLanguage,
  revealLanguageSelect,
  markPage,
  pseudoCatalog,
  PSEUDO_LOCALE,
} from '../helpers/i18n'
import { localeTag } from '../../../src/i18n/locale-tag-message'

/**
 * Sell mode on the public site: the toolbar toggle gating buylist prices,
 * filters, grouping and sorting; the selection totals (one of which is
 * deliberately *not* gated on sell mode); and the URL round-trip.
 *
 * The mocked site is a plain static build — no `apiBaseUrl`, no quote API —
 * whose collection carries the offers baked in by `build-site --sell-mode`.
 * Every buylist route is intercepted and failed, so any test here also proves
 * the page never asks for a quote.
 *
 * Quote matching itself is pinned at the engine layer
 * (test/unit/buylist-quote.test.ts), the baking in
 * test/unit/site-build/details.test.ts, the store seeding in
 * test/unit/site/buylist-seed.test.ts, and the value math in
 * test/unit/sell-value.test.ts — this spec covers only what the UI does with
 * them. The mocked collection holds one actively-bought card, one the buyer has
 * paused, and one they do not stock.
 */

const SELL_TOGGLE = '.toolbar-sell-toggle'

async function gotoSellBinder(page: Page): Promise<void> {
  await gotoList(page, '#/collection/sell-binder')
}

async function enableSellMode(page: Page): Promise<void> {
  await page.locator(SELL_TOGGLE).click()
  await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
}

/**
 * A buylist filter chip, scoped to its group and matched by accessible name.
 * `exact` also pins the casing.
 */
function buylistChip(panel: Locator, name: string): Locator {
  return panel
    .getByRole('group', { name: 'Buylist filter' })
    .getByRole('button', { name, exact: true })
}

/**
 * One stat in the header's price line, matched by its label. Scoped rather than
 * asserted against the whole line: several stats there carry the same
 * `(N cards not on buylist)` note, so a line-wide `toContainText` cannot say
 * which one produced it.
 */
function pageStat(page: Page, label: string): Locator {
  return page.locator('.page-stats').locator('.page-stats-label', { hasText: label })
}

/** The index of a card in the mocked collection, in file order. */
const CARD_INDEX = { 'Bought Card': 0, 'Paused Card': 1, 'Unlisted Card': 2 } as const

test.describe('Sell mode', () => {
  let buylistApi: BuylistApiWatch

  test.beforeEach(async ({ page }) => {
    buylistApi = await mockPublicSiteCollectionForSell(page)
  })

  test('the toggle reveals baked buylist prices, without asking any API', async ({ page }) => {
    await gotoSellBinder(page)
    await switchToListView(page)

    // Off: no buylist figure anywhere, even though quotes are baked for two cards.
    await expect(page.locator('.list-buylist-price')).toHaveCount(0)

    await enableSellMode(page)

    // Only the actively-bought card gets a figure. The paused one has a
    // published price but no active offer, so it renders like an ordinary card.
    await expect(page.locator('.list-buylist-price')).toHaveCount(1)
    await expect(page.locator('.list-buylist-price')).toHaveText('Buy $4.00')
    // The prices came out of the list payload: a static host has nothing to
    // answer `POST /api/buylist/quotes` with.
    expect(buylistApi.requests).toEqual([])
  })

  test('list rows keep their controls in one column, with or without an offer', async ({
    page,
  }) => {
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)
    await expect(page.locator('.list-buylist-price')).toHaveCount(1)

    // One row has an offer and two do not: the empty buylist column must still
    // be held, or the rows' last controls land at different x positions.
    const rows = page.locator('.card-list')
    await expect(rows).toHaveCount(3)
    // The retail price column is the anchor: its left edge is where the
    // controls before it end, its right edge where the buylist column starts.
    // The rows' retail prices differ in width ($5.00, $0.50, $10.00).
    const edges = await rows.evaluateAll((els) =>
      els.map((row) => {
        const { left, right } = row.querySelector('.list-price')!.getBoundingClientRect()
        return { left, right }
      }),
    )
    const spread = (values: number[]): number => Math.max(...values) - Math.min(...values)
    expect(spread(edges.map((r) => r.left)), 'price column left edges').toBeLessThanOrEqual(1)
    expect(spread(edges.map((r) => r.right)), 'price column right edges').toBeLessThanOrEqual(1)
  })

  test('binder tiles carry the same buylist label as the list view', async ({ page }) => {
    await gotoSellBinder(page)
    await enableSellMode(page)

    // Binder is the default view, so this is the label most users actually see;
    // every other price assertion here switches to list view first.
    await expect(page.locator('.card-label-buylist')).toHaveText('Buy $4.00')
  })

  test('the buylist filter narrows to what the buyer will take today', async ({ page }) => {
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)

    const panel = await openFilterMenu(page)
    await buylistChip(panel, 'On buylist').click()
    // "On buylist" is what the buyer will take *today*: the paused card is in
    // their catalog but shows no offer, so it belongs with the unlisted one.
    await expectVisibleCards(page, ['Bought Card'])

    await buylistChip(panel, 'Not on buylist').click()
    // Both chips selected is an OR covering every card.
    await expectVisibleCards(page, ['Bought Card', 'Paused Card', 'Unlisted Card'])

    await buylistChip(panel, 'On buylist').click()
    await expectVisibleCards(page, ['Paused Card', 'Unlisted Card'])
  })

  test('the toggle reports the click before the mode itself turns on', async ({ page }) => {
    // Sell mode is deferred to after a paint (see `SellMode.engage`) so the
    // button's own transition is not stuck behind the whole list rebuilding.
    // Holding the frame queue is what makes that window observable: without it
    // the flip lands within a retrying assertion's first poll, and a toggle that
    // waited for the rebuild would look identical to one that did not.
    await holdFrames(page)
    await gotoSellBinder(page)

    const toggle = page.locator(SELL_TOGGLE)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    // The mode has *not* flipped: its buyer selector is not rendered yet.
    await expect(page.locator('#buylist-buyer')).toHaveCount(0)

    // Not inside the frame either: the flip waits for the task after the
    // paint, so the frame that paints the pressed toggle is not the rebuild's.
    expect(await runFramesOnly(page, '#buylist-buyer')).toBe(0)
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
  })

  test('a second click during that window turns sell mode back off', async ({ page }) => {
    await holdFrames(page)
    await gotoSellBinder(page)

    const toggle = page.locator(SELL_TOGGLE)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')

    // The button says pressed, so clicking it must un-press it — the pending
    // flip belongs to a click the user has now taken back.
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')

    await releaseFrames(page)
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('#buylist-buyer')).toHaveCount(0)
  })

  test('a list opened while sell mode is engaging opens pressed, then turns on with it', async ({
    page,
  }) => {
    // Replaces the beforeEach fixture, so this test watches its own.
    const watch = await mockPublicSiteCollectionForSell(page, { twinSlug: 'sell-twin' })
    await holdFrames(page)
    await gotoSellBinder(page)
    await page.locator(SELL_TOGGLE).click()
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')

    // Navigation waits on a timer, not a frame, so the next list mounts while
    // the flip is still held.
    await page.evaluate(() => {
      window.location.hash = '#/collection/sell-twin'
    })
    await expect(page.locator('.page-title')).toHaveText('Sell Twin')
    // The twin's tiles are there, so the absence of a buylist label below is the
    // mode being off, not tiles that have not rendered yet.
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#buylist-buyer')).toHaveCount(0)
    await expect(page.locator('.card-label-buylist')).toHaveCount(0)

    await releaseFrames(page)
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect(page.locator('.card-label-buylist')).toHaveText('Buy $4.00')
    expect(watch.requests).toEqual([])
  })

  test('sell mode prices at Card Kingdom retail until a store is picked, and keeps that out of the link', async ({
    page,
  }) => {
    // Replaces the beforeEach fixture, so this test watches its own.
    const watch = await mockPublicSiteCollectionForSell(page, {
      indexOverrides: () => ({ priceSources: ['tcgplayer', 'cardkingdom'] }),
    })
    await gotoSellBinder(page)
    await switchToListView(page)
    await expect(page.locator('#price-store')).toHaveValue('tcgplayer')

    await enableSellMode(page)
    // With no store picked, sell mode puts the offer beside what Card Kingdom
    // charges: the store shows it, and the spread is measured against it.
    await expect(page.locator('#price-store')).toHaveValue('cardkingdom')
    await page.locator('.toolbar-sort-layer .toolbar-select').first().selectOption('buylist-spread')
    // Spreads at Card Kingdom retail: $4−$8, $0−$18, and $0−$0 for the card it
    // does not stock. At TCGplayer they would rank Unlisted, Paused, Bought.
    await expect
      .poll(async () => page.locator('.list-name').allTextContents())
      .toEqual(['Paused Card', 'Bought Card', 'Unlisted Card'])
    // The store is sell mode's default, not a pick: a link carries `sell=1`,
    // which reproduces it, and no store.
    await expect.poll(() => page.evaluate(() => window.location.hash)).toContain('sell=1')
    expect(await page.evaluate(() => window.location.hash)).not.toContain('prices=')

    // A pick wins over the default, and is shareable.
    await page.locator('#price-store').selectOption('tcgplayer')
    await expect
      .poll(async () => page.locator('.list-name').allTextContents())
      .toEqual(['Unlisted Card', 'Paused Card', 'Bought Card'])
    await expect.poll(() => page.evaluate(() => window.location.hash)).toContain('prices=tcgplayer')
    expect(watch.requests).toEqual([])
  })

  test('sell mode’s Card Kingdom default keeps a price filter, applied to Card Kingdom prices', async ({
    page,
  }) => {
    // Replaces the beforeEach fixture, so this test watches its own.
    const watch = await mockPublicSiteCollectionForSell(page, {
      indexOverrides: () => ({ priceSources: ['tcgplayer', 'cardkingdom'] }),
    })
    await gotoSellBinder(page)
    await switchToListView(page)
    const panel = await openFilterMenu(page)
    await panel
      .getByRole('group', { name: 'Price comparison' })
      .getByRole('button', { name: '≥', exact: true })
      .click()
    await page.locator('#filter-price').fill('15')
    await expect(page.locator('.filter-menu-badge')).toHaveText('1')
    // TCGplayer: $10, $20 and $30.
    await expectVisibleCards(page, ['Paused Card', 'Unlisted Card'])
    await page.keyboard.press('Escape')

    await enableSellMode(page)
    await expect(page.locator('#price-store')).toHaveValue('cardkingdom')
    // Not a pick, so the filter stays, now over Card Kingdom's $8, $18 and N/A.
    await expectVisibleCards(page, ['Paused Card'])
    await expect(page.locator('.filter-menu-badge')).toHaveText('1')
    expect(watch.requests).toEqual([])
  })

  test('the buylist price filter narrows by the buyer’s offer', async ({ page }) => {
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)

    const panel = await openFilterMenu(page)
    await panel.locator('#filter-buylist-price').fill('5')
    const comparator = (label: string) =>
      panel.getByRole('group', { name: 'Buylist price comparison' }).getByRole('button', {
        name: label,
        exact: true,
      })
    await comparator('≥').click()
    // Only the $4 offer exists, so a >= $5 threshold clears the list; the paused
    // and unstocked cards were never candidates.
    await expectVisibleCards(page, [])

    await comparator('≤').click()
    await expectVisibleCards(page, ['Bought Card'])
  })

  test('sorting by buylist-vs-price ranks by the gap, not by file order', async ({ page }) => {
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)

    const sortField = page.locator('.toolbar-sort-layer .toolbar-select').first()
    await sortField.selectOption('buylist-spread')

    // Spreads are $4−$10, $0−$20 and $0−$30, so ascending puts the card the
    // buyer pays closest to retail for last — the exact inverse of the page's
    // default file-order sort, which no no-op sort field could produce.
    await expect
      .poll(async () => page.locator('.list-name').allTextContents())
      .toEqual(['Unlisted Card', 'Paused Card', 'Bought Card'])

    await page.locator('.toolbar-sort-layer .toolbar-sort-reverse').first().click()
    await expect
      .poll(async () => page.locator('.list-name').allTextContents())
      .toEqual(['Bought Card', 'Paused Card', 'Unlisted Card'])
  })

  test('the group control keeps naming the current grouping when the dropdown grows', async ({
    page,
  }) => {
    await gotoSellBinder(page)
    const groupField = page.locator('.toolbar-select').first()
    await groupField.selectOption('cmc')
    const before = await groupField.locator('option').count()

    await enableSellMode(page)
    // Wait for the mode to actually land: `enableSellMode` returns while the
    // button is only *pressed*, which is before the deferred flip rebuilds the
    // option list this test is about. Sell mode adds exactly the two
    // `SELL_GROUP_BYS` entries (buylist price, on buylist), so assert the growth
    // rather than a literal that the next grouping to land would falsify.
    await expect(groupField.locator('option')).toHaveCount(before + 2)

    // Entering sell mode changes neither the grouping nor the control naming it.
    await expect(groupField).toHaveValue('cmc')
    await expect(page.locator('.section-divider h2')).toHaveText('2')
  })

  test('leaving sell mode swaps the buylist sort for price and drops the filter', async ({
    page,
  }) => {
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)

    const sortField = page.locator('.toolbar-sort-layer .toolbar-select').first()
    await sortField.selectOption('buylist-spread')
    const panel = await openFilterMenu(page)
    await panel.locator('#filter-buylist-price').fill('99')
    await expectVisibleCards(page, [])
    // A page filtered down to nothing drops the buylist total rather than
    // reporting $0.00 for a list that is not showing anything.
    await expect(pageStat(page, 'Buylist total')).toHaveCount(0)

    // Both controls vanish with the mode, so neither may keep acting — but the
    // sort survives as its ordinary equivalent rather than being thrown away.
    await page.locator(SELL_TOGGLE).click()
    await expectVisibleCards(page, ['Bought Card', 'Paused Card', 'Unlisted Card'])
    await expect(sortField).toHaveValue('price')
  })

  test('the buylist filter is unavailable until sell mode is on', async ({ page }) => {
    await gotoSellBinder(page)
    const panel = await openFilterMenu(page)
    // The Color group is a control: it proves the panel's groups are reachable,
    // so the two absences below mean "withheld", not "role lookup found nothing".
    await expect(panel.getByRole('group', { name: 'Color match mode' })).toHaveCount(1)
    await expect(panel.getByRole('group', { name: 'Buylist filter' })).toHaveCount(0)
    // The same prop gates the buylist price row.
    await expect(panel.locator('#filter-buylist-price')).toHaveCount(0)
  })

  test('grouping by on-buylist re-buckets the list', async ({ page }) => {
    await gotoSellBinder(page)
    await enableSellMode(page)

    const groupField = page.locator('.toolbar-select').first()
    await groupField.selectOption('on-buylist')
    await expect
      .poll(async () => page.locator('.section-divider h2').allTextContents())
      .toEqual(expect.arrayContaining(['On Buylist', 'Not on Buylist']))

    // Leaving the mode takes the grouping with it: the option disappears, so the
    // list falls back to the page's default grouping and the control says so.
    await page.locator(SELL_TOGGLE).click()
    await expect(groupField).toHaveValue('none')
    await expect(page.locator('.section-divider h2')).toHaveText('All Cards')
  })

  test('the selected total shows without sell mode; the sell value needs it', async ({ page }) => {
    await gotoSellBinder(page)
    await selectCard(page, CARD_INDEX['Bought Card'])

    const stats = page.locator('.page-stats')
    await expect(stats).toContainText('Selected: $10.00')
    await expect(stats).not.toContainText('Sell value')

    await enableSellMode(page)
    // Two copies wanted, one selected: the whole selection is sellable, so this
    // stat carries no shortfall note — while the buylist total beside it does,
    // for the rest of the page. That divergence is what pins the sell value to
    // the selection rather than to the page.
    await expect(pageStat(page, 'Sell value')).toHaveText('· Sell value: $4.00')
    await expect(pageStat(page, 'Buylist total')).toContainText('(2 cards not on buylist)')
  })

  test('the buylist total prices the whole list, and follows the filter', async ({ page }) => {
    await gotoSellBinder(page)
    await switchToListView(page)

    const stats = page.locator('.page-stats')
    await expect(stats).not.toContainText('Buylist total')

    await enableSellMode(page)
    // Nothing selected: unlike the sell value, this figure is about the page.
    // One $4 offer among three cards, so the shortfall note covers the rest.
    await expect(stats).toContainText('Buylist total: $4.00 (2 cards not on buylist)')

    // The stat prices what the filter leaves on screen — the same cards the
    // header's cart export ships — not the whole list behind it.
    const panel = await openFilterMenu(page)
    await buylistChip(panel, 'Not on buylist').click()
    await expectVisibleCards(page, ['Paused Card', 'Unlisted Card'])
    await expect(stats).toContainText('Buylist total: $0.00 (2 cards not on buylist)')
  })

  test('the sell value names the copies the buyer will not take', async ({ page }) => {
    await gotoSellBinder(page)
    await enableSellMode(page)
    await selectCard(page, CARD_INDEX['Bought Card'])
    await selectCard(page, CARD_INDEX['Paused Card'])
    await selectCard(page, CARD_INDEX['Unlisted Card'])

    // The paused card and the unstocked one both produce nothing. Scoped to the
    // stat: the buylist total on the same line carries an identical note here,
    // so a line-wide match would survive this stat losing its own.
    await expect(pageStat(page, 'Sell value')).toHaveText(
      '· Sell value: $4.00 (2 cards not on buylist)',
    )
  })

  test('the cart export is offered only in sell mode', async ({ page }) => {
    await gotoSellBinder(page)

    const copyButton = page.locator('.export-menu-control').first().locator('button')
    await copyButton.click()
    await expect(page.locator('.selection-menu-item', { hasText: 'cart' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await enableSellMode(page)
    await copyButton.click()
    await expect(
      page.locator('.selection-menu-item', { hasText: 'Card Kingdom cart (.csv)' }),
    ).toBeVisible()
  })

  test.describe('cart warnings', () => {
    // A warning describes a file that reached the clipboard, so it shows only
    // after a copy that succeeded.
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

    test.beforeEach(async ({ page }) => {
      // The bought card is an etched foil here, which CK's cart CSV cannot mark.
      await mockPublicSiteCollectionForSell(page, {
        etched: true,
        locales: [localeTag('en'), PSEUDO_LOCALE],
      })
      await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
      await gotoSellBinder(page)
      await markPage(page)
      await enableSellMode(page)
    })

    test('a cart export’s warning relabels in place when the language switches', async ({
      page,
    }) => {
      await page.locator('.export-menu-control').first().locator('button').click()
      await page.locator('.selection-menu-item', { hasText: 'Card Kingdom cart (.csv)' }).click()
      const warning = page.locator('.export-warnings p')
      await expectPseudo(warning, false)
      await expect(warning).toContainText('Bought Card')

      // The warning is held as a message, not as the English it first rendered:
      // switching relabels the one already on screen, with no re-export.
      await pickLanguage(page, PSEUDO_LOCALE)
      await expectPseudo(warning, true)
      // The buyer's own title is data, never translated.
      await expect(warning).toContainText('Bought Card')
      await expectNotReloaded(page)
    })

    test('a selection’s cart copy warns, relabels, and is cleared by a plain copy', async ({
      page,
    }) => {
      await selectCard(page, CARD_INDEX['Bought Card'])
      // Before the menu opens: the click on ⚙ would close it.
      await revealLanguageSelect(page)
      const panel = await openSelectionMenu(page)
      await panel.locator('.selection-menu-item', { hasText: 'Copy Card Kingdom cart CSV' }).click()
      const warning = panel.locator('.selection-menu-warning')
      await expect(warning).toHaveCount(1)
      await expectPseudo(warning, false)
      await expect(warning).toContainText('Bought Card')

      await languageSelect(page).selectOption(PSEUDO_LOCALE)
      await expectPseudo(warning, true)
      await expect(warning).toContainText('Bought Card')
      await expectNotReloaded(page)

      // Another format replaces the cart on the clipboard, so its warning goes —
      // with the menu still open, so the warning is gone rather than unmounted.
      await languageSelect(page).selectOption('en')
      await panel.locator('.selection-menu-item', { hasText: 'Copy as Text' }).click()
      await expect(panel).toBeVisible()
      await expect(warning).toHaveCount(0)
    })

    test('the Selected Cards dialog forgets a cart copy’s warning once closed', async ({
      page,
    }) => {
      await selectCard(page, CARD_INDEX['Bought Card'])
      const modal = page.locator('.selection-modal')
      const openModal = async () => {
        const panel = await openSelectionMenu(page)
        await panel.locator('.selection-menu-item', { hasText: 'View selected cards' }).click()
        await expect(modal).toBeVisible()
      }

      await openModal()
      await modal.locator('button', { hasText: 'Copy Card Kingdom cart CSV' }).click()
      const warning = modal.locator('.selection-menu-warning')
      await expect(warning).toContainText('Bought Card')

      await modal.locator('.selection-modal-close').click()
      await expect(modal).toBeHidden()
      await openModal()
      await expect(warning).toHaveCount(0)
    })

    test('the Selected Cards dialog forgets a cart copy’s warning when the selection empties under it', async ({
      page,
    }) => {
      await selectCard(page, CARD_INDEX['Bought Card'])
      const modal = page.locator('.selection-modal')
      const openModal = async () => {
        const panel = await openSelectionMenu(page)
        await panel.locator('.selection-menu-item', { hasText: 'View selected cards' }).click()
        await expect(modal).toBeVisible()
      }

      await openModal()
      await modal.locator('button', { hasText: 'Copy Card Kingdom cart CSV' }).click()
      const warning = modal.locator('.selection-menu-warning')
      await expect(warning).toContainText('Bought Card')

      // Removing the only card empties the selection, and the store closes the
      // dialog itself: no close button, Escape or backdrop click is involved.
      await modal.locator('.selection-modal-row-remove').click()
      await expect(modal).toBeHidden()

      await selectCard(page, CARD_INDEX['Bought Card'])
      await openModal()
      await expect(warning).toHaveCount(0)
    })
  })

  test('a list built without a buylist explains itself instead of showing no prices', async ({
    page,
  }) => {
    // Sell mode on with no buyer feed to quote against: the build still stamps
    // `sellMode: true`, so the toggle is offered — and every card would read as
    // "not on the buylist", indistinguishable from a genuine decline, without
    // the notice.
    // Re-registered, so the later route wins and the watch this test asserts on
    // is the live one.
    buylistApi = await mockPublicSiteCollectionForSell(page, { baked: false })
    await gotoSellBinder(page)
    await switchToListView(page)
    await enableSellMode(page)

    await expect(page.locator('.page-stats-warning')).toContainText(
      'this list was built without buylist data',
    )
    await expect(page.locator('.list-buylist-price')).toHaveCount(0)
    // Still no round trip: a static host has nothing to answer with either way.
    expect(buylistApi.requests).toEqual([])
  })

  test('sell-mode state survives a reload through the URL', async ({ page }) => {
    await gotoSellBinder(page)
    await enableSellMode(page)
    const panel = await openFilterMenu(page)
    await buylistChip(panel, 'On buylist').click()

    await expect
      .poll(() => {
        const params = new URLSearchParams(urlHash(page).split('?')[1] ?? '')
        return {
          sell: params.get('sell'),
          buyer: params.get('buyer'),
          buylist: params.get('buylist'),
        }
      })
      .toEqual({ sell: '1', buyer: 'cardkingdom', buylist: 'on' })

    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await switchToListView(page)
    await expectVisibleCards(page, ['Bought Card'])
  })

  test('a shared sell link opens in sell mode and stays there across navigation', async ({
    page,
  }) => {
    await gotoList(page, '#/collection/sell-binder?sell=1')
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')

    // Away to the index, and back by a link that names no sell mode.
    await page.evaluate(() => {
      window.location.hash = '#/collections'
    })
    await expect(page.locator('h1.section-title')).toHaveText('My Collections')
    await page.evaluate(() => {
      window.location.hash = '#/collection/sell-binder'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Sell Binder')
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => urlHash(page)).toContain('sell=1')
  })

  test('Search Results offers sell mode', async ({ page }) => {
    await gotoSellBinder(page)
    await enableSellMode(page)
    await viewAsSearchResults(page, 'Bought Card', 1)
    await switchToListView(page)

    // The mode turned on on the binder is offered, and in force, here too.
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.list-buylist-price')).toHaveText('Buy $4.00')
    await expect(pageStat(page, 'Buylist total')).toHaveCount(1)
    // The buylist filters come with it.
    const panel = await openFilterMenu(page)
    await expect(buylistChip(panel, 'On buylist')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()

    await page.locator(SELL_TOGGLE).click()
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.list-buylist-price')).toHaveCount(0)
    await expect(pageStat(page, 'Buylist total')).toHaveCount(0)
  })
})
