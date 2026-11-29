import type { ListsResponse } from '../../../src/admin/api/lists'
import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import type { BuylistQuoteRequest, BuylistQuotesResponse } from '../../../src/buylist'
import type { BuylistQuoteBody } from '../../../src/api/buylist'
import {
  captureDeckSaves,
  captureListSaves,
  mockBuylistApi,
  mockDeckEditorLoad,
  type MockEditorDeck,
} from '../helpers/mock-admin'
import { disableSearchDebounce } from '../helpers/search-modal'
import { holdRoute } from '../helpers/hold'
import { openSelectionMenu, selectTile } from '../helpers/list-ui'
import { apiMessage } from '../../../src/api/result'
import type { ListSaveResponse } from '../../../src/admin/api/list-save'
import type { SaveEffect } from '../../../src/changes/save-effects'

const BOLT_LEA = makeMockScryfallCard({
  id: 'bolt-lea',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
})
const BOLT_M10 = makeMockScryfallCard({
  id: 'bolt-m10',
  name: 'Lightning Bolt',
  cmc: 1,
  type_line: 'Instant',
  set: 'm10',
  set_name: 'Magic 2010',
  collector_number: '146',
})
const RING_C21 = makeMockScryfallCard({
  id: 'ring-c21',
  name: 'Sol Ring',
  cmc: 1,
  type_line: 'Artifact',
  set: 'c21',
  set_name: 'Commander 2021',
  collector_number: '263',
})
const STUDY_C21 = makeMockScryfallCard({
  id: 'study-c21',
  name: 'Rhystic Study',
  cmc: 3,
  type_line: 'Enchantment',
  set: 'c21',
  set_name: 'Commander 2021',
  collector_number: '264',
})

/**
 * Open the deck editor on a mocked deck. Any other routes a test mocks are
 * registered before this, so the editor's first load already sees them.
 */
async function openMockedDeck(page: Page, deck: MockEditorDeck): Promise<void> {
  await mockDeckEditorLoad(page, deck)
  await gotoAdminDashboard(page)
  await openListEditor(page, 'deck')
  await selectList(page, 'deck', deck.slug)
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

test.describe('Deck Editor Page', () => {
  test.beforeEach(async ({ page }) => {
    // Register before any navigation so the override applies to the first load.
    await disableSearchDebounce(page)
  })

  test.describe('unset commander', () => {
    test.beforeEach(async ({ page }) => {
      await gotoAdminDashboard(page)
      await openListEditor(page, 'deck')
      // Load the fake test deck
      await selectList(page, 'deck', 'test-unset-commander')
      // Wait for deck card items to load
      await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    })

    test('clicking "Unset as Commander" moves card out of commander section', async ({ page }) => {
      // Open context menu on Sol Ring (currently in Commander section)
      const commanderCard = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
      await expect(commanderCard).toBeVisible({ timeout: 10_000 })
      await commanderCard.locator('.edit-btn-context').click()

      const menu = page.locator('.card-context-menu')
      await expect(menu).toBeVisible()
      await menu.locator('button', { hasText: 'Unset as Commander' }).click()

      // Verify the change badge shows a pending change
      const changesBadge = page.locator('.changes-badge')
      await expect(changesBadge).toBeVisible({ timeout: 5_000 })

      // Re-open context menu on Sol Ring — it should now show "Set as Commander"
      const movedCard = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
      await expect(movedCard).toBeVisible()
      await movedCard.locator('.edit-btn-context').click()

      const menu2 = page.locator('.card-context-menu')
      await expect(menu2).toBeVisible()
      await expect(menu2.locator('button', { hasText: 'Set as Commander' })).toBeVisible()
    })

    test('undo reverses the last change', async ({ page }) => {
      // Unset Sol Ring as commander to create a change
      const commanderCard = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
      await expect(commanderCard).toBeVisible({ timeout: 10_000 })
      await commanderCard.locator('.edit-btn-context').click()
      await page.locator('.card-context-menu button', { hasText: 'Unset as Commander' }).click()

      // Changes badge should appear
      await expect(page.locator('.changes-badge')).toBeVisible({ timeout: 5_000 })

      // Undo button should be enabled
      const undoBtn = page.locator('.btn-undo')
      await expect(undoBtn).toBeEnabled()

      // Click undo
      await undoBtn.click()

      // Changes badge should be gone
      await expect(page.locator('.changes-badge')).toHaveCount(0)

      // Undo button should be disabled again
      await expect(undoBtn).toBeDisabled()

      // Sol Ring should be back in commander section
      const restoredCard = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
      await restoredCard.locator('.edit-btn-context').click()
      const menu = page.locator('.card-context-menu')
      await expect(menu.locator('button', { hasText: 'Unset as Commander' })).toBeVisible()
    })

    test('"Move to list" offers every list except the deck being edited', async ({ page }) => {
      // The destinations are computed from the editor's live selection, so they
      // must follow a switch to another deck — not stay pinned to the one the
      // editor mounted with.
      const openMovePicker = async () => {
        await page
          .locator('.card-item')
          .filter({ hasText: 'Lightning Bolt' })
          .first()
          .locator('.edit-btn-context')
          .click()
        await page.locator('.card-context-menu button', { hasText: 'Move to list…' }).click()
        return page.locator('.move-picker-list')
      }

      await expect(await openMovePicker()).toContainText('Emberwild Aggro')
      await expect(page.locator('.move-picker-list')).not.toContainText('Test Unset Commander')
      await page.locator('.move-picker-close').click()

      await selectList(page, 'deck', 'emberwild-aggro')
      await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

      await expect(await openMovePicker()).toContainText('Test Unset Commander')
      await expect(page.locator('.move-picker-list')).not.toContainText('Emberwild Aggro')
    })
  })

  test.describe('add card dialog state reset', () => {
    const MOCK_BOLT_CARD = makeMockScryfallCard({
      id: 'bolt-id',
      name: 'Lightning Bolt',
      cmc: 1,
      type_line: 'Instant',
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
      prices: { usd: '1.00', eur: '0.80' },
      set: 'lea',
      set_name: 'Limited Edition Alpha',
      collector_number: '161',
      color_identity: ['R'],
      // A resolvable image URL, without which the search modal has no preview to show.
      image_uris: { normal: 'https://example.invalid/bolt.png' },
    })

    test.beforeEach(async ({ page }) => {
      await fulfillJson(page, '**/api/autocomplete*', {
        success: true,
        names: ['Lightning Bolt', 'Lightning Helix'],
      })
      await fulfillJson(page, '**/api/card-printings*', {
        success: true,
        printings: [MOCK_BOLT_CARD],
        complete: true,
      })
      await openMockedDeck(page, {
        slug: 'test-modal-deck',
        name: 'Test Modal Deck',
        cards: [{ quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' }],
        printings: { 'Lightning Bolt': [MOCK_BOLT_CARD] },
        extra: {
          lowestPriceCards: { 'Lightning Bolt': MOCK_BOLT_CARD },
          lowestPriceCardsEur: { 'Lightning Bolt': MOCK_BOLT_CARD },
        },
      })
    })

    test('resets to search step when reopened after navigating to printing step', async ({
      page,
    }) => {
      // Open the add card modal. The header input is the search step's alone —
      // the printing step keeps its own filter box in a row below the header.
      await page.locator('.btn-add').click()
      const searchInput = page.locator('.search-modal .search-modal-header input[type="text"]')
      await expect(searchInput).toBeVisible({ timeout: 5_000 })

      // Type to trigger autocomplete (debounced 1s)
      await searchInput.fill('Lightning')
      const boltResult = page.locator('.search-result-item', { hasText: 'Lightning Bolt' })
      await expect(boltResult).toBeVisible({ timeout: 5_000 })

      // Click Lightning Bolt → advances to printing step
      await boltResult.click()
      await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing', {
        timeout: 5_000,
      })
      await expect(searchInput).toHaveCount(0)

      // Close the modal via Escape
      await page.keyboard.press('Escape')
      await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 3_000 })

      // Reopen the modal — must start back on the search step, not the printing step
      await page.locator('.btn-add').click()
      await expect(searchInput).toBeVisible({ timeout: 5_000 })
      await expect(page.locator('.modal-heading-flex')).toHaveCount(0)
    })

    test('highlighting a search result shows a positioned card preview', async ({ page }) => {
      await page.locator('.btn-add').click()
      const searchInput = page.locator('.search-modal input[type="text"]')
      await expect(searchInput).toBeVisible({ timeout: 5_000 })

      await searchInput.fill('Lightning')
      const boltResult = page.locator('.search-result-item', { hasText: 'Lightning Bolt' })
      await expect(boltResult).toBeVisible({ timeout: 5_000 })
      await boltResult.hover()

      // The preview must be positioned next to the modal, not left at its
      // initial `display: none` (its style is computed once the panel exists).
      const preview = page.locator('.search-card-preview')
      await expect(preview).toBeVisible({ timeout: 5_000 })
      await expect(preview).toHaveAttribute('style', /left: \d+px; top: \d+px;/)

      // Leaving the search step drops the preview entirely.
      await boltResult.click()
      await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing', {
        timeout: 5_000,
      })
      await expect(preview).toHaveCount(0)
    })
  })

  test.describe('move to list — printing prompt language', () => {
    /** A Japanese-only printing (no English object for this set:cn). */
    const BOLT_JA = makeMockScryfallCard({
      id: 'bolt-sta-ja',
      name: 'Lightning Bolt',
      cmc: 1,
      type_line: 'Instant',
      prices: { usd: null },
      set: 'sta',
      set_name: 'Strixhaven Mystical Archive',
      collector_number: '42',
      lang: 'ja',
    })

    test.beforeEach(async ({ page }) => {
      await fulfillJson(page, '**/api/lists', {
        success: true,
        lists: [
          { listType: 'deck', slug: 'lang-move-deck', name: 'Lang Move Deck' },
          { listType: 'collection', slug: 'binder', name: 'Binder' },
        ],
      } satisfies ListsResponse)
      // A name-only line: moving it into a collection must pick a printing.
      await openMockedDeck(page, {
        slug: 'lang-move-deck',
        name: 'Lang Move Deck',
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
        printings: { 'Lightning Bolt': [BOLT_JA] },
        extra: { contentHash: 'hash-1' },
      })
    })

    test('a name-only card moved into a collection keeps the picked printing’s language', async ({
      page,
    }) => {
      await page.locator('.card-item').first().locator('.edit-btn-context').click()
      await page.locator('.card-context-menu button', { hasText: 'Move to list…' }).click()
      await page.locator('.move-picker-item', { hasText: "Collection 'Binder'" }).click()

      // The shared picker offers the Japanese-only object; confirming it pauses
      // on the language notice, and Continue stamps `ja` on the pick.
      const picker = page.locator('.trade-picker-modal')
      await picker.locator('.trade-picker-item').first().click()
      await picker.locator('.trade-picker-actions .btn-success').click()
      await expect(picker.locator('.trade-picker-language-notice')).toBeVisible()
      await picker.locator('.trade-picker-actions .btn-success').click()

      // The deck line has no language of its own, so the recorded move-from
      // carries the picker's — it used to be dropped here.
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await page.locator('.btn-changes').click()
      const changeItem = page.locator('.changes-modal .change-item')
      await expect(changeItem).toContainText('Lightning Bolt (STA:42)')
      await expect(changeItem).toContainText('[ja]')
    })
  })

  test.describe('move to list — the copy keeps its labels and note', () => {
    const SOL_RING = makeMockScryfallCard({
      id: 'sol-ring-c19',
      name: 'Sol Ring',
      cmc: 1,
      type_line: 'Artifact',
      set: 'c19',
      set_name: 'Commander 2019',
      collector_number: '221',
    })
    /** One save request's events, as far as this test reads them. */
    type SavedMove = { action: string; cardName: string; labels?: string[]; note?: string }

    test.beforeEach(async ({ page }) => {
      await fulfillJson(page, '**/api/lists', {
        success: true,
        lists: [
          { listType: 'deck', slug: 'proxy-move-deck', name: 'Proxy Move Deck' },
          { listType: 'collection', slug: 'binder', name: 'Binder' },
        ],
      } satisfies ListsResponse)
      await openMockedDeck(page, {
        slug: 'proxy-move-deck',
        name: 'Proxy Move Deck',
        cards: [
          {
            quantity: 1,
            name: 'Sol Ring',
            set: 'c19',
            collectorNumber: '221',
            note: 'home print',
            cardId: 1,
          },
        ],
        printings: { 'Sol Ring': [SOL_RING] },
        // The line has no override: it is a proxy through the deck's default,
        // which the editor reads from the load's list-level `labels`.
        extra: { contentHash: 'hash-1', labels: ['proxy'] },
      })
    })

    test('the saved move-from carries the line’s note and its inherited labels', async ({
      page,
    }) => {
      const saved = await captureDeckSaves<SavedMove>(page, 'proxy-move-deck')

      await page.locator('.card-item').first().locator('.edit-btn-context').click()
      await page.locator('.card-context-menu button', { hasText: 'Move to list…' }).click()
      await page.locator('.move-picker-item', { hasText: "Collection 'Binder'" }).click()
      await expect(page.locator('.card-item')).toHaveCount(0)
      await expect(page.locator('.changes-badge')).toHaveText('1')

      await page.locator('.btn-save').click()
      await expect.poll(() => saved()?.length).toBe(1)
      // The event records the copy's effective labels — the deck default it
      // inherits — so the binder can keep it a proxy.
      expect(saved()![0]).toMatchObject({
        action: 'move-from',
        cardName: 'Sol Ring',
        labels: ['proxy'],
        note: 'home print',
      })
    })
  })

  test.describe('a list that fails to load', () => {
    test('the previous list is neither shown nor saved as it', async ({ page }) => {
      await mockDeckEditorLoad(page, {
        slug: 'load-a',
        name: 'Load A',
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
        printings: { 'Lightning Bolt': [BOLT_LEA] },
        extra: { contentHash: 'hash-a' },
      })
      await fulfillJson(
        page,
        '**/api/decks',
        {
          decks: [
            { slug: 'load-a', name: 'Load A' },
            { slug: 'load-b', name: 'Load B' },
          ],
        },
        { method: 'GET' },
      )
      await page.route('**/api/deck/load-b', (route) =>
        route.fulfill({ status: 500, json: { success: false } }),
      )
      const savedToB = await captureDeckSaves(page, 'load-b')
      const savedToA = await captureDeckSaves(page, 'load-a')
      await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Lightning Bolt'] })
      await fulfillJson(page, '**/api/card-printings*', {
        success: true,
        printings: [BOLT_LEA],
        complete: true,
      })
      await gotoAdminDashboard(page)
      await openListEditor(page, 'deck')
      await selectList(page, 'deck', 'load-a')
      await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

      // Deck B's load fails: deck A's cards must not stay up as deck B's.
      await page.locator('#deck-select').selectOption('load-b')
      await expect(page.locator('.card-item')).toHaveCount(0)

      // The add shortcut still opens the search; the add lands nowhere.
      await page.keyboard.press('Control+Enter')
      const searchInput = page.locator('.search-modal input[type="text"]')
      await expect(searchInput).toBeVisible({ timeout: 5_000 })
      await searchInput.fill('Lightning Bolt')
      await expect(page.locator('.search-result-item', { hasText: 'Lightning Bolt' })).toBeVisible()
      await page.keyboard.press('Enter')
      await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
      await expect(page.locator('.changes-badge')).toHaveCount(0)
      await expect(page.locator('.btn-save')).toHaveCount(0)
      expect(savedToB()).toBeNull()
      expect(savedToA()).toBeNull()
    })
  })

  test.describe('add card — a copy that merges onto a line', () => {
    const COUNTERSPELL = makeMockScryfallCard({
      id: 'counterspell-lea',
      name: 'Counterspell',
      cmc: 2,
      type_line: 'Instant',
      set: 'lea',
      set_name: 'Limited Edition Alpha',
      collector_number: '54',
    })
    /** One save request's events, as far as this test reads them. */
    type SavedAdd = { action: string; cardName: string; cardId?: number }

    test.beforeEach(async ({ page }) => {
      await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Lightning Bolt'] })
      await fulfillJson(page, '**/api/card-printings*', {
        success: true,
        printings: [BOLT_LEA],
        complete: true,
      })
      await openMockedDeck(page, {
        slug: 'merge-deck',
        name: 'Merge Deck',
        // No free id below &3: a new line takes &3, and a fresh id drawn for
        // a merged copy (or one an undo handed back) would show up as &1/&2.
        cards: [
          { quantity: 1, name: 'Lightning Bolt', cardId: 1 },
          { quantity: 1, name: 'Counterspell', cardId: 2 },
        ],
        printings: { 'Lightning Bolt': [BOLT_LEA], Counterspell: [COUNTERSPELL] },
        extra: { contentHash: 'hash-1' },
      })
    })

    /** The tile for the deck's name-only Lightning Bolt line. */
    const boltTile = (page: Page) =>
      page.locator('.card-item').filter({ hasText: 'Lightning Bolt' }).first()

    /** Search for Lightning Bolt in Add Card and reach the printing step. */
    async function searchBolt(page: Page): Promise<void> {
      await page.keyboard.press('Control+Enter')
      const searchInput = page.locator('.search-modal input[type="text"]')
      await expect(searchInput).toBeVisible({ timeout: 5_000 })
      await searchInput.fill('Lightning Bolt')
      await expect(page.locator('.search-result-item', { hasText: 'Lightning Bolt' })).toBeVisible()
      await page.keyboard.press('Enter')
    }

    test('the add carries the line’s own id rather than drawing a fresh one', async ({ page }) => {
      const saved = await captureDeckSaves<SavedAdd>(page, 'merge-deck')

      // Added with no specific printing — the same tuple as the deck's line,
      // so the copy folds onto it.
      await searchBolt(page)
      await page.getByRole('button', { name: 'No specific printing' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
      // Folded onto the existing line: still two tiles, the Bolt one ×2.
      await expect(page.locator('.card-item')).toHaveCount(2)
      await expect(boltTile(page).locator('.qty-badge')).toHaveText('2x')

      await page.locator('.btn-save').click()
      await expect.poll(() => saved()?.length).toBe(1)
      expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt', cardId: 1 })
    })

    test('undoing a new line hands its id back to the next add', async ({ page }) => {
      const saved = await captureDeckSaves<SavedAdd>(page, 'merge-deck')

      // A specific printing is a new line, which draws &3.
      await searchBolt(page)
      await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
      await expect(page.locator('.card-item')).toHaveCount(3)
      // Undone in the same session: &3 goes back to the pool.
      await page.locator('.btn-undo').click()
      await expect(page.locator('.changes-badge')).toHaveCount(0)
      await expect(page.locator('.card-item')).toHaveCount(2)

      // The next new line takes &3 again, not a fresh &4.
      await searchBolt(page)
      await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await page.locator('.btn-save').click()
      await expect.poll(() => saved()?.length).toBe(1)
      expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt', cardId: 3 })
    })

    test('in sell mode, an added printing is quoted', async ({ page }) => {
      await fulfillJson(page, '**/api/card-printings*', {
        success: true,
        printings: [BOLT_LEA, BOLT_M10],
        complete: true,
      })
      await mockBuylistApi(page)
      const asked: BuylistQuoteRequest[] = []
      await fulfillJson(
        page,
        '**/api/buylist/quotes',
        (route): BuylistQuotesResponse => {
          asked.push(...(route.request().postDataJSON() as BuylistQuoteBody).printings)
          return {
            success: true,
            buyer: 'cardkingdom',
            quotes: {},
            feedCreatedAt: '2026-08-04 06:06:09',
            feedRetrievedAt: 1785850800000,
            stale: false,
            productCount: 149978,
          }
        },
        { method: 'POST' },
      )
      await page.locator('.toolbar-sell-toggle').click()
      await expect(page.locator('#buylist-buyer')).toHaveCount(1)
      await expect.poll(() => asked.length).toBeGreaterThan(0)

      // A printing no line held: the card set changed, so it is asked about.
      await searchBolt(page)
      await page.locator('.printing-select-card', { hasText: 'M10 #146' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect
        .poll(() => asked.some((p) => p.set === 'm10' && p.collectorNumber === '146'))
        .toBe(true)
    })

    test('undoing a merged copy keeps the line’s id out of the pool', async ({ page }) => {
      const saved = await captureDeckSaves<SavedAdd>(page, 'merge-deck')

      await searchBolt(page)
      await page.getByRole('button', { name: 'No specific printing' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(boltTile(page).locator('.qty-badge')).toHaveText('2x')
      await page.locator('.btn-undo').click()
      await expect(page.locator('.changes-badge')).toHaveCount(0)
      // Back to the one copy the deck holds.
      await expect(page.locator('.card-item')).toHaveCount(2)
      await expect(boltTile(page).locator('.qty-badge')).toHaveCount(0)

      // A specific printing does not merge with the name-only line: a new line,
      // which must take &3 — not the &1 the line still holds.
      await searchBolt(page)
      await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.card-item')).toHaveCount(3)

      await page.locator('.btn-save').click()
      await expect.poll(() => saved()?.length).toBe(1)
      expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt', cardId: 3 })
    })
  })
})

test.describe('Deck Editor — decrementing one of two lines of a card', () => {
  const SHOCK = makeMockScryfallCard({
    id: 'shock-m21',
    name: 'Shock',
    cmc: 1,
    type_line: 'Instant',
    set: 'm21',
    set_name: 'Core Set 2021',
    collector_number: '159',
  })
  const OPT = makeMockScryfallCard({
    id: 'opt-xln',
    name: 'Opt',
    cmc: 1,
    type_line: 'Instant',
    set: 'xln',
    set_name: 'Ixalan',
    collector_number: '65',
  })
  /** One save request's events, as far as this test reads them. */
  type SavedAdd = { action: string; cardName: string; cardId?: number }

  test('does not free the other line’s id', async ({ page }) => {
    await disableSearchDebounce(page)
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Opt'] })
    await fulfillJson(page, '**/api/card-printings*', {
      success: true,
      printings: [OPT],
      complete: true,
    })
    const line = { name: 'Shock', set: 'm21', collectorNumber: '159' }
    await openMockedDeck(page, {
      slug: 'two-lines',
      name: 'Two Lines',
      cards: [],
      printings: { Shock: [SHOCK], Opt: [OPT] },
      extra: {
        contentHash: 'hash-1',
        deck: {
          name: 'Two Lines',
          sections: [
            { name: 'Main', cards: [{ ...line, quantity: 2, cardId: 1, effectiveLabels: [] }] },
            {
              name: 'Sideboard',
              cards: [{ ...line, quantity: 1, cardId: 2, effectiveLabels: [] }],
            },
          ],
        },
      },
    })
    const saved = await captureDeckSaves<SavedAdd>(page, 'two-lines')

    const mainShock = page.locator('.card-item').filter({ hasText: 'Shock' }).first()
    await mainShock.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Both Shock lines are still in the deck, so &1 and &2 are both taken.
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Opt')
    await expect(page.locator('.search-result-item', { hasText: 'Opt' })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.locator('.printing-select-card', { hasText: 'XLN #65' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('2')

    await page.locator('.btn-save').click()
    await expect.poll(() => saved()?.length).toBe(2)
    expect(saved()![1]).toMatchObject({ action: 'add', cardName: 'Opt', cardId: 3 })
  })
})

test.describe('Deck Editor — a save that answers after switching decks', () => {
  test('shows nothing of it on the deck now open', async ({ page }) => {
    await disableSearchDebounce(page)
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
    for (const slug of ['deck-a', 'deck-b']) {
      await fulfillJson(page, `**/api/deck/${slug}`, {
        success: true,
        view: 'full',
        slug,
        totalCount: 2,
        warnings: [],
        contentHash: `${slug}-hash`,
        deck: {
          name: slug,
          sections: [
            {
              name: 'Main',
              cards: [
                {
                  quantity: 2,
                  name: 'Sol Ring',
                  set: 'c21',
                  collectorNumber: '263',
                  cardId: 1,
                  effectiveLabels: [],
                },
              ],
            },
          ],
        },
        cards: { 'Sol Ring': RING_C21 },
        printings: { 'Sol Ring': [RING_C21] },
        lowestPriceCards: {},
        lowestPriceCardsEur: {},
        lowestPriceCardsTix: {},
        symbolMap: {},
        frontMatter: {},
      })
    }
    const saves = await captureListSaves(page, 'deck', 'deck-a')
    const held = await holdRoute(page, '**/api/deck/deck-a/save', { method: 'POST' })

    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'deck-a')
    const ring = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    await ring.waitFor({ state: 'visible', timeout: 15_000 })
    await ring.locator('.edit-btn-decrement').click()
    await page.locator('.btn-save').click()
    await held.arrived

    // Away to deck B while A's save is out, discarding what is still pending.
    await page.locator('#deck-select').selectOption('deck-b')
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('#deck-select')).toHaveValue('deck-b')
    await expect(ring.locator('.qty-badge')).toHaveText('2x')

    const answered = page.waitForResponse('**/api/deck/deck-a/save')
    held.release()
    await answered
    expect(saves()).toHaveLength(1)
    // A's answer leaves B alone: no "saved" toast, and B's own save is free.
    await ring.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.toast-stack .alert-success')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeEnabled()
  })
})

test.describe('Deck Editor — a card on two lines', () => {
  /** One save request's events, as far as these tests read them. */
  type SavedStep = { action: string; cardName: string; cardId?: number }

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await openMockedDeck(page, {
      slug: 'two-bolts',
      name: 'Two Bolts',
      // The same card twice: `&1` ×1 in LEA, `&2` ×2 in M10.
      cards: [
        { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 1 },
        { quantity: 2, name: 'Lightning Bolt', set: 'm10', collectorNumber: '146', cardId: 2 },
      ],
      printings: { 'Lightning Bolt': [BOLT_LEA, BOLT_M10] },
      extra: { contentHash: 'hash-1' },
    })
  })

  /** The tile of the `&2` line: the one showing two copies. */
  const secondLine = (page: Page) =>
    page.locator('.card-item').filter({ has: page.locator('.qty-badge', { hasText: '2x' }) })

  test('+ on the second line adds to that line', async ({ page }) => {
    const saved = await captureDeckSaves<SavedStep>(page, 'two-bolts')
    await secondLine(page).locator('.edit-btn-increment').click()
    await expect(page.locator('.card-item .qty-badge', { hasText: '3x' })).toHaveCount(1)
    await expect(page.locator('.card-item')).toHaveCount(2)

    await page.locator('.btn-save').click()
    await expect.poll(() => saved()?.length).toBe(1)
    expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt', cardId: 2 })
  })

  test('− on the second line takes a copy off that line, leaving the first alone', async ({
    page,
  }) => {
    const saved = await captureDeckSaves<SavedStep>(page, 'two-bolts')
    await secondLine(page).locator('.edit-btn-decrement').click()
    // Both lines hold one copy now: neither was removed.
    await expect(page.locator('.card-item')).toHaveCount(2)
    await expect(page.locator('.card-item .qty-badge', { hasText: '2x' })).toHaveCount(0)

    await page.locator('.btn-save').click()
    await expect.poll(() => saved()?.length).toBe(1)
    expect(saved()![0]).toMatchObject({ action: 'remove', cardName: 'Lightning Bolt', cardId: 2 })
  })
})

test.describe('Deck Editor — bulk remove of a line whose quantity changed', () => {
  /** One posted event: its stamps, and the rest compared whole. */
  type SavedStep = { id: string; timestamp: number } & Record<string, unknown>

  test('removes every copy the line holds when the gesture runs', async ({ page }) => {
    await disableSearchDebounce(page)
    await openMockedDeck(page, {
      slug: 'bulk-remove',
      name: 'Bulk Remove',
      cards: [
        { quantity: 1, name: 'Lightning Bolt', cardId: 1 },
        { quantity: 1, name: 'Sol Ring', cardId: 2 },
      ],
      printings: { 'Lightning Bolt': [BOLT_LEA], 'Sol Ring': [RING_C21] },
      extra: { contentHash: 'hash-1' },
    })
    const saves = await captureListSaves<SavedStep>(page, 'deck', 'bulk-remove')
    const bolt = page.locator('.card-item').filter({ hasText: 'Lightning Bolt' })

    // Selected while it holds one copy, then given a second.
    await selectTile(bolt)
    await bolt.locator('.edit-btn-increment').click()
    await expect(bolt.locator('.qty-badge')).toHaveText('2x')

    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Remove from list' }).click()

    await expect(bolt).toHaveCount(0)
    // The first removal cancels the add; the second removes the copy on disk.
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]?.changes.map(({ id: _id, timestamp: _ts, ...rest }) => rest)).toEqual([
      { action: 'remove', cardName: 'Lightning Bolt', cardId: 1 },
    ])
  })
})

test.describe('Deck Editor — a dialog answered after a save renumbered the deck', () => {
  /** One posted event, without its stamps. */
  type PostedChange = { id: string; timestamp: number; action: string; cardName?: string }

  const DECK_A: MockEditorDeck = {
    slug: 'renumber-deck',
    name: 'Renumber Deck',
    cards: [
      { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
      { quantity: 1, name: 'Rhystic Study', set: 'c21', collectorNumber: '264', cardId: 2 },
    ],
    printings: { 'Sol Ring': [RING_C21], 'Rhystic Study': [STUDY_C21] },
    extra: { contentHash: 'hash-1' },
  }

  /** The save answers: the n-th with `effects(n)`, keeping every body posted. */
  async function answerSaves(
    page: Page,
    effects: (n: number) => SaveEffect[],
  ): Promise<() => PostedChange[][]> {
    const bodies: PostedChange[][] = []
    await fulfillJson(page, '**/api/deck/renumber-deck/save', (route): ListSaveResponse => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { changes: PostedChange[] }
      bodies.push(body.changes)
      return {
        success: true,
        ...apiMessage('admin.api.save.saved', { count: body.changes.length, name: 'Renumber' }),
        contentHash: `hash-${bodies.length + 1}`,
        droppedNotes: [],
        effects: effects(bodies.length),
      }
    })
    return () => bodies
  }

  /** A renumbering answer: the server moved a line from `&1` to `&9`. */
  const RENUMBERED: SaveEffect[] = [
    { action: 'updated', cardId: 9, previousCardId: 1, name: 'Sol Ring', quantity: 1 },
  ]

  const study = (page: Page) => page.locator('.card-item').filter({ hasText: 'Rhystic Study' })
  const ring = (page: Page) => page.locator('.card-item').filter({ hasText: 'Sol Ring' })

  /** Make one edit, hold its save, open Study's language picker, then let the save answer. */
  async function pickerOpenAcrossASave(page: Page): Promise<void> {
    const held = await holdRoute(page, '**/api/deck/renumber-deck/save', { method: 'POST' })
    await ring(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await held.arrived
    // Edits stay allowed while a save is out.
    await study(page).locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Language…' }).click()
    await expect(page.locator('.move-picker-list')).toBeVisible()
    const answered = page.waitForResponse('**/api/deck/renumber-deck/save')
    held.release()
    await answered
  }

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
  })

  test('a language picked after a renumbering save is not applied, each time it happens', async ({
    page,
  }) => {
    const bodies = await answerSaves(page, (n) => (n <= 2 ? RENUMBERED : []))
    await openMockedDeck(page, DECK_A)

    for (let round = 1; round <= 2; round++) {
      await pickerOpenAcrossASave(page)
      await page.locator('.move-picker-item', { hasText: 'Japanese' }).click()
      const refusal = page.locator('.toast-stack .alert-error', {
        hasText: 'The list changed while the dialog was open',
      })
      await expect(page.locator('.changes-badge')).toHaveCount(0)
      // Shown again for the second refusal: a fresh message each time.
      await expect(refusal).toBeVisible()
      await expect(refusal).toHaveCount(0, { timeout: 10_000 })
    }

    // A later save sends no language change.
    await ring(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await expect.poll(() => bodies().length).toBe(3)
    expect(bodies()[2]?.map((change) => change.action)).toEqual(['add'])
  })

  test('a save that renumbers nothing leaves the picker’s edit to apply and save', async ({
    page,
  }) => {
    const bodies = await answerSaves(page, () => [])
    await openMockedDeck(page, DECK_A)

    await pickerOpenAcrossASave(page)
    await page.locator('.move-picker-item', { hasText: 'Japanese' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    await expect.poll(() => bodies().length).toBe(2)
    expect(bodies()[1]).toMatchObject([
      { action: 'set-language', cardName: 'Rhystic Study', language: 'ja' },
    ])
  })

  test('a context menu open when a renumbering save lands closes', async ({ page }) => {
    await answerSaves(page, () => RENUMBERED)
    await openMockedDeck(page, DECK_A)
    const held = await holdRoute(page, '**/api/deck/renumber-deck/save', { method: 'POST' })
    await ring(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await held.arrived
    await study(page).locator('.edit-btn-context').click()
    const menu = page.locator('.card-context-menu')
    await expect(menu).toBeVisible()

    const answered = page.waitForResponse('**/api/deck/renumber-deck/save')
    held.release()
    await answered
    await expect(menu).toHaveCount(0)
  })

  test('a context menu open when a save that renumbers nothing lands stays open', async ({
    page,
  }) => {
    await answerSaves(page, () => [])
    await openMockedDeck(page, DECK_A)
    const held = await holdRoute(page, '**/api/deck/renumber-deck/save', { method: 'POST' })
    await ring(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await held.arrived
    await study(page).locator('.edit-btn-context').click()
    const menu = page.locator('.card-context-menu')
    await expect(menu).toBeVisible()

    const answered = page.waitForResponse('**/api/deck/renumber-deck/save')
    held.release()
    await answered
    // The save has settled: nothing is pending.
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(menu).toBeVisible()
  })
})
