import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { mockImportChangesApi } from '../helpers/mock-admin'
import { holdRoute } from '../helpers/hold'
import { fulfillJson } from '../helpers/fulfill'
import { apiMessage } from '../../../src/api/result'
import type { ListImportResult } from '../../../src/admin/api/import-changes'

/** The deck's outcome: both of its changes applied. */
const DECK_APPLIED: ListImportResult = {
  listType: 'deck',
  slug: 'my-deck',
  name: 'My Deck',
  applied: 2,
  conflicts: [],
}

const BUNDLE = {
  format: 'ritual-change-bundle',
  version: 1,
  moves: [],
  exportedAt: '2026-06-04T00:00:00.000Z',
  lists: [
    {
      kind: 'deck',
      slug: 'my-deck',
      name: 'My Deck',
      changes: [
        { id: 'a1', timestamp: 1, action: 'add', cardName: 'Counterspell' },
        { id: 'r1', timestamp: 2, action: 'remove', cardName: 'Lightning Bolt', cardId: 2 },
      ],
    },
    {
      kind: 'collection',
      slug: 'binder',
      name: 'Binder',
      changes: [{ id: 'a2', timestamp: 3, action: 'add', cardName: 'Sol Ring' }],
    },
  ],
}

test.describe('Import Changes Page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Import Changes")').click()
    await expect(page.locator('.section-heading')).toContainText('Import Changes')
  })

  test('pasting a bundle previews every change per list, then applies it', async ({ page }) => {
    let captured: unknown
    await mockImportChangesApi(
      page,
      [
        DECK_APPLIED,
        {
          listType: 'collection',
          slug: 'binder',
          name: 'Binder',
          applied: 1,
          conflicts: [],
        },
      ],
      (body) => (captured = body),
    )
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))

    // The preview groups all pending changes by target list, with counts.
    await expect(main.getByText('3 changes across 2 lists')).toBeVisible()
    const groups = main.locator('.import-changes-preview-group')
    await expect(groups).toHaveCount(2)
    await expect(groups.nth(0)).toContainText("My Deck (deck 'my-deck') — 2 changes")
    await expect(groups.nth(0)).toContainText('Add Counterspell')
    await expect(groups.nth(0)).toContainText('Remove Lightning Bolt')
    await expect(groups.nth(1)).toContainText("Binder (collection 'binder') — 1 change")
    await expect(groups.nth(1)).toContainText('Add Sol Ring')

    // Applying is an explicit confirmation of the previewed changes.
    const apply = main.locator('button', { hasText: 'Apply 3 changes to 2 lists' })
    await apply.click()

    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    await expect(main.locator('.import-changes-result')).toHaveCount(2)
    await expect(main.locator('.import-changes-result').nth(0)).toContainText('applied 2 changes')
    expect(captured).toEqual(BUNDLE)
  })

  test('an applied list git could not commit says so on its own row', async ({ page }) => {
    await mockImportChangesApi(page, [
      {
        ...DECK_APPLIED,
        gitWarning: apiMessage('admin.api.git.commitFailed', { reason: 'hook says no' }),
      },
    ])
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))
    await main.locator('button', { hasText: 'Apply 3 changes to 2 lists' }).click()

    const row = main.locator('.import-changes-result')
    await expect(row).toContainText('applied 2 changes')
    await expect(row).toContainText('hook says no')
  })

  test('uploading a change file previews and applies it', async ({ page }) => {
    let captured: unknown
    await mockImportChangesApi(page, [DECK_APPLIED], (body) => (captured = body))
    const main = page.locator('main')

    // Upload is the page's default source method — no segmented-control click needed.
    const file = { ...BUNDLE, lists: [BUNDLE.lists[0]] }
    await main.locator('input[type="file"]').setInputFiles({
      name: 'edits.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(file)),
    })
    await expect(main.locator('.file-input-name')).toHaveText('edits.json')

    await expect(main.getByText('2 changes across 1 list')).toBeVisible()
    await main.locator('button', { hasText: 'Apply 2 changes to 1 list' }).click()

    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured).toEqual(file)
  })

  test('reports per-list conflicts, dropped notes and errors from the apply', async ({ page }) => {
    await mockImportChangesApi(page, [
      {
        listType: 'deck',
        slug: 'my-deck',
        name: 'My Deck',
        applied: 1,
        conflicts: [
          {
            change: { id: 'r9', timestamp: 9, action: 'remove', cardName: 'Ghost Card' },
            reason: 'target-not-found',
          },
        ],
      },
      {
        listType: 'collection',
        slug: 'binder',
        name: 'Binder',
        applied: 0,
        conflicts: [],
        error: "Collection 'binder' not found",
      },
    ])
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))
    await main.locator('button', { hasText: 'Apply 3 changes to 2 lists' }).click()

    await expect(main.locator('.alert-error')).toBeVisible({ timeout: 5000 })
    const results = main.locator('.import-changes-result')
    await expect(results.nth(0)).toContainText(
      'Skipped (card not found, or its line is ambiguous): Remove Ghost Card',
    )
    await expect(results.nth(1)).toContainText("Collection 'binder' not found")
    await expect(results.nth(1)).toHaveAttribute('data-error', 'true')
  })

  test('switching to a tab that holds another bundle retires the last result', async ({ page }) => {
    await mockImportChangesApi(page, [DECK_APPLIED])
    const main = page.locator('main')
    const pending = main.locator('label.form-label', { hasText: 'changes across' })

    // The Upload tab holds a one-list bundle; the Paste Text tab the whole one.
    await main.locator('input[type="file"]').setInputFiles({
      name: 'edits.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...BUNDLE, lists: [BUNDLE.lists[0]] })),
    })
    await expect(pending).toContainText('2 changes across 1 list')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))
    await main.locator('button', { hasText: 'Apply 3 changes to 2 lists' }).click()
    await expect(main.locator('.alert-success')).toBeVisible()
    await expect(main.locator('.import-changes-result')).toHaveCount(1)

    // The result described the pasted bundle, not the uploaded one.
    await main.locator('.segmented-option:has-text("Upload File")').click()
    await expect(pending).toContainText('2 changes across 1 list')
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('.import-changes-result')).toHaveCount(0)
  })

  test('the form is locked while an apply is held, and one request is sent', async ({ page }) => {
    await mockImportChangesApi(page, [DECK_APPLIED])
    const held = await holdRoute(page, '**/api/import-changes', { method: 'POST' })
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))
    const apply = main.locator('fieldset.form-lock .btn-primary')
    // Two clicks in one frame: the second must not send a second apply.
    await apply.evaluate((b: HTMLButtonElement) => {
      b.click()
      b.click()
    })
    await held.arrived

    await expect(main.locator('fieldset.form-lock')).toHaveAttribute('disabled')
    await expect(apply).toHaveText('Applying...')
    await expect(main.locator('textarea.form-textarea')).toBeDisabled()

    held.release()
    await expect(main.locator('.alert-success')).toBeVisible()
    await expect(main.locator('fieldset.form-lock')).not.toHaveAttribute('disabled')
    await expect(main.locator('textarea.form-textarea')).toBeEnabled()
    expect(held.requests()).toBe(1)
  })

  test('a refused bundle shows the server’s words and no result', async ({ page }) => {
    await fulfillJson(
      page,
      '**/api/import-changes',
      { success: false, message: 'The bundle names no lists this server has.' },
      { method: 'POST', status: 400 },
    )
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(BUNDLE))
    await main.locator('button', { hasText: 'Apply 3 changes to 2 lists' }).click()

    await expect(main.locator('.alert-error')).toHaveText(
      'The bundle names no lists this server has.',
    )
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('.import-changes-results')).toHaveCount(0)
  })

  test('rejects invalid JSON with a parse error and no apply button', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill('{"format":"other"}')

    await expect(main.locator('.alert-error')).toContainText('Invalid change bundle')
    await expect(main.locator('button', { hasText: 'Apply' })).toHaveCount(0)
  })
})
