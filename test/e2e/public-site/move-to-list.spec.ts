import { test, expect } from '../helpers/test'
import { enterEditMode, selectCard } from '../helpers/list-ui'
import {
  mockPublicSiteBulkMoveToCollection,
  mockPublicSiteMultiSelectLists,
} from '../helpers/mock-public-site'

/**
 * Moving a card to another list while editing on the public site. The fixture has
 * three decks (ms-a, ms-b, ms-qty), so editing ms-a offers the others as move
 * destinations. Moves are ephemeral here (no server) — the card leaves the edited
 * view and is recorded as a pending change.
 */
test.describe('Move to list (public editor)', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteMultiSelectLists(page)
    await enterEditMode(page, '#/deck/ms-a')
  })

  test('per-list Selected menu moves a card out of the edited list', async ({ page }) => {
    const before = await page.locator('.card-item').count()
    await selectCard(page, 0)

    await page.locator('.toolbar .selection-menu-btn').click()
    const panel = page.locator('.selection-menu-panel')
    // The single "Move to list…" item opens the destination picker.
    await panel.locator('.selection-menu-item', { hasText: 'Move to list…' }).click()

    const picker = page.locator('.move-picker-modal')
    await expect(picker.locator('.move-picker-title')).toHaveText('Move to list')
    // Match the full listRefLabel text (e.g. "Deck 'MS Deck B'"), so the exclusion
    // check below is exact rather than a bare-name substring match.
    // The other two decks are offered; the current list (MS Deck A) is not.
    await expect(picker.locator('.move-picker-item', { hasText: "Deck 'MS Deck A'" })).toHaveCount(
      0,
    )
    await picker.locator('.move-picker-item', { hasText: "Deck 'MS Deck B'" }).click()

    // The moved card leaves the edited view and the change is recorded.
    await expect(page.locator('.card-item')).toHaveCount(before - 1)
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('dismissing the picker records no move', async ({ page }) => {
    const before = await page.locator('.card-item').count()
    await selectCard(page, 0)

    await page.locator('.toolbar .selection-menu-btn').click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Move to list…' })
      .click()
    await expect(page.locator('.move-picker-modal')).toBeVisible()

    // Escape closes the picker without choosing a destination.
    await page.keyboard.press('Escape')
    await expect(page.locator('.move-picker-modal')).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(before)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('cross-list All Selected menu moves the active list’s card', async ({ page }) => {
    const before = await page.locator('.card-item').count()
    await selectCard(page, 0)

    await page.locator('.selection-menu-btn--navbar').click()
    const panel = page.locator('.selection-menu-panel')
    await panel.locator('.selection-menu-item', { hasText: 'Move all to list…' }).click()

    const picker = page.locator('.move-picker-modal')
    await picker.locator('.move-picker-item', { hasText: "Deck 'MS Deck B'" }).click()

    // The selected card (Lightning Bolt, the first tile) is the one that leaves.
    await expect(page.locator('.card-item')).toHaveCount(before - 1)
    await expect(page.locator('.card-item').first()).not.toContainText('Lightning Bolt')
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })
})

test.describe('Bulk move of printing-less cards into a collection (public editor)', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteBulkMoveToCollection(page)
    await enterEditMode(page, '#/deck/bm-deck')
  })

  test('moving two printing-less cards in one bulk move asks for each in turn, the second picker showing only the second card', async ({
    page,
  }) => {
    await selectCard(page, 0)
    await selectCard(page, 1)
    await page.locator('.toolbar .selection-menu-btn').click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Move to list…' })
      .click()
    await page.locator('.move-picker-modal .move-picker-item', { hasText: 'BM Binder' }).click()

    // The first card's picker: filter it down to one printing and pick that.
    const picker = page.locator('.trade-picker-modal')
    const title = picker.locator('.trade-picker-title')
    await expect(title).toContainText('Mana Crypt')
    await picker.locator('.printing-filter').fill('bbb')
    await expect(picker.locator('.trade-picker-item')).toHaveCount(1)
    await picker.locator('.trade-picker-item').click()
    await picker.locator('.trade-picker-actions .btn-success').click()

    // The second card's picker starts over: its own name, both of its printings
    // under an empty filter, and nothing picked yet. The first request is closed
    // and flushed before the second opens, so the picker remounts between cards
    // whether or not its outlet is keyed; this pins the result as a regression
    // guard, not the keying itself.
    await expect(title).toContainText('Sol Ring')
    await expect(title).not.toContainText('Mana Crypt')
    await expect(picker.locator('.printing-filter')).toHaveValue('')
    await expect(picker.locator('.trade-picker-item')).toHaveCount(2)
    await expect(picker.locator('.trade-picker-item-selected')).toHaveCount(0)
    await expect(picker.locator('.trade-picker-actions')).toHaveCount(0)

    await picker.locator('.trade-picker-item', { hasText: 'DDD' }).click()
    await picker.locator('.trade-picker-actions .btn-success').click()
    await expect(picker).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('2')

    // Each move carries the printing picked for its own card.
    await page.locator('.btn-changes').click()
    const items = page.locator('.changes-modal .change-item')
    await expect(items).toHaveCount(2)
    await expect(items.filter({ hasText: 'Mana Crypt' })).toContainText('BBB')
    await expect(items.filter({ hasText: 'Sol Ring' })).toContainText('DDD')
    // The `[foil]` line landed on a printing with no foil: no foil is recorded.
    await expect(items.filter({ hasText: 'Sol Ring' })).not.toContainText('[foil]')
  })

  test('a foil line moved into a collection keeps its foil on a printing that offers it (#49)', async ({
    page,
  }) => {
    await selectCard(page, 1)
    await page.locator('.toolbar .selection-menu-btn').click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Move to list…' })
      .click()
    await page.locator('.move-picker-modal .move-picker-item', { hasText: 'BM Binder' }).click()

    // The picker starts each printing on the line's finish where it offers it,
    // and on its default where it does not (DDD offers nonfoil and etched).
    const picker = page.locator('.trade-picker-modal')
    const activeFinish = picker.locator(
      '.trade-picker-item-selected .trade-picker-finish-btn.active',
    )
    await picker.locator('.trade-picker-item', { hasText: 'DDD' }).click()
    await expect(activeFinish).toHaveText('nonfoil')
    await picker.locator('.trade-picker-item', { hasText: 'CCC' }).click()
    await expect(activeFinish).toHaveText('foil')
    await picker.locator('.trade-picker-actions .btn-success').click()
    await expect(picker).toHaveCount(0)

    await page.locator('.btn-changes').click()
    const item = page.locator('.changes-modal .change-item')
    await expect(item).toHaveCount(1)
    await expect(item).toContainText('(CCC:2)')
    await expect(item).toContainText('[foil]')
  })

  test('a navbar move keeps a card selected when its printing prompt is skipped', async ({
    page,
  }) => {
    await selectCard(page, 0)
    await selectCard(page, 1)
    await page.locator('.selection-menu-btn--navbar').click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Move all to list…' })
      .click()
    await page.locator('.move-picker-modal .move-picker-item', { hasText: 'BM Binder' }).click()

    // Skip the first card's printing, pick one for the second.
    const picker = page.locator('.trade-picker-modal')
    await expect(picker.locator('.trade-picker-title')).toContainText('Mana Crypt')
    await picker.locator('.trade-picker-close').click()
    await expect(picker.locator('.trade-picker-title')).toContainText('Sol Ring')
    await picker.locator('.trade-picker-item', { hasText: 'DDD' }).click()
    await picker.locator('.trade-picker-actions .btn-success').click()
    await expect(picker).toHaveCount(0)

    // Only the moved card leaves the selection; the skipped one stays selected.
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(page.locator('.card-item')).toContainText('Mana Crypt')
    await expect(page.locator('.card-item.is-selected')).toContainText('Mana Crypt')
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)
  })
})
