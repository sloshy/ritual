import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { fulfillJson } from '../helpers/fulfill'
import { mockImportDeckApi } from '../helpers/mock-admin'
import { holdRoute } from '../helpers/hold'

type ImportPayload = {
  mode?: string
  url?: string
  content?: string
  name?: string
  syncPrintings?: boolean
}

test.describe('Import Deck Page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Import Deck")').click()
    await expect(page.locator('.section-heading')).toContainText('Import Deck')
  })

  test('URL import sends a url payload and shows success', async ({ page }) => {
    let captured: ImportPayload | undefined
    await mockImportDeckApi(page, (b) => (captured = b as ImportPayload))
    const main = page.locator('main')
    const button = main.locator('button:has-text("Import Deck")')
    await expect(button).toBeDisabled()
    await main.locator('input.form-input').fill('https://archidekt.com/decks/12345')
    await expect(button).toBeEnabled()
    await button.click()
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured).toBeDefined()
    expect(captured?.mode).toBe('url')
    expect(captured?.url).toBe('https://archidekt.com/decks/12345')
    // The printing checkbox defaults to keeping the source's exact printings.
    expect(captured?.syncPrintings).toBe(true)
  })

  test('unticking the printing checkbox sends syncPrintings: false', async ({ page }) => {
    let captured: ImportPayload | undefined
    await mockImportDeckApi(page, (b) => (captured = b as ImportPayload))
    const main = page.locator('main')
    await main.locator('input.form-input').fill('https://archidekt.com/decks/12345')
    await main.locator('.import-sync-printings input[type="checkbox"]').uncheck()
    await main.locator('button:has-text("Import Deck")').click()
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured?.syncPrintings).toBe(false)
    // Text mode never carries the field — the checkbox is URL-only.
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await expect(main.locator('.import-sync-printings')).toHaveCount(0)
  })

  test('switching to Paste Text sends a text payload with the entered name', async ({ page }) => {
    let captured: ImportPayload | undefined
    await mockImportDeckApi(page, (b) => (captured = b as ImportPayload))
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()

    const button = main.locator('button:has-text("Import Deck")')
    await expect(button).toBeDisabled()
    await main.locator('textarea.form-textarea').fill('4 Lightning Bolt\n1 Sol Ring')
    await main.locator('input.form-input').fill('My Pasted Deck')
    await expect(button).toBeEnabled()
    await button.click()

    await expect(main.locator('.alert-success')).toHaveText(
      "Successfully imported 'My Pasted Deck'",
      { timeout: 5000 },
    )
    expect(captured).toBeDefined()
    expect(captured?.mode).toBe('text')
    expect(captured?.content).toContain('4 Lightning Bolt')
    expect(captured?.name).toBe('My Pasted Deck')
    // Text mode must not send the field at all — the handler refuses it.
    expect(captured).not.toHaveProperty('syncPrintings')
    // Inputs reset after a successful import.
    await expect(main.locator('textarea.form-textarea')).toHaveValue('')
  })

  test('uploading a file reads it client-side and prefills the deck name', async ({ page }) => {
    let captured: ImportPayload | undefined
    await mockImportDeckApi(page, (b) => (captured = b as ImportPayload))
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Upload File")').click()

    await main.locator('input.file-input-hidden').setInputFiles({
      name: 'burn.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('4 Lightning Bolt\n1 Sol Ring'),
    })
    await expect(main.locator('.file-input-name')).toContainText('burn.txt')
    await expect(main.locator('input.form-input')).toHaveValue('burn')

    await main.locator('button:has-text("Import Deck")').click()
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured).toBeDefined()
    expect(captured?.mode).toBe('text')
    expect(captured?.content).toContain('4 Lightning Bolt')
    expect(captured?.name).toBe('burn')
  })

  test('the form is locked while its import is held, then cleared by the success', async ({
    page,
  }) => {
    await mockImportDeckApi(page)
    const held = await holdRoute(page, '**/api/import-deck', { method: 'POST' })
    const main = page.locator('main')
    const urlInput = main.locator('input.form-input')
    await urlInput.fill('https://archidekt.com/decks/12345')
    const button = main.locator('button[type="submit"]')
    // Two submits in one frame: the second must not send a second import.
    await main.locator('form').evaluate((f: HTMLFormElement) => {
      f.requestSubmit()
      f.requestSubmit()
    })
    await held.arrived

    await expect(main.locator('fieldset.form-lock')).toHaveAttribute('disabled')
    await expect(button).toHaveText('Importing...')
    await expect(urlInput).toBeDisabled()

    held.release()
    await expect(main.locator('.alert-success')).toBeVisible()
    await expect(main.locator('fieldset.form-lock')).not.toHaveAttribute('disabled')
    await expect(urlInput).toBeEnabled()
    await expect(urlInput).toHaveValue('')
    expect(held.requests()).toBe(1)
  })

  test('a failed import shows an error and no success alert', async ({ page }) => {
    await fulfillJson(
      page,
      '**/api/import-deck',
      { success: false, message: 'URL not supported.' },
      { status: 400 },
    )
    const main = page.locator('main')
    await main.locator('input.form-input').fill('https://example.com/decks/1')
    await main.locator('button:has-text("Import Deck")').click()
    await expect(main.locator('.alert-error')).toContainText('URL not supported.')
    await expect(main.locator('.alert-success')).toHaveCount(0)
  })
})
