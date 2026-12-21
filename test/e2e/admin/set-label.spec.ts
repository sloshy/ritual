import { test, expect } from '../helpers/test'
import { type Locator, type Page, type Route } from '@playwright/test'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor, selectList, selectListFromPage } from '../helpers/editor-nav'
import {
  collectionLoadBody,
  contentHashOfNextSave,
  expectLockedWhileSaving,
  mockTwoCollections,
  type TwoCollections,
} from '../helpers/admin-dialogs'
import { failFirst } from '../helpers/fail-first'
import { mockCardLookups } from '../helpers/mock-admin'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute, type HeldRoute } from '../helpers/hold'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { disableSearchDebounce } from '../helpers/search-modal'

/**
 * Card labels in the editors: the per-card "Set Label…" context-menu flow
 * (pending change + tile badge) and the action bar's Labels modal (default
 * labels via the metadata route, adopting the returned content hash) on a
 * collection, plus the deck editor's own per-card flow — a deck carries `proxy`
 * alone, so its picker offers that and the clear row and nothing else.
 */

const RING: ScryfallCard = makeMockScryfallCard({
  id: 'ring-c21',
  name: 'Sol Ring',
  cmc: 1,
  type_line: 'Artifact',
  prices: { usd: '2.00' },
  set: 'c21',
  set_name: 'Commander 2021',
  collector_number: '263',
})

const BOLT: ScryfallCard = makeMockScryfallCard({
  id: 'bolt-m10',
  name: 'Lightning Bolt',
  set: 'm10',
  collector_number: '146',
})

async function openLabelCollection(page: Page): Promise<void> {
  await disableSearchDebounce(page)
  await gotoAdminDashboard(page)

  await fulfillJson(
    page,
    '**/api/collections',
    { collections: [{ slug: 'label-binder', name: 'Label Binder' }] },
    { method: 'GET' },
  )
  await fulfillJson(
    page,
    '**/api/collection/label-binder',
    collectionLoadBody('label-binder', 'hash-1', RING),
  )

  await openListEditor(page, 'collection')

  await selectList(page, 'collection', 'label-binder')
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

test.describe('Collection Editor — card labels', () => {
  test.beforeEach(async ({ page }) => {
    await openLabelCollection(page)
  })

  test('Set Label… records a pending change and badges the tile', async ({ page }) => {
    const tile = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    await expect(tile.locator('.card-label-badge')).toHaveCount(0)

    await tile.locator('.edit-btn-context').click()
    const menu = page.locator('.card-context-menu')
    await expect(menu).toBeVisible()
    await menu.locator('button', { hasText: 'Set Label…' }).click()

    const picker = page.locator('.move-picker-list')
    await expect(picker).toBeVisible()
    await picker.locator('.move-picker-item', { hasText: 'To keep' }).click()

    await expect(tile.locator('.card-label-badge.label-keep')).toHaveText('keep')

    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-changes').click()
    await expect(page.locator('.changes-modal .change-item')).toContainText(
      'Set labels on Sol Ring &1 to [keep]',
    )
  })

  test('the Labels modal saves the default via the metadata route', async ({ page }) => {
    let putBody: unknown
    await page.route('**/api/metadata/collection/label-binder', async (route) => {
      putBody = route.request().postDataJSON()
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          slug: 'label-binder',
          frontMatter: { labels: ['sale', 'trade'] },
          contentHash: 'hash-2',
        }),
      })
    })

    await page.locator('.btn-labels').click()
    const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
    await expect(modal).toBeVisible()

    await modal.locator('label', { hasText: 'For sale + trade' }).click()
    await modal.getByRole('button', { name: 'Save' }).click()
    await expect(modal).not.toBeVisible()

    expect(putBody).toEqual({ labels: ['sale', 'trade'], contentHash: 'hash-1' })

    // Reopening shows the saved state as the current selection.
    await page.locator('.btn-labels').click()
    await expect(
      modal.locator('label', { hasText: 'For sale + trade' }).locator('input'),
    ).toBeChecked()

    // The session adopted the returned hash: a second save sends 'hash-2',
    // so a metadata write never 409s the card-save that follows it.
    await modal.locator('label', { hasText: 'To keep' }).click()
    await modal.getByRole('button', { name: 'Save' }).click()
    await expect(modal).not.toBeVisible()
    expect(putBody).toEqual({ labels: ['keep'], contentHash: 'hash-2' })
  })

  test('the Labels dialog stays open until its save has answered', async ({ page }) => {
    await fulfillJson(page, '**/api/metadata/collection/label-binder', {
      success: true,
      slug: 'label-binder',
      frontMatter: { labels: ['sale', 'trade'] },
      contentHash: 'hash-2',
    })
    const held = await holdRoute(page, '**/api/metadata/collection/label-binder', {
      method: 'PUT',
    })

    await page.locator('.btn-labels').click()
    const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
    await modal.locator('label', { hasText: 'For sale + trade' }).click()
    await modal.getByRole('button', { name: 'Save' }).click()
    await held.arrived
    await expect(modal.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expectLockedWhileSaving(page, modal)

    held.release()
    await expect(modal).not.toBeVisible()
    // The session adopted the answer: the next card save carries its hash.
    expect(await contentHashOfNextSave(page, 'collection', 'label-binder', 'To keep')).toBe(
      'hash-2',
    )
  })

  test('a refused labels save shows why and keeps the dialog open', async ({ page }) => {
    let putBody: unknown
    await fulfillJson(page, '**/api/metadata/collection/label-binder', (route: Route) => {
      putBody = route.request().postDataJSON()
      return {
        success: true,
        slug: 'label-binder',
        frontMatter: { labels: ['keep'] },
        contentHash: 'hash-2',
      }
    })
    const failed = await failFirst(page, '**/api/metadata/collection/label-binder', {
      method: 'PUT',
      status: 409,
      body: { success: false, message: 'The list changed on disk' },
    })

    await page.locator('.btn-labels').click()
    const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
    await modal.locator('label', { hasText: 'To keep' }).click()
    const save = modal.getByRole('button', { name: 'Save' })
    await save.click()

    await expect(modal.locator('.form-error')).toHaveText('The list changed on disk')
    await expect(save).toBeEnabled()
    await expect(modal.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await expect(modal.locator('label', { hasText: 'To keep' }).locator('input')).toBeChecked()

    // Dismissed and reopened, the dialog starts without the last failure.
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal).not.toBeVisible()
    await page.locator('.btn-labels').click()
    await expect(modal).toBeVisible()
    await expect(modal.locator('.form-error')).toHaveCount(0)

    // The retry goes through and closes the dialog.
    await modal.locator('label', { hasText: 'To keep' }).click()
    await save.click()
    await expect(modal).not.toBeVisible()
    expect(failed.reads()).toBe(2)
    expect(putBody).toEqual({ labels: ['keep'], contentHash: 'hash-1' })
  })
})

/** Binder A holds Sol Ring; binder B holds Lightning Bolt with `keep` as its default. */
const BINDERS: TwoCollections = {
  a: { slug: 'binder-a', card: RING },
  b: { slug: 'binder-b', card: BOLT },
  bFrontMatter: { labels: ['keep'] },
  aWritten: { labels: ['sale', 'trade'] },
}

/** A Labels save on binder A whose write is held: the dialog's panel and the hold. */
type HeldLabelsSave = { modal: Locator; held: HeldRoute }

/** Open binder A and save its Labels dialog with the write held. */
async function saveLabelsOnBinderA(page: Page): Promise<HeldLabelsSave> {
  await disableSearchDebounce(page)
  await gotoAdminDashboard(page)
  await mockTwoCollections(page, BINDERS)
  const held = await holdRoute(page, '**/api/metadata/collection/binder-a', { method: 'PUT' })

  await openListEditor(page, 'collection')
  await selectList(page, 'collection', 'binder-a')
  await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toBeVisible()

  await page.locator('.btn-labels').click()
  const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
  await modal.locator('label', { hasText: 'For sale + trade' }).click()
  await modal.getByRole('button', { name: 'Save' }).click()
  await held.arrived
  return { modal, held }
}

/** Release A's held write and wait for its answer to reach the page. */
async function answerBinderA(page: Page, held: HeldRoute): Promise<void> {
  const answered = page.waitForResponse('**/api/metadata/collection/binder-a')
  held.release()
  await answered
}

test.describe('Collection Editor — a labels save that answers after Back', () => {
  test('is not adopted by the list Back returned to', async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)
    await mockTwoCollections(page, { ...BINDERS, b: { slug: 'binder-b', card: RING } })
    const held = await holdRoute(page, '**/api/metadata/collection/binder-a', { method: 'PUT' })

    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'binder-b')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    // A navigation, not a selector pick: Back returns to binder B.
    await page.evaluate(() => {
      window.location.hash = '#/edit/collection/binder-a'
    })
    await expect(page.locator('#collection-select')).toHaveValue('binder-a')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

    await page.locator('.btn-labels').click()
    const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
    await modal.locator('label', { hasText: 'For sale + trade' }).click()
    await modal.getByRole('button', { name: 'Save' }).click()
    await held.arrived

    await page.goBack()
    await expect(page.locator('#collection-select')).toHaveValue('binder-b')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    await answerBinderA(page, held)

    // B's session is B's: its next save carries B's hash, and its labels are B's.
    expect(await contentHashOfNextSave(page, 'collection', 'binder-b', 'Proxy')).toBe('hash-b')
    await page.locator('.btn-labels').click()
    await expect(modal.locator('label', { hasText: 'To keep' }).locator('input')).toBeChecked()
  })
})

test.describe('Collection Editor — a labels save that answers after another list was selected', () => {
  test('is not adopted by it', async ({ page }) => {
    const { modal, held } = await saveLabelsOnBinderA(page)

    await selectListFromPage(page, 'collection', 'binder-b')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(modal).not.toBeVisible()

    await answerBinderA(page, held)

    // B's session is B's: its next save carries B's hash, and its labels are B's.
    expect(await contentHashOfNextSave(page, 'collection', 'binder-b', 'Proxy')).toBe('hash-b')
    await page.locator('.btn-labels').click()
    await expect(modal.locator('label', { hasText: 'To keep' }).locator('input')).toBeChecked()
  })

  test('neither touches nor closes a Labels dialog opened on it before the answer', async ({
    page,
  }) => {
    const { modal, held } = await saveLabelsOnBinderA(page)

    await selectListFromPage(page, 'collection', 'binder-b')
    await expect(page.locator('.card-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await expect(modal).not.toBeVisible()
    await page.locator('.btn-labels').click()
    await expect(modal.locator('label', { hasText: 'To keep' }).locator('input')).toBeChecked()

    await answerBinderA(page, held)
    // Two frames for a close or an adoption the answer would make to land.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }),
    )

    // B's dialog is still open on B's own choice, and not busy.
    const shell = page.locator('dialog.modal-shell', { has: modal })
    await expect(shell).toHaveAttribute('open', '')
    await expect(shell).not.toHaveClass(/is-closing/)
    await expect(modal.getByRole('button', { name: 'Save' })).toBeEnabled()
    await expect(modal.locator('label', { hasText: 'To keep' }).locator('input')).toBeChecked()

    // Closed, B's next save carries B's own hash.
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal).not.toBeVisible()
    expect(await contentHashOfNextSave(page, 'collection', 'binder-b', 'Proxy')).toBe('hash-b')
  })
})

async function openLabelDeck(page: Page, frontMatter: { labels?: 'proxy'[] } = {}): Promise<void> {
  await disableSearchDebounce(page)
  await gotoAdminDashboard(page)

  await fulfillJson(
    page,
    '**/api/decks',
    { decks: [{ slug: 'label-deck', name: 'Label Deck' }] },
    { method: 'GET' },
  )
  await fulfillJson(page, '**/api/deck/label-deck', {
    success: true,
    slug: 'label-deck',
    contentHash: 'hash-1',
    deck: {
      name: 'Label Deck',
      sections: [
        {
          name: 'Main',
          cards: [{ quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 }],
        },
      ],
    },
    cards: { 'Sol Ring': RING },
    printings: { 'Sol Ring': [RING] },
    lowestPriceCards: {},
    lowestPriceCardsEur: {},
    lowestPriceCardsTix: {},
    symbolMap: {},
    frontMatter,
    ...(frontMatter.labels ? { labels: frontMatter.labels } : {}),
  })

  await openListEditor(page, 'deck')

  await selectList(page, 'deck', 'label-deck')
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

test.describe('Deck Editor — card labels', () => {
  test.beforeEach(async ({ page }) => {
    await openLabelDeck(page)
  })

  test('Set Label… offers the deck vocabulary and records a pending change', async ({ page }) => {
    const tile = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    await expect(tile.locator('.card-label-badge')).toHaveCount(0)

    await tile.locator('.edit-btn-context').click()
    const menu = page.locator('.card-context-menu')
    await expect(menu).toBeVisible()
    await menu.locator('button', { hasText: 'Set Label…' }).click()

    // A deck carries `proxy` alone, so the picker offers it and the clear row —
    // the collection-only states are never listed here.
    const picker = page.locator('.move-picker-list')
    await expect(picker.locator('.move-picker-item')).toHaveText(['Proxy', 'Use list default'])
    await picker.locator('.move-picker-item', { hasText: 'Proxy' }).click()

    await expect(tile.locator('.card-label-badge.label-proxy')).toHaveText('proxy')

    // A proxy is not a real card: the tile names the rule where its price was,
    // rather than the figure the printing still carries.
    await expect(tile.locator('.card-label-price')).toHaveText('PROXY')

    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-changes').click()
    await expect(page.locator('.changes-modal .change-item')).toContainText(
      'Set labels on Sol Ring &1 to [proxy]',
    )
  })
})

test.describe('Deck Editor — signed labels under a proxy default', () => {
  test.beforeEach(async ({ page }) => {
    await openLabelDeck(page, { labels: ['proxy'] })
  })

  test('"Not a proxy" badges the tile, prices it, and saves [no-proxy]', async ({ page }) => {
    let saved: { changes: Record<string, unknown>[] } | null = null
    await fulfillJson(page, '**/api/deck/label-deck/save', (route: Route) => {
      saved = JSON.parse(route.request().postData() ?? '{}') as {
        changes: Record<string, unknown>[]
      }
      return { success: true, message: 'Saved', contentHash: 'hash-2', effects: [] }
    })

    const tile = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    // The deck default makes the plain line a proxy: no badge (inherited), but
    // the price cell names the rule.
    await expect(tile.locator('.card-label-badge')).toHaveCount(0)
    await expect(tile.locator('.card-label-price')).toHaveText('PROXY')

    await tile.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu').locator('button', { hasText: 'Set Label…' }).click()
    const picker = page.locator('.move-picker-list')
    await expect(picker.locator('.move-picker-item')).toHaveText([
      'Proxy',
      'Not a proxy',
      'Use list default',
    ])
    await picker.locator('.move-picker-item', { hasText: 'Not a proxy' }).click()

    // On a tile the negation is the label's token struck through, its wording
    // the accessible name (the list view spells it out).
    const negated = tile.locator('.card-label-badge.label-negated')
    await expect(negated).toHaveText('proxy')
    await expect(negated).toHaveAttribute('aria-label', 'Not a proxy')
    await expect(tile.locator('.card-label-price')).toHaveText('$2.00')

    await page.locator('.btn-save').click()
    await expect.poll(() => saved?.changes.length).toBe(1)
    expect(saved!.changes[0]).toMatchObject({
      action: 'set-label',
      cardName: 'Sol Ring',
      labels: ['no-proxy'],
      cardId: 1,
    })
  })
})

test.describe('Deck Editor — a new default label lands the pending adds under it', () => {
  test('a pending copy becomes a proxy with the default, on its own line until a save', async ({
    page,
  }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/decks',
      { decks: [{ slug: 'proxy-deck', name: 'Proxy Deck' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/deck/proxy-deck', {
      success: true,
      slug: 'proxy-deck',
      contentHash: 'hash-1',
      deck: {
        name: 'Proxy Deck',
        sections: [
          {
            name: 'Main',
            cards: [
              {
                quantity: 1,
                name: 'Sol Ring',
                set: 'c21',
                collectorNumber: '263',
                labels: ['proxy'],
                cardId: 1,
              },
            ],
          },
        ],
      },
      cards: { 'Sol Ring': RING },
      printings: { 'Sol Ring': [RING] },
      lowestPriceCards: {},
      lowestPriceCardsEur: {},
      lowestPriceCardsTix: {},
      symbolMap: {},
      frontMatter: {},
    })
    await fulfillJson(page, '**/api/metadata/deck/proxy-deck', {
      success: true,
      slug: 'proxy-deck',
      frontMatter: { labels: ['proxy'] },
      contentHash: 'hash-2',
    })
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Sol Ring'] })
    await mockCardLookups(page, [RING])

    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'proxy-deck')
    const rings = page.locator('.card-item').filter({ hasText: 'Sol Ring' })
    await rings.first().waitFor({ state: 'visible', timeout: 15_000 })

    // A plain copy is not the proxy line: it lands as a line of its own.
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Sol Ring')
    await expect(page.locator('.search-result-item', { hasText: 'Sol Ring' })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.locator('.printing-select-card', { hasText: 'C21 #263' }).click()
    await expect(rings).toHaveCount(2)

    await expect(rings.locator('.card-label-price')).not.toHaveText(['PROXY', 'PROXY'])

    // With proxy the deck's default, the pending copy is a proxy too. The two
    // lines are combined by the save, not on screen.
    await page.locator('.btn-labels').click()
    const modal = page.locator('.modal-panel', { hasText: 'Default Labels' })
    await modal.locator('label', { hasText: 'Proxy' }).click()
    await modal.getByRole('button', { name: 'Save' }).click()
    await expect(modal).not.toBeVisible()
    await expect(rings.locator('.card-label-price')).toHaveText(['PROXY', 'PROXY'])
  })
})
