import { test, expect } from '../helpers/test'
import type { DeckFullLoadResult } from '../../../src/admin/api/load-results'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { disableSearchDebounce } from '../helpers/search-modal'

const FOIL_BOLT = makeMockScryfallCard({
  id: 'bolt-foil',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  oracle_text: 'Lightning Bolt deals 3 damage to any target.',
  prices: { usd: '1.00', usd_foil: '5.00', eur: '0.80' },
  finishes: ['nonfoil', 'foil'],
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
  color_identity: ['R'],
})

const FOIL_BOLT_FDN = {
  ...FOIL_BOLT,
  id: 'bolt-fdn',
  set: 'fdn',
  set_name: 'Foundations',
  collector_number: '125',
}

test.describe('Admin Editor — Add Card Defaults', () => {
  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)

    // Clear any previously persisted defaults so each test starts fresh.
    // Note: this runs once on the already-loaded admin page rather than via
    // addInitScript — addInitScript would re-fire on page.reload() and wipe
    // the value the persistence test just set.
    await page.evaluate(() => {
      window.localStorage.removeItem('ritual:admin:defaults:deck')
      window.localStorage.removeItem('ritual:admin:defaults:collection')
      window.localStorage.removeItem('ritual:admin:defaults:wanted')
    })

    await fulfillJson(
      page,
      '**/api/decks',
      { decks: [{ slug: 'test-defaults-deck', name: 'Defaults Deck' }] },
      { method: 'GET' },
    )

    await fulfillJson(page, '**/api/deck/test-defaults-deck', {
      success: true,
      view: 'full',
      slug: 'test-defaults-deck',
      totalCount: 1,
      warnings: [],
      deck: {
        name: 'Defaults Deck',
        sections: [
          {
            name: 'Main',
            cards: [
              {
                quantity: 1,
                name: 'Lightning Bolt',
                set: 'lea',
                collectorNumber: '161',
                effectiveLabels: [],
              },
            ],
          },
        ],
      },
      cards: { 'Lightning Bolt': FOIL_BOLT },
      printings: { 'Lightning Bolt': [FOIL_BOLT, FOIL_BOLT_FDN] },
      lowestPriceCards: { 'Lightning Bolt': FOIL_BOLT },
      lowestPriceCardsEur: { 'Lightning Bolt': FOIL_BOLT },
      lowestPriceCardsTix: {},
      symbolMap: {},
      frontMatter: {},
      contentHash: 'test-defaults-deck-hash',
    } satisfies DeckFullLoadResult)

    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Lightning Bolt'] })

    await fulfillJson(page, '**/api/card-printings*', {
      success: true,
      printings: [FOIL_BOLT, FOIL_BOLT_FDN],
    })

    await fulfillJson(page, '**/api/card-price*', {
      success: true,
      printings: [FOIL_BOLT],
      representative: FOIL_BOLT,
      lowestPriceCard: FOIL_BOLT,
      lowestPriceCardEur: FOIL_BOLT,
      lowestPriceCardTix: null,
    })

    await openListEditor(page, 'deck')

    const select = page.locator('.deck-selector')
    await select.waitFor({ state: 'visible' })
    await page.waitForFunction(
      () => (document.querySelector('.deck-selector')?.children.length ?? 0) > 1,
      { timeout: 10_000 },
    )
    await select.selectOption('test-defaults-deck')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('defaults toggle is visible and collapsed by default with no defaults set', async ({
    page,
  }) => {
    const toggle = page.locator('.btn-defaults')
    await expect(toggle).toBeVisible()
    await expect(toggle).toContainText('Add Card Defaults')
    // No defaults active → no active indicator dot, and the panel stays collapsed.
    await expect(toggle.locator('.btn-defaults-dot')).toHaveCount(0)
    await expect(page.locator('.editor-action-defaults')).toHaveCount(0)
  })

  test('default finish auto-skips finish/condition step on foil-capable printing', async ({
    page,
  }) => {
    // Expand the defaults panel and pick foil. The regex form keeps the match
    // case-sensitive so it does not also match "Nonfoil".
    await page.locator('.btn-defaults').click()
    const foilOption = page.locator('.editor-defaults-option', { hasText: /Foil/ })
    await foilOption.click()
    await expect(foilOption).toHaveClass(/editor-defaults-option--selected/)

    // Open the search modal and pick Lightning Bolt
    await page.locator('.btn-add').click()
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Lightning')
    const result = page.locator('.search-result-item', { hasText: 'Lightning Bolt' })
    await expect(result).toBeVisible({ timeout: 5_000 })
    await result.click()

    // Should be on printing step (modal still open)
    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing')

    // Pick the LEA printing — defaults.finish=foil applies, so the finish/condition
    // step is auto-skipped and the modal closes immediately. Use the backdrop
    // selector since `.search-modal` is also used as a styling hook on the
    // always-mounted ChangesDialog <dialog>.
    await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
    await expect(page.locator('.search-modal-backdrop')).toHaveCount(0, { timeout: 5_000 })

    // A new pending change should appear.
    await expect(page.locator('.changes-badge')).toBeVisible()
  })

  test('default set code narrows printing grid and auto-picks single match', async ({ page }) => {
    // Expand defaults and enter "FDN"
    await page.locator('.btn-defaults').click()
    const setsInput = page.locator('#defaults-sets')
    await setsInput.fill('FDN')
    await setsInput.press('Enter')

    // Adding Lightning Bolt should auto-skip the printing step (only FDN matches)
    // and proceed straight to finish-condition because finish isn't defaulted.
    await page.locator('.btn-add').click()
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Lightning')
    const result = page.locator('.search-result-item', { hasText: 'Lightning Bolt' })
    await expect(result).toBeVisible({ timeout: 5_000 })
    await result.click()

    // Should land on the finish-condition step for the FDN printing — its set is FDN.
    await expect(page.locator('.modal-heading-flex')).toContainText('FDN', { timeout: 5_000 })
  })

  test('a finish picked while the sets field holds uncommitted text keeps that text', async ({
    page,
  }) => {
    await page.locator('.btn-defaults').click()
    const setsInput = page.locator('#defaults-sets')
    await setsInput.fill('FDN')
    // Dispatched rather than clicked, so the sets field never blurs and its text
    // is still an uncommitted draft when the finish default changes.
    const foilRadio = page.locator('.editor-defaults-option', { hasText: /Foil/ }).locator('input')
    await foilRadio.dispatchEvent('click')
    await expect(page.locator('.editor-defaults-option', { hasText: /Foil/ })).toHaveClass(
      /editor-defaults-option--selected/,
    )
    await expect(setsInput).toHaveValue('FDN')
  })

  test('defaults persist across reload via localStorage', async ({ page }) => {
    await page.locator('.btn-defaults').click()
    const foilOption = page.locator('.editor-defaults-option', { hasText: /Foil/ })
    await foilOption.click()

    // Reload and revisit the deck editor — defaults should persist. The action
    // bar (which now hosts the defaults toggle) only renders once a list is
    // loaded, so re-select the deck after the in-memory page state resets.
    await page.reload()
    await openListEditor(page, 'deck')
    const select = page.locator('.deck-selector')
    await select.waitFor({ state: 'visible' })
    await page.waitForFunction(
      () => (document.querySelector('.deck-selector')?.children.length ?? 0) > 1,
      { timeout: 10_000 },
    )
    await select.selectOption('test-defaults-deck')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

    // Active defaults surface as a dot on the collapsed toggle; expand it and
    // confirm the Foil radio is still selected. The regex form keeps the match
    // case-sensitive so it does not also match "Nonfoil".
    const toggle = page.locator('.btn-defaults')
    await expect(toggle.locator('.btn-defaults-dot')).toBeVisible()
    await toggle.click()
    await expect(page.locator('.editor-defaults-option', { hasText: /Foil/ })).toHaveClass(
      /editor-defaults-option--selected/,
    )
  })
})
