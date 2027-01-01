import { test, expect } from '../helpers/test'
import { type Page, type Route } from '@playwright/test'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { selectCard } from '../helpers/list-ui'
import { makeMockScryfallCard, withImage } from '../helpers/mock-cards'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import {
  BINDER_CARD_KEY,
  MOVE_LISTS,
  mockCardLookups,
  mockMoveCardsApi,
  moveDeckLoad,
} from '../helpers/mock-admin'
import { recordMainStates } from '../helpers/main-states'
import { holdRoute } from '../helpers/hold'
import { failFirst } from '../helpers/fail-first'
import { apiMessage } from '../../../src/api/result'
import type { MoveCommitRequest } from '../../../src/admin/api/move'
import type { CardIndexResponse } from '../../../src/admin/api/card-index'
import type { CollectionFullLoadResult } from '../../../src/admin/api/load-results'
import { moveCardKey, type MovePhysicalCard } from '../../../src/card/card-index-types'
import type { ListType } from '../../../src/list/list-type'

// The handler's own request type, so a mock can't drift from what it accepts.
import type { RemoveCommitRequest } from '../../../src/admin/api/move'
type CommitBody = MoveCommitRequest

/** One card-index copy, keyed as the server keys it. */
function moveCard(
  listType: ListType,
  listSlug: string,
  name: string,
  cardId: number | undefined,
): MovePhysicalCard {
  return {
    key: moveCardKey(listType, listSlug, cardId, name, 0),
    listType,
    listSlug,
    listName: listSlug,
    section: 'Main',
    name,
    cardId,
    copyIndex: 0,
  }
}

/** Queue the binder's one card for a move into the deck, leaving it unsaved. */
async function queueBinderCardIntoDeck(page: Page): Promise<void> {
  await page.locator('#move-list-select').selectOption('collection:move-binder')
  const moveButton = page.locator('.edit-btn-move')
  await expect(moveButton).toHaveCount(1)
  await moveButton.first().click()
  const menu = page.locator('.move-destination-menu')
  await expect(menu).toBeVisible()
  await menu.locator('.card-context-menu-item', { hasText: 'Move Deck' }).click()
  await expect(page.locator('.changes-badge')).toHaveText('1')
}

/** Remove the selection from the header's menu, confirming. */
async function removeAllFromNavbar(page: Page): Promise<void> {
  await page.locator('.selection-menu-btn--navbar').click()
  await page
    .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Remove all selected' })
    .click()
  await page.locator('.modal-shell[open] .confirm-dialog-actions .btn-danger').click()
}

test.describe('Move Cards page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
  })

  test('queues a move across lists and commits it', async ({ page }) => {
    let committed: CommitBody | null = null
    await mockMoveCardsApi(page, (body) => {
      committed = body as CommitBody
    })

    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await expect(page.locator('.section-heading')).toContainText('Move Cards')

    // Browse the source collection and move its one card into the deck.
    await queueBinderCardIntoDeck(page)

    // The move is queued, so the card leaves the source view.
    await expect(page.locator('.edit-btn-move')).toHaveCount(0)

    // The pending dialog lists the queued move with its route.
    await page.locator('.btn-changes:has-text("Pending")').click()
    await expect(page.locator('.move-pending-row')).toContainText('Lightning Bolt')
    await expect(page.locator('.move-pending-row')).toContainText('Move Deck')
    await page.locator('.move-pending-dialog button:has-text("Done")').click()

    // The moved card shows up in the destination list (overlaid from the queued
    // move), alongside the deck's own card.
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await expect(
      page.locator('.card-item', { hasText: 'Lightning Bolt' }).locator('.edit-btn-move'),
    ).toHaveCount(1)

    // Saving posts the queued move to the commit endpoint.
    await page.locator('.btn-save').click()
    await expect.poll(() => committed).not.toBeNull()
    expect(committed!.moves).toHaveLength(1)
    expect(committed!.moves[0]!.cardKey).toBe(BINDER_CARD_KEY)
    expect(committed!.moves[0]!.toListType).toBe('deck')
    expect(committed!.moves[0]!.toSlug).toBe('move-deck')
    // A bare line sends its own printing and nothing it does not carry.
    // It carries the index's name for the card, so a reused id is not moved.
    expect(committed!.moves[0]).toEqual({
      cardKey: BINDER_CARD_KEY,
      name: 'Lightning Bolt',
      toListType: 'deck',
      toSlug: 'move-deck',
      set: 'lea',
      collectorNumber: '161',
    })

    // After a successful commit the queue is cleared.
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('switching between two loaded lists files a selection under the list on screen', async ({
    page,
  }) => {
    await mockMoveCardsApi(page, undefined, { secondBinder: true })
    let removeBody: { removes?: { listType: string; listSlug: string }[] } | null = null
    await fulfillJson(page, '**/api/remove/commit', (route: Route) => {
      removeBody = JSON.parse(route.request().postData() ?? '{}')
      return { success: true, removed: 1, requested: 1, skipped: 0, message: 'ok' }
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    const select = page.locator('#move-list-select')
    const moveButton = page.locator('.edit-btn-move')

    // Both binders loaded, then the second shown again: the page on screen must
    // be the second binder's, not a reused mount still keyed to the first.
    await select.selectOption('collection:move-binder')
    await expect(moveButton).toHaveCount(1)
    await select.selectOption('collection:move-trade')
    await expect(moveButton).toHaveCount(1)
    await select.selectOption('collection:move-binder')
    await expect(moveButton).toHaveCount(1)
    await select.selectOption('collection:move-trade')
    await expect(page.locator('.page-title')).toHaveText('Move Trade')

    await selectCard(page, 0)
    // The selection is filed under the binder on screen, by name as by slug.
    await page.locator('.selection-menu-btn').first().click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'View selected cards' })
      .click()
    const modal = page.locator('.selection-modal')
    await expect(modal).toContainText('Move Trade')
    await expect(modal).not.toContainText('Move Binder')
    await page.keyboard.press('Escape')

    const navbar = page.locator('.selection-menu-btn--navbar')
    await expect(navbar).toHaveText(/All Selected \(1\)/)
    await navbar.click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Remove all selected' })
      .click()
    await page.locator('.modal-shell[open] .confirm-dialog-actions .btn-danger').click()
    await expect.poll(() => removeBody).not.toBeNull()
    expect(removeBody!.removes?.map((r) => r.listSlug)).toEqual(['move-trade'])
  })

  test('a navbar removal re-reads the lists', async ({ page }) => {
    // Once the removal landed, the trade binder's one card is gone.
    await mockMoveCardsApi(page, undefined, { secondBinder: true, removals: true })
    let indexReads = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/card-index')) indexReads += 1
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('collection:move-trade')
    await expect(page.locator('.card-item')).toHaveCount(1)

    await selectCard(page, 0)
    const sent = page.waitForRequest('**/api/remove/commit')
    await removeAllFromNavbar(page)
    // The card's line has no id in the file yet, so the version its number comes from goes along.
    const { removes } = (await sent).postDataJSON() as RemoveCommitRequest
    expect(removes.map((item) => item.contentHash)).toEqual(['move-trade-hash'])
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(0)
    // The card index was read again too, not only the list on screen.
    expect(indexReads).toBe(2)
  })

  test('leaving with moves still queued prompts before dropping them', async ({ page }) => {
    await mockMoveCardsApi(page)

    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    // The queue also blocks a reload or tab close.
    const unloadPrevented = await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })
    expect(unloadPrevented).toBe(true)

    // Refusing keeps the page and its queue.
    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    const dialog = page.locator('.modal-shell[open]')
    await expect(dialog).toContainText('1 queued move has not been saved')
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(page.locator('.section-heading')).toContainText('Move Cards')
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Confirming leaves, discarding the queue with the page.
    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    await page.locator('.modal-shell[open] .btn-danger').click()
    await expect(page.locator('.section-heading')).toContainText('Dashboard')
  })

  test('a printing-less card moving into a collection asks for a printing, then a count', async ({
    page,
  }) => {
    let committed: CommitBody | null = null
    await mockMoveCardsApi(page, (body) => {
      committed = body as CommitBody
    })

    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('deck:move-deck')

    // A two-copy entry with no printing; a collection destination needs one.
    await page.locator('.card-item', { hasText: 'Giant Growth' }).locator('.edit-btn-move').click()
    await page
      .locator('.move-destination-menu .card-context-menu-item', { hasText: 'Move Binder' })
      .click()

    await expect(page.locator('.modal-heading-flex')).toContainText(
      'Select a printing for Giant Growth',
    )
    await page.locator('.printing-select-card', { hasText: 'PLN' }).click()
    // Collections track condition and none is defaulted, so the flow stops here.
    await page.locator('.add-card-actions button').first().click()

    // Committing the printing must hand off to the copy-count prompt, not
    // dismiss the flow — the move used to be dropped silently right here.
    const qty = page.locator('#move-qty')
    await expect(qty).toBeVisible()
    await expect(qty).toHaveValue('2')
    await page.locator('dialog:has(#move-qty) button', { hasText: 'Move' }).click()

    await expect(page.locator('.changes-badge')).toHaveText('2')
    await page.locator('.btn-save').click()
    await expect.poll(() => committed).not.toBeNull()
    // Both copies route to the binder, each carrying the printing that was
    // picked — resolving it is the entire reason the prompt exists, so a move
    // that arrived without the override would defeat the flow just as silently.
    expect(committed!.moves).toHaveLength(2)
    expect(committed!.moves.map((m) => m.cardKey)).toEqual([
      'deck:move-deck:5:0',
      'deck:move-deck:5:1',
    ])
    for (const move of committed!.moves) {
      expect(move).toMatchObject({
        toListType: 'collection',
        toSlug: 'move-binder',
        set: 'pln',
        collectorNumber: '7',
      })
    }
  })

  test('search finds a card across lists and opens its destination menu', async ({ page }) => {
    await mockMoveCardsApi(page)

    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await expect(page.locator('.section-heading')).toContainText('Move Cards')

    // Each term is matched separately, so the terms need not be contiguous or
    // in order — "bol ligh" finds "Lightning Bolt" just as "Lightning" does.
    await page.locator('#move-search-input').fill('bol ligh')
    const row = page.locator('.move-search-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Lightning Bolt')
    await expect(row).toContainText('Move Binder')

    // The whole row is the move button.
    await row.click()
    await expect(page.locator('.move-destination-menu')).toBeVisible()
    // The card's own list is excluded; the other two are offered.
    await expect(page.locator('.move-destination-menu')).toContainText('Move Deck')
    await expect(page.locator('.move-destination-menu')).toContainText('Move Wishlist')
    await expect(page.locator('.move-destination-menu')).not.toContainText('Move Binder')
  })

  test('a bare collection line is priced at its printing’s price', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('collection:move-binder')

    // The binder's Lightning Bolt carries no finish token; it reads as nonfoil ($2.00).
    await expect(page.locator('[data-name="lightning bolt"][data-price]')).toHaveAttribute(
      'data-price',
      '2',
    )
  })

  test('picking a second list while the first loads shows the second', async ({ page }) => {
    await mockMoveCardsApi(page)
    const binderLoad = await holdRoute(page, '**/api/collection/move-binder')
    const deckLoad = await holdRoute(page, '**/api/deck/move-deck')
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()

    const select = page.locator('#move-list-select')
    const note = page.locator('main [role="status"]', { hasText: 'Loading' })
    await select.selectOption('collection:move-binder')
    await binderLoad.arrived
    await expect(note).toHaveText('Loading Move Binder…')
    await expect(select).toHaveValue('collection:move-binder')

    await select.selectOption('deck:move-deck')
    await deckLoad.arrived
    await expect(note).toHaveText('Loading Move Deck…')
    await expect(select).toHaveValue('deck:move-deck')

    // The binder's answer arrives while the deck is still loading: it must not show.
    const binderAnswer = page.waitForResponse('**/api/collection/move-binder')
    binderLoad.release()
    await (await binderAnswer).finished()
    await page.locator('#move-search-input').fill('x')
    await page.locator('#move-search-input').fill('')
    await expect(note).toHaveText('Loading Move Deck…')
    await expect(page.locator('.card-item')).toHaveCount(0)

    deckLoad.release()
    await expect(page.locator('.page-title')).toHaveText('Move Deck')
    await expect(page.locator('.card-item', { hasText: 'Giant Growth' })).toHaveCount(1)
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(0)
    await expect(select).toHaveValue('deck:move-deck')
  })

  test('a failed list load shows the error and another pick recovers', async ({ page }) => {
    await mockMoveCardsApi(page)
    const binderReads = await failFirst(page, '**/api/collection/move-binder')
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()

    const select = page.locator('#move-list-select')
    await select.selectOption('collection:move-binder')
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load Move Binder')
    expect(binderReads.reads()).toBe(1)
    // A load failure is not a save failure, and the page around it still works.
    await expect(page.locator('.alert-error')).toHaveCount(0)
    await expect(select).toBeEnabled()

    await select.selectOption('deck:move-deck')
    await expect(page.locator('.card-item', { hasText: 'Giant Growth' })).toHaveCount(1)
    await expect(failed).toHaveCount(0)

    // The binder loads on the next pick.
    await select.selectOption('collection:move-binder')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    expect(binderReads.reads()).toBe(2)
  })

  test('Try again after a failed list load shows the list', async ({ page }) => {
    await mockMoveCardsApi(page)
    const binderReads = await failFirst(page, '**/api/collection/move-binder')
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()

    await page.locator('#move-list-select').selectOption('collection:move-binder')
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load Move Binder')
    await failed.locator('button', { hasText: 'Try again' }).click()

    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    await expect(failed).toHaveCount(0)
    expect(binderReads.reads()).toBe(2)
  })

  test('a failed commit keeps the queue and the view', async ({ page }) => {
    await mockMoveCardsApi(page, undefined, {
      commitFailure: { success: false, ...apiMessage('admin.api.move.invalidMove') },
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    let rereads = 0
    page.on('request', (request) => {
      if (/\/api\/(card-index|collection\/move-binder)$/.test(request.url())) rereads += 1
    })
    await page.locator('.btn-save').click()
    await expect(page.locator('.alert-error')).toHaveText('Invalid move request')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.btn-save')).toBeEnabled()
    await expect(page.locator('.alert-success')).toHaveCount(0)
    // The server may have written before it failed: the card index and the
    // list on screen are each read once more.
    await expect.poll(() => rereads).toBe(2)
    // The source view still shows the card as moved out, the destination as moved in.
    await expect(page.locator('.edit-btn-move')).toHaveCount(0)
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
  })

  test('a failed commit can be saved again', async ({ page }) => {
    await mockMoveCardsApi(page)
    await failFirst(page, '**/api/move/commit', {
      method: 'POST',
      status: 400,
      body: { success: false, ...apiMessage('admin.api.move.invalidMove') },
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    await page.locator('.btn-save').click()
    await expect(page.locator('.alert-error')).toHaveText('Invalid move request')
    await page.locator('.btn-save').click()

    await expect(page.locator('.alert-success')).toHaveText('Moved 1 card.')
    await expect(page.locator('.alert-error')).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('a commit updates the view without a loading flash', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)
    const select = page.locator('#move-list-select')
    await select.selectOption('deck:move-deck')
    const bolt = page.locator('.card-item[data-name="lightning bolt"]')
    await expect(bolt).toHaveCount(1)

    const states = await recordMainStates(page)
    const indexReread = await holdRoute(page, '**/api/card-index')
    const deckReread = await holdRoute(page, '**/api/deck/move-deck')
    await page.locator('.btn-save').click()
    await indexReread.arrived

    // The server has answered and the re-reads are held: the page keeps the queued
    // view. The list is re-read once the index (which names it) has answered.
    const saving = async (): Promise<void> => {
      await expect(page.locator('.btn-save')).toHaveText('Saving...')
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.alert-success')).toHaveCount(0)
    }
    await saving()
    const indexAnswer = page.waitForResponse('**/api/card-index')
    indexReread.release()
    await (await indexAnswer).finished()
    await deckReread.arrived
    await saving()

    deckReread.release()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.alert-success')).toHaveText('Moved 1 card.')
    await expect(page.locator('.btn-save')).toHaveText('Save Moves')
    await expect(bolt).toHaveCount(1)
    await expect(select).toHaveValue('deck:move-deck')
    expect(deckReread.requests()).toBe(1)

    const seen = await states.states()
    expect(seen.some((state) => state.loading)).toBe(false)
    expect(
      seen.every((state) => state.cards.filter((name) => name === 'lightning bolt').length === 1),
    ).toBe(true)
  })

  test('a failed card index re-read after a commit offers Try again', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    const index = await failFirst(page, '**/api/card-index')
    await page.locator('.btn-save').click()
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load lists')
    await failed.locator('button', { hasText: 'Try again' }).click()

    await expect(failed).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    expect(index.reads()).toBe(2)
  })

  test('a failed list re-read after a commit fails the panel only', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    await failFirst(page, '**/api/collection/move-binder')
    await page.locator('.btn-save').click()
    await expect(page.locator('main .load-failed')).toContainText('Failed to load Move Binder')
    await expect(page.locator('.changes-badge')).toHaveCount(0)

    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(1)
    await expect(page.locator('main .load-failed')).toHaveCount(0)
  })

  test('the queue is locked while a save is out', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    const growthMove = page
      .locator('.card-item', { hasText: 'Giant Growth' })
      .locator('.edit-btn-move')
    await expect(growthMove).toHaveCount(1)

    const commit = await holdRoute(page, '**/api/move/commit', { method: 'POST' })
    await page.locator('.btn-save').click()
    await commit.arrived

    await expect(page.locator('.move-toolbar .btn-danger')).toBeDisabled()
    await expect(page.locator('.move-page .is-pending')).toHaveCount(1)
    await page.locator('.btn-changes').click()
    const dialog = page.locator('.move-pending-dialog')
    await expect(dialog.locator('.move-pending-remove')).toBeDisabled()
    await expect(dialog.locator('.btn-danger')).toBeDisabled()
    await dialog.locator('button', { hasText: 'Done' }).click()
    await growthMove.click()
    await expect(page.locator('.move-destination-menu')).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    commit.release()
    await expect(page.locator('.alert-success')).toHaveText('Moved 1 card.')
    await expect(page.locator('.move-page .is-pending')).toHaveCount(0)
    await growthMove.click()
    await expect(page.locator('.move-destination-menu')).toBeVisible()
  })

  test('a save that wrote and then failed drops the moves it made', async ({ page }) => {
    await mockMoveCardsApi(page)
    // The files were written; the auto-commit (or its push) then threw.
    const commit = await failFirst(page, '**/api/move/commit', {
      method: 'POST',
      body: { success: false, error: 'internal', code: 'internal', message: 'git push failed' },
    })
    const written = (): boolean => commit.reads() > 0
    await page.route('**/api/card-index', async (route: Route) => {
      if (!written()) return route.fallback()
      // One Giant Growth left in the deck; the other is on the wishlist.
      await fulfillJsonRoute(route, {
        success: true,
        warnings: [],
        lists: MOVE_LISTS,
        cards: [
          moveCard('deck', 'move-deck', 'Giant Growth', 5),
          moveCard('wanted', 'move-wishlist', 'Giant Growth', 1),
        ],
      } satisfies CardIndexResponse)
    })
    await page.route('**/api/deck/move-deck', async (route: Route) => {
      if (!written()) return route.fallback()
      await fulfillJsonRoute(route, moveDeckLoad(1))
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    // One of the deck's two Giant Growth copies, queued to the wishlist.
    const growth = page.locator('.card-item', { hasText: 'Giant Growth' })
    await growth.locator('.edit-btn-move').click()
    await page
      .locator('.move-destination-menu .card-context-menu-item', { hasText: 'Move Wishlist' })
      .click()
    const qty = page.locator('#move-qty')
    await expect(qty).toBeVisible()
    await qty.fill('1')
    await page.locator('dialog:has(#move-qty) button', { hasText: 'Move' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.btn-save').click()
    await expect(page.locator('.alert-error').first()).toContainText('git push failed')
    await expect(page.locator('.alert-error', { hasText: 'queued move' })).toHaveText(
      '1 queued move no longer matches the lists and will not be saved. Queue it again if it is still wanted.',
    )
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeDisabled()
    // Discard counts the stored queue, backed or not.
    await expect(page.locator('.btn-danger', { hasText: 'Discard' })).toBeEnabled()
    // The deck was read again as well: its line holds the one copy left.
    await expect(growth).toHaveCount(1)
    await expect(growth.locator('.qty-badge')).toHaveCount(0)
    // The Pending dialog lists only the moves the lists still back.
    await page.locator('.btn-changes:has-text("Pending")').click()
    await expect(page.locator('.move-pending-dialog')).toBeVisible()
    await expect(page.locator('.move-pending-row')).toHaveCount(0)
  })

  test('a save whose re-read fails too shows its error beside the load failure', async ({
    page,
  }) => {
    await mockMoveCardsApi(page)
    await failFirst(page, '**/api/move/commit', {
      method: 'POST',
      body: { success: false, error: 'internal', code: 'internal', message: 'git push failed' },
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await queueBinderCardIntoDeck(page)

    // Registered after the first read: it fails the re-read that follows the failure.
    await failFirst(page, '**/api/card-index')
    await page.locator('.btn-save').click()
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load lists')
    await expect(failed.locator('button', { hasText: 'Try again' })).toBeVisible()
    await expect(page.locator('.alert-error')).toContainText('git push failed')
  })

  test('a search survives a failed save and a failed re-read, and previews after Try again', async ({
    page,
  }) => {
    await mockMoveCardsApi(page, undefined, { secondBinder: true })
    // A bolt with art, so hovering a search hit shows its looked-up preview.
    const bolt = withImage(
      makeMockScryfallCard({ name: 'Lightning Bolt', set: 'lea', collector_number: '161' }),
    )
    await mockCardLookups(page, [bolt])
    await failFirst(page, '**/api/move/commit', {
      method: 'POST',
      body: { success: false, error: 'internal', code: 'internal', message: 'git push failed' },
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()

    // The bolt is in both binders; queue the first binder's copy from the search.
    await page.locator('#move-search-input').fill('bolt')
    const rows = page.locator('.move-search-row')
    await expect(rows).toHaveCount(2)
    await rows.filter({ hasText: 'Move Binder' }).click()
    await page
      .locator('.move-destination-menu .card-context-menu-item', { hasText: 'Move Deck' })
      .click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    const tradeRow = rows.filter({ hasText: 'Move Trade' })
    await expect(rows).toHaveCount(1)
    await expect(tradeRow).toHaveCount(1)
    const preview = page.locator('.move-search-results .list-tooltip.visible img')
    await tradeRow.hover()
    await expect(preview).toHaveCount(1)
    await page.locator('.section-heading').hover()
    await expect(preview).toHaveCount(0)

    // Registered after the first read: it fails the re-read that follows the failure.
    await failFirst(page, '**/api/card-index')
    await page.locator('.btn-save').click()
    const failed = page.locator('main .load-failed')
    await expect(failed).toContainText('Failed to load lists')
    await expect(page.locator('.alert-error')).toContainText('git push failed')
    await failed.locator('button', { hasText: 'Try again' }).click()

    await expect(failed).toHaveCount(0)
    await expect(page.locator('#move-search-input')).toHaveValue('bolt')
    await expect(tradeRow).toHaveCount(1)
    await tradeRow.hover()
    await expect(preview).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-changes:has-text("Pending")').click()
    await expect(page.locator('.move-pending-row')).toContainText('Lightning Bolt')
  })

  test('a navbar removal is refused while a save is out', async ({ page }) => {
    await mockMoveCardsApi(page)
    let removes = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/remove/commit')) removes += 1
    })
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await selectCard(page, 0)
    await queueBinderCardIntoDeck(page)

    const save = await holdRoute(page, '**/api/move/commit', { method: 'POST' })
    await page.locator('.btn-save').click()
    await save.arrived
    await page.locator('.selection-menu-btn--navbar').click()
    await page
      .locator('.selection-menu-panel .selection-menu-item', { hasText: 'Remove all selected' })
      .click()
    const refused = page.locator('.modal-shell[open]', { hasText: 'Save in progress' })
    await expect(refused).toContainText('A save is still in progress on this page')
    await expect(page.locator('.confirm-dialog-actions .btn-danger')).toHaveCount(0)
    await refused.locator('.btn-primary', { hasText: 'Close' }).click()
    save.release()
    await expect(page.locator('.alert-success')).toHaveText('Moved 1 card.')
    expect(removes).toBe(0)
  })

  test('copies of a line that cannot be split are refused with a message', async ({ page }) => {
    await mockMoveCardsApi(page)
    // Copies the server gives no id: those of a hand-written quantity line whose
    // labels conflict.
    const twin = {
      ...moveCard('collection', 'move-binder', 'Lightning Bolt', undefined),
      set: 'lea',
      collectorNumber: '161',
    }
    await fulfillJson(page, '**/api/card-index', (): CardIndexResponse => ({
      success: true,
      warnings: [],
      lists: MOVE_LISTS,
      cards: [twin, { ...twin, finish: 'foil' }],
    }))
    const bolt = makeMockScryfallCard({
      id: 'twin-bolt',
      name: 'Lightning Bolt',
      type_line: 'Instant',
      finishes: ['nonfoil', 'foil'],
      set: 'lea',
      collector_number: '161',
    })
    const line = {
      name: 'Lightning Bolt',
      set: 'lea',
      collectorNumber: '161',
      section: 'Main',
      effectiveLabels: [],
    }
    await fulfillJson(page, '**/api/collection/move-binder', (): CollectionFullLoadResult => ({
      success: true,
      view: 'full',
      entries: [line, { ...line, finish: 'foil' }],
      sectionOrder: ['Main'],
      cards: { 'lea:161': bolt, 'Lightning Bolt': bolt },
      printings: { 'Lightning Bolt': [bolt] },
      symbolMap: {},
      slug: 'move-binder',
      contentHash: 'move-binder-hash',
      totalCount: 2,
      warnings: [],
    }))
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()
    await page.locator('#move-list-select').selectOption('collection:move-binder')
    const moveButtons = page.locator('.edit-btn-move')
    await expect(moveButtons).toHaveCount(2)
    await moveButtons.first().click()

    await expect(page.locator('.alert-error')).toContainText(
      'the labels on its line in the list file conflict',
    )
    await expect(page.locator('.move-destination-menu')).toHaveCount(0)
  })

  test('a move queued while another list loads still asks before leaving', async ({ page }) => {
    await mockMoveCardsApi(page)
    await page.locator('.admin-nav-item:has-text("Move Cards")').click()

    const deckLoad = await holdRoute(page, '**/api/deck/move-deck')
    await page.locator('#move-list-select').selectOption('deck:move-deck')
    await deckLoad.arrived

    // Queued from the search view while the deck's load is still out.
    await page.locator('#move-search-input').fill('bolt')
    await page.locator('.move-search-row').click()
    await page
      .locator('.move-destination-menu .card-context-menu-item', { hasText: 'Move Wishlist' })
      .click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    const dialog = page.locator('.modal-shell[open]')
    await expect(dialog).toContainText('1 queued move has not been saved')
    await dialog.locator('button', { hasText: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.section-heading')).toContainText('Move Cards')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    deckLoad.release()
  })
})
