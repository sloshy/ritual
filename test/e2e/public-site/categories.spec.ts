import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import {
  MOCK_SITE_DEFAULT_CATEGORY,
  mockPickerPrintings,
  mockPublicSiteCollectionWithCategories,
  mockPublicSiteCollectionWithDuplicateNames,
  mockPublicSiteDeckWithCategories,
} from '../helpers/mock-public-site'
import {
  enterEditMode,
  gotoList,
  openEditCategories,
  removeCardTile,
  switchToListView,
} from '../helpers/list-ui'
import { filterRow, openFilterMenu } from '../helpers/filter-menu'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { disableSearchDebounce } from '../helpers/search-modal'
import { readFileSync } from 'node:fs'

/**
 * Card categories on the public site: the two groupings (primary only, and every
 * category with the non-primary appearances dimmed and badged), the category
 * sort, the categories filter row and its shared link, and the public editor's
 * "Edit Categories…" flow. The ordering and matching rules themselves are pinned
 * at the unit layer; these cover the state transitions.
 */

const tile = (page: Page, name: string) => page.locator(`.card-item[data-name="${name}"]`)

test.describe('Card categories', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionWithCategories(page)
    await gotoList(page, '#/collection/category-binder')
  })

  test("group by category: the list's own order, Uncategorized last", async ({ page }) => {
    await page.locator('.toolbar select').first().selectOption('category')
    await expect(page).toHaveURL(/group=category/)

    // The sidecar's order is Ramp, Draw, Artifacts — not the alphabet — and
    // Artifacts draws no heading here because no card's *primary* is Artifacts.
    await expect(page.locator('.section-divider h2')).toHaveText(['Ramp', 'Draw', 'Uncategorized'])
    // A two-category card sits under its primary only.
    await expect(page.locator('[data-section="category:ramp"] .card-item')).toHaveCount(2)
    await expect(page.locator('[data-section="category:"] .card-item')).toHaveCount(1)
  })

  test('group by categories: the two-category card appears twice, dimmed under the second', async ({
    page,
  }) => {
    await page.locator('.toolbar select').first().selectOption('categories')
    await expect(page).toHaveURL(/group=categories/)

    await expect(page.locator('.section-divider h2')).toHaveText([
      'Ramp',
      'Draw',
      'Artifacts',
      'Uncategorized',
    ])
    await expect(page.locator('[data-section="category:artifacts"] .card-item')).toHaveCount(1)

    // Only the non-primary appearance is dimmed and badged.
    const artifacts = page.locator('[data-section="category:artifacts"]')
    await expect(artifacts.locator('.card-slot--secondary')).toHaveCount(1)
    await expect(artifacts.locator('.card-secondary-marker')).toHaveAttribute('title', /Ramp/)
    await expect(artifacts.locator('.section-note')).toBeVisible()

    // The dimming *reads* the `--card-secondary-opacity` theme variable rather
    // than a literal: overriding the variable moves the dimmed tile. Reverting
    // the rule to a hardcoded 0.72 would pass every other assertion here and in
    // the theme-editor spec.
    const secondary = artifacts.locator('.card-slot--secondary').first()
    await expect.poll(() => secondary.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.72')
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--card-secondary-opacity', '0.4'),
    )
    await expect.poll(() => secondary.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.4')
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('--card-secondary-opacity'),
    )

    const ramp = page.locator('[data-section="category:ramp"]')
    await expect(ramp.locator('.card-slot--secondary')).toHaveCount(0)
    await expect(ramp.locator('.card-secondary-marker')).toHaveCount(0)
  })

  test('sort by category orders by primary, uncategorized last', async ({ page }) => {
    await switchToListView(page)
    await page.locator('.toolbar-sort-layer select').first().selectOption('category')
    await expect(page).toHaveURL(/sort=category/)

    // Draw < Ramp by display collation; the uncategorized card is last.
    await expect(page.locator('.list-name')).toHaveText([
      'Draw Spell',
      'Ramp Rock',
      'Signet Rock',
      'Plain Card',
    ])
  })

  test('the categories filter narrows the list and keeps the name spelled as the list does', async ({
    page,
  }) => {
    await switchToListView(page)
    await openFilterMenu(page)
    const field = page.locator('#filter-categories')
    await expect(field).toBeVisible()

    await field.fill('Ramp,')
    // The committed chip keeps the list's own capitalization.
    const row = filterRow(page, 'filter-categories')
    await expect(row.locator('.filter-tag')).toHaveText([/Ramp/])
    await expect(page).toHaveURL(/cats=Ramp/)
    await expect(page.locator('.list-name')).toHaveText(['Ramp Rock', 'Signet Rock'])

    // Exclude inverts the selection.
    await row.getByRole('button', { name: 'Exclude' }).click()
    await expect(page.locator('.list-name')).toHaveText(['Draw Spell', 'Plain Card'])
    await expect(page).toHaveURL(/catMode=exclude/)
  })

  test('the card modal lists the categories as chips, the primary one marked', async ({ page }) => {
    await tile(page, 'signet rock').click()
    const modal = page.locator('.card-modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.modal-card-category')).toHaveText(['Ramp', 'Artifacts'])
    await expect(modal.locator('.modal-card-category--primary')).toHaveText(['Ramp'])
  })
})

/**
 * On a deck, the two category groupings nest inside every
 * board — the board first, its categories in the list's order, Uncategorized
 * last within each board — so a `Ramp` card in the sideboard heads under
 * `Sideboard › Ramp`. Every other grouping still groups the mainboard alone.
 */
test.describe('Card categories — decks nest categories inside each board', () => {
  test('every board heads its own category groups, sideboard and extras included', async ({
    page,
  }) => {
    await mockPublicSiteDeckWithCategories(page)
    await gotoList(page, '#/deck/category-deck')
    const groupField = page.locator('.toolbar select').first()
    // Under the default grouping as well, the commander's two-copy tile draws
    // no count while the mainboard's does.
    await expect(page.locator('.card-item[data-name="lead rock"]')).toHaveCount(1)
    await expect(page.locator('.card-item[data-name="ramp rock"] .qty-badge')).toHaveText('2x')
    await expect(page.locator('.card-item[data-name="lead rock"] .qty-badge')).toHaveCount(0)
    await groupField.selectOption('category')

    // Board order: commander, mainboard, sideboard, then each extras section.
    const headings = page.locator('.section-divider h2')
    await expect(headings).toHaveText([
      'Commander › Ramp',
      'Main › Ramp',
      'Main › Uncategorized',
      'Sideboard › Draw',
      'Maybeboard › Ramp',
    ])
    await expect(
      page.locator('[data-section="board:Sideboard/category:draw"] .card-item'),
    ).toHaveCount(1)
    // No un-nested heading survives on any side.
    await expect(page.locator('[data-section="category:ramp"]')).toHaveCount(0)
    await expect(page.locator('[data-section="board:Sideboard"]')).toHaveCount(0)
    await expect(page.locator('[data-section="board:Maybeboard"]')).toHaveCount(0)

    // The commander board keeps its count-free tiles: both boards hold a
    // two-copy card, and only the mainboard's draws a quantity badge.
    await expect(
      page.locator('[data-section="board:Commander/category:ramp"] .qty-badge'),
    ).toHaveCount(0)
    await expect(page.locator('[data-section="board:Main/category:ramp"] .qty-badge')).toHaveCount(
      1,
    )

    // Hiding extras drops the extras boards and leaves the others alone.
    await openFilterMenu(page)
    const hideExtras = page.getByRole('button', { name: 'Hide Extras' })
    await hideExtras.click()
    await expect(page.locator('[data-section="board:Maybeboard/category:ramp"]')).toHaveCount(0)
    await expect(page.locator('[data-section="board:Sideboard/category:draw"]')).toHaveCount(1)
    await hideExtras.click()
    await page.keyboard.press('Escape')

    // The all-categories grouping takes the same path.
    await groupField.selectOption('categories')
    await expect(
      page.locator('[data-section="board:Sideboard/category:draw"] .card-item'),
    ).toHaveCount(1)

    // …and every other grouping still renders the un-nested blocks the nested
    // branch replaced: the mainboard grouped, the other boards on their own.
    await groupField.selectOption('type')
    await expect(page.locator('[data-section="board:Sideboard"]')).toHaveCount(1)
    await expect(page.locator('.section-divider h2').filter({ hasText: '›' })).toHaveCount(0)
  })
})

/**
 * The caller half of the name-keyed fold: a pending `set-categories` survives
 * while another line of that name remains, and leaves with the last one.
 */
test.describe('Public editor — categories of a name with two lines', () => {
  test('the pending change survives the first removal and folds with the last', async ({
    page,
  }) => {
    await mockPublicSiteCollectionWithDuplicateNames(page)
    await enterEditMode(page, '#/collection/duplicate-binder')

    const dialog = await openEditCategories(page, tile(page, 'ramp rock').first())
    await dialog.locator('#categories-prompt-input').fill('Ramp, Artifacts')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // One line of the name gone, the other still there: the assignment stands.
    await removeCardTile(tile(page, 'ramp rock').first())
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await page.locator('.btn-changes').click()
    const categoryChange = page.locator('.changes-modal .change-item', {
      hasText: 'Set categories',
    })
    await expect(categoryChange).toHaveCount(1)
    await page.keyboard.press('Escape')

    // The last line of the name goes: the `set-categories` folds out with it.
    await removeCardTile(tile(page, 'ramp rock').first())
    await page.locator('.btn-changes').click()
    await expect(categoryChange).toHaveCount(0)
    await page.keyboard.press('Escape')

    // Undo puts the line — and the categories it carried — back.
    await page.locator('.btn-undo').click()
    await page.locator('.btn-changes').click()
    await expect(categoryChange).toHaveCount(1)
  })
})

/**
 * Opened cold, in its own describe: the app's toolbar state is module-level and
 * survives an in-SPA navigation, so a link's parameters are only read on the
 * first navigation of a test.
 */
test.describe('Card categories — shared link', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionWithCategories(page)
  })

  test('a shared link restores the grouping and the chip, still spelled Ramp', async ({ page }) => {
    // A shared link is opened cold, exactly as the other URL-state specs do.
    await gotoList(page, '#/collection/category-binder?group=categories&cats=Ramp')
    await expect(page.locator('.section-divider h2').first()).toHaveText('Ramp')
    await expect(page.locator('.toolbar select').first()).toHaveValue('categories')

    await openFilterMenu(page)
    const row = filterRow(page, 'filter-categories')
    await expect(row.locator('.filter-tag')).toHaveText([/Ramp/])
  })
})

test.describe('Public editor — Edit Categories…', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionWithCategories(page)
    await enterEditMode(page, '#/collection/category-binder')
  })

  test('the dialog seeds, reorders the primary, and records one pending change', async ({
    page,
  }) => {
    let dialog = await openEditCategories(page, tile(page, 'signet rock'))
    const input = dialog.locator('#categories-prompt-input')
    await expect(input).toHaveValue('Ramp, Artifacts')

    // The chip row shows the parsed order, the first marked primary.
    await expect(dialog.locator('.categories-prompt-chip')).toHaveText([/Ramp/, /Artifacts/])
    await expect(dialog.locator('.categories-prompt-chip').first()).toHaveClass(
      /categories-prompt-chip--primary/,
    )

    // ▶ on the first chip makes Artifacts primary and rewrites the field.
    await dialog
      .locator('.categories-prompt-chip')
      .first()
      .getByRole('button', { name: 'Move later' })
      .click()
    await expect(input).toHaveValue('Artifacts, Ramp')
    await expect(dialog.locator('.categories-prompt-chip').first()).toContainText('Artifacts')

    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).not.toBeVisible()

    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-changes').click()
    await expect(page.locator('.changes-modal .change-item')).toContainText(
      'Set categories of Signet Rock to Artifacts, Ramp',
    )
    await page.keyboard.press('Escape')

    // Restoring the on-disk value cancels the pending change outright.
    dialog = await openEditCategories(page, tile(page, 'signet rock'))
    await dialog.locator('#categories-prompt-input').fill('Ramp, Artifacts')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test("suggestions offer the list's vocabulary and the site's configured defaults", async ({
    page,
  }) => {
    const dialog = await openEditCategories(page, tile(page, 'plain card'))
    await expect(dialog.locator('#categories-prompt-input')).toHaveValue('')
    await expect(dialog.locator('.categories-prompt-suggestion')).toHaveText([
      'Ramp',
      'Draw',
      'Artifacts',
      MOCK_SITE_DEFAULT_CATEGORY,
    ])
  })

  test('an invalid category is explained and blocks Save', async ({ page }) => {
    const dialog = await openEditCategories(page, tile(page, 'ramp rock'))
    await dialog.locator('#categories-prompt-input').fill('Ramp, b\u0001ad')
    await expect(dialog.locator('.form-error')).toContainText('Invalid category')
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
})

/**
 * A category edit for a card the list does not hold is dormant: kept with the
 * session, so it survives a reload, but never exported or counted until a line
 * of the card arrives.
 */
test.describe('Public editor — a category edit for a card the list lacks', () => {
  const GHOST = makeMockScryfallCard({
    id: 'ghost-tst',
    name: 'Ghost Card',
    cmc: 1,
    type_line: 'Artifact',
    prices: { usd: '1.00' },
    set: 'tst',
    collector_number: '9',
  })

  test('survives saving to the browser and comes back with the card', async ({ page }) => {
    await disableSearchDebounce(page)
    await mockPublicSiteCollectionWithCategories(page)
    await enterEditMode(page, '#/collection/category-binder')

    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const loader = page.locator('.import-dialog')
    await loader.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 1,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [
          {
            kind: 'collection',
            slug: 'category-binder',
            name: 'Category Binder',
            changes: [
              {
                id: 'g',
                timestamp: 1,
                action: 'set-categories',
                cardName: 'Ghost Card',
                categories: ['Ramp'],
              },
            ],
          },
        ],
      }),
    )
    await loader.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(loader).toContainText('Loaded 0 changes')
    await loader.getByRole('button', { name: 'Done' }).click()

    // One live change beside it.
    const dialog = await openEditCategories(page, tile(page, 'plain card'))
    await dialog.locator('#categories-prompt-input').fill('Draw')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.edit-banner .btn-export').click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.export-panel button', { hasText: 'Download change list' }).click(),
    ])
    const exported = readFileSync(await download.path(), 'utf-8')
    expect(exported).toContain('Plain Card')
    expect(exported).not.toContain('Ghost Card')
    await page.locator('.export-panel button', { hasText: 'Save edits to this browser' }).click()
    await page.locator('.export-panel-close').click()

    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await page.locator('.btn-edit').click()
    const restoreBar = page.locator('.edit-restore-bar')
    await restoreBar.getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // The card arrives: its category edit counts again, and holds Ramp.
    await fulfillJson(page, '**/api.scryfall.com/cards/autocomplete**', {
      object: 'catalog',
      total_values: 1,
      data: ['Ghost Card'],
    })
    await mockPickerPrintings(page, [GHOST])
    await page.locator('.btn-add').click()
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Ghost')
    await page.locator('.search-result-item', { hasText: 'Ghost Card' }).click()
    await page.locator('.printing-select-card').first().click()
    await page.locator('.btn-add-card', { hasText: 'Add Card' }).first().click()
    await expect(page.locator('.changes-badge')).toHaveText('3')
    const ghost = await openEditCategories(page, tile(page, 'ghost card'))
    await expect(ghost.locator('#categories-prompt-input')).toHaveValue('Ramp')
  })
})
