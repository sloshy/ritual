import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import { enterEditMode, gotoList, openSelectionMenu, selectCard } from '../helpers/list-ui'
import {
  makeCollectionSummary,
  makeCollectionDetail,
  makeSiteIndex,
  makeWantedDetail,
  makeWantedListSummary,
  mockPublicSiteCollection,
  mockPublicSiteCollectionWithDuplicates,
  mockPublicSiteWantedList,
} from '../helpers/mock-public-site'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'

/**
 * The public collection and wanted-list editors share the flat-list editor with
 * the deck editor, so these cover the shared edit/toggle/discard/export flow for
 * the two flat list types.
 */

async function enterEditAndRemoveOne(page: Page): Promise<void> {
  await enterEditMode(page)
  const firstCard = page.locator('.card-item').first()
  await firstCard.hover()
  await firstCard.locator('.edit-btn-decrement').click()
  await expect(page.locator('.changes-badge')).toHaveText('1')
}

test.describe('Public collection editor', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollection(page)
    await gotoList(page, '#/collection/test-collection')
  })

  test('edits, preserves edits across the original/edited toggle, and exports', async ({
    page,
  }) => {
    await enterEditAndRemoveOne(page)

    // Toggling to Original hides the editor; toggling back preserves the edit.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Original' }).click()
    await expect(page.locator('.btn-add')).toHaveCount(0)
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Edited' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Export panel offers the change-list JSON plus the .md and .csv files.
    await page.locator('.edit-banner .btn-export').click()
    await expect(page.locator('.export-panel')).toContainText('1 change')
    await expect(page.locator('.export-panel button', { hasText: 'Download CSV' })).toBeEnabled()
    await expect(
      page.locator('.export-panel button', { hasText: 'updated collection' }),
    ).toBeEnabled()
  })

  test('"Remove a copy" stays hidden for single copies even with grouping on', async ({ page }) => {
    await enterEditMode(page)

    // Ungrouped: each tile is one copy, so only whole-entry removal is offered.
    const groupToggle = page.locator('.toolbar-toggle', { hasText: 'Group Duplicates' })
    await expect(groupToggle).toHaveAttribute('aria-pressed', 'false')
    await selectCard(page, 0)
    let panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Add a copy' })).toBeVisible()
    await expect(panel.locator('.selection-menu-item', { hasText: 'Remove a copy' })).toHaveCount(0)
    await expect(
      panel.locator('.selection-menu-item', { hasText: 'Remove from list' }),
    ).toBeVisible()
    await panel.locator('.selection-menu-item', { hasText: 'Clear selection' }).click()
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)

    // This collection has no duplicate entries, so turning on "Group Duplicates" still
    // leaves every tile a single copy — "Remove a copy" remains hidden. The gate is the
    // actual group size, not the toggle.
    await groupToggle.click()
    await selectCard(page, 0)
    panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Remove a copy' })).toHaveCount(0)
  })
})

test.describe('Public collection editor — duplicate grouping', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionWithDuplicates(page)
    await gotoList(page, '#/collection/dup-collection')
  })

  test('"Remove a copy" appears once duplicates merge into a quantity group', async ({ page }) => {
    await enterEditMode(page)

    // Ungrouped: the two copies are separate single-copy tiles, so no per-copy decrement.
    await selectCard(page, 0)
    let panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Remove a copy' })).toHaveCount(0)
    await panel.locator('.selection-menu-item', { hasText: 'Clear selection' }).click()
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)

    // Grouping the two identical copies makes one quantity-2 tile, so "Remove a copy"
    // (decrement to one) becomes a distinct, meaningful action.
    await page.locator('.toolbar-toggle', { hasText: 'Group Duplicates' }).click()
    await selectCard(page, 0)
    panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Remove a copy' })).toBeVisible()
  })
})

test.describe('Public wanted-list editor', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteWantedList(page)
    await gotoList(page, '#/wanted/test-wanted-list')
  })

  test('edits a local copy and exports a change list', async ({ page }) => {
    await enterEditAndRemoveOne(page)

    // The wanted page's selection menu is wired to the editor: it offers the
    // "Add a copy" edit action while a card is selected.
    await selectCard(page, 0)
    const panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Add a copy' })).toBeVisible()
    await panel.locator('.selection-menu-item', { hasText: 'Clear selection' }).click()
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)

    await page.locator('.edit-banner .btn-export').click()
    await expect(page.locator('.export-panel')).toContainText('1 change')
    await expect(
      page.locator('.export-panel button', { hasText: 'Download change list' }),
    ).toBeEnabled()
    await expect(
      page.locator('.export-panel button', { hasText: 'updated wanted list' }),
    ).toBeEnabled()
  })

  test('"Set as Foil" is disabled while a name-only card is selected', async ({ page }) => {
    await enterEditMode(page)

    const selectByName = async (name: string): Promise<void> => {
      const tile = page.locator(`.card-item[data-name="${name}"]`)
      await tile.locator('.card-binder').hover()
      await tile.locator('.card-select-checkbox').click()
    }

    // Selecting a card closes the open panel, so each state gets a fresh open.
    const row = (label: string) =>
      page.locator('.selection-menu-panel .selection-menu-item', { hasText: label })
    const openMenu = async (): Promise<void> => void (await openSelectionMenu(page))

    // A finish belongs to a printing, and this entry pins none.
    await selectByName('lightning bolt')
    await openMenu()
    await expect(row('Set as Foil')).toBeDisabled()

    // A forced click on the dead row records nothing: the onClick guard, not the
    // attribute, is what makes it inert.
    await row('Set as Foil').click({ force: true })
    await expect(page.locator('.changes-badge')).toHaveCount(0)

    // Clearing the token stays available on the same card — it asserts nothing
    // about a printing. (That it really clears one is pinned where a name-only
    // card actually carries a foil token: the admin set-foil spec's Shock case.
    // Here the entry is already nonfoil, so the action consolidates to a no-op.)
    await expect(row('Set as Nonfoil')).toBeEnabled()

    // Sol Ring pins C19:221, but a pinned card in the selection does not license
    // the still-selected name-only one beside it — the gate is per-card, not
    // "any card will do".
    await selectByName('sol ring')
    await openMenu()
    await expect(row('Set as Foil')).toBeDisabled()

    // On its own, Sol Ring can be foiled.
    await selectByName('lightning bolt')
    await openMenu()
    await expect(row('Set as Foil')).toBeEnabled()
  })

  test('the printing row reads "Set Printing" only for a name-only entry', async ({ page }) => {
    await enterEditMode(page)

    // Name-only entries are the normal case on a wanted list, so this editor is
    // where the alternate label actually shows up.
    const menu = page.locator('.card-context-menu')
    const openMenu = async (name: string): Promise<void> => {
      const tile = page.locator(`.card-item[data-name="${name}"]`)
      await tile.hover()
      await tile.locator('.edit-btn-context').click()
      await expect(menu).toBeVisible()
    }

    await openMenu('lightning bolt')
    await expect(menu.locator('.card-context-menu-item', { hasText: 'Set Printing' })).toBeVisible()
    await expect(
      menu.locator('.card-context-menu-item', { hasText: 'Change Printing' }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Sol Ring pins C19:221, so the same row reads "Change Printing".
    await openMenu('sol ring')
    await expect(
      menu.locator('.card-context-menu-item', { hasText: 'Change Printing' }),
    ).toBeVisible()
    await expect(menu.locator('.card-context-menu-item', { hasText: 'Set Printing' })).toHaveCount(
      0,
    )
  })
})

test.describe('Public editor — the session memory', () => {
  const tiles = (page: Page) => page.locator('.card-item')

  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollection(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        collections: [makeCollectionSummary()],
        wantedLists: [makeWantedListSummary({ slug: 'other-wants', name: 'Other Wants' })],
      }),
    )
    await fulfillJson(page, '**/wanted/other-wants.json', makeWantedDetail({ name: 'Other Wants' }))
    await gotoList(page, '#/collection/test-collection')
  })

  /** Open the other list and come back to the collection, in the SPA so edit mode stays on. */
  async function awayAndBack(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.location.hash = '#/wanted/other-wants'
    })
    await expect(page.locator('.page-title')).toHaveText('Other Wants')
    await page.evaluate(() => {
      window.location.hash = '#/collection/test-collection'
    })
    await expect(page.locator('.page-title')).toHaveText('Test Collection')
  }

  test('discarded edits do not come back', async ({ page }) => {
    const before = await tiles(page).count()
    await enterEditAndRemoveOne(page)
    await page.locator('.edit-banner button', { hasText: 'Discard' }).click()
    await page.locator('.modal-shell .btn-danger').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(tiles(page)).toHaveCount(before)

    await awayAndBack(page)
    await expect(page.locator('.edit-banner')).toBeVisible()
    await expect(tiles(page)).toHaveCount(before)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('edits resumed on reopening are counted and consolidate with later ones', async ({
    page,
  }) => {
    await enterEditMode(page)
    const priced = tiles(page).filter({ hasText: 'Priced Card' })
    await priced.first().hover()
    await priced.first().locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await awayAndBack(page)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // The resumed add is the one a decrement of the added copy cancels.
    const resumed = priced.last()
    await resumed.hover()
    await resumed.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })
})

test.describe('Public wanted-list editor — an empty list', () => {
  const BOLT = makeMockScryfallCard({ id: 'bolt-lea', name: 'Lightning Bolt', set: 'lea' })

  test.beforeEach(async ({ page }) => {
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        collections: [makeCollectionSummary()],
        wantedLists: [
          makeWantedListSummary({ slug: 'empty-wants', name: 'Empty Wants', cardCount: 0 }),
        ],
      }),
    )
    await fulfillJson(page, '**/wanted/empty-wants.json', makeWantedDetail({ name: 'Empty Wants' }))
    await fulfillJson(
      page,
      '**/collections/test-collection.json',
      makeCollectionDetail({ entries: [] }),
    )
    await fulfillJson(page, '**/api.scryfall.com/cards/autocomplete**', {
      object: 'catalog',
      total_values: 1,
      data: [BOLT.name],
    })
    await fulfillJson(page, '**/api.scryfall.com/cards/search**', {
      object: 'list',
      total_cards: 1,
      has_more: false,
      data: [BOLT],
    })
  })

  test('offers Add card, and the added card is still pending after leaving and coming back', async ({
    page,
  }) => {
    await gotoList(page, '#/wanted/empty-wants', '.page-title')
    await enterEditMode(page)

    await page.locator('.btn-add').click()
    await page.locator('.search-modal input[type="text"]').fill('Lightning')
    await page.locator('.search-result-item', { hasText: 'Lightning Bolt' }).first().click()
    // One nonfoil printing: picking it commits the add.
    await page.locator('.printing-select-card').first().click()
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.evaluate(() => {
      window.location.hash = '#/collection/test-collection'
    })
    await expect(page.locator('.page-title')).toHaveText('Test Collection')
    await page.evaluate(() => {
      window.location.hash = '#/wanted/empty-wants'
    })
    await expect(page.locator('.page-title')).toHaveText('Empty Wants')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
  })
})
