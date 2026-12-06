import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard, withImage } from '../helpers/mock-cards'
import { disableSearchDebounce } from '../helpers/search-modal'
import { captureListSaves } from '../helpers/mock-admin'
import type { ChangeInput } from '../../../src/changes/change-event'
import type { WantedFullLoadResult } from '../../../src/admin/api/load-results'

/** Two printings of one card at clearly different prices, so a tile names which it renders. */
const LEA_BOLT = makeMockScryfallCard({
  id: 'bolt-lea',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  prices: { usd: '1.00' },
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
})
const M10_BOLT = makeMockScryfallCard({
  id: 'bolt-m10',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  prices: { usd: '2.50' },
  set: 'm10',
  set_name: 'Magic 2010',
  collector_number: '146',
})

test.describe('Wanted List Editor — adding a pinned copy of a card already listed', () => {
  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)

    await fulfillJson(
      page,
      '**/api/wanted',
      { wantedLists: [{ slug: 'test-pinned-add', name: 'Pinned Add' }] },
      { method: 'GET' },
    )

    await fulfillJson<WantedFullLoadResult>(page, '**/api/wanted/test-pinned-add', {
      success: true,
      view: 'full',
      slug: 'test-pinned-add',
      totalCount: 1,
      contentHash: 'hash-1',
      // Pins no printing, so it renders the by-name representative (LEA).
      entries: [{ name: 'Lightning Bolt', cardId: 1 }],
      sectionOrder: [],
      // Only the representative is keyed by name: M10 is not in the map yet, which
      // is exactly the state the added copy has to repair.
      cards: { 'Lightning Bolt': LEA_BOLT, 'lea:161': LEA_BOLT },
      printings: { 'Lightning Bolt': [LEA_BOLT, M10_BOLT] },
      symbolMap: {},
      warnings: [],
    })

    await fulfillJson(page, '**/api/autocomplete*', {
      success: true,
      names: ['Lightning Bolt'],
    })
    await fulfillJson(page, '**/api/card-printings*', {
      success: true,
      printings: [LEA_BOLT, M10_BOLT],
    })

    await openListEditor(page, 'wanted')
    await selectList(page, 'wanted', 'test-pinned-add')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('the new copy renders its own printing, not the representative', async ({ page }) => {
    // The heading names the list by its display name, not its slug.
    await expect(page.locator('.page-title')).toHaveText('Pinned Add')

    const tiles = page.locator('.card-item').filter({ hasText: 'Lightning Bolt' })
    await expect(tiles).toHaveCount(1)
    await expect(tiles.first()).toContainText('1.00')

    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Lightning Bolt')
    await page.locator('.search-result-item', { hasText: 'Lightning Bolt' }).first().click()
    // Nonfoil-only, so picking it auto-resolves the finish step and commits.
    await page.locator('.printing-select-card', { hasText: 'M10' }).click()

    // The added entry pins M10, so its tile prices off M10 — the entry that still
    // pins nothing keeps the representative. A tile whose lookup key just flipped
    // from the name to `m10:146` has to notice the key arriving.
    await expect(tiles).toHaveCount(2)
    await expect(tiles.filter({ hasText: '2.50' })).toHaveCount(1)
    await expect(tiles.filter({ hasText: '1.00' })).toHaveCount(1)
  })
})

test.describe('Wanted List Editor — an empty list', () => {
  test('offers Add card; the first card is added with it and saved', async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/wanted',
      { wantedLists: [{ slug: 'empty-wants', name: 'Empty Wants' }] },
      { method: 'GET' },
    )
    await fulfillJson<WantedFullLoadResult>(page, '**/api/wanted/empty-wants', {
      success: true,
      view: 'full',
      slug: 'empty-wants',
      totalCount: 0,
      contentHash: 'hash-1',
      entries: [],
      sectionOrder: [],
      cards: {},
      printings: {},
      symbolMap: {},
      warnings: [],
    })
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Lightning Bolt'] })
    await fulfillJson(page, '**/api/card-printings*', { success: true, printings: [LEA_BOLT] })
    const saves = await captureListSaves<ChangeInput>(page, 'wanted', 'empty-wants')

    await openListEditor(page, 'wanted')
    await selectList(page, 'wanted', 'empty-wants')

    await page.locator('.btn-add').click()
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('Lightning Bolt')
    await page.locator('.search-result-item', { hasText: 'Lightning Bolt' }).first().click()
    // Nonfoil-only, so picking the printing commits the add.
    await page.locator('.printing-select-card', { hasText: 'LEA' }).click()

    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]!.changes).toMatchObject([
      { action: 'add', cardName: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
    ])
  })
})

test.describe('Wanted List Editor — the load body as the route sends it', () => {
  // The entries of `GET /api/wanted/:slug` are the parsed lines: no entry
  // carries a file position or a price. Typed as the route's own result, so
  // the mock cannot send a field that result does not declare.
  const bolt = withImage(
    makeMockScryfallCard({
      id: 'bolt-lea',
      name: 'Lightning Bolt',
      cmc: 1,
      type_line: 'Instant',
      prices: { usd: '2.00', usd_foil: '9.00' },
      finishes: ['nonfoil', 'foil'],
      set: 'lea',
      set_name: 'Limited Edition Alpha',
      collector_number: '161',
    }),
  )
  const body: WantedFullLoadResult = {
    success: true,
    view: 'full',
    slug: 'twin-wants',
    contentHash: 'hash-1',
    entries: [
      { name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1, section: 'Main' },
      {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        finish: 'foil',
        cardId: 2,
        section: 'Main',
      },
    ],
    sectionOrder: ['Main'],
    cards: { 'lea:161': bolt, 'Lightning Bolt': bolt },
    printings: { 'Lightning Bolt': [bolt] },
    symbolMap: {},
    totalCount: 2,
    warnings: [],
  }
  const tile = (page: Page, cardId: number) => page.locator(`.card-item[data-card-id="${cardId}"]`)

  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/wanted',
      { wantedLists: [{ slug: 'twin-wants', name: 'Twin Wants' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/wanted/twin-wants', body, { method: 'GET' })
    await openListEditor(page, 'wanted')
    await selectList(page, 'wanted', 'twin-wants')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('a pinned line with no finish token says it wants any finish', async ({ page }) => {
    await tile(page, 1).locator('img').first().click()
    const details = page.locator('.card-modal-details')
    await expect(details).toContainText('any finish')
    await page.keyboard.press('Escape')
    await expect(details).toHaveCount(0)
    // The foil copy names its finish instead.
    await tile(page, 2).locator('img').first().click()
    await expect(details).toContainText('Foil')
    await expect(details).not.toContainText('any finish')
  })
})
