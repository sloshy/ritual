import { test, expect } from '../helpers/test'
import { type Page, type Route } from '@playwright/test'
import type { RitualConfig } from '../../../src/config/ritual-config'
import type { ConfigResponse } from '../../../src/admin/api/config'
import { defaultSiteSelection } from '../../../src/config/list-selection'
import { quoteKey, type BuylistQuotesResponse } from '../../../src/buylist'
import type { BuylistQuoteBody } from '../../../src/api/buylist'
import { makeBuylistQuote, makeBuylistQuotesResponse } from '../../fixtures/cards'
import { gotoAdminDashboard, TEST_PASS, TEST_USER } from '../helpers/auth-helper'
import { openAdminPage, openDeckWithCards } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { failFirst } from '../helpers/fail-first'
import { holdRoute } from '../helpers/hold'
import {
  mockBuylistApi,
  mockConfigApi,
  mockMoveCardsApi,
  mockStatusApi,
  mockStatusResponse,
  mockTotpApi,
  MOCK_CONFIG,
  serveConfigApi,
} from '../helpers/mock-admin'

/**
 * Every admin sell surface hangs off one signal, fed by `GET /api/status`. The
 * e2e admin server runs with `--sell-mode`, so every other spec only ever sees
 * the enabled side; this one fakes the status payload to cover the other, and
 * to drive the Settings checkbox that flips it.
 *
 * The gate itself is pinned server-side in test/integration/sell-gate.test.ts,
 * and the unset-on-untick config round trip in test/integration/admin-config.
 * What is only observable here is the wiring: the editor passes the signal down
 * to its toolbar, so a toggle whose every action would 404 is never offered —
 * and a save flips every such surface with no reload.
 */

const SELL_TOGGLE = '.toolbar-sell-toggle'

/** The synthetic deck every case here appraises. */
const DECK_SLUG = 'emberwild-aggro'

/** Open the deck editor on the synthetic deck, with its card tiles rendered. */
const openSyntheticDeck = (page: Page): Promise<void> => openDeckWithCards(page, DECK_SLUG)

test.describe('Admin editors — sell mode gating', () => {
  test('the toolbar offers the sell toggle on this --sell-mode server', async ({ page }) => {
    // The positive control for the absence assertion below: without it, a
    // renamed class or a toolbar that failed to render would pass that test.
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)

    await expect(page.locator(SELL_TOGGLE)).toHaveCount(1)
  })

  test('a server reporting no sell mode renders the toolbar without the toggle', async ({
    page,
  }) => {
    await mockStatusApi(page, false)
    // Navigate after the fake is installed: the signal is read once, at boot.
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)

    await expect(page.locator('.toolbar').first()).toBeVisible()
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(0)
    // The buyer selector rides on the same signal; nothing may survive it.
    await expect(page.locator('#buylist-buyer')).toHaveCount(0)

    // Move Cards reads the same flag in all three of its panes, and has no
    // gating coverage of its own; a flag honored only by the editors would
    // leave that page offering controls whose every request would 404. Browsing
    // a list first is what makes the absence meaningful — an unbrowsed pane
    // renders no toolbar at all, so the card row below is the control.
    await mockMoveCardsApi(page)
    await openAdminPage(page, 'Move Cards')
    await page.locator('#move-list-select').selectOption('collection:move-binder')
    await expect(page.locator('.edit-btn-move')).toHaveCount(1)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(0)
  })
})

/** Handles on the faked server {@link mockSellModeServer} stands up. */
type SellModeServer = {
  /** Config bodies the Settings page has PUT, oldest first. */
  puts: () => Partial<RitualConfig>[]
}

/** Options for {@link mockSellModeServer}. */
type SellModeServerOptions = {
  /** The server was started with `--sell-mode`: its status reports sell mode on whatever is stored. */
  sellModeFlag?: boolean
}

/**
 * Stand in for a server whose stored `site.sellMode` starts at `initial`.
 *
 * The two routes are wired to one another exactly as the real server has them:
 * `GET /api/status` recomputes the effective value per request, and a
 * `PUT /api/config` replaces `site` wholesale. That is what makes the save →
 * status re-read → surfaces flip chain observable at all.
 */
async function mockSellModeServer(
  page: Page,
  initial: boolean,
  options: SellModeServerOptions = {},
): Promise<SellModeServer> {
  let stored: RitualConfig = initial
    ? // The banned printing is a canary, not sell-mode data: it is a `site`
      // sibling the page's default seeding could never reproduce, so the
      // untick test can tell "preserved the stored site" from "rebuilt it
      // from defaults" — includeDecks defaults to ['*'] either way.
      {
        ...MOCK_CONFIG,
        site: { ...defaultSiteSelection(), sellMode: true, bannedPrintings: ['tst:1'] },
      }
    : MOCK_CONFIG
  const puts: Partial<RitualConfig>[] = []
  await fulfillJson(page, '**/api/status', () =>
    mockStatusResponse(options.sellModeFlag === true || stored.site?.sellMode === true),
  )
  await fulfillJson(page, '**/api/config', (route: Route): ConfigResponse => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Partial<RitualConfig>
      puts.push(body)
      stored = { ...stored, ...body }
    }
    return { success: true, config: stored }
  })
  // The Settings page's TOTP section fetches its own state on mount; unrelated
  // to sell mode, but an unmocked request there would hit the real server and
  // leave the page in a failed state around the checkbox under test.
  await mockTotpApi(page)
  return { puts: () => puts }
}

/** Open Settings from the sidebar and wait for the page to render. */
const openSettings = (page: Page): Promise<void> => openAdminPage(page, 'Settings')

/** Save the Settings page and wait for the PUT and the success alert. */
async function saveSettings(page: Page): Promise<void> {
  const put = page.waitForRequest(
    (req) => req.url().includes('/api/config') && req.method() === 'PUT',
  )
  await page.locator('main button:has-text("Save")').click()
  await put
  await expect(page.locator('main .alert-success')).toBeVisible({ timeout: 5000 })
}

test.describe('Admin Settings — the Offer sell mode checkbox', () => {
  const SELL_CHECKBOX = 'main input[name="sellMode"]'

  test('ticking it reveals the sell surfaces with no reload', async ({ page }) => {
    const server = await mockSellModeServer(page, false)
    await mockBuylistApi(page)
    await gotoAdminDashboard(page)

    // This server offers no sell mode yet, so the editor withholds the toggle.
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(0)

    await openSettings(page)
    await expect(page.locator(SELL_CHECKBOX)).not.toBeChecked()
    await page.locator(SELL_CHECKBOX).check()
    await saveSettings(page)
    expect(server.puts().at(-1)?.site?.sellMode).toBe(true)

    // Nothing below reloads: the save re-read `GET /api/status`, so every
    // surface hanging off that flag is live for the rest of this session.
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(1)

    await openAdminPage(page, 'Refresh Cache')
    await expect(page.locator('.cache-card')).toContainText('Card Kingdom buylist')
  })

  test('unticking it hides them again, storing no sellMode key', async ({ page }) => {
    const server = await mockSellModeServer(page, true)
    await mockBuylistApi(page)
    await gotoAdminDashboard(page)

    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(1)

    await openSettings(page)
    await expect(page.locator(SELL_CHECKBOX)).toBeChecked()
    await page.locator(SELL_CHECKBOX).uncheck()
    await saveSettings(page)
    // Unticking drops the key rather than storing `false`, so `config get
    // site.sellMode` reports it unset again (the server half of that round trip
    // is pinned in test/integration/admin-config.test.ts). Asserted on a
    // *defined* `site`: `?? {}` would let "sent no site object at all" pass.
    const site = server.puts().at(-1)?.site
    expect(site).toBeDefined()
    expect(site).not.toHaveProperty('sellMode')
    // `site` replaces wholesale server-side, so the untick must not take its
    // siblings with it — a regression that dropped them is a silent destructive
    // save, not a missing checkbox. The canary is a value the page's default
    // seeding cannot reproduce (includeDecks would read ['*'] either way).
    expect(site?.bannedPrintings).toEqual(['tst:1'])

    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(0)

    // The Cache page's buylist card rides on the same flag, in the same
    // direction — the tick test's positive check, mirrored.
    await openAdminPage(page, 'Refresh Cache')
    await expect(page.locator('main button:has-text("Refresh Cache")')).toBeVisible()
    await expect(page.locator('.cache-card')).toHaveCount(0)
  })

  test('a server started with --sell-mode keeps the sell surfaces after an untick', async ({
    page,
  }) => {
    // The effective value comes from the server's status, not from the config
    // the page just saved: this server reports sell mode on whatever is stored.
    const server = await mockSellModeServer(page, true, { sellModeFlag: true })
    await mockBuylistApi(page)
    await gotoAdminDashboard(page)

    await openSettings(page)
    await page.locator(SELL_CHECKBOX).uncheck()
    await saveSettings(page)
    expect(server.puts().at(-1)?.site).not.toHaveProperty('sellMode')

    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(1)
  })
})

/**
 * Answer every quote request with an active offer for each printing asked
 * about, so the editor's tiles carry a buylist label while sell mode is on.
 */
async function offerOnEveryPrinting(page: Page): Promise<void> {
  await fulfillJson(
    page,
    '**/api/buylist/quotes',
    (route): BuylistQuotesResponse => {
      const body = route.request().postDataJSON() as BuylistQuoteBody
      return makeBuylistQuotesResponse(
        Object.fromEntries(
          body.printings.map((asked) => [
            quoteKey(asked.set, asked.collectorNumber, asked.finish),
            makeBuylistQuote({ finish: asked.finish }),
          ]),
        ),
      )
    },
    { method: 'POST' },
  )
}

test.describe('Admin sell mode quotes', () => {
  const QUOTES = '**/api/buylist/quotes'

  test('the toggle is busy from the click until the quotes land, and asks once', async ({
    page,
  }) => {
    await offerOnEveryPrinting(page)
    const held = await holdRoute(page, QUOTES, { method: 'POST' })
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)

    const toggle = page.locator(SELL_TOGGLE)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(toggle).toHaveAttribute('aria-busy', 'true')
    // The mode is on while its request is still held: the buyer select shows,
    // and no tile is quoted yet.
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect(page.locator('.card-label-buylist')).toHaveCount(0)

    held.release()
    await expect(page.locator('.card-label-buylist').first()).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-busy', 'false')
    expect(held.requests()).toBe(1)
  })

  test('a failed quote request explains itself, and off and on asks again', async ({ page }) => {
    await offerOnEveryPrinting(page)
    const quotes = await failFirst(page, QUOTES, { method: 'POST' })
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)

    const toggle = page.locator(SELL_TOGGLE)
    await toggle.click()
    await expect(page.locator('.page-stats-warning')).toContainText(
      'the quote request failed (HTTP 500)',
    )
    await expect(toggle).toHaveAttribute('aria-busy', 'false')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await expect(page.locator('.card-label-buylist').first()).toBeVisible()
    await expect(page.locator('.page-stats-warning')).toHaveCount(0)
    expect(quotes.reads()).toBe(2)
  })

  test('turning sell mode off while its quotes are out cancels the request', async ({ page }) => {
    await offerOnEveryPrinting(page)
    const held = await holdRoute(page, QUOTES, { method: 'POST' })
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)

    const firstFailed = page.waitForEvent('requestfailed', (request) =>
      request.url().includes('/api/buylist/quotes'),
    )
    const toggle = page.locator(SELL_TOGGLE)
    await toggle.click()
    await held.arrived
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(toggle).toHaveAttribute('aria-busy', 'false')
    // The page aborted the first request rather than leaving it in flight.
    expect((await firstFailed).failure()).not.toBeNull()

    // On again: the cancelled request is not waited on, the quotes are asked
    // anew, and the cancelled one left no failure behind.
    await toggle.click()
    await expect.poll(() => held.requests()).toBe(2)
    await expect(page.locator('.page-stats-warning')).toHaveCount(0)
    held.release()
    await expect(page.locator('.card-label-buylist').first()).toBeVisible()
  })
})

test.describe('Admin sell mode across the session', () => {
  test('a withdrawn offer turns sell mode off, and a returning one leaves it off', async ({
    page,
  }) => {
    await mockSellModeServer(page, true)
    await mockBuylistApi(page)
    await offerOnEveryPrinting(page)
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)
    await page.locator(SELL_TOGGLE).click()
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect(page.locator('.card-label-buylist').first()).toBeVisible()

    // A save that leaves the box alone re-reads the same offer: the mode stays on.
    await openSettings(page)
    await saveSettings(page)
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.card-label-buylist').first()).toBeVisible()

    await openSettings(page)
    await page.locator('main input[name="sellMode"]').uncheck()
    await saveSettings(page)
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(0)
    await expect(page.locator('.card-label-buylist')).toHaveCount(0)

    await openSettings(page)
    await page.locator('main input[name="sellMode"]').check()
    await saveSettings(page)
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.card-label-buylist')).toHaveCount(0)
  })

  test('an editor opened while a save re-reads the status renders its sell toggle and prices', async ({
    page,
  }) => {
    await mockSellModeServer(page, true)
    await mockBuylistApi(page)
    await offerOnEveryPrinting(page)
    await gotoAdminDashboard(page)

    // The save's status re-read stays out while the editor is opened.
    const status = await holdRoute(page, '**/api/status', { method: 'GET' })
    await openSettings(page)
    await page.locator('main button:has-text("Save")').click()
    await status.arrived
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveCount(1)
    await expect(page.locator('.card-label-price').first()).toBeVisible()
    expect(status.requests()).toBe(1)
    status.release()
  })

  test('sell mode and a picked store outlive a sign-out and sign-in', async ({ page }) => {
    // MOCK_CONFIG offers TCGplayer and Cardmarket and opens on Cardmarket.
    await mockConfigApi(page)
    await mockStatusApi(page, true)
    await offerOnEveryPrinting(page)
    // Answered here, so the shared session the other specs use stays signed in.
    await fulfillJson(page, '**/api/logout', {}, { method: 'POST' })
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)
    await page.locator(SELL_TOGGLE).click()
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await page.locator('#price-store').selectOption('tcgplayer')

    await page.locator('button:has-text("Logout")').first().click()
    await expect(page.locator('text=Sign in to continue')).toBeVisible()
    await page.fill('#auth-username', TEST_USER)
    await page.fill('#auth-password', TEST_PASS)
    await page.click('button[type="submit"]')
    await expect(page.locator('.admin-sidebar')).toBeVisible()

    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect(page.locator('#price-store')).toHaveValue('tcgplayer')
  })

  test('sell mode’s Card Kingdom default survives a navigation that re-reads a changed config', async ({
    page,
  }) => {
    const served = await serveConfigApi(page, {
      defaultPriceSource: 'tcgplayer',
      priceSources: ['tcgplayer', 'cardkingdom'],
    })
    await mockStatusApi(page, true)
    await offerOnEveryPrinting(page)
    await gotoAdminDashboard(page)
    await openSyntheticDeck(page)
    await expect(page.locator('#price-store')).toHaveValue('tcgplayer')
    await page.locator(SELL_TOGGLE).click()
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    // No store picked: sell mode puts the offer beside what Card Kingdom charges.
    await expect(page.locator('#price-store')).toHaveValue('cardkingdom')

    // Changed outside the admin; every navigation re-reads the config.
    served.set({ priceSources: ['tcgplayer', 'cardkingdom', 'cardmarket'] })
    const reread = page.waitForResponse(
      (r) => r.url().includes('/api/config') && r.request().method() === 'GET',
    )
    await openAdminPage(page, 'Move Cards')
    await (await reread).finished()
    await expect(page.locator('#price-store option')).toHaveCount(3)
    await openSyntheticDeck(page)
    await expect(page.locator(SELL_TOGGLE)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#price-store')).toHaveValue('cardkingdom')
  })
})
