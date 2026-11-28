import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { failFirst } from '../helpers/fail-first'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import { mockAuditLogApi, MOCK_AUDIT_ENTRIES } from '../helpers/mock-admin'

test.describe('Audit Log Page', () => {
  test.beforeEach(async ({ page }) => {
    await mockAuditLogApi(page)
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Audit Log")').click()
    await expect(page.locator('.section-heading')).toContainText('Audit Log')
  })

  test('refresh button fetches updated data and re-renders the table', async ({ page }) => {
    const updatedEntry = {
      ...MOCK_AUDIT_ENTRIES[0],
      username: 'refreshed-user',
      timestamp: new Date().toISOString(),
    }
    await fulfillJson(page, '**/api/audit-log*', { success: true, entries: [updatedEntry] })
    const main = page.locator('main')
    await main.locator('button:has-text("Refresh")').click()
    await expect(main.locator('.audit-table tbody')).toContainText('refreshed-user', {
      timeout: 5000,
    })
  })

  test('refresh keeps the table and dims it; a failed refresh offers a retry', async ({ page }) => {
    const main = page.locator('main')
    const scroll = main.locator('.audit-scroll')
    const refresh = main.locator('button:has-text("Refresh")')
    await expect(main.locator('.audit-table tbody tr')).toHaveCount(MOCK_AUDIT_ENTRIES.length)

    const held = await holdRoute(page, '**/api/audit-log*')
    await refresh.click()
    await held.arrived
    await expect(scroll).toHaveClass(/is-pending/)
    await expect(main.locator('.audit-table tbody tr')).toHaveCount(MOCK_AUDIT_ENTRIES.length)
    held.release()
    await expect(scroll).not.toHaveClass(/is-pending/)

    // The next request fails; the retry after it reads an entry the page has not shown.
    const retried = { ...MOCK_AUDIT_ENTRIES[0], username: 'retried-user' }
    await fulfillJson(page, '**/api/audit-log*', { success: true, entries: [retried] })
    const reads = await failFirst(page, '**/api/audit-log*')
    await refresh.click()
    const failed = main.locator('.load-failed')
    await expect(failed).toContainText('Failed to load audit log')
    await expect(main.locator('.audit-table')).toHaveCount(0)

    await failed.locator('button:has-text("Try again")').click()
    await expect(failed).toHaveCount(0)
    await expect(main.locator('.audit-table tbody tr')).toHaveCount(1)
    await expect(main.locator('.audit-table tbody')).toContainText('retried-user')
    expect(reads.reads()).toBe(2)
  })
})
