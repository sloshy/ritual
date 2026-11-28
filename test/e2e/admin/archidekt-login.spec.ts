import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { failFirst } from '../helpers/fail-first'
import { fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import {
  ARCHIDEKT_LOGGED_IN as LOGGED_IN_VALID,
  ARCHIDEKT_NOT_LOGGED_IN as NOT_LOGGED_IN,
  ARCHIDEKT_SESSION_EXPIRED as SESSION_EXPIRED,
} from '../helpers/mock-admin'
import type { ArchidektLoginStatus } from '../../../src/auth/interfaces'

/** Handle on {@link mockArchidekt}: what the next status read reports. */
type ArchidektMock = { setStatus: (next: ArchidektLoginStatus) => void }

// Intercept both the status GET and the login POST on the shared endpoint.
async function mockArchidekt(
  page: Page,
  status: ArchidektLoginStatus,
  loginSuccess = true,
): Promise<ArchidektMock> {
  let current = status
  await page.route('**/api/login/archidekt', async (route) => {
    if (route.request().method() === 'GET') {
      await fulfillJsonRoute(route, current)
    } else {
      await fulfillJsonRoute(
        route,
        {
          success: loginSuccess,
          message: loginSuccess ? 'Logged in to Archidekt' : 'Login failed',
        },
        loginSuccess ? 200 : 401,
      )
    }
  })
  return {
    setStatus: (next) => {
      current = next
    },
  }
}

async function gotoArchidekt(page: Page): Promise<void> {
  await page.locator('.admin-nav-item:has-text("Archidekt Login")').click()
  await expect(page.locator('.section-heading')).toContainText('Archidekt Login')
}

test.describe('Archidekt Login Page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
  })

  test('login button enables only when both fields are filled', async ({ page }) => {
    await mockArchidekt(page, NOT_LOGGED_IN)
    await gotoArchidekt(page)
    const button = page.locator('button:has-text("Login to Archidekt")')
    // Disabled when empty
    await expect(button).toBeDisabled()
    // Still disabled with only username
    await page.fill('input[type="text"]', 'myuser')
    await expect(button).toBeDisabled()
    // Enabled when both are filled
    await page.fill('input[type="password"]', 'mypass')
    await expect(button).toBeEnabled()
  })

  test('signing in stays busy until the new session is on screen', async ({ page }) => {
    const archidekt = await mockArchidekt(page, NOT_LOGGED_IN)
    await gotoArchidekt(page)
    await expect(page.locator('.archidekt-status')).toContainText('Not signed in')
    archidekt.setStatus(LOGGED_IN_VALID)
    const reread = await holdRoute(page, '**/api/login/archidekt', { method: 'GET' })

    await page.fill('input[type="text"]', 'myuser')
    await page.fill('input[type="password"]', 'mypass')
    await page.locator('button:has-text("Login to Archidekt")').click()
    await reread.arrived
    const busy = page.locator('form.form-container button[type="submit"]')
    await expect(busy).toBeDisabled()
    await expect(busy).toHaveText('Logging in...')

    reread.release()
    await expect(page.locator('.archidekt-status .alert-success')).toContainText(
      'Signed in as testuser',
    )
    await expect(
      page.locator('.archidekt-status-row', { hasText: 'Current login (access token)' }),
    ).toContainText('valid for')
    await expect(
      page.locator('main .alert-success', { hasText: 'Logged in to Archidekt' }),
    ).toBeVisible()
    await expect(page.locator('input[type="password"]')).toHaveValue('')
  })

  test('a refused sign-in shows the server’s words and keeps the form', async ({ page }) => {
    await mockArchidekt(page, NOT_LOGGED_IN, false)
    await gotoArchidekt(page)
    await page.fill('input[type="text"]', 'myuser')
    await page.fill('input[type="password"]', 'mypass')
    await page.locator('button:has-text("Login to Archidekt")').click()

    await expect(page.locator('main .alert-error')).toContainText('Login failed')
    await expect(page.locator('button:has-text("Login to Archidekt")')).toBeEnabled()
    // The password is kept for another try.
    await expect(page.locator('input[type="password"]')).toHaveValue('mypass')
  })

  test('shows token validity when signed in', async ({ page }) => {
    await mockArchidekt(page, LOGGED_IN_VALID)
    await gotoArchidekt(page)

    await expect(page.locator('.alert-success')).toContainText('Signed in as testuser')
    await expect(
      page.locator('.archidekt-status-row', { hasText: 'Current login (access token)' }),
    ).toContainText('valid for')
    await expect(page.locator('.archidekt-status-row', { hasText: 'Refresh token' })).toContainText(
      'valid for',
    )
  })

  test('shows a login-required message when the session has expired', async ({ page }) => {
    await mockArchidekt(page, SESSION_EXPIRED)
    await gotoArchidekt(page)

    await expect(page.locator('.alert-error')).toContainText(
      'A login is required to use Archidekt account features',
    )
    await expect(page.locator('.archidekt-status-row', { hasText: 'Refresh token' })).toContainText(
      'expired',
    )
  })

  test('a status that cannot be read offers Try again', async ({ page }) => {
    await mockArchidekt(page, LOGGED_IN_VALID)
    const status = await failFirst(page, '**/api/login/archidekt')
    await gotoArchidekt(page)

    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Could not load Archidekt login status.')
    // The form does not wait on the status.
    await expect(page.locator('button:has-text("Login to Archidekt")')).toBeVisible()

    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveCount(0)
    await expect(page.locator('.alert-success')).toContainText('Signed in as testuser')
    expect(status.reads()).toBe(2)
  })
})
