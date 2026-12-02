import { expect } from './test'
import { type Page } from '@playwright/test'
import { type ListType, listTypeTitle } from '../../../src/list/list-type'

/**
 * Open an admin page from the sidebar and wait for its heading.
 *
 * `title` is both the nav item's label and the heading it lands on, which is
 * the admin's own convention — a page where the two differ wants its own
 * helper rather than a second argument here.
 */
export async function openAdminPage(page: Page, title: string): Promise<void> {
  await page.locator(`.admin-sidebar .admin-nav-item:has-text("${title}")`).click()
  await expect(page.locator('.section-heading')).toContainText(title)
}

/** The list selector each editor renders, keyed by list type. */
export const SELECTOR_ID: Record<ListType, string> = {
  deck: '#deck-select',
  collection: '#collection-select',
  wanted: '#wanted-list-select',
}

/**
 * Open the consolidated "Edit Lists" page and activate the given type's tab,
 * waiting until that editor's list selector is present.
 */
export async function openListEditor(page: Page, type: ListType): Promise<void> {
  await page.locator('.admin-nav-item:has-text("Edit Lists")').click()
  await expect(page.locator('.section-heading')).toContainText('Edit Lists')
  await page.locator(`.list-type-tab:has-text("${listTypeTitle(type)}")`).click()
  await expect(page.locator(SELECTOR_ID[type])).toBeVisible()
}

/**
 * Pick a list in the open editor's selector. The selector is populated from a
 * fetch, so it starts holding only its placeholder — selecting before the real
 * options arrive silently fails.
 */
export async function selectList(page: Page, type: ListType, slug: string): Promise<void> {
  const id = SELECTOR_ID[type]
  await page.waitForFunction(
    (selector) => (document.querySelector<HTMLSelectElement>(selector)?.options.length ?? 0) > 1,
    id,
    { timeout: 10_000 },
  )
  await page.locator(id).selectOption(slug)
}

/**
 * Select another list from the page itself, without a remount: set the open
 * editor's selector and dispatch its `change`. No user gesture reaches this
 * state while a modal dialog is open (the selector sits under it, and a
 * navigation to another list remounts the editor); it is what a selection that
 * moves without a remount would do. Waits for the hash to name the list, and
 * asserts the selector element was kept, so the page really stayed mounted.
 */
export async function selectListFromPage(page: Page, type: ListType, slug: string): Promise<void> {
  const id = SELECTOR_ID[type]
  await page.evaluate(
    ({ selector, value }) => {
      const select = document.querySelector<HTMLSelectElement>(selector)!
      select.setAttribute('data-kept', '')
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    },
    { selector: id, value: slug },
  )
  await expect.poll(() => hash(page)).toBe(`#/edit/${type}/${slug}`)
  await expect(page.locator(`${id}[data-kept]`)).toHaveCount(1)
}

/**
 * Open the deck editor on a synthetic deck and wait for its card tiles.
 *
 * The generous tile timeout is the fragile part — the editor resolves every
 * card through the cache before the first tile paints — so it lives here once
 * rather than in each spec that reopens an editor to observe global state.
 */
export async function openDeckWithCards(page: Page, slug: string): Promise<void> {
  await openListEditor(page, 'deck')
  await selectList(page, 'deck', slug)
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

/** The admin's current route, as the URL's hash holds it. */
export function hash(page: Page): Promise<string> {
  return page.evaluate(() => window.location.hash)
}
