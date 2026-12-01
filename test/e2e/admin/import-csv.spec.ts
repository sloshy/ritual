import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { fulfillJson } from '../helpers/fulfill'
import { failFirst } from '../helpers/fail-first'
import { holdRoute } from '../helpers/hold'
import { mockImportCsvApi } from '../helpers/mock-admin'
import { csvRowWarningMessage } from '../../../src/importers/csv'
import { reasonFields, syncMessage } from '../../../src/sync/message'

/** A failed row as the route reports it: its reason keyed, like the engine's. */
const MISSING_SET_ROW = {
  lineNumber: 3,
  raw: 'Arcane Signet,,',
  ...reasonFields(syncMessage('domain.import.csv.missingSet')),
  reason: 'Missing set code (required for collections)',
}

type ImportCsvPayload = {
  listType?: string
  name?: string
  mode?: string
  format?: string
  content?: string
  columns?: string
  hasHeader?: boolean
}

const CSV_TEXT = 'Name,Set,Collector Number,Quantity\nSol Ring,C19,221,2\nArcane Signet,FDN,266,1'

/** The one collection an append can target. */
const MAIN_BINDER = [{ slug: 'main-binder', name: 'Main Binder' }]

test.describe('Import CSV Page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Import CSV")').click()
    await expect(page.locator('.section-heading')).toContainText('Import CSV')
  })

  test('pasting CSV guesses the column mapping and imports a new collection', async ({ page }) => {
    let captured: ImportCsvPayload | undefined
    await mockImportCsvApi(page, (b) => (captured = b as ImportCsvPayload))
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    const button = main.locator('button[type="submit"]')
    await expect(button).toBeDisabled()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)

    // Header detection and column guesses come from the pasted content.
    await expect(main.locator('.checkbox-label input[type="checkbox"]').first()).toBeChecked()
    await expect(main.locator('select[data-field="name"]')).toHaveValue('0')
    await expect(main.locator('select[data-field="quantity"]')).toHaveValue('3')
    await expect(main.getByText('2 data rows detected')).toBeVisible()

    await main.locator('input.form-input').fill('Red Binder')
    await expect(button).toBeEnabled()
    await button.click()

    await expect(main.locator('.alert-success')).toHaveText(
      "Imported 3 cards into collection 'Red Binder'",
      { timeout: 5000 },
    )
    expect(captured).toBeDefined()
    expect(captured?.listType).toBe('collection')
    expect(captured?.mode).toBe('create')
    expect(captured?.name).toBe('Red Binder')
    expect(captured?.columns).toBe('name=1,set=2,collector-number=3,quantity=4')
    expect(captured?.hasHeader).toBe(true)
    expect(captured?.content).toContain('Sol Ring')
  })

  test('a Category header maps to the categories field, not the section', async ({ page }) => {
    let captured: ImportCsvPayload | undefined
    await mockImportCsvApi(page, (b) => (captured = b as ImportCsvPayload), undefined, [
      csvRowWarningMessage({
        kind: 'category-ignored',
        lineNumber: 2,
        cardName: 'Sol Ring',
        value: 'Ramp\tRocks',
      }),
    ])
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main
      .locator('textarea.form-textarea')
      .fill('Name,Set,Collector Number,Category\nSol Ring,C19,221,Ramp')

    // `category` used to be a section alias; it is the categories field now.
    await expect(main.locator('select[data-field="categories"]')).toHaveValue('3')
    await expect(main.locator('select[data-field="section"]')).toHaveValue('-1')

    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    // The whole spec, so a stray `section=4` cannot ride along unnoticed.
    expect(captured?.columns).toBe('name=1,set=2,collector-number=3,categories=4')
    // A non-fatal notice is news the user must see, not something the page drops.
    await expect(main.locator('.alert-warning')).toContainText('ignored category "Ramp\\tRocks"')
  })

  test('append mode lists existing collections and sends mode=append', async ({ page }) => {
    let captured: ImportCsvPayload | undefined
    await mockImportCsvApi(page, (b) => (captured = b as ImportCsvPayload))
    await fulfillJson(page, '**/api/collections', {
      collections: MAIN_BINDER,
    })
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()

    await main.locator('select.csv-target').selectOption('main-binder')

    const button = main.locator('button:has-text("Append Cards")')
    await expect(button).toBeEnabled()
    await button.click()

    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured?.mode).toBe('append')
    expect(captured?.name).toBe('main-binder')
  })

  test('a target list load that fails is reported, and Try again brings the lists', async ({
    page,
  }) => {
    await fulfillJson(page, '**/api/collections', {
      collections: MAIN_BINDER,
    })
    // The retry is held; the first request fails before it reaches the hold.
    const retried = await holdRoute(page, '**/api/collections', { method: 'GET' })
    const failed = await failFirst(page, '**/api/collections')
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()

    // A failure is not "there are no collections": it says so, with a retry.
    const loadFailed = main.locator('.load-failed')
    await expect(loadFailed).toContainText('Failed to load collections')
    await expect(main.getByText('No collections exist yet')).toHaveCount(0)
    await expect(main.locator('select.csv-target')).toBeDisabled()
    await expect(main.locator('button:has-text("Append Cards")')).toBeDisabled()

    const tryAgain = loadFailed.locator('button:has-text("Try again")')
    await tryAgain.click()
    await retried.arrived
    // The retry says it is out while its answer is held.
    await expect(tryAgain).toBeDisabled()
    retried.release()

    const target = main.locator('select.csv-target')
    await expect(target.locator('option[value="main-binder"]')).toHaveCount(1)
    await expect(loadFailed).toHaveCount(0)
    expect(failed.reads()).toBe(2)
    await target.selectOption('main-binder')
    await expect(main.locator('button:has-text("Append Cards")')).toBeEnabled()
  })

  test('a list type picked while Try again is out lands at once', async ({ page }) => {
    await fulfillJson(page, '**/api/collections', { collections: MAIN_BINDER })
    await fulfillJson(page, '**/api/wanted', {
      wantedLists: [{ slug: 'wishlist', name: 'Wishlist' }],
    })
    const retried = await holdRoute(page, '**/api/collections', { method: 'GET' })
    await failFirst(page, '**/api/collections')
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()
    await main.locator('.load-failed button:has-text("Try again")').click()
    await retried.arrived

    // The retry holds nothing else: the type, the mapping and the new type's lists move on.
    await main.locator('select.csv-list-type').selectOption('wanted')
    await expect(main.locator('select.csv-list-type')).toHaveValue('wanted')
    await expect(main.locator('select[data-field="condition"]')).toHaveCount(0)
    const target = main.locator('select.csv-target')
    await expect(target.locator('option[value="wishlist"]')).toHaveCount(1)
    await expect(main.locator('.load-failed')).toHaveCount(0)

    retried.release()
    await target.selectOption('wishlist')
    await expect(main.locator('button:has-text("Append Cards")')).toBeEnabled()
  })

  test('changing the list type clears the chosen target list', async ({ page }) => {
    // The same slug under both types: only the reset can stop it being kept.
    await fulfillJson(page, '**/api/collections', {
      collections: [{ slug: 'burn', name: 'Burn Binder' }],
    })
    await fulfillJson(page, '**/api/decks', { decks: [{ slug: 'burn', name: 'Burn' }] })
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()
    const target = main.locator('select.csv-target')
    await target.selectOption('burn')
    const button = main.locator('button:has-text("Append Cards")')
    await expect(button).toBeEnabled()

    // A collection's pick means nothing for a deck: nothing is picked for the new type.
    await main.locator('select.csv-list-type').selectOption('deck')
    await expect(target.locator('option[value="burn"]')).toHaveText('Burn')
    await expect(target).toHaveValue('')
    await expect(target.locator('option:checked')).toHaveText('Select a list...')
    await expect(button).toBeDisabled()
  })

  test('the target lists follow the list type they were loaded for', async ({ page }) => {
    await fulfillJson(page, '**/api/collections', { collections: MAIN_BINDER })
    await fulfillJson(page, '**/api/decks', { decks: [{ slug: 'burn', name: 'Burn' }] })
    const decks = await holdRoute(page, '**/api/decks', { method: 'GET' })
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()
    const target = main.locator('select.csv-target')
    await expect(target.locator('option[value="main-binder"]')).toHaveCount(1)

    await main.locator('select.csv-list-type').selectOption('deck')
    await decks.arrived
    // While the decks load, the collections are not offered as decks.
    await expect(target.locator('option[value="main-binder"]')).toHaveCount(0)
    await expect(target).toBeDisabled()
    await expect(main.getByRole('status')).toHaveText('Loading...')

    decks.release()
    await expect(target.locator('option[value="burn"]')).toHaveCount(1)
    await expect(target).toBeEnabled()
    await expect(main.getByRole('status')).toHaveCount(0)
  })

  test('a type with no lists says so, and nothing can be appended', async ({ page }) => {
    await fulfillJson(page, '**/api/collections', { collections: [] })
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('.segmented-option:has-text("Append to Existing")').click()

    await expect(main.getByText('No collections exist yet')).toBeVisible()
    await expect(main.locator('.load-failed')).toHaveCount(0)
    await expect(main.locator('button:has-text("Append Cards")')).toBeDisabled()
  })

  test('the form is locked while its import is held, and one request is sent', async ({ page }) => {
    await mockImportCsvApi(page, undefined, [MISSING_SET_ROW])
    const main = page.locator('main')
    const form = main.locator('form')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()
    await expect(main.locator('.alert-success')).toBeVisible()
    await expect(main.locator('.csv-failures')).toBeVisible()

    // A second run of the same content, submitted twice in one frame.
    const held = await holdRoute(page, '**/api/import-csv', { method: 'POST' })
    await form.evaluate((f: HTMLFormElement) => {
      f.requestSubmit()
      f.requestSubmit()
    })
    await held.arrived

    await expect(main.locator('fieldset.form-lock')).toHaveAttribute('disabled')
    await expect(main.locator('button[type="submit"]')).toHaveText('Importing...')
    await expect(main.locator('textarea.form-textarea')).toBeDisabled()
    // The first run's outcome is not shown over the second one.
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('.csv-failures')).toHaveCount(0)

    held.release()
    await expect(main.locator('.alert-success')).toHaveText(
      "Imported 3 cards into collection 'Red Binder'",
    )
    await expect(main.locator('.csv-failures')).toBeVisible()
    await expect(main.locator('fieldset.form-lock')).not.toHaveAttribute('disabled')
    await expect(main.locator('textarea.form-textarea')).toBeEnabled()
    expect(held.requests()).toBe(1)
  })

  test('a refused import shows the server’s words and no outcome rows', async ({ page }) => {
    await fulfillJson(
      page,
      '**/api/import-csv',
      { success: false, message: 'The columns spec is malformed.' },
      { method: 'POST', status: 400 },
    )
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    await expect(main.locator('.alert-error')).toHaveText('The columns spec is malformed.')
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('.csv-failures')).toHaveCount(0)
  })

  test('an import where every row failed reads as an error, with the rows', async ({ page }) => {
    await fulfillJson(
      page,
      '**/api/import-csv',
      {
        success: true,
        message: 'Imported 0 cards; 1 row failed.',
        cardCount: 0,
        failures: [MISSING_SET_ROW],
        failedCount: 1,
        warnings: [],
      },
      { method: 'POST' },
    )
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    await expect(main.locator('.csv-failures li')).toContainText('Line 3')
    await expect(main.locator('.alert-error:not(.csv-failures)')).toHaveText(
      'Imported 0 cards; 1 row failed.',
    )
    await expect(main.locator('.alert-success')).toHaveCount(0)
  })

  test('a column picked by hand survives a click on the active source tab', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    const quantity = main.locator('select[data-field="quantity"]')
    await expect(quantity).toHaveValue('3')

    await quantity.selectOption('-1')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    // A later observable change, so the absence of a re-guess is not just a race.
    await main.locator('input.form-input').fill('Red Binder')
    await expect(main.locator('input.form-input')).toHaveValue('Red Binder')
    await expect(quantity).toHaveValue('-1')
  })

  test('switching source tabs guesses the columns for the content of that tab', async ({
    page,
  }) => {
    const main = page.locator('main')
    await main.locator('input[type="file"]').setInputFiles({
      name: 'cards.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Quantity,Name\n2,Sol Ring'),
    })
    const name = main.locator('select[data-field="name"]')
    await expect(name).toHaveValue('1')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await expect(name).toHaveValue('0')

    await main.locator('.segmented-option:has-text("Upload File")').click()
    await expect(name).toHaveValue('1')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await expect(name).toHaveValue('0')
  })

  test('row failures from the server are listed with line numbers', async ({ page }) => {
    await mockImportCsvApi(page, undefined, [MISSING_SET_ROW])
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    await expect(main.locator('.csv-failures')).toBeVisible({ timeout: 5000 })
    await expect(main.locator('.csv-failures li')).toContainText('Line 3')
    await expect(main.locator('.csv-failures li')).toContainText('Missing set code')
    // A partial import still succeeded, so the success banner shows alongside.
    await expect(main.locator('.alert-success')).toBeVisible()
  })

  test('changing the CSV content clears the previous import outcome', async ({ page }) => {
    // The banner and the failure list describe the CSV that was submitted, so
    // loading a different one has to retire them — otherwise the page reports
    // the previous file's result above the new one.
    await mockImportCsvApi(page, undefined, [MISSING_SET_ROW])
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(CSV_TEXT)
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    await expect(main.locator('.csv-failures')).toBeVisible()

    await main.locator('textarea.form-textarea').fill('Name,Set\nSol Ring,C19')

    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(main.locator('.csv-failures')).toHaveCount(0)
  })

  test('a deck import requires picking a format and sends it', async ({ page }) => {
    let captured: ImportCsvPayload | undefined
    await mockImportCsvApi(page, (b) => (captured = b as ImportCsvPayload))
    const main = page.locator('main')

    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill('Quantity,Name\n4,Lightning Bolt')
    await main.locator('select.csv-list-type').selectOption('deck')
    await main.locator('input.form-input').fill('Burn')
    await main.locator('select.csv-format').selectOption('modern')

    await main.locator('button[type="submit"]').click()
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    expect(captured?.listType).toBe('deck')
    expect(captured?.format).toBe('modern')
    expect(captured?.columns).toBe('name=2,quantity=1')
  })
})
