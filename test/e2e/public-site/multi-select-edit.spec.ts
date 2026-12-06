import { test, expect } from '../helpers/test'
import { type Locator, type Page } from '@playwright/test'
import {
  enterEditMode,
  openCardMenu,
  openSelectionMenu,
  removeCardTile,
  selectCard,
  selectTile,
  selectTwoOfFour,
} from '../helpers/list-ui'
import {
  mockPublicSiteDeckWithMultipleSections,
  mockPublicSiteMultiSelectLists,
  mockSingleList,
  type SingleList,
} from '../helpers/mock-public-site'
import { makeCollectionEntry } from '../../fixtures/lists'
import type { ListType } from '../../../src/list/list-type'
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

  test('Change Printing on part of a selected line changes that many copies', async ({ page }) => {
    const creature = page.locator('.card-item[data-name="test creature"]')
    // Four copies of one line.
    for (let i = 0; i < 3; i++) {
      await creature.hover()
      await creature.locator('.edit-btn-increment').click()
    }
    await expect(creature.locator('.qty-badge')).toHaveText('4x')
    await selectTwoOfFour(page, creature)

    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Change Printing' }).click()
    const qty = page.locator('#change-printing-qty')
    await expect(qty).toHaveValue('2')
    await page.locator('dialog:has(#change-printing-qty) .btn-primary').click()
    const printings = page.locator('.search-modal .printing-select-card')
    await expect(printings.nth(2)).toBeVisible()
    await printings.nth(2).click()

    // Two copies took the new printing on a line of their own; two stayed.
    await expect(creature.locator('.qty-badge')).toHaveText(['2x', '2x'])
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

const PROBE_NAMES = ['Card A', 'Card B', 'Card C', 'Card D']

/** Cards A to D under the ids 1 to 4, as a list of `kind` holds them. */
function probeList(kind: ListType): SingleList {
  switch (kind) {
    case 'deck':
      return {
        kind,
        entries: PROBE_NAMES.map((name, i) => ({
          quantity: 1,
          name,
          set: 'tst',
          collectorNumber: String(i + 1),
          cardId: i + 1,
        })),
      }
    case 'collection':
      return {
        kind,
        entries: PROBE_NAMES.map((name, i) =>
          makeCollectionEntry({
            name,
            collectorNumber: String(i + 1),
            price: 1,
            fileOrder: i,
            cardId: i + 1,
          }),
        ),
      }
    case 'wanted':
      return {
        kind,
        entries: PROBE_NAMES.map((name, i) => ({
          name,
          price: 1,
          fileOrder: i,
          section: 'Main',
          state: 'name-only',
          cardId: i + 1,
        })),
      }
  }
}

const tileOf = (page: Page, name: string): Locator =>
  page.locator(`.card-item[data-name="${name.toLowerCase()}"]`)

test.describe('A selection stays on its card when an earlier card is removed', () => {
  for (const kind of ['deck', 'collection', 'wanted'] as const) {
    test(`on a ${kind}`, async ({ page }) => {
      await mockSingleList(page, 'probe', probeList(kind))
      await enterEditMode(page, `#/${kind}/probe`)
      await expect(page.locator('.btn-add')).toBeVisible()

      await selectTile(tileOf(page, 'Card B'))
      await removeCardTile(tileOf(page, 'Card A'))
      await expect(page.locator('.card-item')).toHaveCount(3)
      await expect(page.locator('.card-item.is-selected')).toHaveCount(1)
      await expect(page.locator('.card-item.is-selected')).toHaveAttribute('data-name', 'card b')

      const panel = await openSelectionMenu(page)
      await panel.locator('.selection-menu-item', { hasText: 'Remove from list' }).click()
      await expect(page.locator('.card-item')).toHaveCount(2)
      await expect(tileOf(page, 'Card C')).toHaveCount(1)
      await expect(tileOf(page, 'Card D')).toHaveCount(1)
    })
  }
})

test.describe('Bulk actions on part of a selected deck line', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteMultiSelectLists(page)
    await enterEditMode(page, '#/deck/ms-qty')
    await expect(page.locator('.btn-add')).toBeVisible()
    await selectTwoOfFour(page, page.locator('.card-item').first())
  })

  test('Remove from list on part of a selected line removes that many copies', async ({ page }) => {
    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Remove from list' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item .qty-badge')).toHaveText('2x')
  })

  test('Move to list on part of a selected line moves that many copies', async ({ page }) => {
    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Move to list…' }).click()
    await page.locator('.move-picker-item', { hasText: "Deck 'MS Deck A'" }).click()
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item .qty-badge')).toHaveText('2x')
  })

  // The rule's other half: a deck line holds one finish, so a per-line action
  // names the whole line whatever part of it is selected.
  test('Set as Foil on part of a selected deck line sets the whole line', async ({ page }) => {
    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Set as Foil' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(page.locator('.card-item .qty-badge')).toHaveText('4x')
    await expect(page.locator('.card-item')).toContainText('Foil')
  })
})
