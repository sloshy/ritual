import { test, expect } from '../helpers/test'
import { type Page } from '@playwright/test'
import { openFilterMenu } from '../helpers/filter-menu'
import { holdRoute } from '../helpers/hold'
import { afterFrames } from '../helpers/frames'
import { liveHash } from '../helpers/hash'
import { enterEditMode, removeCardTile, selectTile, sortSelect } from '../helpers/list-ui'
import { mockPublicSiteCombinedLists } from '../helpers/mock-public-site'

/**
 * The combined list view: from a single list, "Combine with list" opens a modal of
 * the other lists; picking some and pressing View opens a synthetic "Combined List"
 * that merges their cards under lowest-common-denominator rules (no card merging,
 * sections preserved, source-list grouping). Also covers the "All" switch, that
 * multi-select still works across the combined tiles, and the per-tile "Add to
 * Trade" hand-off to the trade board.
 */

/**
 * Navigate within the SPA by assigning the hash rather than `page.goto`, which
 * would reload the bundle and drop the module-level trade/selection signals this
 * file's tests depend on. Local to this spec for that reason — `helpers/list-ui.ts`
 * navigates with `page.goto`.
 */
async function navigateCombined(page: Page, query: string) {
  await page.evaluate((q) => {
    window.location.hash = `#/combined?${q}`
  }, query)
}

/** {@link navigateCombined}, then wait for the combined view's cards. */
async function gotoCombined(page: Page, query = 'lists=deck:cv-deck,collection:cv-box') {
  await navigateCombined(page, query)
  // The deck page the beforeEach opened already has `.card-item`s, so wait for
  // the combined view's own title first: otherwise the wait passes on the deck.
  await expect(page.locator('.page-title')).toHaveText('Combined List', { timeout: 15_000 })
  await page.waitForSelector('.card-item', { timeout: 15_000 })
}

test.describe('Combined list view', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCombinedLists(page)
    await page.goto('#/deck/cv-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
  })

  test('combines a deck and a collection, keeping cards unmerged and grouped by source', async ({
    page,
  }) => {
    // The combine button is present on the single-list view.
    const combineBtn = page.getByRole('button', { name: /Combine with list/ })
    await expect(combineBtn).toBeVisible()
    await combineBtn.click()

    // The modal lists the *other* list (the collection), not the deck we're on.
    const modal = page.locator('.combine-modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.combine-modal-subtitle')).toContainText('CV Deck')
    const rows = modal.locator('.combine-modal-row')
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('CV Box')
    await expect(rows.first()).toContainText('Collections')
    await expect(rows.first()).toContainText('1 card')

    // Pick the collection and view the combination.
    await rows.first().locator('input[type="checkbox"]').check()
    await modal.getByRole('button', { name: 'View' }).click()

    // URL encodes the current list first, then the picked one.
    await expect(page).toHaveURL(/#\/combined\?lists=deck:cv-deck,collection:cv-box/)

    // Header: synthetic title, combined copy count (1 + 2 + 1 = 4), and the source list.
    await expect(page.locator('.page-title')).toHaveText('Combined List')
    await expect(page.locator('.page-stats')).toContainText('4 cards')
    await expect(page.locator('.combined-sources')).toContainText('CV Deck')
    await expect(page.locator('.combined-sources')).toContainText('CV Box')

    // Lowest-common-denominator: the two Sol Ring copies are NOT merged across lists,
    // so there are three tiles total (Bolt, deck Sol Ring ×2, collection Sol Ring).
    await expect(page.locator('.card-item')).toHaveCount(3)

    // Default grouping is by source list: one section per combined list.
    const sectionLabels = page.locator('.card-sections .section-divider h2')
    await expect(sectionLabels).toHaveCount(2)
    await expect(sectionLabels.nth(0)).toHaveText('CV Deck')
    await expect(sectionLabels.nth(1)).toHaveText('CV Box')
  })

  test('the combine modal closes on Escape', async ({ page }) => {
    await page.getByRole('button', { name: /Combine with list/ }).click()
    const modal = page.locator('.combine-modal')
    await expect(modal).toBeVisible()

    await page.keyboard.press('Escape')
    // The modal is a native <dialog> that stays mounted; closing hides it.
    await expect(modal).not.toBeVisible()
  })

  test('the All switch views every list and labels it accordingly', async ({ page }) => {
    await page.getByRole('button', { name: /Combine with list/ }).click()
    const modal = page.locator('.combine-modal')
    await modal.locator('.combine-modal-all input[type="checkbox"]').check()
    // With All on, the per-list checkboxes are disabled.
    await expect(modal.locator('.combine-modal-row input[type="checkbox"]').first()).toBeDisabled()
    await modal.getByRole('button', { name: 'View' }).click()

    await expect(page).toHaveURL(/#\/combined\?all$/)
    await expect(page.locator('.page-title')).toHaveText('All Cards')
    await expect(page.locator('.combined-sources')).toHaveText('Viewing all cards from all lists')
    // Deck (3 copies across 2 tiles) + collection (1) = 4 copies, 3 tiles.
    await expect(page.locator('.page-stats')).toContainText('4 cards')
    await expect(page.locator('.card-item')).toHaveCount(3)
  })

  test('the navbar "All" button views every list and stays highlighted', async ({ page }) => {
    const allLink = page.getByRole('link', { name: 'All', exact: true })
    await expect(allLink).toHaveClass(/site-nav-link-inactive/)
    await allLink.click()

    await expect(page).toHaveURL(/#\/combined\?all$/)
    await expect(page.locator('.combined-sources')).toHaveText('Viewing all cards from all lists')
    // On the all-lists view, the "All" link is lit and the others are not.
    await expect(allLink).toHaveClass(/site-nav-link-active/)
    await expect(page.getByRole('link', { name: 'Decks', exact: true })).toHaveClass(
      /site-nav-link-inactive/,
    )
  })

  test('the source-list names link back to each individual list', async ({ page }) => {
    await gotoCombined(page)

    const sources = page.locator('.combined-source-name')
    await expect(sources).toHaveCount(2)
    await expect(sources.nth(0)).toHaveAttribute('href', '#/deck/cv-deck')
    await expect(sources.nth(1)).toHaveAttribute('href', '#/collection/cv-box')

    // Clicking a source name navigates to that list.
    await sources.nth(1).click()
    await expect(page).toHaveURL(/#\/collection\/cv-box$/)
    await expect(page.locator('.page-title')).toHaveText('CV Box')
  })

  test('the index "View all decks" button opens the all-decks combined view', async ({ page }) => {
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    const viewAll = page.getByRole('link', { name: 'View all decks' })
    await expect(viewAll).toBeVisible()
    await viewAll.click()

    await expect(page).toHaveURL(/#\/combined\?all=deck$/)
    await expect(page.locator('.page-title')).toHaveText('All Decks')
    await expect(page.locator('.combined-sources')).toHaveText('Viewing all decks')
    // Only the deck's cards appear (the CV Box collection is excluded): Bolt + Sol
    // Ring ×2 = 2 tiles, 3 copies. The "Decks" navbar link stays lit for this view.
    await expect(page.locator('.page-stats')).toContainText('3 cards')
    await expect(page.locator('.card-item')).toHaveCount(2)
    await expect(page.locator('.card-sections')).not.toContainText('CV Box')
    await expect(page.getByRole('link', { name: 'Decks', exact: true })).toHaveClass(
      /site-nav-link-active/,
    )
  })

  test('the label chips follow a change of the combined list set', async ({ page }) => {
    // A deck-only view offers only what a deck can carry (`proxy`) plus the
    // unlabeled chip; adding the collection widens the row to the whole
    // vocabulary. The route stays `#/combined`, so the view is *not* remounted
    // — the chips have to follow the new list set reactively. The filter panel
    // renders only while open, so the second assertion seeing chips at all is
    // itself the proof that nothing was torn down and rebuilt.
    await gotoCombined(page, 'lists=deck:cv-deck')
    const panel = await openFilterMenu(page)
    const labelChips = panel.getByRole('group', { name: 'Label filter' }).getByRole('button')
    await expect(labelChips).toHaveText(['Proxy', 'Unlabeled'])
    // The deck carries no tags, so the Tags row is withheld as on any untagged list.
    await expect(page.locator('#filter-card-tags')).toHaveCount(0)

    await gotoCombined(page, 'lists=deck:cv-deck,collection:cv-box')
    await expect(labelChips).toHaveText(['For sale', 'For trade', 'To keep', 'Proxy', 'Unlabeled'])
    // A tag is a copy property with one vocabulary, so the combined view offers
    // the Tags row once a tagged card joins it — unlike categories, which are
    // per-list and never appear here.
    await expect(page.locator('#filter-card-tags')).toHaveCount(1)
    await expect(page.locator('#filter-categories')).toHaveCount(0)
  })

  test('cards in the combined view are multi-selectable', async ({ page }) => {
    await gotoCombined(page)

    await page
      .locator('.card-item')
      .first()
      .locator('.card-binder')
      .click({ modifiers: ['ControlOrMeta'] })

    await expect(page.locator('.toolbar .selection-menu-btn')).toHaveText(/Selected \(1\)/)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)
  })

  test('a card selected on its list page is selected in the combined view', async ({ page }) => {
    const bolt = page.locator('.card-item[data-name="lightning bolt"]')
    await selectTile(bolt)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    await gotoCombined(page)
    await expect(bolt).toHaveClass(/is-selected/)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // Ticking it there lets the one line go, rather than holding it a second time.
    await selectTile(bolt)
    await expect(bolt).not.toHaveClass(/is-selected/)
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
  })

  test('a selection made before an earlier card was removed is that card in the combined view', async ({
    page,
  }) => {
    await enterEditMode(page)
    const ring = page.locator('.card-item[data-name="sol ring"]')
    await selectTile(ring)
    // Lightning Bolt is the deck's first line: Sol Ring takes its place.
    await removeCardTile(page.locator('.card-item[data-name="lightning bolt"]'))
    await expect(page.locator('.card-item')).toHaveCount(1)

    await gotoCombined(page)
    const selected = page.locator('.card-item.is-selected')
    await expect(selected).toHaveCount(1)
    await expect(selected).toHaveAttribute('data-name', 'sol ring')
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(2\)/)
  })

  test('the per-tile "+" adds a combined-view card to the trade', async ({ page }) => {
    await gotoCombined(page)

    // Grouped by source: the CV Box section is last and holds the collection's
    // single Sol Ring. The deck holds the *same* printing, so every later
    // assertion names the source rather than the card.
    const ring = page.locator('.card-item').last()
    await expect(ring).toContainText('Sol Ring')
    // The corner bookmark only takes pointer events while the tile is hovered.
    await ring.locator('.card-binder').hover()
    await ring.locator('.card-trade-btn').click()

    // The single-card add toasts the card's name, not a copy count.
    await expect(page.locator('.trade-add-toast')).toContainText('Sol Ring')
    // The "+" disables once the collection's single copy is committed...
    await expect(ring.locator('.card-trade-btn')).toBeDisabled()
    // ...while the deck's two copies of the same card stay addable.
    const deckRing = page.locator('.card-item').nth(1)
    await expect(deckRing).toContainText('Sol Ring')
    await expect(deckRing.locator('.card-trade-btn')).toBeEnabled()

    // Adding from a tile neither requires nor creates a selection, and does not
    // open the card modal behind the button.
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
    await expect(page.locator('.card-modal')).toBeHidden()

    await page.evaluate(() => {
      window.location.hash = '#/trade'
    })
    const row = page.locator('.trade-col[data-side="left"] .trade-row')
    await expect(row).toHaveCount(1)
    await expect(row.locator('.trade-row-name-text')).toContainText('Sol Ring')
    // The collection's copy, not the deck's — and the printing renders uppercase.
    await expect(row.locator('.src-tag').first()).toHaveText('Collection')
    await expect(row.locator('.trade-row-name-meta')).toContainText('C19:221')
  })

  test('a list that fails to load is reported beside the cards of the lists that did', async ({
    page,
  }) => {
    await page.route('**/collections/cv-box.json', (route) =>
      route.fulfill({ status: 404, body: 'missing' }),
    )
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')

    await expect(page.locator('.page-title')).toHaveText('Combined List')
    await expect(page.locator('.error-container')).toHaveText('Failed to load one or more lists.')
    // The deck's two tiles render; the collection's Sol Ring is missing.
    await expect(page.locator('.card-item')).toHaveCount(2)
    // The header still names every selected list.
    await expect(page.locator('.combined-source-name')).toHaveText(['CV Deck', 'CV Box'])
  })

  test('when every list fails, the view says so and Try again loads it', async ({ page }) => {
    let failing = true
    for (const url of ['**/decks/cv-deck.json', '**/collections/cv-box.json']) {
      await page.route(url, (route) =>
        failing ? route.fulfill({ status: 404, body: 'missing' }) : route.fallback(),
      )
    }
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')

    const failure = page.locator('.load-failed')
    await expect(failure).toBeVisible()
    await expect(page.locator('.error-container')).toHaveCount(0)

    failing = false
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.load-failed')).toHaveCount(0)
  })

  test("a superseded selection's answer is dropped", async ({ page }) => {
    const held = await holdRoute(page, '**/collections/cv-box.json')
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')
    await held.arrived
    await navigateCombined(page, 'lists=deck:cv-deck')
    held.release()

    await expect(page.locator('.card-item')).toHaveCount(2)
    await expect(page.locator('.combined-source-name')).toHaveText(['CV Deck'])
    await expect(page.locator('.error-container')).toHaveCount(0)
    await expect(page.locator('.load-failed')).toHaveCount(0)
  })

  test('an empty selection shows the empty view at once', async ({ page }) => {
    await navigateCombined(page, 'lists=')

    await expect(page.locator('.page-title')).toHaveText('Combined List')
    await expect(page.locator('.combined-empty')).toHaveText('No cards to show.')
    await expect(page.locator('.loading-spinner')).toHaveCount(0)
  })

  test('the card modal closes when the selection changes', async ({ page }) => {
    await gotoCombined(page, 'lists=deck:cv-deck')
    await page.locator('.card-item').first().locator('.card-binder').click()
    await expect(page.locator('.card-modal')).toBeVisible()

    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.card-modal')).toBeHidden()
  })

  test('the title and toolbar appear with the cards, not above a spinner', async ({ page }) => {
    const held = await holdRoute(page, '**/collections/cv-box.json')
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')
    await held.arrived

    await expect(page.locator('.loading-spinner')).toBeVisible()
    await expect(page.locator('.page-title')).toBeHidden()
    await expect(page.locator('.toolbar')).toBeHidden()

    held.release()
    await expect(page.locator('.page-title')).toHaveText('Combined List')
    await expect(page.locator('.toolbar')).toBeVisible()
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.loading-spinner')).toHaveCount(0)
  })

  test('a new selection loads behind the spinner and keeps the view state', async ({ page }) => {
    await gotoCombined(page, 'lists=deck:cv-deck')
    await sortSelect(page).selectOption('price')
    await expect.poll(() => page.url()).toContain('sort=price')

    const held = await holdRoute(page, '**/collections/cv-box.json')
    // The new hash carries no view state: a remounted view would start again
    // from the defaults.
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box')
    await held.arrived
    await expect(page.locator('.loading-spinner')).toBeVisible()
    // The live view stays attached behind the spinner, hidden.
    await expect(page.locator('.page-title')).toBeHidden()

    held.release()
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.loading-spinner')).toHaveCount(0)
    await expect(sortSelect(page)).toHaveValue('price')
  })

  test('a new selection whose link names its own view keeps that link in the address bar', async ({
    page,
  }) => {
    await gotoCombined(page, 'lists=deck:cv-deck')
    await sortSelect(page).selectOption('price')
    await expect.poll(() => liveHash(page)).toContain('sort=price')

    const held = await holdRoute(page, '**/collections/cv-box.json')
    await navigateCombined(page, 'lists=deck:cv-deck,collection:cv-box&view=list')
    await held.arrived
    held.release()
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.loading-spinner')).toHaveCount(0)
    // The view carries over, as for a link that names none.
    await expect(sortSelect(page)).toHaveValue('price')
    // A mirror write lands in the flush that showed the cards: two frames on, none has.
    await afterFrames(page, 2)
    expect(await liveHash(page)).toBe('#/combined?lists=deck:cv-deck,collection:cv-box&view=list')
  })
})
