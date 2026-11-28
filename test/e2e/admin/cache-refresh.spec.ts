import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import type { BuylistQuoteRequest, BuylistQuotesResponse } from '../../../src/buylist'
import type { BuylistQuoteBody } from '../../../src/api/buylist'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openAdminPage, openDeckWithCards } from '../helpers/editor-nav'
import {
  cacheRefreshDownloadFrame,
  cacheRefreshProgressFrame,
  mockCacheRefreshApi,
  emitStreamConnectionError,
  emitStreamEvent,
  mockBuylistApi,
  mockStatusApi,
} from '../helpers/mock-admin'
import { SYNTHETIC_DECK_SLUG } from '../helpers/synthetic-workspace'
import { fulfillJson } from '../helpers/fulfill'
import { failFirst } from '../helpers/fail-first'
import { holdRoute } from '../helpers/hold'
import { syncMessage } from '../../../src/sync/message'
import { apiMessage } from '../../../src/api/result'

test.describe('Cache Refresh Page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Refresh Cache')
  })

  test('clicking refresh shows progress stages then completion', async ({ page }) => {
    await mockCacheRefreshApi(page)
    const main = page.locator('main')
    await main.locator('button:has-text("Refresh Cache")').click()

    // A step before the download has a line of its own too.
    await emitStreamEvent(
      page,
      'progress',
      cacheRefreshProgressFrame('metadata', syncMessage('domain.cache.refresh.fetchingMetadata')),
    )
    await expect(main.locator('.progress-message')).toHaveText(
      'Fetching bulk data metadata from Scryfall…',
    )

    await emitStreamEvent(page, 'progress', cacheRefreshDownloadFrame())
    await expect(main.locator('.progress-stages')).toBeVisible({ timeout: 5000 })
    await expect(main.locator('.progress-message')).toHaveText('Processing: 50% (36.25/72.50 MiB)')
    // The streamed pipeline has exactly two stages: the download (which parses
    // and processes cards as bytes arrive) and the cache save.
    await expect(main.locator('.progress-stage')).toHaveCount(2)
    await expect(main.locator('.progress-stage[data-status="active"]')).toContainText(
      'Downloading & processing card data',
    )

    await emitStreamEvent(
      page,
      'progress',
      cacheRefreshProgressFrame('save', syncMessage('domain.cache.refresh.saving')),
    )
    await expect(main.locator('.progress-stage[data-status="done"]')).toContainText(
      'Downloading & processing card data',
    )
    await expect(main.locator('.progress-stage[data-status="active"]')).toContainText(
      'Saving to cache',
    )
    await expect(main.locator('.progress-message')).toHaveText('Saving to cache…')

    await emitStreamEvent(page, 'done', apiMessage('admin.api.cache.refreshed'))
    await expect(main.locator('.alert-success')).toHaveText('Cache refreshed successfully')
    // Completion collapses the progress UI and re-enables the button.
    await expect(main.locator('.progress-stages')).toHaveCount(0)
    await expect(main.locator('button:has-text("Refresh Cache")')).toBeEnabled()
  })

  test('a stream that drops mid-refresh reports it instead of starting another', async ({
    page,
  }) => {
    const mocks = await mockCacheRefreshApi(page)
    const main = page.locator('main')
    await main.locator('button:has-text("Refresh Cache")').click()
    await emitStreamEvent(page, 'progress', cacheRefreshDownloadFrame())

    // A frame arrived, so the refresh is running server-side: the drop must not
    // re-issue it (a second refresh would only time out on the first's lock).
    await emitStreamConnectionError(page)
    await expect(main.locator('.alert-error')).toHaveText(
      'Lost the connection to the cache refresh. It is still running on the server; reload the page in a few minutes before refreshing again.',
    )
    expect(mocks.postedRefreshes()).toBe(0)
    await expect(main.locator('button:has-text("Refresh Cache")')).toBeEnabled()
  })

  test('a stream that never connects falls back to one plain refresh', async ({ page }) => {
    const mocks = await mockCacheRefreshApi(page)
    const main = page.locator('main')
    await main.locator('button:has-text("Refresh Cache")').click()

    await emitStreamConnectionError(page)
    await expect(main.locator('.alert-success')).toHaveText('Cache refreshed successfully')
    expect(mocks.postedRefreshes()).toBe(1)
  })

  test('a failed plain refresh shows the server’s refusal', async ({ page }) => {
    await mockCacheRefreshApi(page)
    await failFirst(page, '**/api/cache/refresh', {
      method: 'POST',
      body: {
        success: false,
        ...syncMessage('domain.cache.downloadFailed', { error: 'socket hang up' }),
      },
    })
    const main = page.locator('main')
    await main.locator('button:has-text("Refresh Cache")').click()

    await emitStreamConnectionError(page)
    await expect(main.locator('.alert-error')).toHaveText(
      'Card cache download failed: socket hang up',
    )
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('button:has-text("Refresh Cache")')).toBeEnabled()
  })
})

test.describe('Cache Refresh Page — Card Kingdom buylist', () => {
  // The card fetches its status on mount, so the route must be intercepted
  // before the page is opened — unlike the cache-refresh stream above, which is
  // only reached on click. Hence: land on the dashboard, install the mock, then
  // navigate to the page.
  const openCacheRefresh = (page: Page): Promise<void> => openAdminPage(page, 'Refresh Cache')

  /** The synthetic deck every re-quote case appraises. */
  const DECK_SLUG = 'emberwild-aggro'

  /**
   * Answer `POST /api/buylist/quotes` and record the printings each call asked
   * about. The bodies, not a bare count: what makes a re-quote test about the
   * store's reset rather than about a request tally is that the *same*
   * printings were asked a second time.
   */
  async function recordQuoteRequests(page: Page): Promise<BuylistQuoteRequest[][]> {
    const asked: BuylistQuoteRequest[][] = []
    await fulfillJson(
      page,
      '**/api/buylist/quotes',
      (route): BuylistQuotesResponse => {
        const body = route.request().postDataJSON() as BuylistQuoteBody
        asked.push(body.printings)
        return {
          success: true,
          buyer: 'cardkingdom',
          quotes: {},
          feedCreatedAt: '2026-08-04 06:06:09',
          feedRetrievedAt: 1785850800000,
          stale: false,
          productCount: 149978,
        }
      },
      { method: 'POST' },
    )
    return asked
  }

  /**
   * Open the re-quote deck, switch sell mode on, and wait for its one quote
   * request. The mode actually landed, so that request is the engage's and not
   * a stray from some other effect.
   */
  async function quoteDeckInSellMode(page: Page, asked: BuylistQuoteRequest[][]): Promise<void> {
    await openDeckWithCards(page, DECK_SLUG)
    await page.locator('.toolbar-sell-toggle').click()
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect.poll(() => asked.length).toBe(1)
  }

  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
  })

  test('the buylist card reports the cached feed and refreshes it on demand', async ({ page }) => {
    await mockBuylistApi(page)
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    await expect(card).toContainText('Card Kingdom buylist')
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')

    await card.locator('button:has-text("Refresh buylist")').click()
    await expect(card.locator('.cache-card-status')).toContainText('Buylist updated')
  })

  test('a workspace with no buylist yet shows an empty state, not an error', async ({ page }) => {
    await mockBuylistApi(page, { status: 'missing' })
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    // The 503 is the normal first-run state: offer the button, don't alarm.
    await expect(card.locator('.cache-card-empty')).toContainText('No buylist has been downloaded')
    await expect(card.locator('.cache-card-error')).toHaveCount(0)
    await expect(card.locator('button:has-text("Refresh buylist")')).toBeEnabled()
  })

  test('a failed feed status offers Try again inside the card', async ({ page }) => {
    await mockBuylistApi(page)
    // The first status read fails with nothing worded; every later one reaches the mock.
    const status = await failFirst(page, '**/api/buylist/status')
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    const failed = card.locator('.load-failed.cache-card-error')
    await expect(failed).toContainText('Failed to read the buylist status')
    // The button sits outside the boundary: a refresh is still on offer.
    await expect(card.locator('button:has-text("Refresh buylist")')).toBeEnabled()

    await failed.locator('button:has-text("Try again")').click()
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')
    await expect(card.locator('.load-failed')).toHaveCount(0)
    expect(status.reads()).toBe(2)
  })

  test('a refresh after a failed status read shows the fresh status', async ({ page }) => {
    await mockBuylistApi(page)
    const status = await failFirst(page, '**/api/buylist/status')
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    await expect(card.locator('.load-failed.cache-card-error')).toBeVisible()

    await card.locator('button:has-text("Refresh buylist")').click()
    await expect(card.locator('.cache-card-status')).toContainText('Buylist updated')
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')
    await expect(card.locator('.load-failed')).toHaveCount(0)
    expect(status.reads()).toBe(2)
  })

  test('a failed refresh shows the server’s words and leaves the status as it was', async ({
    page,
  }) => {
    await mockBuylistApi(page, {
      refreshFailure: syncMessage('domain.cache.cardKingdom.downloadHttpFailed', { status: 503 }),
    })
    let statusReads = 0
    page.on('request', (request) => {
      if (request.url().includes('/api/buylist/status')) statusReads += 1
    })
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')
    expect(statusReads).toBe(1)

    await card.locator('button:has-text("Refresh buylist")').click()
    await expect(card.locator('.cache-card-status')).toHaveText(
      'Card Kingdom feed download failed: HTTP 503',
    )
    await expect(card.locator('button:has-text("Refresh buylist")')).toBeEnabled()
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')
    await expect(card.locator('.cache-card-warnings')).toHaveCount(0)
    // A failed download changed nothing on disk, so the status is not asked again.
    expect(statusReads).toBe(1)
  })

  test('a refresh in flight disables the button and hides the last outcome', async ({ page }) => {
    await mockBuylistApi(page)
    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    const button = card.locator('button.btn-secondary')
    await button.click()
    await expect(card.locator('.cache-card-status')).toContainText('Buylist updated')

    const held = await holdRoute(page, '**/api/sell/refresh*', { method: 'POST' })
    await button.click()
    await held.arrived
    await expect(button).toBeDisabled()
    await expect(button).toHaveText('Downloading…')
    await expect(card.locator('.cache-card-status')).toHaveCount(0)

    held.release()
    await expect(card.locator('.cache-card-status')).toContainText('Buylist updated')
    await expect(button).toBeEnabled()
    await expect(button).toHaveText('Refresh buylist')
  })

  test('a refresh that brings down a new feed makes the editors re-quote', async ({ page }) => {
    // Quotes are answered (rather than left to the real server, whose synthetic
    // workspace has no feed) because only a *settled* printing is never asked
    // about again — a failed request is retried anyway, which would make the
    // second request below prove nothing.
    const asked = await recordQuoteRequests(page)
    await mockBuylistApi(page)

    await quoteDeckInSellMode(page, asked)

    await openCacheRefresh(page)
    await page.locator('.cache-card button:has-text("Refresh buylist")').click()
    await expect(page.locator('.cache-card-status')).toContainText('Buylist updated')

    // Sell mode is a global mode, so reopening the editor quotes its cards
    // again — and the refresh dropped every quote already resolved in this
    // session, so those printings are asked about a second time. Without that
    // reset they stay settled and this editor would price the old feed forever.
    await openDeckWithCards(page, DECK_SLUG)
    await expect.poll(() => asked.length).toBe(2)
    // The identity of the second request is the whole point: the *same*
    // printings, re-asked against the feed just downloaded. A bare count is
    // satisfied by any stray duplicate.
    expect(asked[1]).toEqual(asked[0])
  })

  test('a refresh pressed while the status loads shows both when they land', async ({ page }) => {
    await mockBuylistApi(page)
    const status = await holdRoute(page, '**/api/buylist/status', { method: 'GET' })
    await openCacheRefresh(page)
    await status.arrived
    const card = page.locator('.cache-card')
    await card.locator('button:has-text("Refresh buylist")').click()

    status.release()
    await expect(card.locator('.cache-card-status')).toContainText('Buylist updated')
    await expect(card.locator('.cache-card-facts')).toContainText('149,978')
    await expect(card.locator('.load-failed')).toHaveCount(0)
  })

  test('leaving the page during the download still makes the editors re-quote', async ({
    page,
  }) => {
    const asked = await recordQuoteRequests(page)
    await mockBuylistApi(page)
    await quoteDeckInSellMode(page, asked)

    await openCacheRefresh(page)
    const download = await holdRoute(page, '**/api/sell/refresh*', { method: 'POST' })
    await page.locator('.cache-card button:has-text("Refresh buylist")').click()
    await download.arrived

    // The card is gone by the time the download answers; the store is the
    // app's, so the reset still runs and the open editor asks again.
    await openDeckWithCards(page, DECK_SLUG)
    download.release()
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1]).toEqual(asked[0])
  })

  test('a refresh that changed nothing leaves the session’s quotes settled', async ({ page }) => {
    // The other side of the `if (data.refreshed)` gate: a still-fresh copy
    // changed no feed on disk, so the store is already quoting exactly it and
    // dropping every settled key would only buy a round of identical requests.
    const asked = await recordQuoteRequests(page)
    await mockBuylistApi(page, { refresh: { refreshed: false } })

    await quoteDeckInSellMode(page, asked)

    await openCacheRefresh(page)
    await page.locator('.cache-card button:has-text("Refresh buylist")').click()
    // The card words a clean run the same either way — the outcome that differs
    // is below, in what the store still holds.
    await expect(page.locator('.cache-card-status')).toContainText('Buylist updated')

    // Ordering by a *guaranteed later request*, not a sleep: the second deck
    // carries printings this session never settled (Sol Ring, Counterspell),
    // so opening it must issue exactly one new request — which arrives after
    // any re-ask the reopened first deck would wrongly have made. A reset here
    // would read as length 3, or as asked[1] repeating asked[0].
    await openDeckWithCards(page, DECK_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible()
    await openDeckWithCards(page, SYNTHETIC_DECK_SLUG)
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1]).not.toEqual(asked[0])
  })

  test('a refresh that fell back to the stale feed reports it was not updated', async ({
    page,
  }) => {
    // The third outcome: the download failed and the older feed stayed in
    // place. Reported as a warning rather than an error — the card still has
    // prices to show — and it must not reset the store either.
    const asked = await recordQuoteRequests(page)
    await mockBuylistApi(page, {
      refresh: {
        refreshed: false,
        staleFallback: syncMessage('domain.cache.cardKingdom.downloadHttpFailed', { status: 503 }),
      },
    })

    await quoteDeckInSellMode(page, asked)

    await openCacheRefresh(page)
    const card = page.locator('.cache-card')
    await card.locator('button:has-text("Refresh buylist")').click()
    await expect(card.locator('.cache-card-status')).toContainText('was not updated')
    await expect(card.locator('.cache-card-warnings li')).toHaveText(
      'Card Kingdom feed download failed: HTTP 503',
    )

    // Same guaranteed-later-request ordering as the still-fresh case above.
    await openDeckWithCards(page, DECK_SLUG)
    await expect(page.locator('.card-item').first()).toBeVisible()
    await openDeckWithCards(page, SYNTHETIC_DECK_SLUG)
    await expect.poll(() => asked.length).toBe(2)
    expect(asked[1]).not.toEqual(asked[0])
  })

  test('a server without sell mode does not offer the buylist card at all', async ({ page }) => {
    // The e2e admin server runs with `--sell-mode`; this is the other server,
    // faked at its boot payload. Its sell routes 404, so a card whose every
    // button would fail must not be rendered.
    await mockStatusApi(page)
    await mockBuylistApi(page)
    // Re-navigate so the app boots against the faked status.
    await gotoAdminDashboard(page)
    await openCacheRefresh(page)

    // The Scryfall half is the control: the page rendered, the buylist card is
    // the only thing withheld.
    await expect(page.locator('main button:has-text("Refresh Cache")')).toBeVisible()
    await expect(page.locator('.cache-card')).toHaveCount(0)
  })
})
