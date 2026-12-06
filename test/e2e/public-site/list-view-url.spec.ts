import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import {
  FILTER_DECK_CARDS,
  makeCollectionSummary,
  makeDeckSummary,
  makeSiteIndex,
  mockPublicSiteCollection,
  mockPublicSiteCollectionForPriceSources,
  mockPublicSiteCollectionForSell,
  mockPublicSiteDeckForFilters,
  mockPublicSiteForQuickSwitch,
  mockPublicSiteForQuickSwitchWithPrimer,
} from '../helpers/mock-public-site'
import { filterRow, openFilterMenu } from '../helpers/filter-menu'
import {
  enterEditMode,
  expectVisibleCards,
  gotoList,
  groupSelect,
  leaveEditMode,
  openHeaderUtility,
  sortSelect,
  switchToListView,
} from '../helpers/list-ui'
import { failFirst } from '../helpers/fail-first'
import { fulfillJson } from '../helpers/fulfill'
import { afterFrames } from '../helpers/frames'
import { liveHash, setHashHandled, urlHash } from '../helpers/hash'

/**
 * A hash's query as a plain record, for comparing links whatever their key
 * order. The query is everything after the first `?`, as the router reads it.
 */
const queryOf = (hash: string): Record<string, string> => {
  const at = hash.indexOf('?')
  return Object.fromEntries(new URLSearchParams(at === -1 ? '' : hash.slice(at + 1)))
}

test.describe('List view shareable URL', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteDeckForFilters(page)
  })

  test('toolbar and filter changes that deviate from defaults are written to the URL', async ({
    page,
  }) => {
    await page.goto('#/deck/test-filter-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // A pristine view leaves the query string empty.
    expect(page.url()).not.toContain('?')

    await page.locator('[data-view="list"]').click()
    await groupSelect(page).selectOption('cmc')
    await sortSelect(page).selectOption('price')

    await openFilterMenu(page)
    await page.locator('#filter-name').fill('green')
    await page.getByRole('button', { name: 'Hide Lands' }).click()

    await expect.poll(() => queryOf(urlHash(page)).view).toBe('list')
    expect(queryOf(urlHash(page))).toMatchObject({
      view: 'list',
      group: 'cmc',
      sort: 'price',
      name: 'green',
      noLands: '1',
    })
  })

  test('returning a setting to its default removes its parameter from the URL', async ({
    page,
  }) => {
    await page.goto('#/deck/test-filter-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await groupSelect(page).selectOption('cmc')
    await expect.poll(() => page.url()).toContain('group=cmc')

    // Deck default group is 'type'; selecting it again clears the param.
    await groupSelect(page).selectOption('type')
    await expect.poll(() => urlHash(page)).not.toContain('group=')
  })

  test('deactivating a filter removes its parameter from the URL', async ({ page }) => {
    await page.goto('#/deck/test-filter-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await openFilterMenu(page)
    await page.getByRole('button', { name: 'Hide Lands' }).click()
    await expect.poll(() => page.url()).toContain('noLands=1')

    await page.getByRole('button', { name: 'Hide Lands' }).click()
    await expect.poll(() => urlHash(page)).not.toContain('noLands')
  })

  test('card size is captured in the URL and restored on load', async ({ page }) => {
    await page.goto('#/deck/test-filter-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // The size buttons (L/M/S) sit in the second .view-toggle group; pick Small.
    const smallButton = page.locator('.view-toggle').nth(1).getByRole('button', { name: 'S' })
    await smallButton.click()
    await expect.poll(() => page.url()).toContain('size=small')

    // Reloading the size=small URL re-reads it on a fresh page load.
    await page.reload()
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expect(
      page.locator('.view-toggle').nth(1).getByRole('button', { name: 'S' }),
    ).toHaveClass(/active/)
  })

  test('a shared URL restores group, sort, view, and filters on load', async ({ page }) => {
    await page.goto('#/deck/test-filter-deck?view=list&group=cmc&sort=price&noLands=1')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('cmc')
    await expect(sortSelect(page)).toHaveValue('price')

    // Hide Lands was active in the link: 'Test Forest' (the only land) is gone.
    await expectVisibleCards(
      page,
      FILTER_DECK_CARDS.filter((c) => c !== 'Test Forest'),
    )

    await openFilterMenu(page)
    await expect(page.getByRole('button', { name: 'Hide Lands' })).toHaveClass(/active/)
    await expect(page.locator('.filter-menu-badge')).toHaveText('1')
  })

  test('a shared URL restores multiple sort layers with per-layer direction', async ({ page }) => {
    // Primary sort by mana value ascending, secondary by price descending ('-' prefix);
    // group=none flattens every card into one list so the tie-break is observable.
    await page.goto('#/deck/test-filter-deck?view=list&group=none&sort=cmc,-price')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    const layers = page.locator('.toolbar-sort-layer')
    await expect(layers).toHaveCount(2)
    await expect(layers.nth(0).locator('select')).toHaveValue('cmc')
    await expect(layers.nth(1).locator('select')).toHaveValue('price')
    await expect(layers.nth(0).locator('.toolbar-sort-reverse')).not.toHaveClass(/active/)
    await expect(layers.nth(1).locator('.toolbar-sort-reverse')).toHaveClass(/active/)

    // The layers actually order the cards: mana value ascending puts Test Forest
    // (cmc 0) first, and the cmc-2 tie (White Knight $5 vs Boring Rock, no price)
    // is broken by the descending price layer, so White Knight precedes Boring Rock.
    const names = await page.locator('.list-name').allTextContents()
    expect(names[0]).toBe('Test Forest')
    expect(names.indexOf('White Knight')).toBeLessThan(names.indexOf('Boring Rock'))
  })

  test('an oracle tag selection is written to the URL and restored on load', async ({ page }) => {
    await page.goto('#/deck/test-filter-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await page.locator('[data-view="list"]').click()

    await openFilterMenu(page)
    await page.locator('#filter-oracle-tags').fill('removal ')
    await expect.poll(() => page.url()).toContain('otags=removal')

    // Reload the shared URL and confirm the tag filter is restored and applied.
    await page.reload()
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expectVisibleCards(page, ['Golgari Lord', 'White Knight'])
    await openFilterMenu(page)
    // The selected-tag chip shows the raw lowercase slug, never title-cased. The chip
    // span also holds its "×" remove button, so we assert on that button's accessible
    // name ("Remove <slug>") with a case-sensitive regex — this catches title-casing
    // without depending on the button glyph bleeding into the span's text content.
    await expect(page.getByRole('button', { name: /^Remove removal$/ })).toBeVisible()
  })

  test('malformed parameters are ignored and fall back to defaults', async ({ page }) => {
    await page.goto('#/deck/test-filter-deck?group=banana&sort=chaos&view=teleport')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // Defaults survive: binder view, group 'type', sort 'name'.
    await expect(page.locator('[data-view="binder"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('type')
    await expect(sortSelect(page)).toHaveValue('name')
  })

  test('the view set before editing is back after Done', async ({ page }) => {
    await gotoList(page, '#/deck/test-filter-deck')
    await groupSelect(page).selectOption('cmc')
    await expect.poll(() => urlHash(page)).toBe('#/deck/test-filter-deck?group=cmc')

    await enterEditMode(page)
    await leaveEditMode(page)
    await expect(groupSelect(page)).toHaveValue('cmc')
    expect(await liveHash(page)).toBe('#/deck/test-filter-deck?group=cmc')
  })

  test('a link to the list on screen without a view leaves the view, and the address shows it again', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/test-filter-deck?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)

    // The same list: an in-view navigation, so the page stays.
    await setHashHandled(page, '#/deck/test-filter-deck')
    await expect.poll(() => liveHash(page)).toBe('#/deck/test-filter-deck?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
  })

  test('a link to the list on screen with another view leaves the page alone and stays in the address bar', async ({
    page,
  }) => {
    await gotoList(page, '#/deck/test-filter-deck?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)

    // The same list, naming a view of its own: not applied, and not rewritten.
    await setHashHandled(page, '#/deck/test-filter-deck?group=cmc')
    // The router handled the arrival in its listener; a mirror write it caused
    // lands in the flush after it, within two frames.
    await afterFrames(page, 2)
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('type')
    expect(await liveHash(page)).toBe('#/deck/test-filter-deck?group=cmc')

    // The page's next change writes the page's own view over the link.
    await page.locator('[data-view="binder"]').click()
    await expect.poll(() => urlHash(page)).toBe('#/deck/test-filter-deck')
  })

  test('with a stranded filter, a name typed before another filter is clicked survives and commits', async ({
    page,
  }) => {
    // A deck offers no `sale` chip: the link's label filter is stranded, so the
    // filters in force are a copy rebuilt on every store write.
    await gotoList(page, '#/deck/test-filter-deck?view=list&labels=sale')
    await expectVisibleCards(page, FILTER_DECK_CARDS)
    await openFilterMenu(page)
    const name = page.locator('#filter-name')
    await name.fill('elf green')
    // Inside the name field's debounce window, by a click that does not blur it.
    await page
      .locator('.filter-menu-panel button', { hasText: 'Hide Lands' })
      .evaluate((button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await expect(name).toHaveValue('elf green')
    await expectVisibleCards(page, ['Green Elf'])
  })

  test("with a stranded filter, a refused mana value keeps its message through another filter's click", async ({
    page,
  }) => {
    await gotoList(page, '#/deck/test-filter-deck?view=list&labels=sale')
    await expectVisibleCards(page, FILTER_DECK_CARDS)
    await openFilterMenu(page)
    const field = page.locator('#filter-mana-value')
    const error = filterRow(page, 'filter-mana-value').locator('.filter-error')
    // Refused on the debounced commit: nothing reaches the filters.
    await field.fill('1.5')
    await expect(error).toHaveText('Mana value must be a non-negative integer')
    // A click that does not blur the field.
    await page
      .locator('.filter-menu-panel button', { hasText: 'Hide Lands' })
      .evaluate((button) => button.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await expect(
      page.locator('.filter-menu-panel button', { hasText: 'Hide Lands' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(error).toHaveText('Mana value must be a non-negative integer')
    await expect(field).toHaveValue('1.5')
  })

  test('a link left whole is not applied by a rebuild', async ({ page }) => {
    await gotoList(page, '#/deck/test-filter-deck?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await setHashHandled(page, '#/deck/test-filter-deck?group=cmc')

    // Done builds the read view again: from what the page showed, not the link.
    await enterEditMode(page)
    await leaveEditMode(page)
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('type')
    await expect.poll(() => liveHash(page)).toBe('#/deck/test-filter-deck?view=list')
  })
})

test.describe('List view shareable URL: what a page starts from', () => {
  test("a link's noExtras is ignored where the page has no extras", async ({ page }) => {
    await mockPublicSiteCollection(page)
    await mockPublicSiteDeckForFilters(page)
    // Both lists in one index, so the second is reached in the same document.
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'test-filter-deck', name: 'Test Filter Deck' })],
        collections: [makeCollectionSummary({ cardCount: 2 })],
      }),
    )
    await gotoList(page, '#/collection/test-collection?noExtras=1')
    // A collection has no extras and no Hide Extras toggle: nothing to count, nothing to keep.
    await expect.poll(() => urlHash(page)).toBe('#/collection/test-collection')
    await expect(page.locator('.filter-menu-badge')).toHaveCount(0)

    // A deck has the toggle: the same parameter is in force there, and stays.
    await page.evaluate(() => {
      window.location.hash = '#/deck/test-filter-deck?noExtras=1'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Test Filter Deck')
    await expect(page.locator('.filter-menu-badge')).toHaveText('1')
    // It stays through the next write of the view to the address.
    await switchToListView(page)
    await expect.poll(async () => queryOf(await liveHash(page)).view).toBe('list')
    expect(queryOf(await liveHash(page)).noExtras).toBe('1')
  })

  test("moving to another list of the same type applies that link's view", async ({ page }) => {
    await mockPublicSiteForQuickSwitch(page)
    await gotoList(page, '#/deck/azorius-control?group=cmc')
    await expect(groupSelect(page)).toHaveValue('cmc')

    await page.evaluate(() => {
      window.location.hash = '#/deck/mono-red-aggro?sort=price'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Mono Red Aggro')
    // The second deck's own default grouping, and the sort its link names.
    await expect(groupSelect(page)).toHaveValue('type')
    await expect(sortSelect(page)).toHaveValue('price')
  })
})

test.describe('List view shareable URL: the primer toggle', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteForQuickSwitchWithPrimer(page)
  })

  const readMore = (page: Page): Locator =>
    page.locator('.deck-primer').getByRole('button', { name: 'Read more' })
  const showLess = (page: Page): Locator =>
    page.locator('.deck-primer').getByRole('button', { name: 'Show less' })

  test("Show less in the editor leaves the read view's state for Done", async ({ page }) => {
    await gotoList(page, '#/deck/mono-red-aggro?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)

    await enterEditMode(page)
    await readMore(page).click()
    await expect(showLess(page)).toBeVisible()
    await page.locator('.deck-primer .primer-toc a', { hasText: 'Game plan' }).click()
    await expect.poll(() => urlHash(page)).toBe('#/deck/mono-red-aggro/primer/game-plan')
    await showLess(page).click()
    await expect(readMore(page)).toBeVisible()
    await leaveEditMode(page)

    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect.poll(() => queryOf(urlHash(page))).toEqual({ view: 'list' })
  })

  test('Read more on a link left whole does not apply the link on a rebuild', async ({ page }) => {
    await gotoList(page, '#/deck/mono-red-aggro?view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    // The same deck, naming a view of its own: left whole.
    await setHashHandled(page, '#/deck/mono-red-aggro?group=cmc')
    await afterFrames(page, 2)
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('type')

    await readMore(page).click()
    await expect(showLess(page)).toBeVisible()
    await enterEditMode(page)
    await leaveEditMode(page)

    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    await expect(groupSelect(page)).toHaveValue('type')
  })
})

test.describe('List view shareable URL: session state', () => {
  test('the store a link names is applied when the link is opened, and not again when the page is rebuilt', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket', 'cardkingdom'],
    })
    await failFirst(page, '**/collections/sell-binder.json')
    await page.goto('#/collection/sell-binder?prices=cardmarket')
    const failure = page.locator('main .load-failed')
    await expect(failure).toContainText('Failed to load data.')

    // The store the link names is in force while its list has failed to load.
    const picker = page.locator('#price-store')
    await openHeaderUtility(page, picker)
    await expect(picker).toHaveValue('cardmarket')

    // A pick made since survives the page being built again.
    await picker.selectOption('cardkingdom')
    await failure.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.card-item').first()).toBeVisible()
    await expect(picker).toHaveValue('cardkingdom')
  })

  test('pasting a link with a price store into the open app applies it', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket'],
    })
    await page.goto('#/collections')
    const picker = page.locator('#price-store')
    await openHeaderUtility(page, picker)
    await expect(picker).toHaveValue('tcgplayer')

    await page.evaluate(() => {
      window.location.hash = '#/collection/sell-binder?prices=cardmarket'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Sell Binder')
    await expect(picker).toHaveValue('cardmarket')
  })

  test('a grouping the page does not offer is ignored and leaves the link', async ({ page }) => {
    await mockPublicSiteCollectionForPriceSources(page)
    await gotoList(page, '#/collection/sell-binder?group=printing&view=list')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    // The collection's default grouping: its cards sit in one section.
    await expect(groupSelect(page)).toHaveValue('none')
    await expect.poll(() => urlHash(page)).toBe('#/collection/sell-binder?view=list')
  })

  test('sell mode turned off while editing stays off after Done', async ({ page }) => {
    await mockPublicSiteCollectionForSell(page)
    await gotoList(page, '#/collection/sell-binder?sell=1')
    const toggle = page.locator('.toolbar-sell-toggle')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')

    await enterEditMode(page)
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await leaveEditMode(page)
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => urlHash(page)).not.toContain('sell=')
  })

  test('a link to the list on screen that carries only a price store is applied and stays in the address', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket'],
    })
    await gotoList(page, '#/collection/sell-binder?view=list')
    const picker = page.locator('#price-store')
    await openHeaderUtility(page, picker)
    await expect(picker).toHaveValue('tcgplayer')

    await setHashHandled(page, '#/collection/sell-binder?prices=cardmarket')
    await expect(picker).toHaveValue('cardmarket')
    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    // The page writes its view back beside the link's store.
    await expect
      .poll(async () => queryOf(await liveHash(page)))
      .toEqual({ prices: 'cardmarket', view: 'list' })
  })

  test('a link to the list on screen that names a view and a store is left whole', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket'],
    })
    await gotoList(page, '#/collection/sell-binder')
    const picker = page.locator('#price-store')
    await openHeaderUtility(page, picker)
    await expect(picker).toHaveValue('tcgplayer')

    await setHashHandled(page, '#/collection/sell-binder?view=list&prices=cardmarket')
    // The router handled the arrival in its listener; what it wrote lands in
    // the flush after it, within two frames.
    await afterFrames(page, 2)
    await expect(picker).toHaveValue('tcgplayer')
    await expect(page.locator('[data-view="binder"]')).toHaveClass(/active/)
    expect(await liveHash(page)).toBe('#/collection/sell-binder?view=list&prices=cardmarket')

    // The page's next change writes its own view over the link: the store was
    // never applied, so the address carries none.
    await page.locator('[data-view="list"]').click()
    await expect.poll(() => urlHash(page)).toBe('#/collection/sell-binder?view=list')
    await expect(picker).toHaveValue('tcgplayer')
  })

  test('a link carrying only a price store followed in edit mode keeps the view after Done', async ({
    page,
  }) => {
    await mockPublicSiteCollectionForPriceSources(page, {
      priceSources: ['tcgplayer', 'cardmarket'],
    })
    await gotoList(page, '#/collection/sell-binder?view=list')
    await enterEditMode(page)
    await setHashHandled(page, '#/collection/sell-binder?prices=cardmarket')
    await leaveEditMode(page)

    await expect(page.locator('[data-view="list"]')).toHaveClass(/active/)
    const picker = page.locator('#price-store')
    await openHeaderUtility(page, picker)
    await expect(picker).toHaveValue('cardmarket')
  })
})
