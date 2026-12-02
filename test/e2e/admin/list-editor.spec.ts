import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { hash, openListEditor, selectList, SELECTOR_ID } from '../helpers/editor-nav'
import { mockDeckEditorLoad, mockDeckIndex } from '../helpers/mock-admin'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { SYNTHETIC_COLLECTION_SLUG } from '../helpers/synthetic-workspace'
import { LIST_TYPES, workspaceListTypeNoun } from '../../../src/list/list-type'

test.describe('Edit Lists page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-nav-item:has-text("Edit Lists")').click()
    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
  })

  test('switching type tabs swaps the mounted editor and its selector', async ({ page }) => {
    // Decks tab is active on open; only the deck selector is mounted.
    await expect(page.locator('.list-type-tab[data-active="true"]:has-text("Decks")')).toBeVisible()
    await expect(page.locator('#deck-select')).toBeVisible()
    await expect(page.locator('#collection-select')).toHaveCount(0)

    await page.locator('.list-type-tab:has-text("Collections")').click()
    await expect(
      page.locator('.list-type-tab[data-active="true"]:has-text("Collections")'),
    ).toBeVisible()
    await expect(page.locator('#collection-select')).toBeVisible()
    await expect(page.locator('#deck-select')).toHaveCount(0)

    await page.locator('.list-type-tab:has-text("Wanted Lists")').click()
    await expect(
      page.locator('.list-type-tab[data-active="true"]:has-text("Wanted Lists")'),
    ).toBeVisible()
    await expect(page.locator('#wanted-list-select')).toBeVisible()
    await expect(page.locator('#collection-select')).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveCount(0)
  })

  test('the tab and the list follow the URL', async ({ page }) => {
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', SYNTHETIC_COLLECTION_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible({ timeout: 10_000 })

    // The placeholder selects no list: the URL names the tab alone.
    await page.locator('#collection-select').selectOption('')
    await expect.poll(() => hash(page)).toBe('#/edit/collection')
    await expect(page.locator('.card-item')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toHaveCount(0)

    await page.locator('#collection-select').selectOption(SYNTHETIC_COLLECTION_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => hash(page)).toBe(`#/edit/collection/${SYNTHETIC_COLLECTION_SLUG}`)

    // A URL naming another tab switches to it, with no list selected.
    await page.evaluate(() => {
      window.location.hash = '#/edit/deck'
    })
    await expect(page.locator('.list-type-tab[data-active="true"]:has-text("Decks")')).toBeVisible()
    await expect(page.locator('#deck-select')).toHaveValue('')
    await expect(page.locator('#collection-select')).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(0)
  })

  for (const type of LIST_TYPES) {
    test(`selecting a ${workspaceListTypeNoun(type)} loads its content into the editor`, async ({
      page,
    }) => {
      await openListEditor(page, type)
      const select = page.locator(SELECTOR_ID[type])
      await page.waitForFunction(
        (id) => (document.querySelector<HTMLSelectElement>(id)?.options.length ?? 0) > 1,
        SELECTOR_ID[type],
        { timeout: 10_000 },
      )
      const value = await select.locator('option').nth(1).getAttribute('value')
      expect(value).toBeTruthy()
      await select.selectOption(value)
      // Editor should populate with the list's cards.
      const firstCard = page.locator('.card-item').first()
      await expect(firstCard).toBeVisible({ timeout: 10_000 })
      expect((await firstCard.textContent())?.trim().length ?? 0).toBeGreaterThan(0)
    })
  }
})

test.describe('Edit Lists page — another list selected', () => {
  test.beforeEach(async ({ page }) => {
    const ring = makeMockScryfallCard({ id: 'ring', name: 'Sol Ring', set: 'c21' })
    const bolt = makeMockScryfallCard({ id: 'bolt', name: 'Lightning Bolt', set: 'lea' })
    await mockDeckEditorLoad(page, {
      slug: 'deck-a',
      name: 'Deck A',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
      printings: { 'Sol Ring': [ring] },
    })
    await mockDeckEditorLoad(page, {
      slug: 'deck-b',
      name: 'Deck B',
      cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
      printings: { 'Lightning Bolt': [bolt] },
    })
    await mockDeckIndex(page, [
      { slug: 'deck-a', name: 'Deck A' },
      { slug: 'deck-b', name: 'Deck B' },
    ])
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'deck-a')
    await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toBeVisible()
  })

  /**
   * Select deck B from the page itself. A user cannot reach the selector under
   * a modal dialog; this is what a route that changes the selection without a
   * remount does. Returns once B's tiles show.
   */
  async function selectDeckBFromThePage(page: Page): Promise<void> {
    await page.evaluate((id) => {
      const select = document.querySelector<HTMLSelectElement>(id)!
      select.value = 'deck-b'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }, SELECTOR_ID.deck)
    await expect.poll(() => hash(page)).toBe('#/edit/deck/deck-b')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
  }

  test('a dialog open on one list is closed when another list is selected', async ({ page }) => {
    await page.locator('.btn-add').click()
    const search = page.locator('.search-modal input[type="text"]')
    await expect(search).toBeVisible()

    await selectDeckBFromThePage(page)
    await expect(search).toBeHidden()
  })

  test('the shortcuts reference is closed when another list is selected', async ({ page }) => {
    await page.keyboard.press('?')
    const shortcuts = page.locator('.shortcuts-dialog')
    await expect(shortcuts).toBeVisible()

    await selectDeckBFromThePage(page)
    await expect(shortcuts).toBeHidden()
  })
})
