import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { setupAdminViaApi, TEST_USER, TEST_PASS, ADMIN_URL } from '../helpers/auth-helper'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import { failFirst } from '../helpers/fail-first'
import { openAdminPage } from '../helpers/editor-nav'
import { apiMessage } from '../../../src/api/result'

// This spec exercises the login flow itself, so it must start logged out
// rather than with the admin project's saved storage state.
test.use({ storageState: { cookies: [], origins: [] } })

const TRY_AGAIN = apiMessage('ui.load.retry').message

/** Fill the sign-in form with the e2e account and submit it. */
async function submitSignIn(page: Page): Promise<void> {
  await page.fill('#auth-username', TEST_USER)
  await page.fill('#auth-password', TEST_PASS)
  await page.click('button[type="submit"]')
}

/** Open the admin and wait for the sign-in form. */
async function openSignIn(page: Page): Promise<void> {
  await page.goto(ADMIN_URL)
  await page.waitForSelector('text=Sign in to continue')
}

/** What {@link mockSetupRequired} counts. */
type SetupMock = {
  /** How many `POST /api/setup` requests arrived. */
  setupPosts: () => number
}

/**
 * Answer `/api/status` with the server's real body, except that it reports
 * setup as required until a `POST /api/setup` (answered as a success here, so
 * no real account is touched) has arrived.
 */
async function mockSetupRequired(page: Page): Promise<SetupMock> {
  let setupPosts = 0
  await page.route('**/api/status', async (route) => {
    const response = await route.fetch()
    const body: unknown = await response.json()
    const real = typeof body === 'object' && body !== null ? body : {}
    await route.fulfill({ response, json: { ...real, setupRequired: setupPosts === 0 } })
  })
  await fulfillJson(
    page,
    '**/api/setup',
    () => {
      setupPosts += 1
      return { success: true }
    },
    { method: 'POST' },
  )
  return { setupPosts: () => setupPosts }
}

/** Fill the create-account form with the e2e account and a token, and submit it. */
async function submitSetup(page: Page): Promise<void> {
  await page.waitForSelector('text=Create your admin account')
  await page.fill('#auth-username', TEST_USER)
  await page.fill('#auth-password', TEST_PASS)
  await page.fill('#setup-token', 'any-token')
  await page.click('button[type="submit"]')
}

test.describe('Auth Login', () => {
  test.beforeEach(async () => {
    // Ensure admin user exists before each login test
    await setupAdminViaApi(ADMIN_URL)
  })

  test('shows login form when user exists', async ({ page }) => {
    await page.goto(ADMIN_URL)
    await expect(page.locator('text=Sign in to continue')).toBeVisible()
    await expect(page.locator('button[type="submit"]')).toContainText('Sign In')
  })

  test('shows error for wrong credentials', async ({ page }) => {
    await openSignIn(page)
    await page.fill('#auth-username', 'wronguser')
    await page.fill('#auth-password', 'wrongpass')
    await page.click('button[type="submit"]')
    await expect(page.locator('.alert-error')).toBeVisible({ timeout: 5000 })
  })

  test('a refusal the server words itself shows its own message', async ({ page }) => {
    // An address the deny list turns away is not a credentials failure, and the
    // form must not say it is.
    await fulfillJson(
      page,
      '**/api/login',
      { success: false, ...apiMessage('admin.api.server.forbidden') },
      { status: 403, method: 'POST' },
    )
    await openSignIn(page)
    await submitSignIn(page)
    await expect(page.locator('.alert-error')).toHaveText('Forbidden', { timeout: 5000 })
  })

  test('the app says so when the server status cannot be read', async ({ page }) => {
    const status = await failFirst(page, '**/api/status', { abort: true })
    await page.goto(ADMIN_URL)
    const failed = page.locator('.load-failed')
    await expect(failed).toContainText(apiMessage('admin.app.statusFailed').message)
    await expect(page.locator('#setup-token')).toHaveCount(0)
    await expect(page.locator('#auth-username')).toHaveCount(0)

    await failed.getByRole('button', { name: TRY_AGAIN }).click()
    await expect(page.locator('text=Sign in to continue')).toBeVisible()
    await expect(page.locator('#setup-token')).toHaveCount(0)
    expect(status.reads()).toBe(2)
  })

  test('the TOTP field appears when the server asks for a code, and the code is sent', async ({
    page,
  }) => {
    await fulfillJson(page, '**/api/login', { totpRequired: true }, { status: 401, method: 'POST' })
    await openSignIn(page)
    await expect(page.locator('#auth-totp')).toHaveCount(0)
    const first = page.waitForRequest(
      (request) => request.url().endsWith('/api/login') && request.method() === 'POST',
    )
    await submitSignIn(page)
    expect((await first).postDataJSON()).not.toHaveProperty('totpCode')
    await expect(page.locator('#auth-totp')).toBeVisible()
    await expect(page.locator('.alert-error')).toHaveText(
      apiMessage('admin.auth.totpRequired').message,
    )

    await page.fill('#auth-totp', '123456')
    const second = page.waitForRequest(
      (request) => request.url().endsWith('/api/login') && request.method() === 'POST',
    )
    await page.click('button[type="submit"]')
    expect((await second).postDataJSON()).toMatchObject({ totpCode: '123456' })
    await expect(page.locator('.alert-error')).toHaveText(
      apiMessage('admin.auth.totpInvalid').message,
    )
  })

  test('a server with two-factor sign-in shows the code field from the start', async ({ page }) => {
    await page.route('**/api/status', async (route) => {
      const response = await route.fetch()
      const body: unknown = await response.json()
      const real = typeof body === 'object' && body !== null ? body : {}
      await route.fulfill({ response, json: { ...real, totpEnabled: true } })
    })
    await openSignIn(page)
    await expect(page.locator('#auth-totp')).toBeVisible()
  })

  test('signing in waits for the configuration', async ({ page }) => {
    await openSignIn(page)
    const config = await holdRoute(page, '**/api/config', { method: 'GET' })
    await submitSignIn(page)
    await config.arrived

    const submit = page.locator('button[type="submit"]')
    await expect(submit).toHaveText(apiMessage('admin.auth.pleaseWait').message)
    await expect(submit).toBeDisabled()
    await expect(page.locator('#auth-username')).toBeVisible()
    await expect(page.locator('.admin-sidebar')).toHaveCount(0)
    expect(config.requests()).toBe(1)

    config.release()
    await expect(page.locator('.admin-sidebar')).toBeVisible()
    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    await expect(page.locator('#auth-username')).toHaveCount(0)
  })

  test('a configuration that cannot be read at sign-in offers Try again', async ({ page }) => {
    const config = await failFirst(page, '**/api/config')
    await openSignIn(page)
    await submitSignIn(page)

    const failed = page.locator('.load-failed')
    await expect(failed).toContainText(apiMessage('admin.settings.loadFailed').message)
    await expect(page.locator('.admin-sidebar')).toHaveCount(0)
    expect(config.reads()).toBe(1)

    await failed.getByRole('button', { name: TRY_AGAIN }).click()
    await expect(page.locator('.admin-sidebar')).toBeVisible()
    await expect(page.locator('.section-heading')).toContainText('Dashboard')
    // The failed read and its retry: the shell reads it again only on a navigation.
    expect(config.reads()).toBe(2)
    const reread = page.waitForResponse(
      (response) => response.url().includes('/api/config') && response.request().method() === 'GET',
    )
    await openAdminPage(page, 'Audit Log')
    await reread
    expect(config.reads()).toBe(3)
  })

  test('the configuration re-read on navigation keeps the shell when it fails', async ({
    page,
  }) => {
    await openSignIn(page)
    await submitSignIn(page)
    await expect(page.locator('.admin-sidebar')).toBeVisible()

    let failedReads = 0
    await page.route('**/api/config', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback()
        return
      }
      failedReads += 1
      await fulfillJsonRoute(route, { success: false }, 500)
    })
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Audit Log")').click()
    await expect(page.locator('.section-heading')).toContainText('Audit Log')
    await expect.poll(() => failedReads).toBeGreaterThan(0)
    await expect(page.locator('.load-failed')).toHaveCount(0)
    await expect(page.locator('.admin-sidebar')).toBeVisible()
  })

  test('logout returns to login form', async ({ page }) => {
    await openSignIn(page)
    await submitSignIn(page)
    await expect(page.locator('.admin-sidebar')).toBeVisible({ timeout: 10_000 })
    // Click logout button
    await page.locator('button:has-text("Logout")').first().click()
    await expect(page.locator('text=Sign in to continue')).toBeVisible({ timeout: 5000 })
  })

  test('signing out disables Logout while it is in flight, and a failed request still signs out', async ({
    page,
  }) => {
    await openSignIn(page)
    await submitSignIn(page)
    await expect(page.locator('.admin-sidebar')).toBeVisible()

    const logout = await holdRoute(page, '**/api/logout', {
      method: 'POST',
      respond: (route) => route.abort(),
    })
    const button = page.locator('button:has-text("Logout")').first()
    await button.click()
    await logout.arrived
    await expect(button).toBeDisabled()

    logout.release()
    await expect(page.locator('text=Sign in to continue')).toBeVisible()
  })
})

test.describe('Account setup', () => {
  test.beforeEach(async () => {
    // The sign-in after the (mocked) setup reaches the server with this account.
    await setupAdminViaApi(ADMIN_URL)
  })

  test('a sign-in that fails after setup ends on the sign-in form with its message', async ({
    page,
  }) => {
    const setup = await mockSetupRequired(page)
    await failFirst(page, '**/api/login', {
      method: 'POST',
      status: 401,
      body: { success: false },
    })
    await page.goto(ADMIN_URL)
    await submitSetup(page)

    await expect(page.locator('.alert-error')).toHaveText(
      apiMessage('admin.auth.setupLoginFailed').message,
    )
    await expect(page.locator('#setup-token')).toHaveCount(0)
    await expect(page.locator('text=Sign in to continue')).toBeVisible()
    await expect(page.locator('#auth-username')).toHaveValue(TEST_USER)

    const signIn = page.waitForRequest(
      (request) => request.url().endsWith('/api/login') && request.method() === 'POST',
    )
    await page.click('button[type="submit"]')
    await signIn
    await expect(page.locator('.admin-sidebar')).toBeVisible()
    expect(setup.setupPosts()).toBe(1)
  })

  test('a session probe that answers after setup does not sign the user out', async ({ page }) => {
    await mockSetupRequired(page)
    // Hold only the boot probe, then answer it "no session"; later requests
    // to the same route reach the server.
    const probeReleased = Promise.withResolvers<void>()
    const probeAnswered = Promise.withResolvers<void>()
    let decksRequests = 0
    await page.route('**/api/decks', async (route) => {
      decksRequests += 1
      if (decksRequests > 1) {
        await route.fallback()
        return
      }
      await probeReleased.promise
      await fulfillJsonRoute(route, { success: false }, 401)
      probeAnswered.resolve()
    })
    await page.goto(ADMIN_URL)
    await submitSetup(page)
    await expect(page.locator('.admin-sidebar')).toBeVisible()

    probeReleased.resolve()
    await probeAnswered.promise
    await expect(page.locator('.admin-sidebar')).toBeVisible()
    await expect(page.locator('#auth-username')).toHaveCount(0)
  })
})
