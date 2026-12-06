import { test, expect } from '../helpers/test'
import { type Locator, type Page } from '@playwright/test'
import {
  enterEditMode,
  gotoList,
  openSelectionMenu,
  selectCard,
  selectTwoOfFour,
} from '../helpers/list-ui'
import { mockPublicSiteMultiSelectLists } from '../helpers/mock-public-site'

/**
 * Cross-list selection: selections are held globally, so they survive navigating
 * to another list. A navbar "All Selected (N)" button then appears (because cards
 * are selected on a different list) and acts on the whole selection. Also covers
 * the name-only printing prompt during a bulk "Add to Trade".
 */
test.describe('Cross-list multi-select', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test.beforeEach(async ({ page }) => {
    await mockPublicSiteMultiSelectLists(page)
  })

  test('navbar all-lists button is always visible and persists across navigation', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')

    // Selecting a card shows the navbar button immediately — even though the only
    // selection is on the list currently in view.
    await page
      .locator('.card-item')
      .nth(0)
      .locator('.card-binder')
      .click({
        modifiers: ['ControlOrMeta'],
      })
    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(1\)/)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // The navbar button persists on a non-list page (the index has no toolbar).
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)
    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveCount(0)

    // Navigate to deck B within the SPA (no reload, so the selection persists).
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-b'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck B')
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // Selecting a card on B raises the cross-list total to 2; the toolbar still
    // shows just B's count.
    await page
      .locator('.card-item')
      .nth(0)
      .locator('.card-binder')
      .click({
        modifiers: ['ControlOrMeta'],
      })
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(2\)/)
    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(1\)/)

    // Clear all selections from the navbar menu wipes both lists.
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'Clear all selections' }).click()
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)
    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveCount(0)
  })

  test('the All Selected menu opens a modal to view, regroup, remove, and clear', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')

    // Select both cards on deck A.
    await page
      .locator('.card-item')
      .nth(0)
      .locator('.card-binder')
      .click({
        modifiers: ['ControlOrMeta'],
      })
    await page
      .locator('.card-item')
      .nth(1)
      .locator('.card-binder')
      .click({
        modifiers: ['ControlOrMeta'],
      })

    // Select the card on deck B too (cross-list total = 3).
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-b'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck B')
    await page
      .locator('.card-item')
      .nth(0)
      .locator('.card-binder')
      .click({
        modifiers: ['ControlOrMeta'],
      })

    // Open the "view all selections" modal from the navbar menu.
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()

    const modal = page.locator('.selection-modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.selection-modal-title')).toContainText('Selected Cards (3)')
    await expect(modal.locator('.selection-modal-row')).toHaveCount(3)
    // Selection-order mode shows each card's source.
    await expect(modal.locator('.selection-modal-row-source').first()).toContainText(
      'Deck · MS Deck A',
    )

    // The foil + condition of the Sol Ring copy are shown alongside its printing.
    await expect(modal).toContainText('C19:221 · Foil · LP')

    // Hovering a row shows the card-art preview, like the list view on a list page.
    await modal.locator('.selection-modal-row').first().hover()
    await expect(page.locator('.selection-modal-tooltip.visible')).toBeVisible({ timeout: 2000 })
    // Moving off the rows hides it again.
    await modal.locator('.selection-modal-title').hover()
    await expect(page.locator('.selection-modal-tooltip.visible')).toHaveCount(0)

    // Grouping by source produces one header per list.
    await modal.locator('.view-toggle button', { hasText: 'By source' }).click()
    await expect(modal.locator('.selection-modal-group-header')).toHaveCount(2)
    await expect(modal.locator('.selection-modal-group-header').first()).toContainText('MS Deck A')

    // Removing a single card drops the count.
    await modal.locator('.selection-modal-row-remove').first().click()
    await expect(modal.locator('.selection-modal-row')).toHaveCount(2)
    await expect(modal.locator('.selection-modal-title')).toContainText('Selected Cards (2)')

    // The pressed copy button confirms on itself, then reverts to its idle label.
    const copyBtn = modal.locator('.selection-modal-actions .btn').first()
    await expect(copyBtn).toHaveText('Copy as Text')
    await copyBtn.click()
    await expect(copyBtn).toHaveText('Copied!')
    await expect(copyBtn).toHaveText('Copy as Text')

    // Clearing from the modal closes it and removes the navbar button.
    await modal.locator('button', { hasText: 'Clear all selections' }).click()
    await expect(page.locator('.selection-modal')).not.toBeVisible()
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)
  })

  /** Every card on both multi-select decks: A's two and B's one. */
  const DECKS = {
    'ms-a': { title: 'MS Deck A', cards: 2 },
    'ms-b': { title: 'MS Deck B', cards: 1 },
  } as const
  type DeckSlug = keyof typeof DECKS

  /** Select every card on both decks, visiting `end` last so it is the list in view. */
  async function selectAcrossDecks(page: Page, end: DeckSlug): Promise<void> {
    const order: DeckSlug[] = end === 'ms-a' ? ['ms-b', 'ms-a'] : ['ms-a', 'ms-b']
    for (const slug of order) {
      await page.evaluate((hash) => {
        window.location.hash = hash
      }, `#/deck/${slug}`)
      await expect(page.locator('.page-title')).toHaveText(DECKS[slug].title)
      for (let i = 0; i < DECKS[slug].cards; i++) await selectCard(page, i)
    }
  }

  /** Open the Selected Cards dialog from the toolbar's per-list menu. */
  async function openPageSelectionView(page: Page): Promise<Locator> {
    const menu = await openSelectionMenu(page)
    await menu.locator('.selection-menu-item', { hasText: 'View selected cards' }).click()
    return page.locator('.selection-modal')
  }

  test('the toolbar menu opens the dialog scoped to the current page, with a toggle to all lists', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')
    await selectAcrossDecks(page, 'ms-a')

    const modal = await openPageSelectionView(page)
    const scope = modal.locator('.selection-modal-scope')
    await expect(scope.locator('button.active')).toHaveText('This page (2)')
    await expect(modal.locator('.selection-modal-title')).toContainText('Selected Cards (2)')
    await expect(modal.locator('.selection-modal-row')).toHaveCount(2)
    // Outside edit mode there is no Edit row.
    await expect(modal.locator('.selection-modal-action-label')).toHaveText(['Copy', 'Selection'])

    // Switching to all lists shows every selection.
    await scope.locator('button', { hasText: 'All lists (3)' }).click()
    await expect(modal.locator('.selection-modal-title')).toContainText('Selected Cards (3)')
    await expect(modal.locator('.selection-modal-row')).toHaveCount(3)

    // Back on this page, a row's ✕ drops that card from the selection.
    await scope.locator('button', { hasText: 'This page (' }).click()
    await modal.locator('.selection-modal-row-remove').first().click()
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)
    await expect(scope.locator('button', { hasText: 'All lists (2)' })).toBeVisible()

    // Clearing this page leaves the dialog open (deck B still has a card) and
    // the other list's selection intact.
    await modal.locator('button', { hasText: 'Clear selection' }).click()
    await expect(modal.locator('.selection-modal-empty')).toBeVisible()
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // Opening from the navbar pre-selects all lists.
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    await expect(scope.locator('button.active')).toHaveText('All lists (1)')

    // Off a list page there is no current page, so no toggle.
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)
    await expect(scope).toHaveCount(0)
  })

  test('in edit mode the dialog groups actions by row and acts on the chosen scope', async ({
    page,
  }) => {
    // Narrow enough that the old single action row overflowed the panel. Tall
    // enough that a whole tile fits between the wrapped sticky edit header and
    // the editor action dock, so its select checkbox is clickable.
    await page.setViewportSize({ width: 640, height: 1000 })
    await enterEditMode(page, '#/deck/ms-a')
    await selectAcrossDecks(page, 'ms-b')

    const modal = await openPageSelectionView(page)
    const actions = modal.locator('.selection-modal-actions')
    await expect(actions.locator('.selection-modal-action-label')).toHaveText([
      'Copy',
      'Edit',
      'Selection',
    ])
    // Every action button stays inside the panel.
    const panel = await modal.boundingBox()
    for (const button of await actions.locator('button').all()) {
      const box = await button.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(panel!.x + panel!.width)
    }

    // "Remove all selected" on this page removes only deck B's card.
    await actions.locator('button', { hasText: 'Remove all selected' }).click()
    await expect(page.locator('.modal-panel--prompt h3')).toHaveText(/Remove 1 selected card/)
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.card-item')).toHaveCount(0)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(2\)/)

    // Deck A's selected cards are still in it.
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-a'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck A')
    await expect(page.locator('.card-item')).toHaveCount(2)
  })

  test('the cross-list "Remove all selected" action appears only in edit mode', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')

    // Select a card while NOT in edit mode; the navbar all-lists button appears.
    await page
      .locator('.card-item')
      .nth(0)
      .locator('.card-binder')
      .click({ modifiers: ['ControlOrMeta'] })
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // Outside edit mode, the destructive cross-list removal is not offered.
    await page.locator('.selection-menu-btn--navbar').click()
    await expect(
      page.locator('.selection-menu-item', { hasText: 'Remove all selected' }),
    ).toHaveCount(0)

    // Close the menu, then enter edit mode on the list in view.
    await page.locator('.selection-menu-btn--navbar').click()
    await expect(page.locator('.selection-menu-panel')).toHaveCount(0)
    await page.locator('.btn-edit').click()
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // Now the action is present in the navbar menu.
    await page.locator('.selection-menu-btn--navbar').click()
    await expect(
      page.locator('.selection-menu-item', { hasText: 'Remove all selected' }),
    ).toBeVisible()
  })

  test('edit mode persists across lists and in-flight edits survive navigating away and back', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')

    // Enter edit mode and add a copy of the first card via the selection menu.
    await enterEditMode(page)
    await selectCard(page, 0)
    await page.locator('.toolbar .selection-menu-btn').click()
    await page.locator('.selection-menu-item', { hasText: 'Add a copy' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(1)

    // Navigate to deck B within the SPA (no reload). Edit mode is a single site-wide
    // toggle, so it stays on — deck B opens directly in its editor.
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-b'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck B')
    await expect(page.locator('.edit-banner')).toBeVisible()
    // Deck A's edit stays with deck A: B opens with none of its own.
    await expect(page.locator('.card-item').first()).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(0)

    // Back to deck A: the pending edit was held in memory and is restored.
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-a'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck A')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(1)

    // And a second hop to B still finds it untouched.
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-b'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck B')
    await expect(page.locator('.card-item').first()).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(0)
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-a'
    })
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Exiting edit mode ends the session and discards the in-memory edits. The
    // discard is confirmed through the in-app dialog, not `window.confirm`.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await page.locator('.btn-edit').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // The increment is gone too — not just the badge, but the underlying edit.
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(0)
  })

  test('"Remove a copy" is offered for a multi-copy deck group', async ({ page }) => {
    // ms-qty holds a 4× Lightning Bolt: decrementing one copy differs from removing it.
    // (That the option is hidden for a single copy is covered in multi-select-edit.spec.ts.)
    await gotoList(page, '#/deck/ms-qty', '[data-view]')
    await enterEditMode(page)

    await selectCard(page, 0)
    await page.locator('.selection-menu-btn').click()
    await expect(
      page.locator('.selection-menu-panel .selection-menu-item', { hasText: 'Remove a copy' }),
    ).toBeVisible()
  })

  test('a quantity group selects every copy and supports per-copy removal', async ({ page }) => {
    await gotoList(page, '#/deck/ms-qty', '[data-view]')

    const card = page.locator('.card-item').first()
    await expect(card).toContainText('Lightning Bolt')

    // Selecting the 4× group selects all four copies; the count reflects individuals.
    await card.locator('.card-binder').click({ modifiers: ['ControlOrMeta'] })
    await expect(card.locator('.card-select-checkbox.selected')).toBeVisible()
    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(4\)/)

    // Open the modal: one row showing the group of four.
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    const modal = page.locator('.selection-modal')
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)
    await expect(modal.locator('.selection-modal-row-qty')).toHaveText('4×')

    // Removing one copy drops the count to three.
    await modal.locator('.selection-modal-row-remove').click()
    await expect(modal.locator('.selection-modal-row-qty')).toHaveText('3×')
    await expect(modal.locator('.selection-modal-title')).toContainText('Selected Cards (3)')

    // Back on the card, the now-partial group shows the dash state, not a full check.
    await page.keyboard.press('Escape')
    await expect(card.locator('.card-select-checkbox.partial')).toBeVisible()
    await expect(card.locator('.card-select-checkbox.selected')).toHaveCount(0)
  })

  // Sent from another list's editor: the line's list is not open in the editor,
  // so its removals are recorded for its next edit.
  test('Remove all selected removes the copies its confirmation names', async ({ page }) => {
    await gotoList(page, '#/deck/ms-qty')
    await selectTwoOfFour(page, page.locator('.card-item').first())
    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-a'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck A')
    await enterEditMode(page)

    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'Remove all selected' }).click()
    await expect(page.locator('.modal-panel--prompt h3')).toHaveText(/Remove 2 selected cards/)
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)

    await page.evaluate(() => {
      window.location.hash = '#/deck/ms-qty'
    })
    await expect(page.locator('.page-title')).toHaveText('MS Deck Qty')
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item .qty-badge')).toHaveText('2x')
  })

  // A regression guard: this held before the selection store too.
  test('the selected-cards dialog closes when its last card is removed and does not reopen', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')
    await selectCard(page, 0)

    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    const modal = page.locator('.selection-modal')
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)

    // The pointer is over the row when its ✕ removes the last card: the dialog
    // closes, and the row's preview goes with it.
    await modal.locator('.selection-modal-row-remove').click()
    await expect(modal).toBeHidden()
    await expect(page.locator('.selection-modal-tooltip.visible')).toHaveCount(0)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)

    // Selecting again does not bring the dialog back.
    await selectCard(page, 1)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)
    await expect(modal).toBeHidden()

    // Opened again, it shows the new card and no stale preview.
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)
    await expect(modal.locator('.selection-modal-row-name')).toHaveText('Sol Ring')
    await expect(page.locator('.selection-modal-tooltip.visible')).toHaveCount(0)
  })

  test('removing a row from the selected-cards dialog takes its preview with it', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')
    await selectCard(page, 0)
    await selectCard(page, 1)

    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    const modal = page.locator('.selection-modal')
    const rows = modal.locator('.selection-modal-row')
    await expect(rows).toHaveCount(2)

    // The pointer rests on the bottom edge of the last row, and the remove
    // button is pressed from the keyboard, so the pointer never moves: once the
    // row goes and the centred dialog shrinks, the surviving row ends above the
    // pointer and cannot raise a preview of its own.
    const lastRow = rows.last()
    const box = await lastRow.boundingBox()
    if (box === null) throw new Error('the last selected-cards row has no box')
    await lastRow.hover({ position: { x: 24, y: box.height - 2 } })
    await expect(page.locator('.selection-modal-tooltip.visible')).toBeVisible()

    // The row goes from under the pointer, so no mouseleave ever fires for it.
    await lastRow.locator('.selection-modal-row-remove').focus()
    await page.keyboard.press('Enter')
    await expect(rows).toHaveCount(1)
    await expect(modal).toBeVisible()
    await expect(rows.locator('.selection-modal-row-name')).toHaveText('Lightning Bolt')
    await expect(page.locator('.selection-modal-tooltip.visible')).toHaveCount(0)
  })

  test('closing the selected-cards dialog with a preview showing does not bring it back on reopen', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/ms-a', '[data-view]')
    await selectCard(page, 0)

    const openDialog = async (): Promise<void> => {
      await page.locator('.selection-menu-btn--navbar').click()
      await page.locator('.selection-menu-item', { hasText: 'View all selections' }).click()
    }
    await openDialog()
    const modal = page.locator('.selection-modal')
    await modal.locator('.selection-modal-row').hover()
    await expect(page.locator('.selection-modal-tooltip.visible')).toBeVisible()

    // Escape closes the dialog with the pointer still on the row: no mouseleave
    // fires, so only the close itself can hide the preview.
    await page.keyboard.press('Escape')
    await expect(modal).toBeHidden()

    await openDialog()
    await expect(modal.locator('.selection-modal-row')).toHaveCount(1)
    await expect(page.locator('.selection-modal-tooltip.visible')).toHaveCount(0)
  })

  test('bulk Add to Trade prompts for a printing on a name-only card', async ({ page }) => {
    await gotoList(page, '#/deck/ms-b', '[data-view]')

    const card = page.locator('.card-item').nth(0)
    await expect(card).toContainText('Mana Crypt')
    await card.locator('.card-binder').click({ modifiers: ['ControlOrMeta'] })

    await page.locator('.toolbar .selection-menu-btn').click()
    await page.locator('.selection-menu-item', { hasText: 'Add to Trade' }).click()

    // The name-only card has no pinned printing, so the picker opens for it.
    const picker = page.locator('.trade-picker-modal')
    await expect(picker).toBeVisible()
    await expect(page.locator('.trade-picker-title')).toContainText('Mana Crypt')
    await picker.locator('.trade-picker-item').first().click()
    await picker.locator('button', { hasText: 'Add to Trade' }).click()
    await expect(picker).not.toBeVisible()

    // The chosen printing landed on the offering side of the trade.
    await page.goto('#/trade')
    await expect(page.locator('.trade-col[data-side="left"] .trade-row-name-text')).toContainText(
      'Mana Crypt',
    )
  })
})
