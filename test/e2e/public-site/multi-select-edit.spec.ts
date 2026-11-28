import { test, expect } from '../helpers/test'
import { enterEditMode, openCardMenu, openSelectionMenu, selectCard } from '../helpers/list-ui'
import { mockPublicSiteDeckWithMultipleSections } from '../helpers/mock-public-site'
import { expectSameNode, markNode } from '../helpers/node-identity'

/**
 * Bulk edit actions on the multi-select menu, available only while a list is open
 * in edit mode. Driven against the public deck editor (which shares the
 * SelectionMenu / controller wiring with the admin editor and the flat lists),
 * asserting the state transitions each action produces in the editor's pending
 * changes — add/remove copies, full removal, move to section, and commander.
 */

test.describe('Multi-select bulk edit actions', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteDeckWithMultipleSections(page)
    await enterEditMode(page, '#/deck/test-multi-section-deck')
    // Wait for the edit action bar too, so tests drive a fully mounted editor.
    await expect(page.locator('.btn-add')).toBeVisible()
  })

  test('the edit actions appear only in edit mode', async ({ page }) => {
    await selectCard(page, 0)
    const panel = await openSelectionMenu(page)
    await expect(panel.locator('.selection-menu-item', { hasText: 'Add a copy' })).toBeVisible()
    // This deck holds a single copy of the card (a common commander-deck case), so
    // "Remove a copy" would duplicate "Remove from list" and is hidden.
    await expect(panel.locator('.selection-menu-item', { hasText: 'Remove a copy' })).toHaveCount(0)
    await expect(
      panel.locator('.selection-menu-item', { hasText: 'Remove from list' }),
    ).toBeVisible()
    await expect(
      panel.locator('.selection-menu-item', { hasText: 'Change Printing' }),
    ).toBeVisible()
    // Decks expose the commander action; sections come from the deck's own sections.
    await expect(
      panel.locator('.selection-menu-item', { hasText: 'Set as Commander' }),
    ).toBeVisible()
    await expect(
      panel.locator('.selection-menu-item', { hasText: 'Move to section…' }),
    ).toBeVisible()
  })

  test('Add a copy bumps each selected card by one, then clears the selection', async ({
    page,
  }) => {
    await selectCard(page, 0)
    await selectCard(page, 1)
    await expect(page.locator('.selection-menu-btn')).toHaveText(/Selected \(2\)/)

    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Add a copy' }).click()

    // One add per selected card → two pending changes; selection cleared.
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
    // Both bumped tiles now show a 2× quantity badge.
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(2)
  })

  test('Remove from list deletes every selected card', async ({ page }) => {
    const before = await page.locator('.card-item').count()
    await selectCard(page, 0)
    await selectCard(page, 1)

    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Remove from list' }).click()

    await expect(page.locator('.card-item')).toHaveCount(before - 2)
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
  })

  test('Move to a new section registers the create + move and clears the selection', async ({
    page,
  }) => {
    await selectCard(page, 0)
    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Move to section…' }).click()
    // The picker lists existing sections alongside the "New section…" entry.
    await expect(page.locator('.move-picker-item', { hasText: 'Main' })).toBeVisible()
    await page.locator('.move-picker-item', { hasText: 'New section…' }).click()

    // The in-app prompt replaces window.prompt for section naming.
    const input = page.locator('#text-prompt-input')
    await expect(input).toBeVisible()
    await input.fill('Sideboard')
    await page.locator('.confirm-dialog-actions button', { hasText: 'Move' }).click()

    // Moving into a brand-new section registers two pending changes (create the
    // section + move the card) and clears the selection — same as the per-card flow.
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
  })

  test('reopening the quantity prompt during its exit seeds all copies into the same field', async ({
    page,
  }) => {
    // Two copies of the first card, so Change Printing asks how many.
    await selectCard(page, 0)
    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Add a copy' }).click()
    const tile = page.locator('.card-item').nth(0)
    await expect(tile.locator('.qty-badge', { hasText: '2x' })).toBeVisible()

    const menu = await openCardMenu(page, tile)
    await menu.locator('.card-context-menu-item', { hasText: 'Change Printing' }).click()
    const input = page.locator('#change-printing-qty')
    await expect(input).toHaveValue('2')
    await input.fill('1')
    await markNode(input)

    // Cancel, then ask again before the exit animation ends. The closing
    // dialog is still modal, so the page behind it is inert to pointer input
    // and the clicks are dispatched from script.
    const probe = await page.evaluate(async (): Promise<ReopenProbe> => {
      const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
      const dialog = document.querySelector<HTMLDialogElement>('dialog:has(#change-printing-qty)')
      if (!dialog) throw new Error('no quantity dialog')
      const cancel = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
      if (!cancel) throw new Error('no Cancel button')
      cancel.click()
      await tick()
      const closing = dialog.classList.contains('is-closing')
      const menuButton = document.querySelector<HTMLElement>('.card-item .edit-btn-context')
      if (!menuButton) throw new Error('no card menu button')
      menuButton.click()
      await tick()
      const item = [...document.querySelectorAll<HTMLElement>('.card-context-menu-item')].find(
        (el) => el.textContent?.includes('Change Printing'),
      )
      if (!item) throw new Error('no Change Printing menu item')
      const stillOpen = dialog.open
      item.click()
      return { closing, stillOpen }
    })
    expect(probe.closing, 'the Cancel click started the exit animation').toBe(true)
    expect(probe.stillOpen, 'the reopen landed within the exit animation').toBe(true)

    const dialog = page.locator('dialog:has(#change-printing-qty)')
    await expect(dialog).toHaveAttribute('open', '')
    await expect(dialog).not.toHaveClass(/is-closing/)
    await expect(input).toHaveValue('2')
    // The content stayed mounted through the exit.
    await expectSameNode(input)
  })
})

/** What the script that closes and reopens the prompt saw between the two clicks. */
type ReopenProbe = { closing: boolean; stillOpen: boolean }
