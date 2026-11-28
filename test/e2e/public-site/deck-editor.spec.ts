import { test, expect } from '../helpers/test'
import { fulfillJson } from '../helpers/fulfill'
import { enterEditMode, gotoList } from '../helpers/list-ui'
import { mockPublicSiteDeckWithMultipleSections } from '../helpers/mock-public-site'

test.describe('Public deck editor', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteDeckWithMultipleSections(page)
    await gotoList(page, '#/deck/test-multi-section-deck')
  })

  test('the global Edit toggle arms edit mode on non-list pages, hinting until a list is opened', async ({
    page,
  }) => {
    // In-SPA navigation (hash, not goto) so the edit-mode signal persists.
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    const editBtn = page.locator('.btn-edit')
    // The toggle is site-wide and usable even with nothing to edit on the index.
    await expect(editBtn).toBeVisible()
    await expect(editBtn).toBeEnabled()

    // Arming edit mode off a list page shows a hint and an always-available Export
    // button, but none of the single-list editor controls (no Original/Edited toggle).
    await editBtn.click()
    await expect(editBtn).toContainText('Done')
    await expect(page.locator('.edit-mode-hint')).toBeVisible()
    await expect(page.locator('.edit-banner .btn-export')).toBeVisible()
    await expect(page.locator('.edit-banner-toggle')).toHaveCount(0)

    // Opening a list while armed drops straight into its editor — no second click.
    await page.evaluate(() => {
      window.location.hash = '#/deck/test-multi-section-deck'
    })
    await expect(page.locator('.edit-banner')).toBeVisible()
    await expect(page.locator('.edit-mode-hint')).toHaveCount(0)
    await expect(page.locator('.edit-banner-toggle')).toBeVisible()

    // Leaving edit mode from the list returns to the read-only view and clears the hint.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await expect(editBtn).toContainText('Edit')
  })

  test('the Lowest Price toggle substitutes printings, and is locked while editing', async ({
    page,
  }) => {
    const toggle = page.locator('.toolbar button.toolbar-toggle', { hasText: 'Lowest Price' })
    const creature = page.locator('.card-item').filter({ hasText: 'Test Creature' }).first()

    // Read-only view: the deck's pinned TST printing, then the cheaper CHP one.
    await expect(creature).toContainText('1.00')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(creature).toContainText('0.10')

    // Editing acts on the printing each entry actually names, so entering edit
    // mode drops the substitution and locks the toggle out.
    await enterEditMode(page)
    await expect(toggle).toHaveAttribute('aria-disabled', 'true')
    await expect(toggle).toHaveAttribute('title', /Unavailable while editing/)
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '1.00',
    )

    // Forcing a click past the aria-disabled actionability check must still not
    // turn the substitution back on — the handler itself refuses.
    await toggle.click({ force: true })
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '1.00',
    )

    // Leaving edit mode unlocks it again.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await expect(toggle).toHaveAttribute('aria-disabled', 'false')
    await toggle.click()
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '0.10',
    )
  })

  test('add-card search discloses its Scryfall backend', async ({ page }) => {
    // The public editor searches Scryfall directly (contiguous-string matching)
    // rather than the admin's local-cache term matching, so its search step
    // carries a subtle note linking to the Scryfall API docs.
    await enterEditMode(page)
    await page.locator('.btn-add').click()

    const note = page.locator('.search-source-note')
    await expect(note).toContainText('results may differ from the admin editor')
    await expect(note.locator('a')).toHaveAttribute(
      'href',
      'https://scryfall.com/docs/api/cards/autocomplete',
    )
  })

  test('edits a local copy, toggles original/edited, and exports', async ({ page }) => {
    // Published view: Edit button shown (enabled on a list), no edit banner yet.
    await expect(page.locator('.btn-edit')).toBeVisible()
    await expect(page.locator('.btn-edit')).toBeEnabled()
    await expect(page.locator('.edit-banner')).toHaveCount(0)

    // The quick-switch button sits in the top navbar row; entering edit mode (which
    // adds the second row) must not push it down.
    const quickSwitchYBefore = (await page.locator('.quick-switch-trigger').boundingBox())!.y

    // Enter edit mode.
    await enterEditMode(page)
    await expect(page.locator('.btn-add')).toBeVisible() // action bar present

    const quickSwitchYAfter = (await page.locator('.quick-switch-trigger').boundingBox())!.y
    expect(Math.abs(quickSwitchYAfter - quickSwitchYBefore)).toBeLessThanOrEqual(1)

    // The shared editor CSS is bundled for the public site: the action dock is a
    // sticky footer (not unstyled/static), and the page keeps its centered container
    // margins rather than going full-width as the admin editor does.
    await expect(page.locator('.editor-action-dock')).toHaveCSS('position', 'sticky')
    await expect(page.locator('.page-container')).toBeVisible()
    await expect(page.locator('.page-full-width')).toHaveCount(0)

    // The edit controls live in the navbar's second row, and Update Prices (now on
    // the filter toolbar) stays available even while editing.
    await expect(page.locator('.site-header .edit-banner')).toBeVisible()
    await expect(page.locator('.btn-update-prices')).toBeVisible()

    // Decrement the first card → exactly one pending change.
    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.edit-banner-label')).toHaveText(
      /Editing a local copy — not the published version \(1 change\)$/,
    )

    // Toggle to the original (read-only): the edit action bar disappears.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Original' }).click()
    await expect(page.locator('.btn-add')).toHaveCount(0)
    // Back to the edited copy: the action bar returns AND the pending edit persists.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Edited' }).click()
    await expect(page.locator('.btn-add')).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Export panel reflects the change count and enables the JSON download.
    await page.locator('.edit-banner .btn-export').click()
    await expect(page.locator('.export-panel')).toBeVisible()
    await expect(page.locator('.export-panel')).toContainText('1 change')
    await expect(
      page.locator('.export-panel button', { hasText: 'Download change list' }),
    ).toBeEnabled()
    await page.locator('.export-panel-close').click()
    await expect(page.locator('.export-panel')).toHaveCount(0)

    // Exit edit mode via the navbar Edit/Done toggle. Discarding is confirmed
    // through the in-app dialog, not a browser `window.confirm`.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await expect(page.locator('.btn-edit')).toBeVisible()
  })

  test('opt-in: saves edits to the browser and restores them after reload', async ({ page }) => {
    await page.locator('.btn-edit').click()

    // Make one pending change.
    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Save the session to the browser (opt-in, via the export panel).
    await page.locator('.edit-banner .btn-export').click()
    await page.locator('.export-panel button', { hasText: 'Save edits to this browser' }).click()
    await expect(
      page.locator('.export-panel button', { hasText: 'Clear saved edits' }),
    ).toBeVisible()
    await page.locator('.export-panel-close').click()

    // Reload — localStorage survives within the same context. No saved session is
    // applied automatically; the editor offers to restore it.
    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await page.locator('.btn-edit').click()

    const restoreBar = page.locator('.edit-restore-bar')
    await expect(restoreBar).toBeVisible()
    await expect(restoreBar).toContainText('1 change')

    // Wait for the editor to finish loading its baseline before restoring, so the
    // re-target has the live deck to match against.
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

    // Restoring re-applies the saved change: the badge returns AND the decremented
    // (qty-1 → removed) card is gone, so the deck shows one fewer card than the four
    // it shipped with.
    await restoreBar.getByRole('button', { name: 'Restore' }).click()
    await expect(restoreBar).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(3)
  })

  test('loads a change-list JSON and applies it to the current view', async ({ page }) => {
    await page.locator('.btn-edit').click()
    await expect(page.locator('.card-item')).toHaveCount(4)

    // A change file as the public exporter would produce it: remove one existing
    // card (by ID) and re-foil another. Both target cards already in the deck, so
    // re-targeting matches them and nothing is fetched from Scryfall.
    const changeFile = JSON.stringify({
      format: 'ritual-change-bundle',
      version: 1,
      moves: [],
      exportedAt: '2026-06-04T00:00:00.000Z',
      lists: [
        {
          kind: 'deck',
          slug: 'test-multi-section-deck',
          name: 'Test Multi-Section Deck',
          changes: [
            { id: 'a', timestamp: 1, action: 'remove', cardName: 'Test Creature', cardId: 1 },
            {
              id: 'b',
              timestamp: 2,
              action: 'set-finish',
              cardName: 'Alpha Creature',
              finish: 'foil',
              cardId: 2,
            },
          ],
        },
      ],
    })

    // Open the Load Changes dialog from the navbar edit row, paste, and apply.
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await expect(dialog).toBeVisible()
    await dialog.locator('.import-dialog-textarea').fill(changeFile)
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    // Both changes load with no conflicts; closing the dialog leaves them pending.
    await expect(dialog).toContainText('Loaded 2 changes')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // The edits are reflected in the live edited view: badge counts them and the
    // removed card is gone (4 → 3).
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item')).toHaveCount(3)
  })

  test('warns when a tag filter is active and an added card has no tag data', async ({ page }) => {
    // Cards added in the editor come from Scryfall search, which returns no Tagger
    // tags — so a tag filter can't match them. Stub all Scryfall calls offline so the
    // imported add's backfill never hits the network; the card stays tag-free.
    await fulfillJson(page, '**/api.scryfall.com/**', {
      object: 'list',
      total_cards: 0,
      has_more: false,
      data: [],
    })

    await page.locator('.btn-edit').click()

    // Add a brand-new card (not in the deck) via a change file — recorded as an
    // `add`, exactly like adding from search.
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 1,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [
          {
            kind: 'deck',
            slug: 'test-multi-section-deck',
            name: 'Test Multi-Section Deck',
            changes: [{ id: 'a', timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // No tag filter yet → no warning.
    await expect(page.locator('.tag-filter-warning')).toHaveCount(0)

    // Activate an Oracle Tag filter.
    await page.locator('.filter-menu > button').click()
    await page.locator('#filter-oracle-tags').fill('ramp ')

    // The warning appears and names the added, tag-free card. (Expanding it clicks
    // outside the filter panel, which dismisses the panel.)
    const warning = page.locator('.tag-filter-warning')
    await expect(warning).toBeVisible()
    await warning.locator('.tag-filter-warning-toggle').click()
    await expect(warning.locator('.tag-filter-warning-list')).toContainText('Sol Ring')

    // Removing the tag filter clears the warning.
    await page.locator('.filter-menu > button').click()
    await page.getByRole('button', { name: 'Remove Ramp' }).click()
    await expect(page.locator('.tag-filter-warning')).toHaveCount(0)
  })

  test('rejects a change bundle for the wrong list kind', async ({ page }) => {
    await page.locator('.btn-edit').click()
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 1,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [
          {
            kind: 'collection',
            slug: 'x',
            name: 'X',
            changes: [{ id: 'a', timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    await expect(dialog).toContainText('no changes for a deck (it targets: collection)')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('reopening Load Changes starts empty, without the last error', async ({ page }) => {
    await page.locator('.btn-edit').click()
    const loadChanges = page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' })
    await loadChanges.click()
    const dialog = page.locator('dialog:has(.import-dialog)')
    const textarea = dialog.locator('.import-dialog-textarea')
    await textarea.fill('not a change bundle')
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog.locator('.form-error')).toBeVisible()

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).not.toHaveAttribute('open')

    await loadChanges.click()
    await expect(dialog).toHaveAttribute('open', '')
    await expect(textarea).toHaveValue('')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
  })

  test('discard reverts pending changes', async ({ page }) => {
    await page.locator('.btn-edit').click()

    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Discard via the banner → confirm in the discard dialog.
    await page.locator('.edit-banner button', { hasText: 'Discard' }).click()
    await page.locator('.modal-shell .btn-danger').click()

    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.edit-banner')).not.toContainText('change')
  })
})
