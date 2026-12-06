import type { ListsResponse } from '../../../src/admin/api/lists'
import type { CollectionFullLoadResult } from '../../../src/admin/api/load-results'
import { test, expect } from '../helpers/test'
import { type Page, type Route } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { expectPseudo, languageSelect, offerLocales, PSEUDO_LOCALE } from '../helpers/i18n'
import { apiMessage } from '../../../src/api/result'
import { describeUnmatchedChanges } from '../../../src/changes/apply-batch'
import { createAddChange, type ChangeInput } from '../../../src/changes/change-event'
import { applyChangeToCollection } from '../../../src/changes/collection-changes'
import type { CollectionCardEntry } from '../../../src/list/site-data'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { addCardFromSearch, disableSearchDebounce } from '../helpers/search-modal'
import { captureListSaves, type CapturedSave } from '../helpers/mock-admin'
import { holdRoute } from '../helpers/hold'
import { groupSelect, openCardMenu, selectTile } from '../helpers/list-ui'

/**
 * Add `section` in Manage Sections, then move `cardName`'s tile into it from
 * its `⋯` menu: two pending changes.
 */
async function addSectionAndMove(page: Page, section: string, cardName: string): Promise<void> {
  await page.locator('.btn-sections').click()
  await page.locator('.section-manager-input').fill(section)
  await page.locator('.section-manager-add-btn').click()
  await expect(page.locator('.section-manager-name', { hasText: section })).toBeVisible()
  // Close the dialog before reaching for the card grid behind it.
  await page.keyboard.press('Escape')
  const menu = await openCardMenu(
    page,
    page.locator('.card-item').filter({ hasText: cardName }).first(),
  )
  await menu.locator('.card-context-menu-item', { hasText: 'Move to section…' }).click()
  await page.locator('.move-picker-item', { hasText: new RegExp(`^${section}$`) }).click()
}

const MOCK_SOL_RING = makeMockScryfallCard({
  id: 'sol-ring-id',
  name: 'Sol Ring',
  cmc: 1,
  type_line: 'Artifact',
  prices: { usd: '2.00' },
  set: 'c21',
  set_name: 'Commander 2021',
  collector_number: '167',
  rarity: 'uncommon',
})

const MOCK_STATIC_ORB = makeMockScryfallCard({
  id: 'static-orb-id',
  name: 'Static Orb',
  cmc: 3,
  type_line: 'Artifact',
  prices: { usd: '5.00' },
  set: 'tmp',
  set_name: 'Tempest',
  collector_number: '319',
  rarity: 'rare',
  image_uris: { normal: 'https://img.example/static-orb.jpg' },
})

/** A change as the save request carries it: the wire form, no session envelope. */
type WireSavedChange = { action: string; id?: unknown; timestamp?: unknown }

/** The collection save request as posted. */
type SectionsSaveBody = Record<string, unknown> & { changes: WireSavedChange[] }

test.describe('Collection Editor sections', () => {
  let savedBody: SectionsSaveBody | null

  test.beforeEach(async ({ page }) => {
    savedBody = null
    await gotoAdminDashboard(page)

    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'test-sections', name: 'Test Sections' }] },
      { method: 'GET' },
    )

    await fulfillJson(page, '**/api/collection/test-sections', {
      success: true,
      slug: 'test-sections',
      entries: [
        {
          name: 'Sol Ring',
          set: 'c21',
          collectorNumber: '167',
          finish: 'nonfoil',
          condition: 'NM',
          price: 0,
          fileOrder: 0,
          section: 'Main',
          cardId: 1,
        },
      ],
      sectionOrder: ['Main'],
      cards: { 'c21:167': MOCK_SOL_RING, 'Sol Ring': MOCK_SOL_RING },
      printings: { 'Sol Ring': [MOCK_SOL_RING] },
      symbolMap: {},
      contentHash: 'hash-1',
    })

    await fulfillJson(page, '**/api/collection/test-sections/save', (route: Route) => {
      savedBody = JSON.parse(route.request().postData() ?? '{}')
      return { success: true, message: 'Saved', contentHash: 'hash-2' }
    })

    await openListEditor(page, 'collection')
    const select = page.locator('#collection-select')
    await page.waitForFunction(
      () => (document.querySelector('#collection-select') as HTMLSelectElement)?.options.length > 1,
      { timeout: 10_000 },
    )
    await select.selectOption('test-sections')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('add a section, move a card into it, and save persists both changes', async ({ page }) => {
    // The heading names the list by its display name, not its slug.
    await expect(page.locator('.page-title')).toHaveText('Test Sections')

    // Add a section, then move Sol Ring into it via its context menu.
    await addSectionAndMove(page, 'Foils', 'Sol Ring')
    await expect(page.locator('.changes-badge')).toHaveText('2')

    // Save and assert the request carried exactly the add-section and set-section
    // changes, in order — and nothing else: the server derives the section order
    // and the list from the file, and stamps each change's envelope itself.
    await page.locator('.btn-save').click()
    await expect
      .poll(() => savedBody?.changes.map((c) => c.action))
      .toEqual(['add-section', 'set-section'])
    expect(Object.keys(savedBody!).sort()).toEqual(['changes', 'contentHash', 'continueSession'])
    for (const change of savedBody!.changes) {
      expect(change).not.toHaveProperty('id')
      expect(change).not.toHaveProperty('timestamp')
    }
  })

  test('deleting an empty section is allowed but a non-empty one is blocked', async ({ page }) => {
    await page.locator('.btn-sections').click()

    // Main holds Sol Ring, so its Delete is disabled.
    const mainRow = page.locator('.section-manager-row', { hasText: 'Main' })
    await expect(mainRow.locator('.section-manager-delete')).toBeDisabled()

    // A freshly added, empty section can be deleted.
    await page.locator('.section-manager-input').fill('Temp')
    await page.locator('.section-manager-add-btn').click()
    const tempRow = page.locator('.section-manager-row', { hasText: 'Temp' })
    await expect(tempRow.locator('.section-manager-delete')).toBeEnabled()
    await tempRow.locator('.section-manager-delete').click()
    await expect(page.locator('.section-manager-name', { hasText: 'Temp' })).toHaveCount(0)
    // Add then delete cancel out — no net pending change.
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // Main is still present and still blocked from deletion.
    await expect(mainRow.locator('.section-manager-delete')).toBeDisabled()
  })

  test('rejects a duplicate section name case-insensitively, highlighting the clash', async ({
    page,
  }) => {
    await page.locator('.btn-sections').click()

    // Typing an existing section name in any case marks the input invalid, surfaces an error,
    // highlights the clashing row, and disables the Add button.
    await page.locator('.section-manager-input').fill('main')
    const addBtn = page.locator('.section-manager-add-btn')
    await expect(addBtn).toBeDisabled()
    await expect(page.locator('.section-manager-input.form-input--invalid')).toBeVisible()
    await expect(page.locator('.section-manager .form-error')).toContainText('already exists')
    await expect(page.locator('.section-manager-row--clash', { hasText: 'Main' })).toBeVisible()

    // A free name clears the invalid state and enables Add.
    await page.locator('.section-manager-input').fill('Sideboard')
    await expect(addBtn).toBeEnabled()
    await expect(page.locator('.section-manager-input.form-input--invalid')).toHaveCount(0)
    await expect(page.locator('.section-manager .form-error')).toHaveCount(0)
  })

  test('the "New section…" context action opens a styled prompt (not a native one) and moves the card', async ({
    page,
  }) => {
    const card = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    await card.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu-item', { hasText: 'Move to section…' }).click()
    await page.locator('.move-picker-item', { hasText: 'New section' }).click()

    // A styled in-app dialog (site dialog chrome), not the browser's native window.prompt.
    // `Modal` renders its panel div (and its class list) even while closed, and
    // the tags/categories dialogs reuse `.text-prompt`, so the live prompt is
    // the one inside an `[open]` dialog. `useDialogModal` holds `open` through a
    // 150 ms exit animation, so the closing assertion below is about the dialog
    // losing `open` after that animation, and waits for it on auto-retry.
    const prompt = page.locator('dialog.modal-shell[open] .modal-panel.text-prompt')
    await expect(prompt).toBeVisible()
    await expect(prompt.locator('h3')).toHaveText('Move to new section')

    // A duplicate (case-insensitive) of the existing Main section is rejected.
    await page.locator('#text-prompt-input').fill('main')
    await expect(prompt.locator('.form-error')).toContainText('already exists')
    await expect(prompt.locator('button', { hasText: 'Move' })).toBeDisabled()

    // A fresh name moves the card: one add-section + one set-section change.
    await page.locator('#text-prompt-input').fill('Foils')
    await prompt.locator('button', { hasText: 'Move' }).click()
    await expect(page.locator('dialog.modal-shell[open] .modal-panel.text-prompt')).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('2')
  })

  test('the section "Rename" action opens a styled prompt seeded with the current name', async ({
    page,
  }) => {
    await page.locator('.btn-sections').click()
    await page
      .locator('.section-manager-row', { hasText: 'Main' })
      .locator('.section-manager-rename')
      .click()

    // `Modal` renders its panel div (and its class list) even while closed, and
    // the tags/categories dialogs reuse `.text-prompt`, so the live prompt is
    // the one inside an `[open]` dialog. `useDialogModal` holds `open` through a
    // 150 ms exit animation, so the trailing `toBeHidden()` below passes on
    // Playwright's auto-retry — deliberate, not a missing wait.
    const prompt = page.locator('dialog.modal-shell[open] .modal-panel.text-prompt')
    await expect(prompt).toBeVisible()
    await expect(prompt.locator('h3')).toHaveText('Rename section')
    await expect(page.locator('#text-prompt-input')).toHaveValue('Main')
  })

  /** Stage a pending change (which one is irrelevant) so Save has something to send. */
  async function stageASectionAdd(page: Page): Promise<void> {
    await page.locator('.btn-sections').click()
    await page.locator('.section-manager-input').fill('Foils')
    await page.locator('.section-manager-add-btn').click()
    await page.keyboard.press('Escape')
  }

  test('a save reports through a viewport-pinned toast that clears itself', async ({ page }) => {
    await stageASectionAdd(page)
    await page.locator('.btn-save').click()

    const toast = page.locator('.toast-stack .alert-success')
    await expect(toast).toHaveText('Changes saved successfully')
    // Fixed and outside <main>: the banner it replaces scrolled away with the
    // list, which is precisely when a save result needs to be readable.
    const stackPosition = await page
      .locator('.toast-stack')
      .evaluate((el) => getComputedStyle(el).position)
    expect(stackPosition).toBe('fixed')
    await expect(page.locator('main .alert-success')).toHaveCount(0)

    // Five seconds of it, then a fade, then gone — no click required. The
    // mid-flight check is what stops a zero-length window from passing.
    await page.waitForTimeout(3_000)
    await expect(toast).toBeVisible()
    await expect(toast).toHaveCount(0, { timeout: 5_000 })
  })

  test('a failed save toasts the error, and a later save toasts again', async ({ page }) => {
    // Re-registered after the beforeEach route, so this one answers first.
    await fulfillJson(page, '**/api/collection/test-sections/save', {
      success: false,
      message: 'Collection is locked',
    })

    await stageASectionAdd(page)
    await page.locator('.btn-save').click()

    const errorToast = page.locator('.toast-stack .alert-error')
    await expect(errorToast).toHaveText('Collection is locked')
    await expect(errorToast).toHaveCount(0, { timeout: 10_000 })

    // Retrying after it expired must toast the same failure again rather than
    // going silent because the message never changed.
    await page.locator('.btn-save').click()
    await expect(errorToast).toHaveText('Collection is locked')
  })

  test('a keyed save conflict relabels on a language switch', async ({ page }) => {
    // The switcher only appears once more than one locale is offered, which
    // takes a reload; the editor is reopened on the same mocks.
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await page.reload()
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'test-sections')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    await fulfillJson(
      page,
      '**/api/collection/test-sections/save',
      () => ({
        success: false,
        conflict: true,
        ...apiMessage('admin.api.save.conflict', { listType: 'collection' }),
      }),
      { status: 409 },
    )

    await stageASectionAdd(page)
    await page.locator('.btn-save').click()
    const toast = page.locator('.toast-stack .alert-error')
    await expect(toast).toHaveText(
      'Collection has been modified since you loaded it. Please reload.',
    )
    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(toast, true)
  })

  test('a save refusal whose params nest relabels whole on a language switch', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await page.reload()
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'test-sections')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    // The route's own builder: the summary nests each reason, and each reason
    // the change descriptions it names.
    await fulfillJson(
      page,
      '**/api/collection/test-sections/save',
      () => ({
        success: false,
        ...describeUnmatchedChanges(
          [{ change: createAddChange('Ghost Card', { cardId: 9 }), reason: 'no-target' }],
          { type: 'collection', slug: 'test-sections' },
        ),
        unmatched: ['Add Ghost Card &9 (no-target)'],
      }),
      { status: 400 },
    )

    await stageASectionAdd(page)
    await page.locator('.btn-save').click()
    const toast = page.locator('.toast-stack .alert-error')
    await expect(toast).toContainText('1 change matched no card in collection "test-sections"')
    await expect(toast).toContainText('"Add Ghost Card &9"')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(toast, true)
    // The nested change description relabels with the sentence around it.
    await expect(toast).not.toContainText('1 change matched')
    await expect(toast).not.toContainText('Add Ghost Card')
    await expect(toast).toContainText('Ghost Card')
  })
})

/** One change event as captured from the save request body. */
type SavedChange = {
  action: string
  cardName?: string
  set?: string
  collectorNumber?: string
  finish?: string
  condition?: string
  cardId?: number
}

test.describe('Collection Editor — the page default', () => {
  test('a collection that gains a second section while open keeps its grouping', async ({
    page,
  }) => {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'one-section', name: 'One Section' }] },
      { method: 'GET' },
    )
    const entry = (name: string, set: string, collectorNumber: string, at: number) => ({
      name,
      set,
      collectorNumber,
      finish: 'nonfoil',
      condition: 'NM',
      price: 0,
      fileOrder: at,
      section: 'Main',
      cardId: at + 1,
    })
    await fulfillJson(page, '**/api/collection/one-section', {
      success: true,
      slug: 'one-section',
      entries: [entry('Sol Ring', 'c21', '167', 0), entry('Static Orb', 'tmp', '319', 1)],
      sectionOrder: ['Main'],
      cards: { 'c21:167': MOCK_SOL_RING, 'tmp:319': MOCK_STATIC_ORB },
      printings: { 'Sol Ring': [MOCK_SOL_RING], 'Static Orb': [MOCK_STATIC_ORB] },
      symbolMap: {},
      contentHash: 'hash-1',
    })
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'one-section')
    await expect(page.locator('.card-item')).toHaveCount(2)
    const group = groupSelect(page)
    await expect(group).toHaveValue('none')
    await expect(group.locator('option[value="section"]')).toHaveCount(0)

    await addSectionAndMove(page, 'Foils', 'Sol Ring')
    // Both changes are in (the badge reads 2): Section is offered from the
    // moment the empty section is added, and the grouping the page opened
    // with stays.
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(group.locator('option[value="section"]')).toHaveCount(1)
    await expect(group).toHaveValue('none')
  })
})

test.describe('Collection Editor — add card from search', () => {
  let savedBody: { changes: SavedChange[] } | null

  test.beforeEach(async ({ page }) => {
    savedBody = null
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)

    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'binder', name: 'Binder' }] },
      { method: 'GET' },
    )

    await fulfillJson(page, '**/api/collection/binder', {
      success: true,
      slug: 'binder',
      entries: [
        {
          name: 'Sol Ring',
          set: 'c21',
          collectorNumber: '167',
          finish: 'nonfoil',
          condition: 'NM',
          price: 0,
          fileOrder: 0,
          section: 'Main',
          cardId: 1,
        },
      ],
      sectionOrder: ['Main'],
      cards: { 'c21:167': MOCK_SOL_RING, 'Sol Ring': MOCK_SOL_RING },
      printings: { 'Sol Ring': [MOCK_SOL_RING] },
      symbolMap: {},
      contentHash: 'hash-1',
    })

    await fulfillJson(page, '**/api/collection/binder/save', (route: Route) => {
      savedBody = JSON.parse(route.request().postData() ?? '{}')
      return { success: true, message: 'Saved', contentHash: 'hash-2' }
    })

    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: ['Static Orb'] })
    await fulfillJson(page, '**/api/card-printings*', {
      success: true,
      printings: [MOCK_STATIC_ORB],
    })

    await openListEditor(page, 'collection')
    await page.waitForFunction(
      () => (document.querySelector('#collection-select') as HTMLSelectElement)?.options.length > 1,
      { timeout: 10_000 },
    )
    await page.locator('#collection-select').selectOption('binder')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  /**
   * Add Static Orb keyboard-only: search → Enter, printing → Enter, condition →
   * Enter. `copies` above one is dialled in with the quantity ticker's `+` key.
   */
  async function addStaticOrbByKeyboard(page: Page, copies = 1): Promise<void> {
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Static Orb')
    await expect(page.locator('.search-result-item', { hasText: 'Static Orb' })).toBeVisible()
    await page.keyboard.press('Enter')

    // Printing step: the single printing starts highlighted; Enter selects it.
    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing', {
      timeout: 5_000,
    })
    await expect(page.locator('.printing-select-card')).toBeVisible()
    await page.keyboard.press('Enter')

    // Collections always confirm condition; Enter accepts the NM preselection.
    await expect(page.locator('.modal-heading-flex')).toContainText('Set finish & condition', {
      timeout: 5_000,
    })
    for (let i = 1; i < copies; i++) await page.keyboard.press('+')
    await expect(page.locator('#add-card-qty .qty-val')).toHaveText(String(copies))
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
  }

  test('a keyboard-only add carries the chosen printing through to the saved change', async ({
    page,
  }) => {
    await addStaticOrbByKeyboard(page)

    // The new tile renders with card data: its art is present, not a blank placeholder.
    const tile = page.locator('.card-item', { hasText: 'Static Orb' })
    await expect(tile).toBeVisible({ timeout: 5_000 })
    await expect(tile.locator('img').first()).toBeVisible()

    // The saved add change names the exact printing picked in the modal.
    await page.locator('.btn-save').click()
    await expect.poll(() => savedBody?.changes.length).toBe(1)
    expect(savedBody!.changes[0]).toMatchObject({
      action: 'add',
      cardName: 'Static Orb',
      set: 'tmp',
      collectorNumber: '319',
      finish: 'nonfoil',
      condition: 'NM',
      cardId: 2,
    })
  })

  test('the quantity ticker adds one entry per copy, each with its own card ID', async ({
    page,
  }) => {
    await addStaticOrbByKeyboard(page, 3)

    // Collections store one entry per copy, so three tiles — not one tile of three.
    await expect(page.locator('.card-item', { hasText: 'Static Orb' })).toHaveCount(3, {
      timeout: 5_000,
    })

    await page.locator('.btn-save').click()
    await expect.poll(() => savedBody?.changes.length).toBe(3)
    expect(savedBody!.changes.map((c) => c.cardId)).toEqual([2, 3, 4])
    for (const change of savedBody!.changes) {
      expect(change).toMatchObject({
        action: 'add',
        cardName: 'Static Orb',
        set: 'tmp',
        collectorNumber: '319',
      })
    }
  })

  test('a card added from search opens the details modal on click', async ({ page }) => {
    await addStaticOrbByKeyboard(page)

    await page.locator('.card-item', { hasText: 'Static Orb' }).locator('img').first().click()
    await expect(page.locator('.card-modal-details')).toBeVisible({ timeout: 5_000 })
  })
})

test.describe('Collection Editor — move to list keeps the copy’s labels and note', () => {
  /** One save request's events, as far as this test reads them. */
  type SavedMove = { action: string; cardName: string; labels?: string[]; note?: string }

  test('each moved copy records its own note and its effective labels', async ({ page }) => {
    let saved: SavedMove[] | null = null
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'move-binder', name: 'Move Binder' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/lists', {
      success: true,
      lists: [
        { listType: 'collection', slug: 'move-binder', name: 'Move Binder' },
        { listType: 'deck', slug: 'burn', name: 'Burn' },
      ],
    } satisfies ListsResponse)
    const sol = (cardId: number, extra: Record<string, unknown>): Record<string, unknown> => ({
      name: 'Sol Ring',
      set: 'c21',
      collectorNumber: '167',
      finish: 'nonfoil',
      condition: 'NM',
      price: 0,
      fileOrder: cardId - 1,
      section: 'Main',
      cardId,
      ...extra,
    })
    await fulfillJson(page, '**/api/collection/move-binder', {
      success: true,
      slug: 'move-binder',
      // The list default `sale` is what the second copy (no override) carries.
      labels: ['sale'],
      // Static Orb stays behind: an emptied collection hides the editor chrome.
      entries: [
        sol(1, { labels: ['proxy'], note: 'home print' }),
        sol(2, { note: 'mint' }),
        {
          name: 'Static Orb',
          set: 'tmp',
          collectorNumber: '319',
          finish: 'nonfoil',
          condition: 'NM',
          price: 0,
          fileOrder: 2,
          section: 'Main',
          cardId: 3,
        },
      ],
      sectionOrder: ['Main'],
      cards: {
        'c21:167': MOCK_SOL_RING,
        'Sol Ring': MOCK_SOL_RING,
        'tmp:319': MOCK_STATIC_ORB,
        'Static Orb': MOCK_STATIC_ORB,
      },
      printings: { 'Sol Ring': [MOCK_SOL_RING], 'Static Orb': [MOCK_STATIC_ORB] },
      symbolMap: {},
      contentHash: 'hash-1',
    })
    await fulfillJson(page, '**/api/collection/move-binder/save', (route: Route) => {
      saved = (JSON.parse(route.request().postData() ?? '{}') as { changes: SavedMove[] }).changes
      return { success: true, message: 'Saved', contentHash: 'hash-2', effects: [] }
    })

    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'move-binder')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

    // The two copies differ in note, so the editor shows them as two tiles.
    const solRings = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(solRings).toHaveCount(2)
    for (const remaining of [1, 0]) {
      await solRings.first().locator('.edit-btn-context').click()
      await page.locator('.card-context-menu button', { hasText: 'Move to list…' }).click()
      await page.locator('.move-picker-item', { hasText: "Deck 'Burn'" }).click()
      await expect(solRings).toHaveCount(remaining)
    }

    await page.locator('.btn-save').click()
    await expect.poll(() => saved?.length).toBe(2)
    expect(saved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'move-from', labels: ['proxy'], note: 'home print' }),
        expect.objectContaining({ action: 'move-from', labels: ['sale'], note: 'mint' }),
      ]),
    )
  })
})

test.describe('Collection Editor — the screen holds what the save writes', () => {
  /** A Lightning Bolt printing offered in both finishes. */
  const MOCK_BOLT = makeMockScryfallCard({
    id: 'bolt-lea',
    name: 'Lightning Bolt',
    cmc: 1,
    type_line: 'Instant',
    prices: { usd: '1.00', usd_foil: '3.00' },
    finishes: ['nonfoil', 'foil'],
    set: 'lea',
    set_name: 'Limited Edition Alpha',
    collector_number: '161',
  })
  /** A card whose name sorts before Sol Ring, so a tile's position can only come from file order. */
  const MOCK_ABRADE = makeMockScryfallCard({
    id: 'abrade-hou',
    name: 'Abrade',
    cmc: 2,
    type_line: 'Instant',
    prices: { usd: '0.10' },
    set: 'hou',
    set_name: 'Hour of Devastation',
    collector_number: '83',
  })
  /** The binder as the file holds it: a Sol Ring with a note, then an Abrade. */
  const ENTRIES: CollectionCardEntry[] = [
    {
      name: 'Sol Ring',
      set: 'c21',
      collectorNumber: '167',
      finish: 'nonfoil',
      condition: 'NM',
      note: 'mint',
      price: 0,
      fileOrder: 0,
      section: 'Main',
      cardId: 1,
    },
    {
      name: 'Abrade',
      set: 'hou',
      collectorNumber: '83',
      finish: 'nonfoil',
      condition: 'NM',
      price: 0,
      fileOrder: 1,
      section: 'Main',
      cardId: 2,
    },
  ]
  let saves: () => readonly CapturedSave<ChangeInput>[]

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'binder', name: 'Binder' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/collection/binder', {
      success: true,
      slug: 'binder',
      entries: ENTRIES,
      sectionOrder: ['Main'],
      cards: {
        'c21:167': MOCK_SOL_RING,
        'Sol Ring': MOCK_SOL_RING,
        'hou:83': MOCK_ABRADE,
        Abrade: MOCK_ABRADE,
      },
      printings: { 'Sol Ring': [MOCK_SOL_RING], Abrade: [MOCK_ABRADE] },
      symbolMap: {},
      contentHash: 'hash-1',
    })
    saves = await captureListSaves<ChangeInput>(page, 'collection', 'binder')
    await fulfillJson(page, '**/api/autocomplete*', (route: Route) => {
      const query = new URL(route.request().url()).searchParams.get('q') ?? ''
      return {
        success: true,
        names: ['Lightning Bolt', 'Sol Ring'].filter((name) =>
          name.toLowerCase().startsWith(query.toLowerCase()),
        ),
      }
    })
    await fulfillJson(page, '**/api/card-printings*', (route: Route) => {
      const name = new URL(route.request().url()).searchParams.get('name')
      return { success: true, printings: [name === 'Sol Ring' ? MOCK_SOL_RING : MOCK_BOLT] }
    })

    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'binder')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('un-foiling a card added foil this session shows and saves nonfoil', async ({ page }) => {
    await addCardFromSearch(page, 'Lightning Bolt', { finish: 'foil' })
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await expect(bolt.locator('.foil-card')).toHaveCount(1)

    await bolt.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set as Nonfoil' }).click()
    await expect(bolt.locator('.foil-card')).toHaveCount(0)

    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    // Whatever shape the events take, the file they make holds a nonfoil Bolt.
    const written = saves()[0]!.changes.reduce(
      (entries, change) => applyChangeToCollection(entries, change),
      ENTRIES,
    )
    expect(written.filter((entry) => entry.name === 'Lightning Bolt')).toMatchObject([
      { finish: 'nonfoil' },
    ])
  })

  test('re-adding a removed line restores the line the file has', async ({ page }) => {
    const solRing = page.locator('.card-item', { hasText: 'Sol Ring' })
    await solRing.locator('.edit-btn-decrement').click()
    await expect(solRing).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await addCardFromSearch(page, 'Sol Ring')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // Where the file has it (first, before a name that sorts earlier), with
    // the note the file keeps.
    await expect(page.locator('.card-item').first()).toContainText('Sol Ring')
    await solRing.locator('.card-binder').click()
    await expect(page.locator('.card-modal-details .modal-note')).toContainText('mint')
  })

  test('a label set back while its save is out stays pending and the next save sends it', async ({
    page,
  }) => {
    const held = await holdRoute(page, '**/api/collection/binder/save', { method: 'POST' })
    const solRing = page.locator('.card-item').filter({ hasText: 'Sol Ring' }).first()
    const setLabel = async (choice: string): Promise<void> => {
      await solRing.locator('.edit-btn-context').click()
      await page.locator('.card-context-menu button', { hasText: 'Set Label…' }).click()
      await page.locator('.move-picker-list .move-picker-item', { hasText: choice }).click()
    }

    await setLabel('To keep')
    await expect(solRing.locator('.card-label-badge.label-keep')).toHaveText('keep')
    await page.locator('.btn-save').click()
    await held.arrived

    // Back to the list default while the save that sets `keep` is out.
    await setLabel('Use list default')
    await expect(solRing.locator('.card-label-badge')).toHaveCount(0)
    held.release()

    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]!.changes).toMatchObject([{ action: 'set-label', labels: ['keep'] }])
    // The file now holds `keep`: the way back is a change of its own.
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(solRing.locator('.card-label-badge')).toHaveCount(0)

    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(2)
    expect(saves()[1]).toMatchObject({
      contentHash: 'hash-2',
      changes: [{ action: 'set-label', cardName: 'Sol Ring', cardId: 1 }],
    })
    expect(saves()[1]!.changes).toHaveLength(1)
  })

  test('an edit made while a save is out can be undone once it has landed', async ({ page }) => {
    const held = await holdRoute(page, '**/api/collection/binder/save', { method: 'POST' })
    const solRing = page.locator('.card-item', { hasText: 'Sol Ring' })
    const abrade = page.locator('.card-item', { hasText: 'Abrade' })
    const abradeBefore = await abrade.allTextContents()

    await solRing.first().locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    await held.arrived

    // A copy of Abrade, added while the save of the Sol Ring copy is out.
    await abrade.first().locator('.edit-btn-increment').click()
    await expect(abrade).not.toHaveText(abradeBefore)
    await expect(page.locator('.changes-badge')).toHaveText('2')
    held.release()

    await expect(page.locator('.toast-stack .alert-success')).toBeVisible()
    expect(saves()).toHaveLength(1)
    expect(saves()[0]!.changes).toMatchObject([{ action: 'add', cardName: 'Sol Ring' }])
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.btn-undo')).toBeEnabled()

    await page.locator('.btn-undo').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeDisabled()
    await expect(page.locator('.btn-undo')).toBeDisabled()
    await expect(abrade).toHaveText(abradeBefore)
  })
})

test.describe('Collection Editor — a click on a card that changed since it was shown', () => {
  const FOIL_RING = makeMockScryfallCard({
    id: 'sol-ring-foil-id',
    name: 'Sol Ring',
    cmc: 1,
    type_line: 'Artifact',
    prices: { usd: '2.00', usd_foil: '6.00' },
    finishes: ['nonfoil', 'foil'],
    set: 'c21',
    set_name: 'Commander 2021',
    collector_number: '167',
  })

  /** Open a collection holding a foil copy with an id and a nonfoil copy of it without one. */
  async function openTwoRings(page: Page): Promise<void> {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'two-rings', name: 'Two Rings' }] },
      { method: 'GET' },
    )
    // A foil copy with an id, then a nonfoil copy of the same printing without
    // one: a removal by name reaches the foil copy, not the one clicked.
    const entry = { name: 'Sol Ring', set: 'c21', collectorNumber: '167', condition: 'NM' }
    await fulfillJson(page, '**/api/collection/two-rings', {
      success: true,
      slug: 'two-rings',
      entries: [
        { ...entry, finish: 'foil', price: 0, fileOrder: 0, section: 'Main', cardId: 1 },
        { ...entry, finish: 'nonfoil', price: 0, fileOrder: 1, section: 'Main' },
      ],
      sectionOrder: ['Main'],
      cards: { 'c21:167': FOIL_RING, 'Sol Ring': FOIL_RING },
      printings: { 'Sol Ring': [FOIL_RING] },
      symbolMap: {},
      contentHash: 'hash-1',
    })
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'two-rings')
  }

  test('− on an id-less copy whose removal would take another copy says so and changes nothing', async ({
    page,
  }) => {
    await openTwoRings(page)
    const rings = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(rings).toHaveCount(2)

    await rings
      .filter({ hasNot: page.locator('.foil-card') })
      .locator('.edit-btn-decrement')
      .click()

    await expect(
      page.locator('.toast-stack .alert-error', {
        hasText: 'This line has no id yet, so it cannot be edited here.',
      }),
    ).toBeVisible()
    await expect(rings).toHaveCount(2)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('Foil from the id-less copy’s menu leaves the foil copy with an id foil', async ({
    page,
  }) => {
    await openTwoRings(page)
    const rings = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(rings.filter({ has: page.locator('.foil-card') })).toHaveCount(1)

    await rings
      .filter({ hasNot: page.locator('.foil-card') })
      .locator('.edit-btn-context')
      .click()
    // The menu reads the finish by name, so it offers what the foil copy would take.
    await page.locator('.card-context-menu button', { hasText: /^Set as (Foil|Nonfoil)$/ }).click()

    await expect(rings.filter({ has: page.locator('.foil-card') })).toHaveCount(1)
    await expect(rings.filter({ hasNot: page.locator('.foil-card') })).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(
      page.locator('.toast-stack .alert-error', {
        hasText: 'This line has no id yet, so it cannot be edited here.',
      }),
    ).toBeVisible()
  })

  test('a save re-reads a list that held a line without an id, and the line can then be edited', async ({
    page,
  }) => {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'one-idless', name: 'One Idless' }] },
      { method: 'GET' },
    )
    const ring = { name: 'Sol Ring', set: 'c21', collectorNumber: '167', condition: 'NM' }
    const loads: number[] = []
    // The file as the editor first reads it: Sol Ring has no id. Once a save
    // has numbered it, every later read answers it under `&2`.
    await fulfillJson(page, '**/api/collection/one-idless', () => {
      loads.push(loads.length + 1)
      const numbered = loads.length > 1
      return {
        success: true,
        slug: 'one-idless',
        entries: [
          {
            name: 'Static Orb',
            set: 'tmp',
            collectorNumber: '319',
            finish: 'nonfoil',
            condition: 'NM',
            price: 0,
            fileOrder: 0,
            section: 'Main',
            cardId: 1,
          },
          {
            ...ring,
            finish: 'nonfoil',
            price: 0,
            fileOrder: 1,
            section: 'Main',
            ...(numbered ? { cardId: 2 } : {}),
          },
        ],
        sectionOrder: ['Main'],
        cards: { 'c21:167': MOCK_SOL_RING, 'tmp:319': MOCK_STATIC_ORB },
        printings: { 'Sol Ring': [MOCK_SOL_RING], 'Static Orb': [MOCK_STATIC_ORB] },
        symbolMap: {},
        contentHash: numbered ? 'hash-2' : 'hash-1',
      }
    })
    await fulfillJson(page, '**/api/collection/one-idless/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects: [{ action: 'added', cardId: 2, name: 'Sol Ring', quantity: 1 }],
    })
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'one-idless')
    const solRing = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(solRing).toHaveCount(1)

    // Another edit, saved: the save numbers Sol Ring, and the editor re-reads the list.
    await page
      .locator('.card-item', { hasText: 'Static Orb' })
      .locator('.edit-btn-increment')
      .click()
    await page.locator('.btn-save').click()
    await expect.poll(() => loads.length).toBe(2)
    await expect(page.locator('.changes-badge')).toHaveCount(0)

    await solRing.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item', { hasText: 'Sol Ring' })).toHaveCount(2)
  })
})

test.describe('Collection Editor — an emptied collection', () => {
  test('keeps its page and its action bar, and the removal saves', async ({ page }) => {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'one-card', name: 'One Card' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/collection/one-card', {
      success: true,
      slug: 'one-card',
      entries: [
        {
          name: 'Sol Ring',
          set: 'c21',
          collectorNumber: '167',
          finish: 'nonfoil',
          condition: 'NM',
          price: 0,
          fileOrder: 0,
          section: 'Main',
          cardId: 1,
        },
      ],
      sectionOrder: ['Main'],
      cards: { 'c21:167': MOCK_SOL_RING, 'Sol Ring': MOCK_SOL_RING },
      printings: { 'Sol Ring': [MOCK_SOL_RING] },
      symbolMap: {},
      contentHash: 'hash-1',
    })
    const saves = await captureListSaves<ChangeInput>(page, 'collection', 'one-card')

    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'one-card')
    await page.locator('.card-item', { hasText: 'Sol Ring' }).locator('.edit-btn-decrement').click()

    // The last card is gone; the page and its action bar stay, so the removal
    // can be saved and a card added again.
    await expect(page.locator('.card-item')).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.btn-add')).toBeVisible()
    await expect(page.locator('.page-stats')).toHaveText('0 cards · Total: $0.00')
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]!.changes).toMatchObject([
      { action: 'remove', cardName: 'Sol Ring', cardId: 1 },
    ])
  })
})

/** A tile by its `&N`. */
const tileById = (page: Page, cardId: number) =>
  page.locator(`.card-item[data-card-id="${cardId}"]`)

/** The collection editor on `body`, served as `GET /api/collection/:slug` sends it. */
async function openWireCollection(page: Page, body: CollectionFullLoadResult): Promise<void> {
  await gotoAdminDashboard(page)
  await fulfillJson(
    page,
    '**/api/collections',
    { collections: [{ slug: body.slug, name: 'Twin Binder' }] },
    { method: 'GET' },
  )
  await fulfillJson(page, `**/api/collection/${body.slug}`, body, { method: 'GET' })
  await openListEditor(page, 'collection')
  await selectList(page, 'collection', body.slug)
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

test.describe('Collection Editor — the load body as the route sends it', () => {
  // The entries of `GET /api/collection/:slug` are the parsed lines: a line
  // with no finish or condition token carries neither field, and no entry
  // carries a file position or a price. Typed as the route's own result, so
  // the mock cannot send a field that result does not declare.
  const bolt = makeMockScryfallCard({
    id: 'bolt-lea',
    name: 'Lightning Bolt',
    cmc: 1,
    type_line: 'Instant',
    prices: { usd: '2.00', usd_foil: '9.00' },
    finishes: ['nonfoil', 'foil'],
    set: 'lea',
    set_name: 'Limited Edition Alpha',
    collector_number: '161',
  })
  const body: CollectionFullLoadResult = {
    success: true,
    view: 'full',
    slug: 'twin-binder',
    contentHash: 'hash-1',
    entries: [
      {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        cardId: 1,
        section: 'Main',
        effectiveLabels: [],
      },
      {
        name: 'Lightning Bolt',
        set: 'lea',
        collectorNumber: '161',
        finish: 'foil',
        cardId: 2,
        section: 'Main',
        effectiveLabels: [],
      },
    ],
    sectionOrder: ['Main'],
    cards: { 'lea:161': bolt, 'Lightning Bolt': bolt },
    printings: { 'Lightning Bolt': [bolt] },
    symbolMap: {},
    totalCount: 2,
    warnings: [],
  }

  test.beforeEach(async ({ page }) => {
    await openWireCollection(page, body)
  })

  test('two copies of one printing are two lines: each tile shows its own finish and price', async ({
    page,
  }) => {
    await expect(page.locator('.card-item')).toHaveCount(2)
    // The line without a finish token is the nonfoil copy, priced as one.
    await expect(tileById(page, 1)).toContainText('$2.00')
    await expect(tileById(page, 1)).not.toContainText('Foil')
    await expect(tileById(page, 2)).toContainText('Foil')
    await expect(tileById(page, 2)).toContainText('$9.00')
    await expect(page.locator('.page-stats')).toContainText('$11.00')
  })

  test('the decrement on a bare copy removes that copy, as the nonfoil NM line it reads as', async ({
    page,
  }) => {
    const saves = await captureListSaves<ChangeInput>(page, 'collection', 'twin-binder')
    await tileById(page, 1).hover()
    await tileById(page, 1).locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    // The foil copy stays.
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(tileById(page, 2)).toContainText('Foil')
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    // The event names the line's finish and condition resolved, as every
    // other editor's does; the file line and changelog prose stay bare.
    expect(saves()[0]!.changes).toMatchObject([
      {
        action: 'remove',
        cardName: 'Lightning Bolt',
        cardId: 1,
        finish: 'nonfoil',
        condition: 'NM',
      },
    ])
  })

  test('a copy added and removed again leaves nothing to save', async ({ page }) => {
    await tileById(page, 1).hover()
    await tileById(page, 1).locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(3)
    await tileById(page, 3).hover()
    await tileById(page, 3).locator('.edit-btn-decrement').click()
    await expect(page.locator('.card-item')).toHaveCount(2)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('a ticked line whose last copy the stepper takes leaves the selection, under the list’s name', async ({
    page,
  }) => {
    // The list is named "Twin Binder" and keyed `twin-binder`: the selection
    // holds its rows under the name.
    const menu = page.locator('.toolbar .selection-menu-btn')
    await selectTile(tileById(page, 1))
    await selectTile(tileById(page, 2))
    await expect(menu).toHaveText(/Selected \(2\)/)

    await tileById(page, 1).hover()
    await tileById(page, 1).locator('.edit-btn-decrement').click()
    await expect(tileById(page, 1)).toHaveCount(0)
    await expect(menu).toHaveText(/Selected \(1\)/)
  })
})

test.describe('Collection Editor — a bare line of a foil-only printing', () => {
  const foilOnly = makeMockScryfallCard({
    id: 'foil-only',
    name: 'Shimmering Bolt',
    cmc: 1,
    type_line: 'Instant',
    prices: { usd: null, usd_foil: '7.00' },
    finishes: ['foil'],
    set: 'sld',
    set_name: 'Secret Lair Drop',
    collector_number: '900',
  })
  const body: CollectionFullLoadResult = {
    success: true,
    view: 'full',
    slug: 'foil-binder',
    contentHash: 'hash-1',
    entries: [
      {
        name: 'Shimmering Bolt',
        set: 'sld',
        collectorNumber: '900',
        cardId: 1,
        section: 'Main',
        effectiveLabels: [],
      },
    ],
    sectionOrder: ['Main'],
    cards: { 'sld:900': foilOnly, 'Shimmering Bolt': foilOnly },
    printings: { 'Shimmering Bolt': [foilOnly] },
    symbolMap: {},
    totalCount: 1,
    warnings: [],
  }

  test('shows the printing’s foil price and Foil, and its removal does not say foil', async ({
    page,
  }) => {
    await openWireCollection(page, body)
    const saves = await captureListSaves<ChangeInput>(page, 'collection', 'foil-binder')
    await expect(tileById(page, 1)).toContainText('Foil')
    await expect(tileById(page, 1)).toContainText('$7.00')
    await expect(page.locator('.page-stats')).toContainText('$7.00')

    await tileById(page, 1).hover()
    await tileById(page, 1).locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    const [removal] = saves()[0]!.changes
    expect(removal).toMatchObject({ action: 'remove', cardName: 'Shimmering Bolt', cardId: 1 })
    expect(removal).not.toHaveProperty('finish', 'foil')
  })
})
