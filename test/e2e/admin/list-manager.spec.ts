import { test, expect } from '../helpers/test'
import { type Locator, type Page, type Request } from '@playwright/test'
import { DECK_FORMAT_KEYS } from '../../../src/list/deck-format'
import { apiMessage } from '../../../src/api/result'
import type { ConfigPatch } from '../../../src/admin/site/api'
import type { DeckCreateRequest } from '../../../src/admin/api/deck-create'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { failFirst } from '../helpers/fail-first'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import {
  freshListManagerState,
  mockListManagerApi,
  type ListManagerState,
} from '../helpers/mock-admin'

/** A list-type tab of the page, by its label ("Decks", "Collections", "Wanted Lists"). */
function tab(page: Page, name: string): Locator {
  return page.locator(`.list-type-tab:has-text("${name}")`)
}

/** The same tab, matched only while it is the active one. */
function activeTab(page: Page, name: string): Locator {
  return page.locator(`.list-type-tab[data-active="true"]:has-text("${name}")`)
}

/** The row of the list named `name`. */
function row(page: Page, name: string): Locator {
  return page.locator(`.deck-list-item:has-text("${name}")`)
}

/** A request's JSON body. */
function bodyOf<T>(request: Request): T {
  return JSON.parse(request.postData() ?? '{}') as T
}

/** The next `PUT /api/config` the page sends. */
function nextConfigPut(page: Page): Promise<Request> {
  return page.waitForRequest((req) => req.url().includes('/api/config') && req.method() === 'PUT')
}

/** Fails every GET to `url` with a 500 while it is on; `stop()` lets them through. */
type FailWhile = { stop: () => void }

async function failWhile(page: Page, url: string): Promise<FailWhile> {
  let failing = true
  await page.route(url, async (route) => {
    if (!failing || route.request().method() !== 'GET') return route.fallback()
    await fulfillJsonRoute(route, { success: false }, 500)
  })
  return {
    stop: () => {
      failing = false
    },
  }
}

test.describe('List Manager', () => {
  let state: ListManagerState

  test.beforeEach(async ({ page }) => {
    state = freshListManagerState()
    await mockListManagerApi(page, state)
    await gotoAdminDashboard(page)
    await page.locator('.admin-nav-item:has-text("Manage Lists")').click()
    await expect(page.locator('.section-heading')).toContainText('Manage Lists')
  })

  test('shows the Decks tab by default and lists existing decks', async ({ page }) => {
    await expect(activeTab(page, 'Decks')).toBeVisible()
    await expect(row(page, 'Existing Deck')).toBeVisible()
  })

  test('switching tabs loads each category', async ({ page }) => {
    await tab(page, 'Collections').click()
    await expect(activeTab(page, 'Collections')).toBeVisible()
    await expect(row(page, 'Existing Collection')).toBeVisible()

    await tab(page, 'Wanted Lists').click()
    await expect(row(page, 'Existing Wanted')).toBeVisible()
  })

  test('creates a new collection and shows it in the list', async ({ page }) => {
    await tab(page, 'Collections').click()
    await page.locator('.btn-primary:has-text("New Collection")').click()
    await page.locator('.form-input').first().fill('Brand New Collection')
    await page.locator('.btn-primary:has-text("Create Collection")').click()
    await expect(row(page, 'Brand New Collection')).toBeVisible()
  })

  test('a deck is created with its format, a collection without one', async ({ page }) => {
    await page.locator('.btn-primary:has-text("New Deck")').click()
    await page.locator('input.form-input').first().fill('Fresh Deck')
    await page.locator('select.form-input').selectOption('modern')
    const deckPost = page.waitForRequest('**/api/deck/create')
    await page.locator('.btn-primary:has-text("Create Deck")').click()
    expect(bodyOf<DeckCreateRequest>(await deckPost)).toEqual({
      name: 'Fresh Deck',
      format: 'modern',
    })
    await expect(row(page, 'Fresh Deck')).toBeVisible()

    await tab(page, 'Collections').click()
    await page.locator('.btn-primary:has-text("New Collection")').click()
    await page.locator('input.form-input').first().fill('Fresh Binder')
    const collectionPost = page.waitForRequest('**/api/collection/create')
    await page.locator('.btn-primary:has-text("Create Collection")').click()
    expect(bodyOf<DeckCreateRequest>(await collectionPost)).toEqual({ name: 'Fresh Binder' })
  })

  test('previews the file name as entered, and blocks a name that cannot be one', async ({
    page,
  }) => {
    await page.locator('.btn-primary:has-text("New Deck")').click()
    const nameInput = page.locator('input.form-input').first()
    const create = page.locator('.btn-primary:has-text("Create Deck")')

    // The preview shows the exact file the server will write: case and spaces kept,
    // filename-illegal characters (`:` `?`) dropped.
    await nameInput.fill('Atraxa: Praetors? Voice')
    await expect(page.locator('.form-hint code')).toHaveText('Atraxa Praetors Voice.md')
    await expect(create).toBeEnabled()

    // A name with nothing usable left can't name a file, so creation is refused
    // in the form rather than round-tripping to a 400.
    await nameInput.fill('???')
    await expect(page.locator('.form-hint code')).toHaveCount(0)
    await expect(page.locator('.form-hint.text-danger')).toBeVisible()
    await expect(create).toBeDisabled()

    // Enter must be blocked too, not just the button — the handler applies the
    // same check, so pressing it cannot submit what the button refuses.
    await nameInput.press('Enter')
    await expect(page.locator('.form-container')).toBeVisible()
    await expect(page.locator('.alert-success')).toHaveCount(0)
  })

  test('format dropdown only appears on the Decks tab', async ({ page }) => {
    await page.locator('.btn-primary:has-text("New Deck")').click()
    await expect(page.locator('select.form-input')).toBeVisible()
    await page.locator('.btn-secondary:has-text("Cancel")').click()

    await tab(page, 'Collections').click()
    await page.locator('.btn-primary:has-text("New Collection")').click()
    await expect(page.locator('select.form-input')).toHaveCount(0)
  })

  test('format dropdown offers exactly the canonical deck formats', async ({ page }) => {
    await page.locator('.btn-primary:has-text("New Deck")').click()

    // The options are generated from DECK_FORMAT_KEYS, so the dropdown cannot offer
    // a format the API would reject (it once listed "cube", "draft", and "other").
    const values = await page
      .locator('select.form-input option')
      .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value))
    expect(values).toEqual(DECK_FORMAT_KEYS)
    await expect(page.locator('select.form-input')).toHaveValue('commander')
  })

  test('renames a collection', async ({ page }) => {
    await tab(page, 'Collections').click()
    await row(page, 'Existing Collection').locator('.btn:has-text("Rename")').click()
    const input = page.locator('.form-input').first()
    await input.fill('Renamed Collection')
    await page.locator('.btn-primary:has-text("Rename")').click()
    await expect(row(page, 'Renamed Collection')).toBeVisible()
    await expect(row(page, 'Existing Collection')).toHaveCount(0)
  })

  test('delete confirmation gates the Delete button', async ({ page }) => {
    await tab(page, 'Wanted Lists').click()
    await row(page, 'Existing Wanted').locator('.btn:has-text("Delete")').click()

    const deleteBtn = page.locator('.btn-delete:has-text("Delete Wanted List")')
    await expect(deleteBtn).toBeDisabled()

    await page.locator('.form-input').first().fill('wrong')
    await expect(deleteBtn).toBeDisabled()

    await page.locator('.form-input').first().fill('Existing Wanted')
    await expect(deleteBtn).toBeEnabled()

    await deleteBtn.click()
    await expect(row(page, 'Existing Wanted')).toHaveCount(0)
    await expect(page.locator('.alert-success')).toContainText(
      '.trash/2026-10-05T14-03-22Z-wanted-Existing Wanted',
    )
  })

  test('hiding a deck adds it to the exclude list and flips the toggle', async ({ page }) => {
    const item = row(page, 'Existing Deck')
    const toggle = item.locator('.visibility-toggle input[type="checkbox"]')
    await expect(toggle).toBeChecked()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Public')

    const put = nextConfigPut(page)
    await item.locator('.visibility-toggle').click()
    const body = bodyOf<ConfigPatch>(await put)
    // Visibility flips exclusively through the exclude list, never the include
    // list, and the PUT carries the whole `site`, deployment settings included.
    expect(body.site?.excludeDecks).toContain('Existing Deck')
    expect(body.site?.includeDecks).toEqual(['*'])
    expect(body.site?.includeCollections).toEqual(['*'])
    expect(body.site?.distDir).toBe('./public')

    await expect(toggle).not.toBeChecked()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Hidden')
    await expect(page.locator('.alert-success')).toHaveText(
      "'Existing Deck' is now hidden from the public site",
    )
  })

  test('showing a hidden deck removes it from the exclude list', async ({ page }) => {
    const item = row(page, 'Existing Deck')
    await item.locator('.visibility-toggle').click()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Hidden')

    const put = nextConfigPut(page)
    await item.locator('.visibility-toggle').click()
    const body = bodyOf<ConfigPatch>(await put)
    expect(body.site?.excludeDecks ?? []).not.toContain('Existing Deck')
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Public')
  })

  test('two toggles clicked in one frame make one save', async ({ page }) => {
    let puts = 0
    page.on('request', (req) => {
      if (req.url().includes('/api/config') && req.method() === 'PUT') puts += 1
    })
    await expect(row(page, 'Second Deck')).toBeVisible()
    await page.evaluate(() => {
      const boxes = document.querySelectorAll<HTMLInputElement>('.visibility-toggle input')
      boxes[0]?.click()
      boxes[1]?.click()
    })
    await expect(page.locator('.alert-success')).toHaveText(
      "'Existing Deck' is now hidden from the public site",
    )
    expect(puts).toBe(1)
    const second = row(page, 'Second Deck')
    await expect(second.locator('.visibility-toggle-label')).toHaveText('Public')
    await expect(second.locator('.visibility-toggle input[type="checkbox"]')).toBeChecked()
  })

  test('Edit opens the Edit Lists page on the Decks tab with the deck pre-selected', async ({
    page,
  }) => {
    // The editor loads the picked deck via a GET; return a minimal valid deck so
    // the editor mounts and its selector reflects the deep-linked slug.
    await fulfillJson(
      page,
      '**/api/deck/*',
      {
        success: true,
        deck: { name: 'Existing Deck', format: 'commander', sections: [] },
        cards: {},
        printings: {},
        lowestPriceCards: {},
        lowestPriceCardsEur: {},
        lowestPriceCardsTix: {},
        symbolMap: {},
        frontMatter: {},
        slug: 'Existing Deck',
        contentHash: 'hash',
      },
      { method: 'GET' },
    )

    await row(page, 'Existing Deck').locator('.btn:has-text("Edit")').click()

    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
    await expect(tab(page, 'Decks')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('#deck-select')).toHaveValue('Existing Deck')
  })

  test('Edit opens the Edit Lists page on the Collections tab with the collection pre-selected', async ({
    page,
  }) => {
    await fulfillJson(
      page,
      '**/api/collection/*',
      {
        success: true,
        entries: [],
        cards: {},
        printings: {},
        symbolMap: {},
        slug: 'Existing Collection',
        contentHash: 'hash',
      },
      { method: 'GET' },
    )

    await tab(page, 'Collections').click()
    await row(page, 'Existing Collection').locator('.btn:has-text("Edit")').click()

    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
    await expect(tab(page, 'Collections')).toHaveAttribute('data-active', 'true')
    await expect(page.locator('#collection-select')).toHaveValue('Existing Collection')
  })

  test('hiding a collection writes the collection exclude list, not the deck one', async ({
    page,
  }) => {
    await tab(page, 'Collections').click()
    const item = row(page, 'Existing Collection')
    const put = nextConfigPut(page)
    await item.locator('.visibility-toggle').click()
    const body = bodyOf<ConfigPatch>(await put)
    expect(body.site?.excludeCollections).toContain('Existing Collection')
    expect(body.site?.excludeDecks).toEqual([])
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Hidden')
  })

  test('fast tab switching shows the last tab’s lists', async ({ page }) => {
    const decks = await holdRoute(page, '**/api/decks', { method: 'GET' })
    await tab(page, 'Collections').click()
    await expect(row(page, 'Existing Collection')).toBeVisible()
    await tab(page, 'Decks').click()
    await decks.arrived
    await tab(page, 'Collections').click()
    await expect(activeTab(page, 'Collections')).toBeVisible()

    // The decks answer lands last, after the page settled on Collections.
    const answered = page.waitForResponse('**/api/decks')
    decks.release()
    await answered
    // An ordering point after it: a toggle's save round-trips and its outcome
    // shows, so the decks answer has been handled by the time it does.
    await row(page, 'Existing Collection').locator('.visibility-toggle').click()
    await expect(page.locator('.alert-success')).toHaveText(
      "'Existing Collection' is now hidden from the public site",
    )

    await expect(activeTab(page, 'Collections')).toBeVisible()
    await expect(page.locator('.deck-list-item')).toHaveCount(1)
    await expect(row(page, 'Existing Collection')).toBeVisible()
    await expect(row(page, 'Existing Deck')).toHaveCount(0)
  })

  test('the tab moves at once and the old rows stay, dimmed, while the next load is held', async ({
    page,
  }) => {
    const collections = await holdRoute(page, '**/api/collections', { method: 'GET' })
    await tab(page, 'Collections').click()
    await collections.arrived

    await expect(activeTab(page, 'Collections')).toBeVisible()
    await expect(row(page, 'Existing Deck')).toBeVisible()
    await expect(page.locator('.deck-list')).toHaveClass(/is-pending/)

    collections.release()
    await expect(row(page, 'Existing Collection')).toBeVisible()
    await expect(row(page, 'Existing Deck')).toHaveCount(0)
    await expect(page.locator('.deck-list')).not.toHaveClass(/is-pending/)
  })

  test('the dimmed rows of the previous tab cannot be acted on', async ({ page }) => {
    const collections = await holdRoute(page, '**/api/collections', { method: 'GET' })
    await tab(page, 'Collections').click()
    await collections.arrived

    const deck = row(page, 'Existing Deck')
    await expect(deck.locator('.btn:has-text("Rename")')).toBeDisabled()
    await expect(deck.locator('.btn:has-text("Delete")')).toBeDisabled()
    await expect(deck.locator('.visibility-toggle input[type="checkbox"]')).toBeDisabled()
    await expect(page.locator('.deck-manager-actions .btn-primary')).toBeDisabled()
    // A second tab click during the slow load still works.
    await expect(tab(page, 'Wanted Lists')).toBeEnabled()

    collections.release()
    await expect(row(page, 'Existing Collection')).toBeVisible()
    await expect(page.locator('.form-container')).toHaveCount(0)
    await expect(row(page, 'Existing Collection').locator('.btn:has-text("Delete")')).toBeEnabled()
  })

  test('a tab click closes an open form before the new tab’s lists arrive', async ({ page }) => {
    await row(page, 'Existing Deck').locator('.btn:has-text("Rename")').click()
    await expect(page.locator('.form-container')).toBeVisible()
    const collections = await holdRoute(page, '**/api/collections', { method: 'GET' })
    await tab(page, 'Collections').click()
    await collections.arrived

    // While the load is held: the form is gone, the tab has moved, the old rows dim.
    await expect(page.locator('.form-container')).toHaveCount(0)
    await expect(activeTab(page, 'Collections')).toBeVisible()
    await expect(row(page, 'Existing Deck')).toBeVisible()
    await expect(page.locator('.deck-list')).toHaveClass(/is-pending/)

    collections.release()
    await expect(row(page, 'Existing Collection')).toBeVisible()
    await expect(page.locator('.deck-list')).not.toHaveClass(/is-pending/)
    await expect(page.locator('.form-container')).toHaveCount(0)
  })

  test('a failed list load shows the error and Try again recovers', async ({ page }) => {
    const reads = await failFirst(page, '**/api/wanted')
    await tab(page, 'Wanted Lists').click()

    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load wanted lists')
    await expect(page.locator('.deck-list')).toHaveCount(0)
    await expect(tab(page, 'Decks')).toBeEnabled()

    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveCount(0)
    await expect(row(page, 'Existing Wanted')).toBeVisible()
    expect(reads.reads()).toBe(2)
  })

  test('a failed list load is left behind by switching tab', async ({ page }) => {
    await failFirst(page, '**/api/wanted')
    await tab(page, 'Wanted Lists').click()
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load wanted lists')

    await tab(page, 'Decks').click()
    await expect(failed).toHaveCount(0)
    await expect(row(page, 'Existing Deck')).toBeVisible()
  })

  test('a failed visibility toggle flips back', async ({ page }) => {
    const put = await holdRoute(page, '**/api/config', {
      method: 'PUT',
      respond: (route) =>
        fulfillJsonRoute(
          route,
          { success: false, ...apiMessage('admin.api.config.notString', { key: 'site' }) },
          400,
        ),
    })
    const item = row(page, 'Existing Deck')
    const toggle = item.locator('.visibility-toggle input[type="checkbox"]')
    const toggles = page.locator('.visibility-toggle input[type="checkbox"]')
    const sent = nextConfigPut(page)
    await item.locator('.visibility-toggle').click()
    await put.arrived
    expect(bodyOf<ConfigPatch>(await sent).site?.excludeDecks).toContain('Existing Deck')

    // While the save is out: the toggle shows the change, and the page is locked.
    await expect(toggle).not.toBeChecked()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Hidden')
    await expect(toggles).toHaveCount(2)
    for (const each of await toggles.all()) await expect(each).toBeDisabled()
    await expect(tab(page, 'Collections')).toBeDisabled()

    put.release()
    await expect(page.locator('.alert-error')).toHaveText('"site" must be a string')
    await expect(toggle).toBeChecked()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Public')
    for (const each of await toggles.all()) await expect(each).toBeEnabled()
  })

  test('Creating… stays until the new row is on screen', async ({ page }) => {
    await tab(page, 'Collections').click()
    await expect(row(page, 'Existing Collection')).toBeVisible()
    const reread = await holdRoute(page, '**/api/collections', { method: 'GET' })

    await page.locator('.btn-primary:has-text("New Collection")').click()
    await page.locator('.form-input').first().fill('Brand New Collection')
    await page.locator('.btn-primary:has-text("Create Collection")').click()
    await reread.arrived

    await expect(page.locator('.form-container .btn-primary')).toHaveText('Creating...')
    await expect(page.locator('.form-container')).toBeVisible()
    await expect(page.locator('.alert-success')).toHaveCount(0)

    reread.release()
    await expect(row(page, 'Brand New Collection')).toBeVisible()
    await expect(page.locator('.form-container')).toHaveCount(0)
    await expect(page.locator('.alert-success')).toHaveText(
      "Created collection 'Brand New Collection'",
    )
  })
})

test.describe('List Manager first load', () => {
  test('says it is loading instead of claiming there are no lists', async ({ page }) => {
    await mockListManagerApi(page, freshListManagerState())
    await gotoAdminDashboard(page)
    const decks = await holdRoute(page, '**/api/decks', { method: 'GET' })
    await page.locator('.admin-nav-item:has-text("Manage Lists")').click()
    await decks.arrived

    await expect(page.locator('main [role="status"]')).toHaveText('Loading...')
    await expect(page.locator('main')).not.toContainText('No decks found.')

    decks.release()
    await expect(row(page, 'Existing Deck')).toBeVisible()
    await expect(page.locator('main [role="status"]')).toHaveCount(0)
  })

  test('a config that cannot be read is the page’s failure, and Try again recovers', async ({
    page,
  }) => {
    const state = freshListManagerState()
    state.site.excludeDecks = ['Existing Deck']
    await mockListManagerApi(page, state)
    await gotoAdminDashboard(page)
    // Installed after boot: every config read fails until the test lets them through.
    const config = await failWhile(page, '**/api/config')
    await page.locator('.admin-nav-item:has-text("Manage Lists")').click()

    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load config')
    await expect(page.locator('.deck-list')).toHaveCount(0)

    config.stop()
    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveCount(0)
    const item = row(page, 'Existing Deck')
    await expect(item.locator('.visibility-toggle input[type="checkbox"]')).not.toBeChecked()
    await expect(item.locator('.visibility-toggle-label')).toHaveText('Hidden')
  })

  test('lists and config both failing at mount recover with two Try again clicks', async ({
    page,
  }) => {
    await mockListManagerApi(page, freshListManagerState())
    await gotoAdminDashboard(page)
    const config = await failWhile(page, '**/api/config')
    const decks = await failWhile(page, '**/api/decks')
    await page.locator('.admin-nav-item:has-text("Manage Lists")').click()

    // The boundary shows one failure at a time: the lists' first.
    const failed = page.locator('main .load-failed')
    await expect(failed).toHaveText(/Failed to load decks/)
    await expect(page.locator('.deck-list')).toHaveCount(0)

    config.stop()
    decks.stop()
    // Try again re-asks what failed: the lists load, and the config's earlier
    // failure surfaces next.
    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveText(/Failed to load config/)

    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveCount(0)
    await expect(row(page, 'Existing Deck')).toBeVisible()
    await expect(
      row(page, 'Existing Deck').locator('.visibility-toggle input[type="checkbox"]'),
    ).toBeChecked()
  })
})
