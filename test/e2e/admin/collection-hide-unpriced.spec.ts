import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openAdminPage, openDeckWithCards, openListEditor, selectList } from '../helpers/editor-nav'
import { holdRoute } from '../helpers/hold'
import { SYNTHETIC_DECK_SLUG } from '../helpers/synthetic-workspace'
import {
  mockAdminCollectionLoadApi,
  mockCollectionsApi,
  mockConfigApi,
} from '../helpers/mock-admin'
import { openFilterMenu } from '../helpers/filter-menu'
import { fulfillJson } from '../helpers/fulfill'
import { expectVisibleCards } from '../helpers/list-ui'
import { MOCK_COLLECTION_CARD_PRICED } from '../helpers/mock-cards'
import type { ListsResponse } from '../../../src/admin/api/lists'
import type { DeckFullLoadResult, DeckLoadSection } from '../../../src/admin/api/load-results'

test.describe('Collection Editor – Hide Unpriced', () => {
  test.beforeEach(async ({ page }) => {
    await mockCollectionsApi(page)
    await mockAdminCollectionLoadApi(page)

    await gotoAdminDashboard(page)
    await openListEditor(page, 'collection')

    // Wait for the collection selector to be populated
    await page.waitForFunction(() => (document.querySelector('select')?.options.length ?? 0) > 1, {
      timeout: 10_000,
    })

    // Select the test collection
    const select = page.locator('select#collection-select')
    await select.selectOption('test-collection')

    // Wait for card content to appear
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // Switch to list view so card names are visible as text
    await page.locator('[data-view="list"]').click()
    await page.waitForSelector('.card-list', { timeout: 10_000 })
  })

  test("the collection's front-matter description is printed above the cards", async ({ page }) => {
    // The editor is a consumer of the load body's `description`, which reaches
    // the page through the editor body — the admin half of the same blurb the
    // public site prints.
    await expect(page.locator('.list-description')).toHaveText('Everything I will trade away.')
  })

  test('unpriced cards render "N/A" in the price column, priced cards render a price', async ({
    page,
  }) => {
    const unpricedRow = page
      .locator('.card-list')
      .filter({ has: page.getByText('Unpriced Card', { exact: true }) })
    await expect(unpricedRow.locator('.list-price')).toHaveText('N/A')

    const pricedRow = page
      .locator('.card-list')
      .filter({ has: page.getByText('Priced Card', { exact: true }) })
    await expect(pricedRow.locator('.list-price')).toHaveText('$3.50')
    await expect(pricedRow.locator('.list-printing')).toHaveText('(TST:10 · NM)')
  })

  test('prices open on the configured default store and follow the header picker', async ({
    page,
  }) => {
    // MOCK_CONFIG carries defaultPriceSource: 'cardmarket' (EUR); with the config API mocked,
    // a fresh editor mount must price the row in euros instead of USD.
    await mockConfigApi(page)
    await page.reload()
    await openListEditor(page, 'collection')
    await page.waitForFunction(() => (document.querySelector('select')?.options.length ?? 0) > 1, {
      timeout: 10_000,
    })
    await page.locator('select#collection-select').selectOption('test-collection')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await page.locator('[data-view="list"]').click()
    await page.waitForSelector('.card-list', { timeout: 10_000 })

    const pricedRow = page
      .locator('.card-list')
      .filter({ has: page.getByText('Priced Card', { exact: true }) })
    await expect(pricedRow.locator('.list-price')).toHaveText('€2.75')

    // The header's store picker re-prices the open editor in place.
    const picker = page.locator('#price-store')
    await expect(picker).toHaveValue('cardmarket')
    await picker.selectOption('tcgplayer')
    await expect(pricedRow.locator('.list-price')).toHaveText('$3.50')
  })

  test('disabling Hide Unpriced restores unpriced cards', async ({ page }) => {
    await openFilterMenu(page)
    const toggle = page.getByRole('button', { name: 'Hide Unpriced' })

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    let cardNames = await page.locator('.list-name').allTextContents()
    expect(cardNames).toContain('Priced Card')
    expect(cardNames).not.toContain('Unpriced Card')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    cardNames = await page.locator('.list-name').allTextContents()
    expect(cardNames).toContain('Unpriced Card')
  })
})

/** The Priced Card line of {@link SHARE_DECK}: the collection's priced card, at the same printing. */
const SHARE_DECK_PRICED_LINE: DeckLoadSection['cards'][number] = {
  quantity: 1,
  name: 'Priced Card',
  set: 'tst',
  collectorNumber: '10',
  cardId: 1,
  effectiveLabels: [],
}

/** Deck "Share Deck": holds the collection's priced card at the same printing, and nothing else. */
const SHARE_DECK: DeckFullLoadResult = {
  success: true,
  view: 'full',
  deck: { name: 'Share Deck', sections: [{ name: 'Main', cards: [SHARE_DECK_PRICED_LINE] }] },
  cards: { 'tst:10': MOCK_COLLECTION_CARD_PRICED },
  printings: { 'Priced Card': [MOCK_COLLECTION_CARD_PRICED] },
  lowestPriceCards: {},
  lowestPriceCardsEur: {},
  lowestPriceCardsTix: {},
  symbolMap: {},
  frontMatter: {},
  slug: 'share-deck',
  contentHash: 'share-deck-hash',
  totalCount: 1,
  warnings: [],
}

/** Open the test collection's editor in list view, showing both of its cards. */
async function openCollectionListView(page: Page): Promise<void> {
  await openListEditor(page, 'collection')
  await selectList(page, 'collection', 'test-collection')
  await page.waitForSelector('[data-view]', { timeout: 15_000 })
  await page.locator('[data-view="list"]').click()
  await expectVisibleCards(page, ['Priced Card', 'Unpriced Card'])
}

/** Pick Share Deck in the "Shares Cards With" filter. */
async function pickShareDeck(page: Page): Promise<void> {
  await openFilterMenu(page)
  await page.locator('#filter-shared-with').click()
  await page
    .getByRole('listbox', { name: 'Shared list suggestions' })
    .getByRole('option', { name: 'Share Deck' })
    .click()
}

test.describe('Collection Editor – share filters', () => {
  test.beforeEach(async ({ page }) => {
    await mockCollectionsApi(page)
    await mockAdminCollectionLoadApi(page)
    const lists: ListsResponse = {
      success: true,
      lists: [
        { listType: 'collection', slug: 'test-collection', name: 'Test Collection' },
        { listType: 'deck', slug: 'share-deck', name: 'Share Deck' },
      ],
    }
    await fulfillJson(page, '**/api/lists', lists, { method: 'GET' })
    await fulfillJson(page, '**/api/deck/share-deck', SHARE_DECK, { method: 'GET' })
    await gotoAdminDashboard(page)
  })

  test('picking a list in "Shares Cards With" narrows the view to the cards it shares', async ({
    page,
  }) => {
    await openCollectionListView(page)
    await pickShareDeck(page)
    await expectVisibleCards(page, ['Priced Card'])
  })

  test('a list saved since it was last picked filters by its new contents', async ({ page }) => {
    // What a save of Share Deck that swapped its card for the collection's
    // unpriced one leaves: served from the deck's second read on.
    const saved: DeckFullLoadResult = {
      ...SHARE_DECK,
      deck: {
        name: 'Share Deck',
        sections: [
          {
            name: 'Main',
            cards: [{ quantity: 1, name: 'Unpriced Card', cardId: 2, effectiveLabels: [] }],
          },
        ],
      },
    }
    let reads = 0
    await fulfillJson(
      page,
      '**/api/deck/share-deck',
      () => {
        reads += 1
        return reads > 1 ? saved : SHARE_DECK
      },
      { method: 'GET' },
    )

    await openCollectionListView(page)
    await pickShareDeck(page)
    await expectVisibleCards(page, ['Priced Card'])

    // Leave the editor through the sidebar and come back: the page is built again.
    await openAdminPage(page, 'Dashboard')
    await expect(page.locator('#collection-select')).toHaveCount(0)
    await openCollectionListView(page)
    await pickShareDeck(page)
    await expectVisibleCards(page, ['Unpriced Card'])
    expect(reads).toBe(2)
  })
})

test.describe('Collection Editor – a config re-read in flight', () => {
  test('an editor opened while /api/config is re-read renders its prices without waiting', async ({
    page,
  }) => {
    // MOCK_CONFIG opens on Cardmarket.
    await mockConfigApi(page)
    await mockCollectionsApi(page)
    await mockAdminCollectionLoadApi(page)
    await gotoAdminDashboard(page)

    // Every navigation re-reads the config; this one stays out.
    const config = await holdRoute(page, '**/api/config', { method: 'GET' })
    await openDeckWithCards(page, SYNTHETIC_DECK_SLUG)
    await config.arrived
    await page.locator('.list-type-tab:has-text("Collections")').click()
    await selectList(page, 'collection', 'test-collection')
    await page.locator('[data-view="list"]').click()
    const pricedRow = page
      .locator('.card-list')
      .filter({ has: page.getByText('Priced Card', { exact: true }) })
    await expect(pricedRow.locator('.list-price')).toHaveText('€2.75')
    expect(config.requests()).toBeGreaterThan(0)

    const answered = page.waitForResponse((r) => r.url().includes('/api/config'))
    config.release()
    await (await answered).finished()
  })
})
