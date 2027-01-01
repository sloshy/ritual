import type { Page, Route } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { fulfillJson } from '../helpers/fulfill'
import { type HeldRoute, holdRoute } from '../helpers/hold'
import { openFilterMenu } from '../helpers/filter-menu'
import { expectSameNode, markNode } from '../helpers/node-identity'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import {
  enterEditMode,
  focusInTile,
  gotoList,
  groupSelect,
  openEditCategories,
  openSelectionMenu,
  selectTile,
} from '../helpers/list-ui'
import {
  makeDeckSummary,
  makeSiteIndex,
  mockPublicSiteDeckForFilters,
  mockPickerPrintings,
  mockPublicSiteDeckWithMultipleSections,
} from '../helpers/mock-public-site'
import { pickLanguage, pseudoCatalog, PSEUDO_LOCALE } from '../helpers/i18n'
import { addCardFromSearch, disableSearchDebounce } from '../helpers/search-modal'
import { localeTag } from '../../../src/i18n/locale-tag-message'

test.describe('Public deck editor', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteDeckWithMultipleSections(page)
    await gotoList(page, '#/deck/test-multi-section-deck')
  })

  test('the global Edit toggle arms edit mode on non-list pages, hinting until a list is opened', async ({
    page,
  }) => {
    // In-SPA navigation (hash, not goto) so the edit-mode signal persists.
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    const editBtn = page.locator('.btn-edit')
    // The toggle is site-wide and usable even with nothing to edit on the index.
    await expect(editBtn).toBeVisible()
    await expect(editBtn).toBeEnabled()

    // Arming edit mode off a list page shows a hint and an always-available Export
    // button, but none of the single-list editor controls (no Original/Edited toggle).
    await editBtn.click()
    await expect(editBtn).toContainText('Done')
    await expect(page.locator('.edit-mode-hint')).toBeVisible()
    await expect(page.locator('.edit-banner .btn-export')).toBeVisible()
    await expect(page.locator('.edit-banner-toggle')).toHaveCount(0)

    // Opening a list while armed drops straight into its editor — no second click.
    await page.evaluate(() => {
      window.location.hash = '#/deck/test-multi-section-deck'
    })
    await expect(page.locator('.edit-banner')).toBeVisible()
    await expect(page.locator('.edit-mode-hint')).toHaveCount(0)
    await expect(page.locator('.edit-banner-toggle')).toBeVisible()

    // Leaving edit mode from the list returns to the read-only view and clears the hint.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await expect(editBtn).toContainText('Edit')
  })

  test('the Lowest Price toggle substitutes printings, and is locked while editing', async ({
    page,
  }) => {
    const toggle = page.locator('.toolbar button.toolbar-toggle', { hasText: 'Lowest Price' })
    const creature = page.locator('.card-item').filter({ hasText: 'Test Creature' }).first()

    // Read-only view: the deck's pinned TST printing, then the cheaper CHP one.
    await expect(creature).toContainText('1.00')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(creature).toContainText('0.10')

    // Editing acts on the printing each entry actually names, so entering edit
    // mode drops the substitution and locks the toggle out.
    await enterEditMode(page)
    await expect(toggle).toHaveAttribute('aria-disabled', 'true')
    await expect(toggle).toHaveAttribute('title', /Unavailable while editing/)
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '1.00',
    )

    // Forcing a click past the aria-disabled actionability check must still not
    // turn the substitution back on — the handler itself refuses.
    await toggle.click({ force: true })
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '1.00',
    )

    // Leaving edit mode unlocks it again.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await expect(toggle).toHaveAttribute('aria-disabled', 'false')
    await toggle.click()
    await expect(page.locator('.card-item').filter({ hasText: 'Test Creature' })).toContainText(
      '0.10',
    )
  })

  test('a filter that empties an earlier group keeps the tiles of the sections after it', async ({
    page,
  }) => {
    const creatures = page.locator('[data-section="type:creature"] .card-item')
    const instant = page.locator('.card-item[data-name="test instant"]')
    await expect(creatures).toHaveCount(2)
    await markNode(instant)
    await openFilterMenu(page)
    await page.locator('#filter-name').fill('instant')
    await expect(creatures).toHaveCount(0)
    await expect(instant).toHaveCount(1)
    await expectSameNode(instant)
  })

  // The nested category groups are a second path to the tiles (a board's
  // groups inside it), so the tile is kept there too.
  for (const grouping of ['type', 'category'] as const) {
    test(`a tile's + keeps keyboard focus (grouped by ${grouping})`, async ({ page }) => {
      await enterEditMode(page)
      await groupSelect(page).selectOption(grouping)
      const plus = page.locator('.card-item').first().locator('.edit-btn-increment')
      await plus.focus()
      await page.keyboard.press('Enter')
      await expect(page.locator('.changes-badge')).toHaveText('1')
      await expect(plus).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page.locator('.card-item').first().locator('.qty-badge')).toHaveText('3x')
    })
  }

  test("a removed line's − does not act on the line that takes its row", async ({ page }) => {
    await enterEditMode(page)
    // Test Creature (first in the file) sorts after Alpha Creature in their
    // group: once it goes, Alpha Creature takes its place in the file.
    const tiles = page.locator('.card-item')
    const alpha = page.locator('.card-item[data-name="alpha creature"]')
    await expect(tiles).toHaveCount(4)
    await page.locator('.card-item[data-name="test creature"] .edit-btn-decrement').focus()
    await page.keyboard.press('Enter')
    await expect(tiles).toHaveCount(3)
    await expect.poll(() => focusInTile(page)).toBe(false)
    await page.keyboard.press('Enter')
    // A later edit, so the second Enter has been handled when the counts are read.
    await alpha.hover()
    await alpha.locator('.edit-btn-increment').click()
    await expect(alpha.locator('.qty-badge')).toHaveText('2x')
    await expect(tiles).toHaveCount(3)
    await expect(page.locator('.changes-badge')).toHaveText('2')
  })

  test('a bulk remove of a line ticked whole removes every copy the line holds when it runs', async ({
    page,
  }) => {
    await enterEditMode(page)
    const creature = page.locator('.card-item[data-name="test creature"]')
    // Selected while it holds one copy, then given a second.
    await selectTile(creature)
    await creature.locator('.edit-btn-increment').click()
    await expect(creature.locator('.qty-badge')).toHaveText('2x')

    const panel = await openSelectionMenu(page)
    await panel.locator('.selection-menu-item', { hasText: 'Remove from list' }).click()
    await expect(creature).toHaveCount(0)
    // The first removal cancels the add; the second removes the copy in the file.
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('add-card search discloses its Scryfall backend', async ({ page }) => {
    // The public editor searches Scryfall directly (contiguous-string matching)
    // rather than the admin's local-cache term matching, so its search step
    // carries a subtle note linking to the Scryfall API docs.
    await enterEditMode(page)
    await page.locator('.btn-add').click()

    const note = page.locator('.search-source-note')
    await expect(note).toContainText('results may differ from the admin editor')
    await expect(note.locator('a')).toHaveAttribute(
      'href',
      'https://scryfall.com/docs/api/cards/autocomplete',
    )
  })

  test('edits a local copy, toggles original/edited, and exports', async ({ page }) => {
    // Published view: Edit button shown (enabled on a list), no edit banner yet.
    await expect(page.locator('.btn-edit')).toBeVisible()
    await expect(page.locator('.btn-edit')).toBeEnabled()
    await expect(page.locator('.edit-banner')).toHaveCount(0)

    // The quick-switch button sits in the top navbar row; entering edit mode (which
    // adds the second row) must not push it down.
    const quickSwitchYBefore = (await page.locator('.quick-switch-trigger').boundingBox())!.y

    // Enter edit mode.
    await enterEditMode(page)
    await expect(page.locator('.btn-add')).toBeVisible() // action bar present

    const quickSwitchYAfter = (await page.locator('.quick-switch-trigger').boundingBox())!.y
    expect(Math.abs(quickSwitchYAfter - quickSwitchYBefore)).toBeLessThanOrEqual(1)

    // The shared editor CSS is bundled for the public site: the action dock is a
    // sticky footer (not unstyled/static), and the page keeps its centered container
    // margins rather than going full-width as the admin editor does.
    await expect(page.locator('.editor-action-dock')).toHaveCSS('position', 'sticky')
    await expect(page.locator('.page-container')).toBeVisible()
    await expect(page.locator('.page-full-width')).toHaveCount(0)

    // The edit controls live in the navbar's second row, and Update Prices (now on
    // the filter toolbar) stays available even while editing.
    await expect(page.locator('.site-header .edit-banner')).toBeVisible()
    await expect(page.locator('.btn-update-prices')).toBeVisible()

    // Decrement the first card → exactly one pending change.
    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.edit-banner-label')).toHaveText(
      /Editing a local copy — not the published version \(1 change\)$/,
    )

    // Toggle to the original (read-only): the edit action bar disappears.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Original' }).click()
    await expect(page.locator('.btn-add')).toHaveCount(0)
    // Back to the edited copy: the action bar returns AND the pending edit persists.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Edited' }).click()
    await expect(page.locator('.btn-add')).toBeVisible()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Export panel reflects the change count and enables the JSON download.
    await page.locator('.edit-banner .btn-export').click()
    await expect(page.locator('.export-panel')).toBeVisible()
    await expect(page.locator('.export-panel')).toContainText('1 change')
    await expect(
      page.locator('.export-panel button', { hasText: 'Download change list' }),
    ).toBeEnabled()
    await page.locator('.export-panel-close').click()
    await expect(page.locator('.export-panel')).toHaveCount(0)

    // Exit edit mode via the navbar Edit/Done toggle. Discarding is confirmed
    // through the in-app dialog, not a browser `window.confirm`.
    await page.locator('.btn-edit', { hasText: 'Done' }).click()
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await expect(page.locator('.btn-edit')).toBeVisible()
  })

  test('opt-in: saves edits to the browser and restores them after reload', async ({ page }) => {
    await page.locator('.btn-edit').click()

    // Make one pending change.
    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Save the session to the browser (opt-in, via the export panel).
    await page.locator('.edit-banner .btn-export').click()
    await page.locator('.export-panel button', { hasText: 'Save edits to this browser' }).click()
    await expect(
      page.locator('.export-panel button', { hasText: 'Clear saved edits' }),
    ).toBeVisible()
    await page.locator('.export-panel-close').click()

    // Reload — localStorage survives within the same context. No saved session is
    // applied automatically; the editor offers to restore it.
    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await page.locator('.btn-edit').click()

    const restoreBar = page.locator('.edit-restore-bar')
    await expect(restoreBar).toBeVisible()
    await expect(restoreBar).toContainText('1 change')

    // Wait for the editor to finish loading its baseline before restoring, so the
    // re-target has the live deck to match against.
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })

    // Restoring re-applies the saved change: the badge returns AND the decremented
    // (qty-1 → removed) card is gone, so the deck shows one fewer card than the four
    // it shipped with.
    await restoreBar.getByRole('button', { name: 'Restore' }).click()
    await expect(restoreBar).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(3)
    // Every saved edit fit the list: the restore raises nothing.
    await expect(page.locator('.alert-error')).toHaveCount(0)
  })

  /**
   * Take one copy off the first card `count` times (each a one-copy line, so
   * each a removal), save the session to this browser, and reload into edit mode.
   */
  async function saveRemovalsAndReload(
    page: Page,
    count: number,
    beforeReload?: () => Promise<void>,
  ): Promise<void> {
    await page.locator('.btn-edit').click()
    for (let i = 0; i < count; i++) {
      const firstCard = page.locator('.card-item').first()
      await firstCard.hover()
      await firstCard.locator('.edit-btn-decrement').click()
      await expect(page.locator('.changes-badge')).toHaveText(String(i + 1))
    }
    await expect(page.locator('.card-item')).toHaveCount(4 - count)
    await page.locator('.edit-banner .btn-export').click()
    await page.locator('.export-panel button', { hasText: 'Save edits to this browser' }).click()
    await page.locator('.export-panel-close').click()
    await beforeReload?.()
    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await page.locator('.btn-edit').click()
    await expect(page.locator('.card-item')).toHaveCount(4)
  }

  /**
   * Point the saved edits that `pick` chooses (by their order in the saved
   * session, from 0) at a card the deck does not have. Answers how many it
   * rewrote.
   */
  async function rewriteSavedEdits(page: Page, pick: (nth: number) => boolean): Promise<number> {
    const total = await page.evaluate(() => {
      let found = 0
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(walk)
        else if (typeof value === 'object' && value !== null) {
          if (typeof (value as Record<string, unknown>).cardName === 'string') found++
          Object.values(value).forEach(walk)
        }
      }
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('ritual:site:edits'))
          walk(JSON.parse(localStorage.getItem(key) ?? 'null'))
      }
      return found
    })
    const picked = Array.from({ length: total }, (_, nth) => nth).filter(pick)
    return page.evaluate((chosen) => {
      let nth = 0
      let rewritten = 0
      const retarget = (value: unknown): void => {
        if (Array.isArray(value)) value.forEach(retarget)
        else if (typeof value === 'object' && value !== null) {
          const record = value as Record<string, unknown>
          if (typeof record.cardName === 'string' && chosen.includes(nth++)) {
            record.cardName = 'No Such Card'
            record.cardId = 999
            rewritten++
          }
          Object.values(record).forEach(retarget)
        }
      }
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith('ritual:site:edits')) continue
        const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
        retarget(stored)
        localStorage.setItem(key, JSON.stringify(stored))
      }
      return rewritten
    }, picked)
  }

  test('the restore bar is offered only while the list has no unsaved changes', async ({
    page,
  }) => {
    await saveRemovalsAndReload(page, 1)
    const restoreBar = page.locator('.edit-restore-bar')
    await expect(restoreBar).toBeVisible()

    // An edit hides the bar: restoring would replace it.
    const card = page.locator('.card-item').nth(1)
    await card.hover()
    await card.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(restoreBar).toHaveCount(0)

    // Undone back to no changes, the bar is offered again.
    await page.locator('.btn-undo').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(restoreBar).toBeVisible()
  })

  test('edits saved by an older site are refused with a message, not silently dropped', async ({
    page,
  }) => {
    await saveRemovalsAndReload(page, 1, async () => {
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith('ritual:site:edits')) continue
          const value = localStorage.getItem(key) ?? ''
          localStorage.setItem(key, value.replace('"version": 2', '"version": 1'))
        }
      })
    })
    await expect(
      page.locator('.alert-error', { hasText: 'come from an older version of this site' }),
    ).toBeVisible()
    await expect(page.locator('.edit-restore-bar')).toHaveCount(0)
  })

  test('the restore bar is not offered when restoring would add nothing', async ({ page }) => {
    // The saved removal names a line the deck does not have: importing it
    // loads nothing.
    await saveRemovalsAndReload(page, 1, async () => {
      expect(await rewriteSavedEdits(page, () => true)).toBe(1)
    })
    await expect(page.locator('.edit-banner')).toBeVisible()
    await expect(page.locator('.edit-restore-bar')).toHaveCount(0)
  })

  test('the restore prompt counts the changes it will restore', async ({ page }) => {
    await page.locator('.btn-edit').click()

    // A category edit for the first card, then its only line removed: the
    // category event is kept with the session but is no pending change.
    const firstCard = page.locator('.card-item').first()
    const dialog = await openEditCategories(page, firstCard)
    await dialog.locator('#categories-prompt-input').fill('Ramp')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.edit-banner .btn-export').click()
    await page.locator('.export-panel button', { hasText: 'Save edits to this browser' }).click()
    await page.locator('.export-panel-close').click()

    await page.reload()
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await page.locator('.btn-edit').click()
    const restoreBar = page.locator('.edit-restore-bar')
    await expect(restoreBar).toContainText('(1 change)')

    await restoreBar.getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(3)
  })

  test('a restore says how many saved edits no longer fit the list', async ({ page }) => {
    // Three saved removals; before the next visit the list loses the cards of
    // the last two. One restores, two are left out: the notice counts those.
    await saveRemovalsAndReload(page, 3, async () => {
      expect(await rewriteSavedEdits(page, (nth) => nth > 0)).toBe(2)
    })
    const restoreBar = page.locator('.edit-restore-bar')
    await expect(restoreBar).toContainText('(1 change)')

    await restoreBar.getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(
      page.locator('.alert-error', {
        hasText: '2 earlier edits no longer fit this list and were not restored.',
      }),
    ).toBeVisible()
  })

  test('loads a change-list JSON and applies it to the current view', async ({ page }) => {
    await page.locator('.btn-edit').click()
    await expect(page.locator('.card-item')).toHaveCount(4)

    // A change file as the public exporter would produce it: remove one existing
    // card (by ID) and re-foil another. Both target cards already in the deck, so
    // re-targeting matches them and nothing is fetched from Scryfall.
    const changeFile = JSON.stringify({
      format: 'ritual-change-bundle',
      version: 2,
      moves: [],
      exportedAt: '2026-06-04T00:00:00.000Z',
      lists: [
        {
          kind: 'deck',
          slug: 'test-multi-section-deck',
          name: 'Test Multi-Section Deck',
          changes: [
            { id: 'a', timestamp: 1, action: 'remove', cardName: 'Test Creature', cardId: 1 },
            {
              id: 'b',
              timestamp: 2,
              action: 'set-finish',
              cardName: 'Alpha Creature',
              finish: 'foil',
              cardId: 2,
            },
          ],
        },
      ],
    })

    // Open the Load Changes dialog from the navbar edit row, paste, and apply.
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await expect(dialog).toBeVisible()
    await dialog.locator('.import-dialog-textarea').fill(changeFile)
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    // Both changes load with no conflicts; closing the dialog leaves them pending.
    await expect(dialog).toContainText('Loaded 2 changes')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // The edits are reflected in the live edited view: badge counts them and the
    // removed card is gone (4 → 3).
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item')).toHaveCount(3)
  })

  test('warns when a tag filter is active and an added card has no tag data', async ({ page }) => {
    // Cards added in the editor come from Scryfall search, which returns no Tagger
    // tags — so a tag filter can't match them. Stub all Scryfall calls offline so the
    // imported add's backfill never hits the network; the card stays tag-free.
    await fulfillJson(page, '**/api.scryfall.com/**', {
      object: 'list',
      total_cards: 0,
      has_more: false,
      data: [],
    })

    await page.locator('.btn-edit').click()

    // Add a brand-new card (not in the deck) via a change file — recorded as an
    // `add`, exactly like adding from search.
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 2,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [
          {
            kind: 'deck',
            slug: 'test-multi-section-deck',
            name: 'Test Multi-Section Deck',
            changes: [{ id: 'a', timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // No tag filter yet → no warning.
    await expect(page.locator('.tag-filter-warning')).toHaveCount(0)

    // Activate an Oracle Tag filter.
    await page.locator('.filter-menu > button').click()
    await page.locator('#filter-oracle-tags').fill('ramp ')

    // The warning appears and names the added, tag-free card. (Expanding it clicks
    // outside the filter panel, which dismisses the panel.)
    const warning = page.locator('.tag-filter-warning')
    await expect(warning).toBeVisible()
    await warning.locator('.tag-filter-warning-toggle').click()
    await expect(warning.locator('.tag-filter-warning-list')).toContainText('Sol Ring')

    // Removing the tag filter clears the warning.
    await page.locator('.filter-menu > button').click()
    await page.getByRole('button', { name: 'Remove Ramp' }).click()
    await expect(page.locator('.tag-filter-warning')).toHaveCount(0)
  })

  test('rejects a change bundle for the wrong list kind', async ({ page }) => {
    await page.locator('.btn-edit').click()
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 2,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [
          {
            kind: 'collection',
            slug: 'x',
            name: 'X',
            changes: [{ id: 'a', timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    await expect(dialog).toContainText('no changes for a deck (it targets: collection)')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('reopening Load Changes starts empty, without the last error', async ({ page }) => {
    await page.locator('.btn-edit').click()
    const loadChanges = page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' })
    await loadChanges.click()
    const dialog = page.locator('dialog:has(.import-dialog)')
    const textarea = dialog.locator('.import-dialog-textarea')
    await textarea.fill('not a change bundle')
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog.locator('.form-error')).toBeVisible()

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).not.toHaveAttribute('open')

    await loadChanges.click()
    await expect(dialog).toHaveAttribute('open', '')
    await expect(textarea).toHaveValue('')
    await expect(dialog.locator('.form-error')).toHaveCount(0)
  })

  test('discard reverts pending changes', async ({ page }) => {
    await page.locator('.btn-edit').click()

    const firstCard = page.locator('.card-item').first()
    await firstCard.hover()
    await firstCard.locator('.edit-btn-decrement').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Discard via the banner → confirm in the discard dialog.
    await page.locator('.edit-banner button', { hasText: 'Discard' }).click()
    await page.locator('.modal-shell .btn-danger').click()

    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.edit-banner')).not.toContainText('change')
  })

  test.describe('add-card printings', () => {
    const ALPHA = makeMockScryfallCard({ id: 'alpha-1', name: 'Alpha Card', set: 'aaa' })
    const BETA = makeMockScryfallCard({ id: 'beta-1', name: 'Beta Card', set: 'bbb' })
    const heading = (page: Page) => page.locator('.search-modal .modal-heading-flex')
    const tiles = (page: Page) => page.locator('.search-modal .printing-select-card')
    const failure = (page: Page) => page.locator('.search-modal .load-failed')

    test.beforeEach(async ({ page }) => {
      await fulfillJson(page, '**/api.scryfall.com/cards/autocomplete**', {
        object: 'catalog',
        total_values: 2,
        data: [ALPHA.name, BETA.name],
      })
      // Each card's exact-name search answers its own printing.
      await fulfillJson(page, '**/api.scryfall.com/cards/search**', (route: Route) => {
        const query = new URL(route.request().url()).searchParams.get('q') ?? ''
        const data = query.includes(ALPHA.name) ? [ALPHA] : [BETA]
        return { object: 'list', total_cards: 1, has_more: false, data }
      })
    })

    /**
     * Enter edit mode (with `sets` as the editor's set-code default, when given),
     * open the dialog and search. The suggestions' preview asks for printings too.
     */
    async function searchCards(page: Page, sets?: string[]): Promise<void> {
      if (sets !== undefined) {
        await page.evaluate(
          (value) => localStorage.setItem('ritual:site:defaults:deck', value),
          JSON.stringify({ sets }),
        )
      }
      await enterEditMode(page)
      await page.locator('.btn-add').click()
      await page.locator('.search-modal input[type="text"]').fill('Card')
      await expect(page.locator('.search-result-item')).toHaveCount(2)
    }

    /** Fail every printings lookup while `failing()` is true. */
    async function failPrintingsWhile(page: Page, failing: () => boolean): Promise<void> {
      await page.route('**/api.scryfall.com/cards/search**', (route) =>
        failing() ? route.abort() : route.fallback(),
      )
    }

    test("a card picked while another card's printings load shows only its own", async ({
      page,
    }) => {
      // Every Alpha lookup (the preview's and the pick's) waits for the release.
      const alphaSearch = /api\.scryfall\.com\/cards\/search\?q=!%22Alpha%20Card%22&/
      const alpha = await holdRoute(page, alphaSearch)
      let alphaAnswers = 0
      page.on('response', (response) => {
        if (alphaSearch.test(response.url())) alphaAnswers += 1
      })
      await searchCards(page)

      await page.locator('.search-result-item', { hasText: ALPHA.name }).click()
      await expect(heading(page)).toContainText(ALPHA.name)
      await expect(page.getByText('Loading printings…')).toBeVisible()
      await page.getByRole('button', { name: '← Back' }).click()
      await page.locator('.search-result-item', { hasText: BETA.name }).click()
      await expect(heading(page)).toContainText(BETA.name)
      await expect(tiles(page)).toHaveText([/^BBB #1/])

      // Alpha's printings land late, over Beta's grid: wait for every held
      // answer, and a frame for the page to take them in.
      const held = alpha.requests()
      alpha.release()
      await expect.poll(() => alphaAnswers).toBeGreaterThanOrEqual(held)
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      // The grid still acts on Beta: → highlights its one printing.
      await page.keyboard.press('ArrowRight')
      await expect(page.locator('.printing-select-card--highlighted')).toContainText('BBB')
      await expect(heading(page)).toContainText(BETA.name)
      await expect(tiles(page)).toHaveText([/^BBB #1/])

      // Alpha's answer was not lost: picking Alpha shows its printings without
      // asking again.
      await page.getByRole('button', { name: '← Back' }).click()
      await page.locator('.search-result-item', { hasText: ALPHA.name }).click()
      await expect(heading(page)).toContainText(ALPHA.name)
      await expect(tiles(page)).toHaveText([/^AAA #1/])
      expect(alpha.requests()).toBe(held)
    })

    test('a printings lookup that fails says so, and Try again loads the grid', async ({
      page,
    }) => {
      let failing = true
      await failPrintingsWhile(page, () => failing)
      await searchCards(page)

      await page.locator('.search-result-item', { hasText: BETA.name }).click()
      await expect(failure(page)).toContainText('Could not load the printings for this card.')
      await expect(tiles(page)).toHaveCount(0)
      // Enter has no printing to commit: nothing is added, and the failure
      // stays up for Try again.
      await page.keyboard.press('Enter')
      await expect(failure(page)).toBeVisible()
      await expect(page.locator('.changes-badge')).toHaveCount(0)

      // The retried lookup is held: Try again is disabled meanwhile, and the
      // failure stays on screen until the answer lands.
      failing = false
      const retried = await holdRoute(page, '**/api.scryfall.com/cards/search**')
      const retry = failure(page).getByRole('button', { name: 'Try again' })
      await retry.click()
      await retried.arrived
      await expect(retry).toBeDisabled()
      await expect(failure(page)).toContainText('Could not load the printings for this card.')
      retried.release()
      await expect(tiles(page)).toHaveText([/^BBB #1/])
      await expect(failure(page)).toHaveCount(0)
    })

    /**
     * Pick Beta, offered in three printings (BBB, BBC #2, XBC #3), with its
     * first lookup failing; then click Try again and hold the retried lookup.
     * `c` and `bc` match both BBC and XBC, `bbc` only BBC: the grid tells
     * which filter text committed.
     */
    async function holdBetaRetry(page: Page): Promise<HeldRoute> {
      const printings = [
        BETA,
        makeMockScryfallCard({ id: 'beta-2', name: BETA.name, set: 'bbc', collector_number: '2' }),
        makeMockScryfallCard({ id: 'beta-3', name: BETA.name, set: 'xbc', collector_number: '3' }),
      ]
      await fulfillJson(page, '**/api.scryfall.com/cards/search**', (route: Route) => {
        const query = new URL(route.request().url()).searchParams.get('q') ?? ''
        const data = query.includes(ALPHA.name) ? [ALPHA] : printings
        return { object: 'list', total_cards: data.length, has_more: false, data }
      })
      let failing = true
      await failPrintingsWhile(page, () => failing)
      await searchCards(page)
      await page.locator('.search-result-item', { hasText: BETA.name }).click()
      await expect(failure(page)).toBeVisible()
      failing = false
      const retried = await holdRoute(page, '**/api.scryfall.com/cards/search**')
      await failure(page).getByRole('button', { name: 'Try again' }).click()
      await retried.arrived
      return retried
    }

    test('keys typed while Try again is out all reach the printing filter', async ({ page }) => {
      const retried = await holdBetaRetry(page)
      for (const key of ['b', 'b', 'x', 'Backspace', 'c']) await page.keyboard.press(key)
      retried.release()
      // The grid answers the committed filter; the box shows the same text.
      await expect(tiles(page)).toHaveText([/^BBC #2/])
      await expect(page.locator('.search-modal .printing-filter')).toHaveValue('bbc')
    })

    test('Escape while Try again is out clears the printing filter and keeps the dialog', async ({
      page,
    }) => {
      const retried = await holdBetaRetry(page)
      for (const key of ['b', 'x', 'Escape']) await page.keyboard.press(key)
      retried.release()
      await expect(tiles(page)).toHaveText([/^BBB #1/, /^BBC #2/, /^XBC #3/])
      await expect(heading(page)).toContainText(BETA.name)
      await expect(page.locator('.search-modal .printing-filter')).toHaveValue('')
    })

    test('two quick clicks on Try again add the card once', async ({ page }) => {
      let failing = true
      await failPrintingsWhile(page, () => failing)
      // The set default narrows Beta to its one printing, so a landed lookup
      // adds it straight away.
      await searchCards(page, ['bbb'])

      await page.locator('.search-result-item', { hasText: BETA.name }).click()
      await expect(failure(page)).toBeVisible()
      failing = false
      // Both clicks land before the page can disable the button.
      await page.evaluate(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '.search-modal .load-failed button',
        )
        button?.click()
        button?.click()
      })
      await expect(heading(page)).toHaveCount(0)
      await expect(page.locator('.changes-badge')).toHaveText('1')
    })

    test('a closing dialog keeps its printings while it fades out', async ({ page }) => {
      await searchCards(page)
      await page.locator('.search-result-item', { hasText: BETA.name }).click()
      await expect(tiles(page)).toHaveText([/^BBB #1/])

      // Dismiss through the backdrop and look two frames on, inside the exit.
      const closing = await page.evaluate(async () => {
        const shell = document.querySelector('.search-modal .modal-heading-flex')?.closest('dialog')
        shell?.click()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return {
          closing: shell?.classList.contains('is-closing') ?? false,
          tiles: shell?.querySelectorAll('.printing-select-card').length ?? 0,
        }
      })
      expect(closing).toEqual({ closing: true, tiles: 1 })
    })
  })
})

test.describe('Public deck editor — a line that ends leaves the selection', () => {
  // One finish, so the add dialog has no finish step.
  const CREATURE = makeMockScryfallCard({
    id: 'creature-again',
    name: 'Test Creature',
    set: 'tst',
    collector_number: '1',
    finishes: ['nonfoil'],
  })
  const creature = (page: Page) => page.locator('.card-item[data-name="test creature"]')
  const alpha = (page: Page) => page.locator('.card-item[data-name="alpha creature"]')
  const navbar = (page: Page) => page.locator('.selection-menu-btn--navbar')

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    await fulfillJson(page, '**/api.scryfall.com/cards/autocomplete**', {
      object: 'catalog',
      total_values: 1,
      data: [CREATURE.name],
    })
    await mockPickerPrintings(page, [CREATURE])
    await mockPublicSiteDeckWithMultipleSections(page)
    await enterEditMode(page, '#/deck/test-multi-section-deck')
  })

  test('its last copy taken with the stepper, and the card added again', async ({ page }) => {
    await creature(page).hover()
    await creature(page).locator('.edit-btn-increment').click()
    await expect(creature(page).locator('.qty-badge')).toHaveText('2x')
    await selectTile(creature(page))
    await selectTile(alpha(page))
    await expect(navbar(page)).toHaveText(/All Selected \(3\)/)

    // One copy taken: the line stays, and so does its row.
    await creature(page).locator('.edit-btn-decrement').click()
    await expect(creature(page).locator('.qty-badge')).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(3\)/)
    await creature(page).locator('.edit-btn-decrement').click()
    await expect(creature(page)).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)

    // The card added again is a new line, not the one ticked.
    await addCardFromSearch(page, CREATURE.name, { finishStep: false })
    await expect(creature(page)).toHaveCount(1)
    await expect(creature(page)).toHaveAttribute('data-card-id', '-1')
    await expect(creature(page)).not.toHaveClass(/is-selected/)
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
  })
})

test.describe('Public deck editor — what the edits survive', () => {
  test('a language switch and a price-store switch keep the edits and the page', async ({
    page,
  }) => {
    await mockPublicSiteDeckForFilters(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'test-filter-deck', name: 'Test Filter Deck' })],
        priceSources: ['tcgplayer', 'cardmarket'],
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
      }),
    )
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
    await enterEditMode(page, '#/deck/test-filter-deck')
    const card = page.locator('.card-item').first()
    await card.hover()
    await card.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    // A remount of the page would drop this.
    await page.locator('.page-title').evaluate((el) => el.setAttribute('data-spec-marker', 'kept'))

    await pickLanguage(page, PSEUDO_LOCALE)
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await page.locator('#price-store').selectOption('cardmarket')
    await expect(page.locator('#price-store')).toHaveValue('cardmarket')

    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(page.locator('.page-title[data-spec-marker="kept"]')).toHaveCount(1)
  })
})
