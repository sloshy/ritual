import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { hash, openDeckWithCards, selectList } from '../helpers/editor-nav'
import { failFirst } from '../helpers/fail-first'
import { holdRoute } from '../helpers/hold'
import { SYNTHETIC_COLLECTION_SLUG, SYNTHETIC_DECK_SLUG } from '../helpers/synthetic-workspace'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { mockCollectionsApi, mockDeckEditorLoad, mockDeckIndex } from '../helpers/mock-admin'
import { openCardMenu } from '../helpers/list-ui'

/** Assert on the address bar, retrying — URL writes are not tied to a DOM change. */
const expectHash = (page: Page, expected: string) => expect.poll(() => hash(page)).toBe(expected)

const DISCARD_DIALOG = '.modal-shell[open]'

test.describe('Admin URLs', () => {
  test('navigating puts the page in the address bar, and back/forward move between pages', async ({
    page,
  }) => {
    await gotoAdminDashboard(page)
    await expectHash(page, '#/')

    await page.locator('.admin-card:has-text("Build Site")').click()
    await expect(page.locator('.section-heading')).toContainText('Build Site')
    await expectHash(page, '#/build')

    const settingsNav = page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")')
    await expect(settingsNav).toHaveAttribute('href', '#/settings')
    await settingsNav.click()
    await expect(page.locator('.section-heading')).toContainText('Settings')
    await expect(settingsNav).toHaveAttribute('data-active', 'true')
    await expectHash(page, '#/settings')

    await page.goBack()
    await expect(page.locator('.section-heading')).toContainText('Build Site')
    await expectHash(page, '#/build')

    await page.goForward()
    await expect(page.locator('.section-heading')).toContainText('Settings')
    await expectHash(page, '#/settings')
  })

  test('a page URL opens that page directly', async ({ page }) => {
    await gotoAdminDashboard(page, '#/import/csv')
    await expect(page.locator('.section-heading')).toContainText('Import CSV')
    await expect(
      page.locator('.admin-sidebar .admin-nav-item:has-text("Import CSV")'),
    ).toHaveAttribute('data-active', 'true')
  })

  test('an unrecognized URL lands on the dashboard, leaving no history entry behind', async ({
    page,
  }) => {
    await gotoAdminDashboard(page, '#/no-such-page')
    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    await expectHash(page, '#/')

    // The correction replaces rather than pushes, so there is nothing to go back to.
    await page.goBack()
    await expect(page).not.toHaveURL(/no-such-page/)
  })

  test('a page mounts once per navigation', async ({ page }) => {
    await gotoAdminDashboard(page)
    // Manage Lists fetches its decks on mount, so a double mount — the route and
    // the remount key landing as two separate updates — shows up as two requests.
    let deckListRequests = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/decks') deckListRequests += 1
    })

    await page.locator('.admin-sidebar .admin-nav-item:has-text("Manage Lists")').click()
    await expect(page.locator('.deck-list-item').first()).toBeVisible({ timeout: 10_000 })
    expect(deckListRequests).toBe(1)
  })

  test('the editor tracks its tab and list in the URL without burying the previous page', async ({
    page,
  }) => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Edit Lists")').click()
    await expectHash(page, '#/edit')

    await page.locator('.list-type-tab:has-text("Collections")').click()
    await expect(page.locator('#collection-select')).toBeVisible()
    await expectHash(page, '#/edit/collection')

    await selectList(page, 'collection', SYNTHETIC_COLLECTION_SLUG)
    await expectHash(page, `#/edit/collection/${SYNTHETIC_COLLECTION_SLUG}`)

    // Tab and list selections replace the URL rather than pushing, so one Back
    // leaves the editor instead of retracing every selection made inside it.
    await page.goBack()
    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    await expectHash(page, '#/')
  })

  test('a deep link opens the editor on that list, and keeps it in the URL while it loads', async ({
    page,
  }) => {
    // Hold the list response so the window between mounting the editor and the
    // list arriving is wide: the deep-linked slug must stay in the address bar
    // throughout, not be dropped and restored.
    await page.route('**/api/collections', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      await route.continue()
    })

    const target = `#/edit/collection/${SYNTHETIC_COLLECTION_SLUG}`
    await gotoAdminDashboard(page, target)
    await expect(page.locator('#collection-select')).toBeVisible()
    expect(await hash(page)).toBe(target)

    await expect(
      page.locator('.list-type-tab[data-active="true"]:has-text("Collections")'),
    ).toBeVisible()
    await expect(page.locator('#collection-select')).toHaveValue(SYNTHETIC_COLLECTION_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible({ timeout: 15_000 })
    expect(await hash(page)).toBe(target)
  })

  test('a deep-linked list opens while the list of lists is still out, and when it cannot be read', async ({
    page,
  }) => {
    // The list of lists never arrives (a network failure).
    const index = await failFirst(page, '**/api/collections', { abort: true })

    const target = `#/edit/collection/${SYNTHETIC_COLLECTION_SLUG}`
    await gotoAdminDashboard(page, target)
    await expect(page.locator('.card-item').first()).toBeVisible({ timeout: 15_000 })
    const failure = page.locator('.deck-selector-container .load-failed')
    await expect(failure).toBeVisible()
    expect(await hash(page)).toBe(target)

    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(failure).toHaveCount(0)
    await expect(page.locator('#collection-select')).toHaveValue(SYNTHETIC_COLLECTION_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible()
    expect(index.reads()).toBe(2)
  })

  test('a deep-linked list shows while the list of lists is held, and the picker names it once that lands', async ({
    page,
  }) => {
    const index = await holdRoute(page, '**/api/collections', { method: 'GET' })

    await gotoAdminDashboard(page, `#/edit/collection/${SYNTHETIC_COLLECTION_SLUG}`)
    await index.arrived
    await expect(page.locator('.card-item').first()).toBeVisible({ timeout: 15_000 })

    index.release()
    await expect(page.locator('#collection-select')).toHaveValue(SYNTHETIC_COLLECTION_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible()
  })

  for (const [listType, slug] of [
    ['deck', SYNTHETIC_DECK_SLUG],
    ['collection', SYNTHETIC_COLLECTION_SLUG],
  ] as const) {
    test(`a deep-linked ${listType} whose first load fails shows the failure, and Try again opens it to edit`, async ({
      page,
    }) => {
      const load = await failFirst(page, `**/api/${listType}/${slug}`)

      await gotoAdminDashboard(page, `#/edit/${listType}/${slug}`)
      const failed = page.locator('.load-failed')
      await expect(failed).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.card-item')).toHaveCount(0)

      await failed.getByRole('button', { name: 'Try again' }).click()
      const tile = page.locator('.card-item').first()
      await expect(tile).toBeVisible({ timeout: 15_000 })
      await expect(failed).toHaveCount(0)
      expect(load.reads()).toBe(2)

      // The editor works: an edit lands and is counted.
      await tile.hover()
      await tile.locator('.edit-btn-increment').click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
    })
  }

  test('the nav item for the page already open leaves it as it is', async ({ page }) => {
    await gotoAdminDashboard(page, `#/edit/deck/${SYNTHETIC_DECK_SLUG}`)
    await expect(page.locator('#deck-select')).toHaveValue(SYNTHETIC_DECK_SLUG)

    await page.locator('.admin-sidebar .admin-nav-item:has-text("Edit Lists")').click()
    await expect(page.locator('#deck-select')).toHaveValue(SYNTHETIC_DECK_SLUG)
    await expectHash(page, `#/edit/deck/${SYNTHETIC_DECK_SLUG}`)
  })

  /**
   * Dashboard → Edit Lists → the synthetic deck, with one unsaved change. Back
   * from here heads for the dashboard, and has to get past the discard guard.
   */
  const editDeckWithOneChange = async (page: Page): Promise<void> => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Edit Lists")').click()
    await selectList(page, 'deck', SYNTHETIC_DECK_SLUG)
    await expectHash(page, `#/edit/deck/${SYNTHETIC_DECK_SLUG}`)

    const solRing = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    await solRing.waitFor({ state: 'visible', timeout: 15_000 })
    await solRing.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  }

  test('refusing the discard on Back keeps the editor and puts the URL back', async ({ page }) => {
    await editDeckWithOneChange(page)

    await page.goBack()
    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()
    await dialog.locator('button', { hasText: 'Cancel' }).click()

    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    // The browser had already moved off this URL; the refusal restores it.
    await expectHash(page, `#/edit/deck/${SYNTHETIC_DECK_SLUG}`)
  })

  test('confirming the discard on Back leaves for the previous page', async ({ page }) => {
    await editDeckWithOneChange(page)

    await page.goBack()
    await page.locator(DISCARD_DIALOG).locator('.btn-danger').click()

    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expectHash(page, '#/')
  })

  test('a picker opened from the editor closes when the page is left', async ({ page }) => {
    await gotoAdminDashboard(page)
    await openDeckWithCards(page, 'emberwild-aggro')
    const menu = await openCardMenu(page, page.locator('.card-item').first())
    await menu.locator('.card-context-menu-item', { hasText: 'Move to section…' }).click()
    await expect(page.locator('.move-picker-item').first()).toBeVisible()

    await page.goBack()

    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    await expectHash(page, '#/')
    await expect(page.locator('.move-picker-item')).toHaveCount(0)
  })
})

/**
 * A handler that reaches the editor's session before any list has landed, or
 * after the list switched to failed: what the page shows and that nothing of
 * the other list leaks into it.
 */
test.describe('Admin editor — a gesture before a list is on screen', () => {
  const RING = makeMockScryfallCard({ id: 'early-ring', name: 'Sol Ring' })
  const BOLT = makeMockScryfallCard({ id: 'early-bolt', name: 'Lightning Bolt' })
  const tile = (page: Page, name: string) => page.locator('.card-item', { hasText: name })

  test.beforeEach(async ({ page }) => {
    await mockDeckEditorLoad(page, {
      slug: 'early-a',
      name: 'Early A',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
      printings: { 'Sol Ring': [RING] },
    })
    await mockDeckEditorLoad(page, {
      slug: 'early-b',
      name: 'Early B',
      cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
      printings: { 'Lightning Bolt': [BOLT] },
    })
    await mockDeckIndex(page, [
      { slug: 'early-a', name: 'Early A' },
      { slug: 'early-b', name: 'Early B' },
    ])
    await mockCollectionsApi(page)
  })

  test('a deep link whose first load is out can be left for another deck', async ({ page }) => {
    const loadA = await holdRoute(page, '**/api/deck/early-a', { method: 'GET' })
    await gotoAdminDashboard(page, '#/edit/deck/early-a')
    await loadA.arrived
    await selectList(page, 'deck', 'early-b')
    await expect(tile(page, 'Lightning Bolt')).toBeVisible()

    loadA.release()
    await expect(tile(page, 'Sol Ring')).toHaveCount(0)
    await tile(page, 'Lightning Bolt').locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('a deep link whose first load is out can be left for another tab', async ({ page }) => {
    const loadA = await holdRoute(page, '**/api/deck/early-a', { method: 'GET' })
    await gotoAdminDashboard(page, '#/edit/deck/early-a')
    await loadA.arrived
    await page.locator('.list-type-tab:has-text("Collections")').click()
    await expect(page.locator('#collection-select')).toBeVisible()

    loadA.release()
    await expect(page.locator('#deck-select')).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(0)
  })

  test('after a failed switch the picker goes back to the deck that was open', async ({ page }) => {
    await failFirst(page, '**/api/deck/early-b')
    await gotoAdminDashboard(page, '#/edit/deck/early-a')
    await expect(tile(page, 'Sol Ring')).toBeVisible()
    await page.locator('#deck-select').selectOption('early-b')
    const failed = page.locator('.load-failed')
    await expect(failed).toBeVisible()
    await expect(page.locator('.card-item')).toHaveCount(0)

    const loadA = await holdRoute(page, '**/api/deck/early-a', { method: 'GET' })
    await page.locator('#deck-select').selectOption('early-a')
    await loadA.arrived
    await expect(page.locator('.card-item')).toHaveCount(0)
    loadA.release()
    await expect(tile(page, 'Sol Ring')).toBeVisible()
    await expect(failed).toHaveCount(0)
    await tile(page, 'Sol Ring').locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('after a failed switch, Try again that fails again keeps the failure, and the next one recovers', async ({
    page,
  }) => {
    await failFirst(page, '**/api/deck/early-b', { times: 2 })
    await gotoAdminDashboard(page, '#/edit/deck/early-a')
    await expect(tile(page, 'Sol Ring')).toBeVisible()
    await page.locator('#deck-select').selectOption('early-b')
    const failed = page.locator('.load-failed')
    await expect(failed).toBeVisible()

    const retry = page.waitForResponse('**/api/deck/early-b')
    await failed.getByRole('button', { name: 'Try again' }).click()
    await retry
    await expect(failed).toBeVisible()
    await expect(page.locator('.card-item')).toHaveCount(0)

    await failed.getByRole('button', { name: 'Try again' }).click()
    await expect(tile(page, 'Lightning Bolt')).toBeVisible()
    await expect(failed).toHaveCount(0)
    await tile(page, 'Lightning Bolt').locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })
})
