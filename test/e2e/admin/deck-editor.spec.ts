import type { ListsResponse } from '../../../src/admin/api/lists'
import { test, expect } from '../helpers/test'
import { type Page, type Request } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { hash, openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { makeBuylistQuote, makeBuylistQuotesResponse } from '../../fixtures/cards'
import {
  quoteKey,
  type BuylistQuoteRequest,
  type BuylistQuotesResponse,
} from '../../../src/buylist'
import type { BuylistQuoteBody } from '../../../src/api/buylist'
import {
  FIRST_ASSIGNED_ID,
  assignedIdsOf,
  captureDeckSaves,
  captureListSaves,
  mockBuylistApi,
  mockCardLookups,
  mockCollectionsApi,
  mockDeckEditorLoad,
  mockConfigApi,
  mockDeckIndex,
  type MockEditorDeck,
} from '../helpers/mock-admin'
import { disableSearchDebounce } from '../helpers/search-modal'
import { languageSelect, offerLocales, PSEUDO_LOCALE } from '../helpers/i18n'
import { holdRoute, type HeldRoute } from '../helpers/hold'
import { afterFrames } from '../helpers/frames'
import { failFirst } from '../helpers/fail-first'
import { attributionRequested, diagnosticsMode } from '../helpers/solid-diagnostics'
import { openSelectionMenu, selectTile } from '../helpers/list-ui'
import { apiMessage } from '../../../src/api/result'
import type { ListSaveResponse } from '../../../src/admin/api/list-save'
import type { LineCombine } from '../../../src/changes/deck-combine'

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

/** How a request ended, as Playwright reports it. */
type RequestEnd = 'failed' | 'finished'

const OPT = makeMockScryfallCard({
  id: 'opt-xln',
  name: 'Opt',
  cmc: 1,
  type_line: 'Instant',
  set: 'xln',
  set_name: 'Ixalan',
  collector_number: '65',
})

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
      await mockCardLookups(page, [MOCK_BOLT_CARD])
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
    test('the failure is shown in place and Try again loads the list', async ({ page }) => {
      await mockDeckEditorLoad(page, {
        slug: 'load-a',
        name: 'Load A',
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
        printings: { 'Lightning Bolt': [BOLT_LEA] },
        extra: { contentHash: 'hash-a' },
      })
      await mockDeckEditorLoad(page, {
        slug: 'load-b',
        name: 'Load B',
        cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
        printings: { 'Sol Ring': [RING_C21] },
        extra: { contentHash: 'hash-b' },
      })
      await mockDeckIndex(page, [
        { slug: 'load-a', name: 'Load A' },
        { slug: 'load-b', name: 'Load B' },
      ])
      const loadB = await failFirst(page, '**/api/deck/load-b')
      await gotoAdminDashboard(page)
      await openListEditor(page, 'deck')
      await selectList(page, 'deck', 'load-a')
      await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible({
        timeout: 15_000,
      })
      const openDialogs = page.locator('dialog[open]')
      /** Press the shortcuts that open something: the reference and the add dialog. */
      const pressOpeners = async (): Promise<void> => {
        // Out of the list picker: `?` yields to a focused field.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await page.keyboard.press('?')
        await page.keyboard.press('Control+Enter')
      }

      // Deck B's load fails: the failure replaces deck A's cards, with Try again.
      await page.locator('#deck-select').selectOption('load-b')
      const failed = page.locator('.load-failed')
      await expect(failed).toContainText('Failed to load deck')
      await expect(page.locator('.card-item')).toHaveCount(0)
      await expect(page.locator('.changes-badge')).toHaveCount(0)
      await expect(page.locator('.btn-save')).toHaveCount(0)

      // Nothing opens with no list on screen: neither shortcut does anything.
      await pressOpeners()
      await expect(openDialogs).toHaveCount(0)

      // Nor while Try again's load is out.
      const retryLoad = await holdRoute(page, '**/api/deck/load-b', { method: 'GET' })
      await failed.getByRole('button', { name: 'Try again' }).click()
      await retryLoad.arrived
      await pressOpeners()
      await expect(openDialogs).toHaveCount(0)

      retryLoad.release()
      await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toBeVisible()
      await expect(page.locator('.load-failed')).toHaveCount(0)
      // The dialogs are back in the document: one the presses above had opened
      // would show now.
      await expect(openDialogs).toHaveCount(0)
      expect(loadB.reads()).toBe(2)
    })
  })

  test.describe('what the edits survive', () => {
    test('a language switch and a price-store switch keep the edits and the page', async ({
      page,
    }) => {
      await offerLocales(page, ['en', PSEUDO_LOCALE])
      await mockConfigApi(page)
      await openMockedDeck(page, {
        slug: 'survive-deck',
        name: 'Survive Deck',
        cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
        printings: { 'Sol Ring': [RING_C21] },
      })
      await page.locator('.card-item .edit-btn-increment').first().click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      // A remount of the page would drop this.
      await page
        .locator('.page-title')
        .evaluate((el) => el.setAttribute('data-spec-marker', 'kept'))

      await languageSelect(page).selectOption(PSEUDO_LOCALE)
      await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
      const store = page.locator('#price-store')
      await expect(store).toHaveValue('cardmarket')
      await store.selectOption('tcgplayer')
      await expect(store).toHaveValue('tcgplayer')

      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.page-title[data-spec-marker="kept"]')).toHaveCount(1)
    })
  })

  test.describe('switching lists', () => {
    test('fast list switching shows the last list picked', async ({ page }) => {
      await mockDeckEditorLoad(page, {
        slug: 'fast-a',
        name: 'Fast A',
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
        printings: { 'Lightning Bolt': [BOLT_LEA] },
      })
      await mockDeckEditorLoad(page, {
        slug: 'fast-b',
        name: 'Fast B',
        cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
        printings: { 'Sol Ring': [RING_C21] },
      })
      await mockDeckIndex(page, [
        { slug: 'fast-a', name: 'Fast A' },
        { slug: 'fast-b', name: 'Fast B' },
      ])
      const loadA = await holdRoute(page, '**/api/deck/fast-a', { method: 'GET' })
      const loadB = await holdRoute(page, '**/api/deck/fast-b', { method: 'GET' })
      await gotoAdminDashboard(page)
      await openListEditor(page, 'deck')

      await selectList(page, 'deck', 'fast-a')
      await loadA.arrived
      // How deck A's request ends: the switch away aborts it, so releasing it
      // delivers nothing.
      const loadAEnded = new Promise<RequestEnd>((resolve) => {
        const settle = (end: RequestEnd) => (request: Request) => {
          if (request.method() === 'GET' && request.url().endsWith('/api/deck/fast-a')) resolve(end)
        }
        page.on('requestfailed', settle('failed'))
        page.on('requestfinished', settle('finished'))
      })
      await page.locator('#deck-select').selectOption('fast-b')
      await loadB.arrived
      loadB.release()
      await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toBeVisible()
      loadA.release()
      expect(await loadAEnded).toBe('failed')

      await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toBeVisible()
      await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toHaveCount(0)
      await expect(page.locator('#deck-select')).toHaveValue('fast-b')
      expect(await hash(page)).toBe('#/edit/deck/fast-b')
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
      await mockCardLookups(page, [BOLT_LEA])
      await openMockedDeck(page, {
        slug: 'merge-deck',
        name: 'Merge Deck',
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

    test('in sell mode, an added printing is quoted', async ({ page }) => {
      // The picker and the price lookup the add starts offer the same printings,
      // as they do from the server's one cache.
      await mockCardLookups(page, [BOLT_LEA, BOLT_M10])
      await mockBuylistApi(page)
      // Every printing asked about has an offer; the M10 printing's is its own figure.
      const asked: BuylistQuoteRequest[] = []
      await fulfillJson(
        page,
        '**/api/buylist/quotes',
        (route): BuylistQuotesResponse => {
          const { printings } = route.request().postDataJSON() as BuylistQuoteBody
          asked.push(...printings)
          return makeBuylistQuotesResponse(
            Object.fromEntries(
              printings.map((printing) => [
                quoteKey(printing.set, printing.collectorNumber, printing.finish),
                makeBuylistQuote({
                  finish: printing.finish,
                  priceBuy: printing.set === 'm10' ? 7 : 4,
                }),
              ]),
            ),
          )
        },
        { method: 'POST' },
      )
      const toggle = page.locator('.toolbar-sell-toggle')
      const offers = page.locator('.card-label-buylist')
      await toggle.click()
      await expect(page.locator('#buylist-buyer')).toHaveCount(1)
      await expect(offers).toHaveText(['Buy $4.00', 'Buy $4.00'])
      await expect(toggle).toHaveAttribute('aria-busy', 'false')

      // A printing no line held: the card set changed, so it is asked about.
      // The edit shows at once; the toggle is busy while its quote is out.
      const held = await holdRoute(page, '**/api/buylist/quotes', { method: 'POST' })
      await searchBolt(page)
      const priced = page.waitForResponse('**/api/card-price*')
      await page.locator('.printing-select-card', { hasText: 'M10 #146' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.card-item')).toHaveCount(3)
      // The price lookup lands while the quote is held, and the page applies it
      // within a frame: the line still shows the printing that was picked, so
      // its quote is still out.
      await (await priced).finished()
      await afterFrames(page, 2)
      await expect(toggle).toHaveAttribute('aria-busy', 'true')
      await expect(offers).toHaveCount(2)
      held.release()
      await expect(offers.filter({ hasText: 'Buy $7.00' })).toHaveCount(1)
      await expect(offers).toHaveCount(3)
      await expect(toggle).toHaveAttribute('aria-busy', 'false')
      expect(asked.filter((printing) => printing.set === 'm10')).toMatchObject([
        { set: 'm10', collectorNumber: '146' },
      ])
    })

    test('after undoing a merged copy, a new printing is a line of its own', async ({ page }) => {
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

      // A specific printing does not merge with the name-only line: a new line.
      await searchBolt(page)
      await page.locator('.printing-select-card', { hasText: 'LEA #161' }).click()
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(page.locator('.card-item')).toHaveCount(3)

      await page.locator('.btn-save').click()
      await expect.poll(() => saved()?.length).toBe(1)
      expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt', cardId: -1 })
    })
  })

  test.describe('add card — a price lookup that names another cheapest printing', () => {
    // A slot that takes another printing of the same card is assigned, not
    // merged (see `putCard`), and Solid's leaf count reads two printings of one
    // card as a mostly identical copy.
    test.use({ allowDiagnostics: ['IMMUTABLE_UPDATE_IN_STORE'] })

    /** What every printing of the card shares, as real printings of one card do. */
    const ORACLE = {
      oracle_id: 'moved-bolt-oracle',
      name: 'Lightning Bolt',
      cmc: 1,
      mana_cost: '{R}',
      type_line: 'Instant',
      oracle_text: 'Lightning Bolt deals 3 damage to any target.',
      layout: 'normal',
      lang: 'en',
    }
    const HELD = makeMockScryfallCard({
      ...ORACLE,
      id: 'moved-bolt-lea',
      set: 'lea',
      set_name: 'Limited Edition Alpha',
      collector_number: '161',
      prices: { usd: '2.00' },
    })
    const CHEAPER = makeMockScryfallCard({
      ...ORACLE,
      id: 'moved-bolt-m10',
      set: 'm10',
      set_name: 'Magic 2010',
      collector_number: '146',
      prices: { usd: '0.50' },
    })

    test('the line keeps its representative and price once the lookup lands', async ({
      page,
      solidDiagnostics,
    }) => {
      await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Lightning Bolt'] })
      // Prices moved since the load: the lookup names M10 cheapest, the load LEA.
      await mockCardLookups(page, [HELD, CHEAPER], { cheapest: CHEAPER })
      await openMockedDeck(page, {
        slug: 'moved-deck',
        name: 'Moved Deck',
        cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
        printings: { 'Lightning Bolt': [HELD, CHEAPER] },
        extra: { lowestPriceCards: { 'Lightning Bolt': HELD } },
      })
      const tile = page.locator('.card-item').filter({ hasText: 'Lightning Bolt' })
      await expect(tile).toContainText('2.00')

      // A name-only copy folds onto the line and starts the price lookup.
      await page.keyboard.press('Control+Enter')
      const searchInput = page.locator('.search-modal input[type="text"]')
      await searchInput.fill('Lightning Bolt')
      await expect(page.locator('.search-result-item', { hasText: 'Lightning Bolt' })).toBeVisible()
      await page.keyboard.press('Enter')
      const priced = page.waitForResponse('**/api/card-price*')
      await page.getByRole('button', { name: 'No specific printing' }).click()
      await (await priced).finished()
      await afterFrames(page, 2)

      await expect(tile).toHaveCount(1)
      await expect(tile.locator('.qty-badge')).toHaveText('2x')
      await expect(tile).toContainText('2.00')
      await expect(tile).not.toContainText('0.50')
      // The lookup's cheapest printing was assigned over the slot the load
      // filled: the dev check that reads it as a copy says so. The code is the
      // attribution engine's, so it is heard only while that engine runs.
      if (diagnosticsMode() === 'report' || attributionRequested()) {
        await expect
          .poll(() => solidDiagnostics.findings().map((finding) => finding.code))
          .toContain('IMMUTABLE_UPDATE_IN_STORE')
      }
    })
  })

  test("a primer's contents entry scrolls to its section and leaves the editor open", async ({
    page,
  }) => {
    /** Three headed sections, each long enough that the next starts below the fold. */
    const TALL_PRIMER = [
      '## Game plan',
      ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the plan.\n`),
      '## Mulligans',
      ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the mulligans.\n`),
      '### Sideboard',
      'Last words.',
    ].join('\n')
    await mockDeckEditorLoad(page, {
      slug: 'primer-deck',
      name: 'Primer Deck',
      cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
      printings: { 'Sol Ring': [RING_C21] },
      primer: TALL_PRIMER,
    })
    await mockCollectionsApi(page)
    await gotoAdminDashboard(page, '#/edit/deck/primer-deck')
    const ring = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(ring).toBeVisible()

    await page.locator('.deck-primer').getByRole('button', { name: 'Read more' }).click()
    await expect(page.locator('.primer-toc button', { hasText: 'Sideboard' })).toBeVisible()
    await expect(page.locator('.primer-toc a')).toHaveCount(0)
    const sideboard = page.locator('.primer-content #sideboard')
    await expect(sideboard).toBeAttached()
    await expect(sideboard).not.toBeInViewport()
    await page.locator('.primer-toc button', { hasText: 'Sideboard' }).click()

    await expect(sideboard).toBeInViewport()
    await expect.poll(() => hash(page)).toBe('#/edit/deck/primer-deck')
    await expect(page.locator('.section-heading')).toContainText('Edit Lists')
    await expect(ring).toBeVisible()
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
  /** One save request's events, as far as this test reads them. */
  type SavedAdd = { action: string; cardName: string; cardId?: number }

  test('leaves both lines, and a card added next is a line of its own', async ({ page }) => {
    await disableSearchDebounce(page)
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Opt'] })
    await mockCardLookups(page, [OPT])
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
    expect(saved()![1]).toMatchObject({ action: 'add', cardName: 'Opt', cardId: -1 })
  })
})

test.describe('Deck Editor — a save that answers after switching decks', () => {
  /** Two decks of two Sol Rings each, both answering their loads. */
  async function mockTwoDecks(page: Page): Promise<void> {
    await mockDeckIndex(page, [
      { slug: 'deck-a', name: 'Deck A' },
      { slug: 'deck-b', name: 'Deck B' },
    ])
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
  }

  const ringOf = (page: Page) => page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()

  /** Open deck A, take a copy off, and start its save, held. */
  async function saveDeckAHeld(page: Page): Promise<HeldRoute> {
    const held = await holdRoute(page, '**/api/deck/deck-a/save', { method: 'POST' })
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'deck-a')
    await ringOf(page).waitFor({ state: 'visible', timeout: 15_000 })
    await ringOf(page).locator('.edit-btn-decrement').click()
    await page.locator('.btn-save').click()
    await held.arrived
    return held
  }

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)
    await mockTwoDecks(page)
  })

  test('shows nothing of it on the deck now open', async ({ page }) => {
    const saves = await captureListSaves(page, 'deck', 'deck-a')
    const held = await saveDeckAHeld(page)
    const ring = ringOf(page)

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

  test('the deck switched to is not shown as saving, and saves and undoes on its own', async ({
    page,
  }) => {
    await captureListSaves(page, 'deck', 'deck-a')
    const savesOfB = await captureListSaves(page, 'deck', 'deck-b')
    const held = await saveDeckAHeld(page)
    await expect(page.locator('.btn-save')).toHaveText('Saving...')

    await page.locator('#deck-select').selectOption('deck-b')
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(ringOf(page).locator('.qty-badge')).toHaveText('2x')
    await ringOf(page).locator('.edit-btn-decrement').click()

    // A's save is still out; B's own save is free.
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.btn-save')).toHaveText('Save Changes')
    await expect(page.locator('.btn-save')).toBeEnabled()

    // One Undo takes B's edit back.
    await page.locator('.btn-undo').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(ringOf(page).locator('.qty-badge')).toHaveText('2x')

    // B's Save sends its own request while A's is still held.
    await ringOf(page).locator('.edit-btn-decrement').click()
    const savedB = page.waitForResponse('**/api/deck/deck-b/save')
    await page.locator('.btn-save').click()
    await savedB
    expect(savesOfB()).toHaveLength(1)
    expect(held.requests()).toBe(1)
    held.release()
  })

  test('a save that answers while the next deck is loading shows nothing', async ({ page }) => {
    await captureListSaves(page, 'deck', 'deck-a')
    const held = await saveDeckAHeld(page)
    const loadB = await holdRoute(page, '**/api/deck/deck-b', { method: 'GET' })

    await page.locator('#deck-select').selectOption('deck-b')
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await loadB.arrived
    const answered = page.waitForResponse('**/api/deck/deck-a/save')
    held.release()
    await answered
    // The answer's continuation (its JSON, then the settle) runs in page time
    // after the response arrives: give it that time while B's load is still
    // held, so it settles during the switch's flight and not after the landing.
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 200)))
    await expect(page.locator('.toast-stack .alert-success')).toHaveCount(0)

    loadB.release()
    await expect(ringOf(page).locator('.qty-badge')).toHaveText('2x')
    await expect(page.locator('#deck-select')).toHaveValue('deck-b')
    await expect(page.locator('.toast-stack .alert-success')).toHaveCount(0)
  })

  test('Discard, Labels and Cover Image are disabled while a save is out', async ({ page }) => {
    await captureListSaves(page, 'deck', 'deck-a')
    const held = await saveDeckAHeld(page)
    const locked = [
      page.locator('.editor-action-bar .btn-danger'),
      page.locator('.btn-labels'),
      page.locator('.btn-cover-image'),
    ]
    // An edit made while the request is out: still pending once it has landed.
    await ringOf(page).locator('.edit-btn-decrement').click()
    for (const button of locked) await expect(button).toBeDisabled()

    // At phone width the same actions sit behind "⋯", locked as well.
    const desktop = page.viewportSize()!
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.editor-action-bar .btn-editor-more').click()
    for (const action of ['labels', 'cover-image']) {
      await expect(page.locator(`.selection-menu-item[data-action="${action}"]`)).toHaveAttribute(
        'aria-disabled',
        'true',
      )
    }
    await page.keyboard.press('Escape')
    await page.setViewportSize(desktop)
    await expect(locked[1]!).toBeVisible()

    held.release()
    await expect(page.locator('.toast-stack .alert-success')).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    for (const button of locked) await expect(button).toBeEnabled()
  })

  test('keyboard focus on an action bar button survives a save', async ({ page }) => {
    await captureListSaves(page, 'deck', 'deck-a')
    const held = await saveDeckAHeld(page)
    const bar = page.locator('.editor-action-bar')
    await page.keyboard.press('Control+b')
    await expect(bar.locator('.btn-add')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(bar.locator('.btn-sections')).toBeFocused()

    // The save settling unlocks Labels and Cover Image beside it.
    held.release()
    await expect(page.locator('.toast-stack .alert-success')).toBeVisible()
    await expect(bar.locator('.btn-labels')).toBeEnabled()
    await expect(bar.locator('.btn-sections')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(bar.locator('.btn-categories')).toBeFocused()
  })

  test('a save the editor cannot follow re-reads the list once and keeps its result', async ({
    page,
  }) => {
    // The save combined lines this copy never saw, so the editor re-reads the
    // deck once it has settled.
    await fulfillJson(page, '**/api/deck/deck-a/save', (): ListSaveResponse => ({
      success: true,
      ...apiMessage('admin.api.save.saved', { count: 1, name: 'deck-a' }),
      contentHash: 'hash-saved',
      effects: [],
      linesCombined: [
        { cardName: 'Opt', section: 'Main', survivorId: 8, foldedId: 9, quantity: 1 },
      ],
    }))
    const held = await saveDeckAHeld(page)
    const discard = page.locator('.editor-action-bar .btn-danger')
    await expect(discard).toBeDisabled()

    const reload = await holdRoute(page, '**/api/deck/deck-a', { method: 'GET' })
    held.release()
    await reload.arrived
    const saved = page.locator('.toast-stack .alert-success')
    await expect(saved).toBeVisible()
    // While the list is re-read the action bar is not rendered: there is no
    // Discard to reach.
    await expect(page.locator('p.text-muted', { hasText: 'Loading deck...' })).toBeVisible()
    await expect(discard).toHaveCount(0)

    reload.release()
    await expect(ringOf(page)).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // Nothing is pending: still nothing to discard.
    await expect(discard).toBeDisabled()
    await expect(saved).toBeVisible()
    expect(reload.requests()).toBe(1)
  })
})

test.describe('Deck Editor — the status messages', () => {
  const STATUS_A: MockEditorDeck = {
    slug: 'status-a',
    name: 'Status A',
    cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1 }],
    printings: { 'Sol Ring': [RING_C21] },
    extra: { contentHash: 'hash-a', categoryWarnings: ['The categories file could not be read'] },
  }
  const ringTile = (page: Page) => page.locator('.card-item', { hasText: 'Sol Ring' })
  const saveError = (page: Page) =>
    page.locator('.toast-stack .alert-error', { hasText: 'Disk is full' })
  const loadWarning = (page: Page) =>
    page.locator('.toast-stack .alert-error', { hasText: 'The categories file could not be read' })
  const saved = (page: Page) => page.locator('.toast-stack .alert-success')

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await mockDeckEditorLoad(page, STATUS_A)
    await mockDeckEditorLoad(page, {
      slug: 'status-b',
      name: 'Status B',
      cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 1 }],
      printings: { 'Lightning Bolt': [BOLT_LEA] },
    })
    await mockDeckIndex(page, [
      { slug: 'status-a', name: 'Status A' },
      { slug: 'status-b', name: 'Status B' },
    ])
    await captureListSaves(page, 'deck', 'status-a')
    // The first save is refused, in the server's own words.
    await failFirst(page, '**/api/deck/status-a/save', {
      method: 'POST',
      body: { success: false, message: 'Disk is full' },
    })
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'status-a')
    await expect(ringTile(page)).toBeVisible({ timeout: 15_000 })
  })

  /** Add a copy and save it, the first time refused. */
  async function editAndSave(page: Page): Promise<void> {
    await ringTile(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
  }

  test("the load's warning shows once per load, beside an error", async ({ page }) => {
    await expect(loadWarning(page)).toBeVisible()
    await editAndSave(page)
    await expect(saveError(page)).toBeVisible()
    await expect(loadWarning(page)).toBeVisible()

    // Gone once it has faded, and not brought back by an edit.
    await expect(loadWarning(page)).toHaveCount(0, { timeout: 10_000 })
    await ringTile(page).locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(loadWarning(page)).toHaveCount(0)

    // A re-read is a new load: it says so again.
    await page.locator('.btn.btn-danger', { hasText: 'Discard Changes' }).click()
    await page.locator('.modal-shell[open] .btn-danger', { hasText: 'Yes, discard' }).click()
    await expect(loadWarning(page)).toBeVisible()
  })

  test('a new save clears the last error', async ({ page }) => {
    await editAndSave(page)
    await expect(saveError(page)).toBeVisible()
    await page.locator('.btn-save').click()
    await expect(saved(page)).toBeVisible()
    await expect(saveError(page)).toHaveCount(0)
  })

  test('a discard in place clears the error and the save result', async ({ page }) => {
    await editAndSave(page)
    await expect(saveError(page)).toBeVisible()
    await page.locator('.btn.btn-danger', { hasText: 'Discard Changes' }).click()
    await page.locator('.modal-shell[open] .btn-danger', { hasText: 'Yes, discard' }).click()
    await expect(ringTile(page)).toBeVisible()
    await expect(saveError(page)).toHaveCount(0)

    await editAndSave(page)
    await expect(saved(page)).toBeVisible()
    await ringTile(page).locator('.edit-btn-increment').click()
    await page.locator('.btn.btn-danger', { hasText: 'Discard Changes' }).click()
    await page.locator('.modal-shell[open] .btn-danger', { hasText: 'Yes, discard' }).click()
    await expect(saved(page)).toHaveCount(0)
  })

  test('a switch clears the error and the save result', async ({ page }) => {
    // The refused save leaves its change pending: the switch asks first.
    await editAndSave(page)
    await expect(saveError(page)).toBeVisible()
    await page.locator('#deck-select').selectOption('status-b')
    await page.locator('.modal-shell[open] .btn-danger', { hasText: 'Yes, discard' }).click()
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(saveError(page)).toHaveCount(0)

    await page.locator('#deck-select').selectOption('status-a')
    await expect(ringTile(page)).toBeVisible()
    await editAndSave(page)
    await expect(saved(page)).toBeVisible()
    await page.locator('#deck-select').selectOption('status-b')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(saved(page)).toHaveCount(0)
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

/** A deck of one Lightning Bolt (`&1`) and one Sol Ring (`&2`), served under its own slug and name. */
const BOLT_AND_RING: Omit<MockEditorDeck, 'slug' | 'name'> = {
  cards: [
    { quantity: 1, name: 'Lightning Bolt', cardId: 1 },
    { quantity: 1, name: 'Sol Ring', cardId: 2 },
  ],
  printings: { 'Lightning Bolt': [BOLT_LEA], 'Sol Ring': [RING_C21] },
  extra: { contentHash: 'hash-1' },
}

test.describe('Deck Editor — bulk remove of a line whose quantity changed', () => {
  /** One posted event: its stamps, and the rest compared whole. */
  type SavedStep = { id: string; timestamp: number } & Record<string, unknown>

  test('removes every copy the line holds when the gesture runs', async ({ page }) => {
    await disableSearchDebounce(page)
    await openMockedDeck(page, {
      slug: 'bulk-remove',
      name: 'Bulk Remove',
      ...BOLT_AND_RING,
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

test.describe('Deck Editor — a ticked line that ends leaves the selection', () => {
  test('its last copy taken with the stepper', async ({ page }) => {
    await openMockedDeck(page, {
      slug: 'ended-line',
      name: 'Ended Line',
      ...BOLT_AND_RING,
    })
    const menu = page.locator('.toolbar .selection-menu-btn')
    const bolt = page.locator('.card-item').filter({ hasText: 'Lightning Bolt' })
    const ring = page.locator('.card-item').filter({ hasText: 'Sol Ring' })
    await selectTile(bolt)
    await selectTile(ring)
    await expect(menu).toHaveText(/Selected \(2\)/)

    await bolt.hover()
    await bolt.locator('.edit-btn-decrement').click()
    await expect(bolt).toHaveCount(0)
    await expect(menu).toHaveText(/Selected \(1\)/)
  })
})

test.describe('Deck Editor — a save that combines identical lines', () => {
  test('the two tiles become one, and an edit made meanwhile lands on it', async ({ page }) => {
    await disableSearchDebounce(page)
    const line = { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263' }
    await openMockedDeck(page, {
      slug: 'doubled-deck',
      name: 'Doubled Deck',
      cards: [
        { ...line, cardId: 1 },
        { ...line, cardId: 2 },
        { quantity: 1, name: 'Rhystic Study', set: 'c21', collectorNumber: '264', cardId: 3 },
      ],
      printings: { 'Sol Ring': [RING_C21], 'Rhystic Study': [STUDY_C21] },
      extra: { contentHash: 'hash-1' },
    })
    const saveUrl = '**/api/deck/doubled-deck/save'
    await fulfillJson(page, saveUrl, (): ListSaveResponse => ({
      success: true,
      ...apiMessage('admin.api.save.saved', { count: 1, name: 'Doubled Deck' }),
      contentHash: 'hash-2',
      effects: [
        { action: 'updated', cardId: 1, name: 'Sol Ring', quantity: 2 },
        { action: 'removed', cardId: 2, name: 'Sol Ring', quantity: 1 },
      ],
      linesCombined: [
        { cardName: 'Sol Ring', section: 'Main', survivorId: 1, foldedId: 2, quantity: 1 },
      ],
    }))
    const rings = page.locator('.card-item').filter({ hasText: 'Sol Ring' })
    const study = page.locator('.card-item').filter({ hasText: 'Rhystic Study' })
    await expect(rings).toHaveCount(2)

    // Both tiles ticked: the folded one must leave the selection with its line.
    const menu = page.locator('.toolbar .selection-menu-btn')
    await selectTile(rings.nth(1))
    await selectTile(study)
    await expect(menu).toHaveText(/Selected \(2\)/)

    const held = await holdRoute(page, saveUrl, { method: 'POST' })
    await study.locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await held.arrived
    await rings.nth(1).locator('.edit-btn-increment').click()
    held.release()

    await expect(rings).toHaveCount(1)
    await expect(rings.locator('.qty-badge')).toHaveText('3x')
    await expect(menu).toHaveText(/Selected \(1\)/)
    // The copy added meanwhile is still to be saved, against the line that stayed.
    await expect(page.locator('.changes-badge')).toHaveText(/1/)
    const posted = page.waitForRequest(saveUrl)
    await page.locator('.btn-save').click()
    expect((await posted).postDataJSON()).toMatchObject({
      contentHash: 'hash-2',
      changes: [{ action: 'add', cardName: 'Sol Ring', cardId: 1 }],
    })
  })
})

test.describe('Deck Editor — a dialog answered after a save the editor cannot follow', () => {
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

  /** The save answers: the n-th with `linesCombined(n)`, keeping every body posted. */
  async function answerSaves(
    page: Page,
    linesCombined: (n: number) => LineCombine[],
  ): Promise<() => PostedChange[][]> {
    const bodies: PostedChange[][] = []
    await fulfillJson(page, '**/api/deck/renumber-deck/save', (route): ListSaveResponse => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { changes: PostedChange[] }
      bodies.push(body.changes)
      return {
        success: true,
        ...apiMessage('admin.api.save.saved', { count: body.changes.length, name: 'Renumber' }),
        contentHash: `hash-${bodies.length + 1}`,
        effects: [],
        assignedIds: assignedIdsOf(body.changes, FIRST_ASSIGNED_ID),
        linesCombined: linesCombined(bodies.length),
      }
    })
    return () => bodies
  }

  /** An answer the editor cannot follow: it combined lines this copy never saw. */
  const UNFOLLOWED: LineCombine[] = [
    { cardName: 'Opt', section: 'Main', survivorId: 8, foldedId: 9, quantity: 1 },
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

  test('a language picked after one is not applied, each time it happens', async ({ page }) => {
    const bodies = await answerSaves(page, (n) => (n <= 2 ? UNFOLLOWED : []))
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

  test('a refusal raised while the owed reload is out is shown at once and stays', async ({
    page,
  }) => {
    await answerSaves(page, () => UNFOLLOWED)
    await openMockedDeck(page, DECK_A)
    const reload = await holdRoute(page, '**/api/deck/renumber-deck', { method: 'GET' })

    await pickerOpenAcrossASave(page)
    await reload.arrived
    await page.locator('.move-picker-item', { hasText: 'Japanese' }).click()
    const refusal = page.locator('.toast-stack .alert-error', {
      hasText: 'The list changed while the dialog was open',
    })
    await expect(refusal).toBeVisible()

    reload.release()
    await expect(study(page)).toBeVisible()
    await expect(refusal).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('such a save shows that it saved', async ({ page }) => {
    await answerSaves(page, () => UNFOLLOWED)
    await openMockedDeck(page, DECK_A)
    const reloaded = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/deck/renumber-deck') && response.request().method() === 'GET',
    )

    await ring(page).locator('.edit-btn-increment').click()
    await page.locator('.btn-save').click()
    await reloaded
    await expect(study(page)).toBeVisible()
    await expect(page.locator('.toast-stack .alert-success')).toBeVisible()
  })

  test('any other save leaves the picker’s edit to apply and save', async ({ page }) => {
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

  test('a picker, a tick and a menu on a card the save is adding stay on it', async ({ page }) => {
    const bodies = await answerSaves(page, () => [])
    await openMockedDeck(page, {
      ...DECK_A,
      printings: { ...DECK_A.printings, Opt: [OPT] },
    })
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Opt'] })
    await mockCardLookups(page, [OPT])
    await page.keyboard.press('Control+Enter')
    await page.locator('.search-modal input[type="text"]').fill('Opt')
    await expect(page.locator('.search-result-item', { hasText: 'Opt' })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.locator('.printing-select-card', { hasText: 'XLN #65' }).click()
    const opt = page.locator('.card-item').filter({ hasText: 'Opt' })
    await expect(opt).toHaveCount(1)
    await selectTile(opt)
    const selected = page.locator('.toolbar .selection-menu-btn')
    await expect(selected).toHaveText(/Selected \(1\)/)

    const held = await holdRoute(page, '**/api/deck/renumber-deck/save', { method: 'POST' })
    await page.locator('.btn-save').click()
    await held.arrived
    await opt.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Language…' }).click()
    await expect(page.locator('.move-picker-list')).toBeVisible()
    held.release()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(opt).toHaveAttribute('data-card-id', String(FIRST_ASSIGNED_ID))
    await expect(opt).toHaveClass(/is-selected/)
    await expect(selected).toHaveText(/Selected \(1\)/)

    await page.locator('.move-picker-item', { hasText: 'Japanese' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    await expect.poll(() => bodies().length).toBe(2)
    expect(bodies()[1]).toMatchObject([
      { action: 'set-language', cardName: 'Opt', language: 'ja', cardId: FIRST_ASSIGNED_ID },
    ])
  })

  test('a context menu open when one lands closes', async ({ page }) => {
    await answerSaves(page, () => UNFOLLOWED)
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

  test('a context menu open when any other save lands stays open', async ({ page }) => {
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
