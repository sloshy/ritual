import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import {
  makeCollectionDetail,
  makeCollectionSummary,
  makeSiteIndex,
  mockPublicSiteCollection,
} from '../helpers/mock-public-site'
import { openFilterMenu } from '../helpers/filter-menu'
import { fulfillJson } from '../helpers/fulfill'
import { enterEditMode, groupSelect, openCardMenu } from '../helpers/list-ui'
import { makeMockScryfallCard } from '../helpers/mock-cards'

test.describe('Collection Toolbar – Hide Unpriced', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollection(page)
    await page.goto('#/collection/test-collection')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    // Switch to list view so card names are visible as text
    await page.locator('[data-view="list"]').click()
    await page.waitForSelector('.card-list', { timeout: 10_000 })
  })

  test('Hide Unpriced hides unpriced cards and restores them when disabled', async ({ page }) => {
    // Both priced and unpriced cards are visible by default.
    let cardNames = await page.locator('.list-name').allTextContents()
    expect(cardNames).toContain('Priced Card')
    expect(cardNames).toContain('Unpriced Card')

    // Enabling the toggle removes unpriced cards and keeps priced ones.
    await openFilterMenu(page)
    const toggle = page.getByRole('button', { name: 'Hide Unpriced' })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    cardNames = await page.locator('.list-name').allTextContents()
    expect(cardNames).toContain('Priced Card')
    expect(cardNames).not.toContain('Unpriced Card')

    // Disabling restores the unpriced cards.
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    cardNames = await page.locator('.list-name').allTextContents()
    expect(cardNames).toContain('Unpriced Card')
  })
})

/** A collection of three cards over two sections: Card C alone in Trades. */
async function mockTwoSectionBinder(page: Page): Promise<void> {
  const names = ['Card A', 'Card B', 'Card C']
  const cards = names.map((name, i) =>
    makeMockScryfallCard({
      id: `binder-${i + 1}`,
      name,
      set: 'tst',
      collector_number: String(i + 1),
      prices: { usd: '1.00' },
    }),
  )
  await fulfillJson(
    page,
    '**/index.json',
    makeSiteIndex({
      collections: [makeCollectionSummary({ slug: 'binder', name: 'Binder', cardCount: 3 })],
    }),
  )
  await fulfillJson(
    page,
    '**/collections/binder.json',
    makeCollectionDetail({
      name: 'Binder',
      sectionOrder: ['Main', 'Trades'],
      entries: cards.map((card, i) => ({
        name: card.name,
        set: 'tst',
        collectorNumber: card.collector_number,
        finish: 'nonfoil',
        condition: 'NM',
        price: 1,
        fileOrder: i,
        section: i === 2 ? 'Trades' : 'Main',
        cardId: i + 1,
      })),
      cards: Object.fromEntries(cards.map((card) => [`tst:${card.collector_number}`, card])),
      printings: Object.fromEntries(cards.map((card) => [card.name, [card]])),
    }),
  )
}

/** Move a tile's card to another section through its card menu. */
async function moveToSection(page: Page, cardName: string, section: string): Promise<void> {
  const menu = await openCardMenu(page, page.locator(`.card-item[data-name="${cardName}"]`))
  await menu.locator('.card-context-menu-item', { hasText: 'Move to section' }).click()
  await page.locator('.move-picker-item', { hasText: section }).click()
}

test.describe('Collection Toolbar – Group menu', () => {
  test('the Group menu follows a list that loses its second section', async ({ page }) => {
    await mockTwoSectionBinder(page)
    const headings = page.locator('.section-divider h2')
    await enterEditMode(page, '#/collection/binder')
    await expect(groupSelect(page)).toHaveValue('section')
    await expect(headings).toHaveText(['Main', 'Trades'])

    await moveToSection(page, 'card c', 'Main')
    await page.locator('.btn-sections').click()
    await page
      .locator('.section-manager-row', { hasText: 'Trades' })
      .locator('.section-manager-delete')
      .click()
    await expect(page.locator('.section-manager-row', { hasText: 'Trades' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.section-manager-input')).toBeHidden()

    // One section left: the cards are ungrouped, and the menu says so.
    await expect(groupSelect(page)).toHaveValue('none')
    await expect(headings).toHaveText(['All Cards'])

    // A second section again: the stored section grouping is offered, and in force.
    await page.locator('.btn-sections').click()
    await page.locator('.section-manager-input').fill('Spares')
    await page.locator('.section-manager-add-btn').click()
    await expect(page.locator('.section-manager-row', { hasText: 'Spares' })).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.section-manager-input')).toBeHidden()
    await moveToSection(page, 'card c', 'Spares')

    await expect(groupSelect(page)).toHaveValue('section')
    await expect(headings).toHaveText(['Main', 'Spares'])
  })
})
