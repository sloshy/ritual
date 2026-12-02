import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { hash, openListEditor } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute, type HeldRoute } from '../helpers/hold'
import { apiMessage } from '../../../src/api/result'
import type { ListSaveResponse } from '../../../src/admin/api/list-save'
import { makeMockScryfallCard } from '../helpers/mock-cards'

/** Synthetic Lightning Bolt printing shared across the mocked decks. */
const BOLT = makeMockScryfallCard({
  id: 'bolt-lea',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  oracle_text: 'Lightning Bolt deals 3 damage to any target.',
  prices: { usd: '1.00', eur: '0.80' },
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
  color_identity: ['R'],
})

/** Build a one-card deck payload for the data endpoint. */
function deckPayload(slug: string, name: string) {
  return {
    success: true,
    slug,
    contentHash: `hash-${slug}`,
    deck: {
      name,
      sections: [
        {
          name: 'Main',
          cards: [
            { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
          ],
        },
      ],
    },
    cards: { 'Lightning Bolt': BOLT },
    printings: { 'Lightning Bolt': [BOLT] },
    lowestPriceCards: { 'Lightning Bolt': BOLT },
    lowestPriceCardsEur: { 'Lightning Bolt': BOLT },
    lowestPriceCardsTix: {},
    symbolMap: {},
    frontMatter: {},
  }
}

const DISCARD_DIALOG = '.modal-shell[open]'

test.describe('Editor — discard guard on navigation', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)

    await fulfillJson(
      page,
      '**/api/decks',
      {
        decks: [
          { slug: 'deck-a', name: 'Deck A' },
          { slug: 'deck-b', name: 'Deck B' },
        ],
      },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/deck/deck-a', deckPayload('deck-a', 'Deck A'))
    await fulfillJson(page, '**/api/deck/deck-b', deckPayload('deck-b', 'Deck B'))
    // Collections list, for the tab-switch case.
    await fulfillJson(page, '**/api/collections', { collections: [] }, { method: 'GET' })
    // Logout, for the logout-guard case.
    await fulfillJson(page, '**/api/logout', {})

    await openListEditor(page, 'deck')
    const select = page.locator('#deck-select')
    await page.waitForFunction(
      () => (document.querySelector('#deck-select') as HTMLSelectElement)?.options.length > 1,
      { timeout: 10_000 },
    )
    await select.selectOption('deck-a')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  /** Increment Lightning Bolt to create one unsaved change. */
  const makeChange = async (page: import('@playwright/test').Page) => {
    await page
      .locator('.card-item')
      .filter({ hasText: 'Lightning Bolt' })
      .first()
      .locator('.edit-btn-increment')
      .click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  }

  test('switching decks with no changes loads immediately, no prompt', async ({ page }) => {
    await page.locator('#deck-select').selectOption('deck-b')
    await expect(page.locator(DISCARD_DIALOG)).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveValue('deck-b')
  })

  test('cancelling the discard prompt keeps the current deck and its changes', async ({ page }) => {
    await makeChange(page)
    await page.locator('#deck-select').selectOption('deck-b')

    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Discard 1 change?')

    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    // Selection reverts and the pending change survives.
    await expect(page.locator('#deck-select')).toHaveValue('deck-a')
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('confirming the discard switches decks and drops changes', async ({ page }) => {
    await makeChange(page)
    await page.locator('#deck-select').selectOption('deck-b')

    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()
    await dialog.locator('.btn-danger', { hasText: 'Yes, discard' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveValue('deck-b')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('switching type tabs with unsaved changes prompts, then switches on confirm', async ({
    page,
  }) => {
    await makeChange(page)
    await page.locator('.list-type-tab:has-text("Collections")').click()

    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()

    // Cancel keeps the deck editor mounted.
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(page.locator('#deck-select')).toBeVisible()

    // Confirm swaps to the collection editor, dropping the change.
    await page.locator('.list-type-tab:has-text("Collections")').click()
    await page.locator(DISCARD_DIALOG).locator('.btn-danger').click()
    await expect(page.locator('#collection-select')).toBeVisible()
    await expect(page.locator('#deck-select')).toHaveCount(0)
  })

  test('sidebar navigation with unsaved changes prompts, then leaves on confirm', async ({
    page,
  }) => {
    await makeChange(page)
    await page.locator('.admin-nav-item:has-text("Dashboard")').click()

    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()

    // Cancel stays on the editor page. The address bar must not have moved while
    // the prompt was open — the URL is only written once the discard is accepted.
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
    expect(await hash(page)).toBe('#/edit/deck/deck-a')

    // Confirm leaves for the dashboard.
    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    await page.locator(DISCARD_DIALOG).locator('.btn-danger').click()
    await expect(page.locator('.section-heading:has-text("Edit Lists")')).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveCount(0)
  })

  test('logout with unsaved changes prompts, then logs out on confirm', async ({ page }) => {
    await makeChange(page)
    const logout = page.locator('.admin-header button:has-text("Logout")')
    await logout.click()

    const dialog = page.locator(DISCARD_DIALOG)
    await expect(dialog).toBeVisible()

    // Cancel stays logged in on the editor page.
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(page.locator('#deck-select')).toBeVisible()

    // Confirm tears down the authenticated layout.
    await logout.click()
    await page.locator(DISCARD_DIALOG).locator('.btn-danger').click()
    await expect(page.locator('.admin-nav-item')).toHaveCount(0)
  })

  test('the add shortcut does nothing while the list is re-read', async ({ page }) => {
    await makeChange(page)
    const reload = await holdRoute(page, '**/api/deck/deck-a', { method: 'GET' })
    await page.locator('.btn.btn-danger', { hasText: 'Discard Changes' }).click()
    await page.locator(DISCARD_DIALOG).locator('.btn-danger', { hasText: 'Yes, discard' }).click()
    await reload.arrived

    await expect(page.locator('p.text-muted', { hasText: 'Loading deck...' })).toBeVisible()
    await expect(page.locator(DISCARD_DIALOG)).toHaveCount(0)
    await page.keyboard.press('Control+Enter')
    await expect(page.locator('dialog[open]')).toHaveCount(0)

    reload.release()
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // The press made during the re-read opened nothing, now that the
    // dialogs are back in the document either.
    await expect(page.locator('dialog[open]')).toHaveCount(0)
    await page.keyboard.press('Control+Enter')
    await expect(page.locator('.search-modal input[type="text"]')).toBeVisible()
  })

  /**
   * Start a save of deck A whose answer renumbers its line (so the editor owes
   * a re-read), pick deck B while it is out (the leave confirmation opens),
   * then let the save answer while A's re-read is held. Returns the held
   * re-read; the confirmation is open.
   */
  async function leaveWhileRenumberingSaveRereads(
    page: import('@playwright/test').Page,
  ): Promise<HeldRoute> {
    await fulfillJson(page, '**/api/deck/deck-a/save', (): ListSaveResponse => ({
      success: true,
      ...apiMessage('admin.api.save.saved', { count: 1, name: 'deck-a' }),
      contentHash: 'hash-saved',
      droppedNotes: [],
      effects: [
        { action: 'updated', cardId: 9, previousCardId: 1, name: 'Lightning Bolt', quantity: 2 },
      ],
    }))
    const save = await holdRoute(page, '**/api/deck/deck-a/save', { method: 'POST' })
    await makeChange(page)
    await page.locator('.btn-save').click()
    await save.arrived

    await page.locator('#deck-select').selectOption('deck-b')
    await expect(page.locator(DISCARD_DIALOG)).toBeVisible()

    const reread = await holdRoute(page, '**/api/deck/deck-a', { method: 'GET' })
    save.release()
    await reread.arrived
    return reread
  }

  test('leaving while a renumbering save re-reads the list goes to the other deck', async ({
    page,
  }) => {
    const reread = await leaveWhileRenumberingSaveRereads(page)
    const dialog = page.locator(DISCARD_DIALOG)
    await dialog.locator('.btn-danger').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveValue('deck-b')
    await expect.poll(() => hash(page)).toBe('#/edit/deck/deck-b')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()

    reread.release()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // A's result belongs to A: deck B shows no save toast.
    await expect(page.locator('.toast-stack .alert-success')).toHaveCount(0)
    expect(reread.requests()).toBeLessThanOrEqual(1)
  })

  test('staying while a renumbering save re-reads the list keeps its result', async ({ page }) => {
    const reread = await leaveWhileRenumberingSaveRereads(page)
    const dialog = page.locator(DISCARD_DIALOG)
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('#deck-select')).toHaveValue('deck-a')
    const saved = page.locator('.toast-stack .alert-success')
    await expect(saved).toBeVisible()

    reread.release()
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(saved).toBeVisible()
    await expect(page.locator('#deck-select')).toHaveValue('deck-a')
    expect(reread.requests()).toBe(1)
  })

  test('beforeunload is guarded only while changes are pending', async ({ page }) => {
    const dispatchUnload = () =>
      page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      })

    // Clean editor: the unload handler must not block.
    expect(await dispatchUnload()).toBe(false)

    // With a pending change the handler cancels the event (native prompt shows).
    await makeChange(page)
    expect(await dispatchUnload()).toBe(true)
  })
})
