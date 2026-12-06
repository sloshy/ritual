import { expect } from './test'
import { type Locator, type Page } from '@playwright/test'
import { MOBILE_LAYOUT_QUERY } from '../../../src/ui/useMediaQuery'

/**
 * Shared choreography for the list pages: navigating to a list, entering edit
 * mode, and driving the multi-select checkbox and "Selected (N)" menu. The
 * public site and the admin editors render the same CardItem / SelectionMenu
 * components, so these helpers work on both.
 */

/**
 * Navigate to a list page and wait for it to render (default: a card tile).
 * When another list is already open, pass a `waitFor` only the target matches:
 * the navigation is a hash change in the same document, so the old list's
 * cards satisfy the default at once.
 */
export async function gotoList(page: Page, hash: string, waitFor = '.card-item'): Promise<void> {
  await page.goto(hash)
  await page.waitForSelector(waitFor, { timeout: 15_000 })
}

/**
 * Search the Find page for `query` and wait for `count` results. Opens Find in
 * the same document when the site is already open, so session state (an
 * armed sell mode, a picked store) carries over.
 */
export async function searchFind(page: Page, query: string, count: number): Promise<void> {
  if (page.url() === 'about:blank') await page.goto('#/find')
  else
    await page.evaluate(() => {
      window.location.hash = '#/find'
    })
  await page.waitForSelector('.find-input', { timeout: 15_000 })
  await page.locator('.find-input').fill(query)
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page.locator('.find-results .card-item')).toHaveCount(count)
}

/** {@link searchFind}, then open every result as Search Results and wait for its `count` tiles. */
export async function viewAsSearchResults(page: Page, query: string, count: number): Promise<void> {
  await searchFind(page, query, count)
  await page.getByRole('button', { name: 'Select All', exact: true }).click()
  await page.getByRole('button', { name: 'View Selected as List' }).click()
  // Both pages have an `h1.page-title`: wait for the destination's own text
  // and for the Find page's input to be gone before acting on the page.
  await expect(page.locator('.page-title')).toHaveText('Search Results', { timeout: 15_000 })
  await expect(page.locator('.find-input')).toHaveCount(0)
  await expect(page.locator('.card-item')).toHaveCount(count)
}

/**
 * Switch the current list page to list view, where each card renders its name
 * as text — the view every card-set assertion below reads.
 */
export async function switchToListView(page: Page): Promise<void> {
  await page.waitForSelector('[data-view]', { timeout: 15_000 })
  await page.locator('[data-view="list"]').click()
  await page.waitForSelector('.card-list', { timeout: 10_000 })
}

/**
 * Assert the visible list-view card names (order-independent), polling while
 * the DOM catches up — which also absorbs the filter fields' debounce.
 */
export async function expectVisibleCards(page: Page, names: string[]): Promise<void> {
  await expect
    .poll(async () => (await page.locator('.list-name').allTextContents()).sort())
    .toEqual([...names].sort())
}

/**
 * Make one of the header's utility controls (price store, language, Edit,
 * Theme) reachable and wait for it. The public header renders them inline
 * while they fit and folds them behind the ⚙ toggle when they don't — on
 * phones always, elsewhere whenever the row runs out of room — so this opens
 * the ⚙ row when the control isn't on screen. The admin header never folds.
 *
 * Retried as a whole, so a fold that lands just after the check (a selection
 * appearing, a language switch re-measuring) can't strand the control. On a
 * phone the toggle must exist: a phone header that stopped folding would
 * otherwise read as "inline, nothing to open" and fail later as an unrelated
 * missing locator.
 */
export async function openHeaderUtility(page: Page, control: Locator): Promise<void> {
  const toggle = page.locator('.header-utility-toggle')
  const phoneLayout = await page.evaluate((q) => matchMedia(q).matches, MOBILE_LAYOUT_QUERY)
  if (phoneLayout) await expect(toggle).toBeVisible()
  await expect(async () => {
    if (
      !(await control.isVisible()) &&
      (await toggle.isVisible()) &&
      (await toggle.getAttribute('aria-expanded')) === 'false'
    ) {
      await toggle.click()
    }
    await expect(control).toBeVisible({ timeout: 1_000 })
  }).toPass()
}

/**
 * Enter edit mode via the navbar Edit toggle and wait for the edit banner.
 * Pass `hash` to first navigate to the list (`gotoList` with its default wait).
 */
export async function enterEditMode(page: Page, hash?: string): Promise<void> {
  if (hash !== undefined) await gotoList(page, hash)
  await openHeaderUtility(page, page.locator('.btn-edit'))
  await page.locator('.btn-edit').click()
  await expect(page.locator('.edit-banner')).toBeVisible()
}

/** Leave edit mode by the navbar Edit toggle; the read view is back when the banner goes. */
export async function leaveEditMode(page: Page): Promise<void> {
  await openHeaderUtility(page, page.locator('.btn-edit'))
  await page.locator('.btn-edit').click()
  await expect(page.locator('.edit-banner')).toHaveCount(0)
}

/** The list toolbar's group-by dropdown. */
export const groupSelect = (page: Page): Locator =>
  page.locator('.toolbar-group', { hasText: 'Group:' }).locator('select')

/** The list toolbar's first sort-field dropdown. */
export const sortSelect = (page: Page): Locator =>
  page.locator('.toolbar-group', { hasText: 'Sort:' }).locator('select')

/**
 * Hover a card tile and click its selection checkbox. The checkbox is a
 * toggle: this selects an unselected card and deselects a selected one.
 */
export async function selectTile(tile: Locator): Promise<void> {
  await tile.locator('.card-binder').hover()
  await tile.locator('.card-select-checkbox').click()
}

/** {@link selectTile} on the nth card tile. */
export async function selectCard(page: Page, index: number): Promise<void> {
  await selectTile(page.locator('.card-item').nth(index))
}

/** Open the toolbar "Selected (N)" menu and return its panel. */
export async function openSelectionMenu(page: Page): Promise<Locator> {
  await page.locator('.selection-menu-btn').click()
  return page.locator('.selection-menu-panel')
}

/**
 * Tick `tile` (a 4× deck line or duplicate group), then take two of its copies
 * out of the selection in the Selected Cards dialog, leaving "Selected (2)".
 */
export async function selectTwoOfFour(page: Page, tile: Locator): Promise<void> {
  await selectTile(tile)
  await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(4\)/)
  const panel = await openSelectionMenu(page)
  await panel.locator('.selection-menu-item', { hasText: 'View selected cards' }).click()
  const modal = page.locator('.selection-modal')
  await modal.locator('.selection-modal-row-remove').click()
  await modal.locator('.selection-modal-row-remove').click()
  await expect(modal.locator('.selection-modal-row-qty')).toHaveText('2×')
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(2\)/)
}

/** Open a tile's `⋯` context menu (hovering first, for the views that reveal it on hover). */
export async function openCardMenu(page: Page, tile: Locator): Promise<Locator> {
  await tile.hover()
  await tile.locator('.edit-btn-context').click()
  const menu = page.locator('.card-context-menu')
  await expect(menu).toBeVisible()
  return menu
}

/**
 * Open "Find Other Printings" for `cardName` from its tile's card dialog on the
 * list page in view, and return the lookup dialog.
 */
export async function openFindPrintings(page: Page, cardName: string): Promise<Locator> {
  await page.locator(`.card-item[data-name="${cardName.toLowerCase()}"] .card-binder`).click()
  const cardModal = page.locator('.card-modal')
  await expect(cardModal).toBeVisible()
  await cardModal.getByRole('button', { name: 'Find in Lists' }).click()
  const modal = page.locator('.find-printings-modal')
  await expect(modal).toBeVisible()
  return modal
}

/**
 * Remove a single-copy tile from the open editor with its decrement control —
 * the gesture that takes a whole card line out of the list.
 */
export async function removeCardTile(tile: Locator): Promise<void> {
  await tile.hover()
  await tile.locator('.edit-btn-decrement').click()
}

/** Whether keyboard focus is inside any card tile. */
export const focusInTile = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.activeElement?.closest('.card-item') != null)

/** Open a tile's `⋯` → **Edit Tags…** dialog and return it. */
export async function openEditTags(page: Page, tile: Locator): Promise<Locator> {
  const menu = await openCardMenu(page, tile)
  await menu.locator('button', { hasText: 'Edit Tags…' }).click()
  const dialog = page.locator('.tags-prompt')
  await expect(dialog).toBeVisible()
  return dialog
}

/**
 * Open the **Selected** menu's **Add Tag…** dialog over the current selection
 * and return it — the bulk sibling of {@link openEditTags}.
 */
export async function openAddTags(page: Page): Promise<Locator> {
  const panel = await openSelectionMenu(page)
  await panel.locator('.selection-menu-item', { hasText: 'Add Tag…' }).click()
  const dialog = page.locator('.tags-prompt')
  await expect(dialog).toBeVisible()
  return dialog
}

/**
 * Open a card's "Edit Categories…" dialog from its context menu. The
 * {@link openEditTags} sibling; the dialog's e2e hook is `.categories-prompt`.
 */
export async function openEditCategories(page: Page, tile: Locator): Promise<Locator> {
  const menu = await openCardMenu(page, tile)
  await menu.locator('button', { hasText: 'Edit Categories…' }).click()
  const dialog = page.locator('.categories-prompt')
  await expect(dialog).toBeVisible()
  return dialog
}
