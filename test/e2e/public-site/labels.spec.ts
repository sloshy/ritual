import { test, expect } from '../helpers/test'
import { urlHash } from '../helpers/hash'
import { type Page } from '@playwright/test'
import {
  mockPublicSiteCollectionsForLabels,
  mockPublicSiteForTrade,
  mockPublicSiteKeepBinder,
  mockPublicSiteProxyDeck,
} from '../helpers/mock-public-site'
import { openFilterMenu } from '../helpers/filter-menu'
import { addToLeft } from '../helpers/trade-page'
import { expectVisibleCards, switchToListView } from '../helpers/list-ui'

/**
 * Card labels on the public site: the Labels filter chips, tile badges, the
 * collections-index "View all..." dropdown, the trade keep-guard (one-time
 * confirm dialog + KEEP tag), and the deck side of the vocabulary — a deck
 * carries `proxy` alone, and a proxy carries no price.
 */

async function gotoLabelBinderListView(page: Page): Promise<void> {
  await page.goto('#/collection/label-binder')
  await switchToListView(page)
}

type HashParts = { path: string; all: string | null; labels: string | null }

/**
 * The route and list-view params of the current hash. Compared field-by-field
 * rather than as a raw query string: once the combined view mounts,
 * `useListViewUrlSync` rewrites the hash through `URLSearchParams.toString()`,
 * which percent-encodes the comma in `labels=sale,trade`.
 */
function hashParts(page: Page): HashParts {
  const [path = '', query = ''] = urlHash(page).split('?')
  const params = new URLSearchParams(query)
  return { path, all: params.get('all'), labels: params.get('labels') }
}

test.describe('Labels filter', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionsForLabels(page)
    await gotoLabelBinderListView(page)
  })

  test('chips filter with OR semantics and keep/none exclusivity', async ({ page }) => {
    const panel = await openFilterMenu(page)
    const chips = panel.getByRole('group', { name: 'Label filter' })

    await chips.getByRole('button', { name: 'To keep' }).click()
    await expectVisibleCards(page, ['Keep Card'])

    // Picking a combinable chip drops the exclusive keep selection.
    await chips.getByRole('button', { name: 'For sale' }).click()
    await expect(chips.getByRole('button', { name: 'To keep' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expectVisibleCards(page, ['Sale Card'])

    // sale + trade is an OR. (The full selection-rule table — unlabeled,
    // singleton replacement, badge counting — is pinned at the unit layer.)
    await chips.getByRole('button', { name: 'For trade' }).click()
    await expectVisibleCards(page, ['Sale Card', 'Trade Card'])
  })

  test('the labels selection round-trips through the URL', async ({ page }) => {
    const panel = await openFilterMenu(page)
    const chips = panel.getByRole('group', { name: 'Label filter' })
    await chips.getByRole('button', { name: 'For sale' }).click()
    await chips.getByRole('button', { name: 'For trade' }).click()

    await expect.poll(() => hashParts(page).labels).toBe('sale,trade')

    // Loading a labels URL restores the chips and the filtered view. The
    // reload matters: a same-document hash change would not re-apply params.
    // (Rejecting an illegal combination is pinned at the unit layer.)
    await page.goto('#/collection/label-binder?view=list&labels=keep')
    await page.reload()
    await page.waitForSelector('.card-list', { timeout: 10_000 })
    await expectVisibleCards(page, ['Keep Card'])
  })
})

test.describe('Label badges', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionsForLabels(page)
  })

  test('overrides badge on list pages; inherited defaults stay ambient', async ({ page }) => {
    await gotoLabelBinderListView(page)
    await expect(
      page.locator('.card-list', { hasText: 'Keep Card' }).locator('.card-label-badge.label-keep'),
    ).toHaveText('keep')

    // Sale Binder: the list default labels every card sale+trade, but only the
    // keep *override* stands out with a badge. Reload so the new page boots
    // fresh — a same-document hash change would leave the old toolbar
    // satisfying the waits below before the remount resets the view mode.
    await page.goto('#/collection/sale-binder')
    await page.reload()
    await switchToListView(page)
    await expect(
      page.locator('.card-list', { hasText: 'Keeper' }).locator('.card-label-badge.label-keep'),
    ).toBeVisible()
    await expect(
      page.locator('.card-list', { hasText: 'Default Card' }).locator('.card-label-badge'),
    ).toHaveCount(0)
  })

  test('the list default still drives filtering on its page', async ({ page }) => {
    await page.goto('#/collection/sale-binder?view=list&labels=sale')
    await page.waitForSelector('.card-list', { timeout: 10_000 })
    // Default Card inherits sale+trade; Keeper's override displaces both, and
    // Trade Only's `[no-sale]` takes the inherited sale away.
    await expectVisibleCards(page, ['Default Card'])
  })

  test('a negation badges as "Not for sale" and keeps the rest of the default', async ({
    page,
  }) => {
    await page.goto('#/collection/sale-binder?view=list&labels=trade')
    await page.waitForSelector('.card-list', { timeout: 10_000 })
    // `[no-sale]` under `sale, trade` is still for trade.
    await expectVisibleCards(page, ['Default Card', 'Trade Only'])
    await expect(
      page
        .locator('.card-list', { hasText: 'Trade Only' })
        .locator('.card-label-badge.label-negated'),
    ).toHaveText('Not for sale')
  })
})

test.describe('Collections index "View all..." dropdown', () => {
  test.beforeEach(async ({ page }) => {
    await mockPublicSiteCollectionsForLabels(page)
    await page.goto('#/collections')
    await page.getByRole('button', { name: 'View all...' }).click()
  })

  test('offers the unfiltered view first, then one per label query', async ({ page }) => {
    await expect(page.getByRole('menuitem')).toHaveText([
      'View all collections',
      'View all for sale',
      'View all for trade',
      'View all for sale or trade',
      'View all to keep',
      'View all proxies',
    ])
  })

  // Both destination tests assert the hash *before* switching to list view:
  // that click writes `view=list` back through the same URL-sync effect.
  test('opens the combined all-collections view pre-filtered', async ({ page }) => {
    await page.getByRole('menuitem', { name: 'View all for sale or trade' }).click()

    await expect
      .poll(() => hashParts(page))
      .toEqual({ path: '#/combined', all: 'collection', labels: 'sale,trade' })

    await switchToListView(page)
    // Effective labels across both collections: overrides from Label Binder,
    // the sale+trade default from Sale Binder — keeps and unlabeled filtered out.
    // Trade Only's `[no-sale]` leaves it for trade, so it qualifies too.
    await expectVisibleCards(page, ['Sale Card', 'Trade Card', 'Default Card', 'Trade Only'])
  })

  test('the unfiltered entry opens the combined view with no labels filter', async ({ page }) => {
    await page.getByRole('menuitem', { name: 'View all collections' }).click()

    await expect
      .poll(() => hashParts(page))
      .toEqual({ path: '#/combined', all: 'collection', labels: null })

    await switchToListView(page)
    await expectVisibleCards(page, [
      'Sale Card',
      'Trade Card',
      'Keep Card',
      'Plain Card',
      'Default Card',
      'Keeper',
      'Trade Only',
    ])
  })
})

test.describe('Trade keep-guard', () => {
  const dialog = (page: Page) => page.locator('.modal-panel', { hasText: 'is marked "To keep"' })

  test.beforeEach(async ({ page }) => {
    await mockPublicSiteForTrade(page)
    await page.goto('#/trade')
    await page.waitForSelector('.trade-col[data-side="left"]', { timeout: 15_000 })
  })

  test('first add confirms; cancel does not acknowledge; confirm never asks again', async ({
    page,
  }) => {
    await addToLeft(page, 'Guarded Gem')
    await expect(dialog(page)).toBeVisible()

    // Cancel: nothing added, and the reminder returns on the next attempt.
    await dialog(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.trade-row')).toHaveCount(0)

    await addToLeft(page, 'Guarded Gem')
    await expect(dialog(page)).toBeVisible()
    await dialog(page).getByRole('button', { name: 'Add anyway' }).click()

    const row = page.locator('.trade-row', { hasText: 'Guarded Gem' })
    await expect(row).toHaveCount(1)
    await expect(row.locator('.label-keep-tag')).toHaveText('Keep')

    // Acknowledged: an unlabeled card never prompted, and the keep card
    // doesn't either now (its row just increments/caps silently).
    await addToLeft(page, 'Sol Ring')
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator('.trade-row', { hasText: 'Sol Ring' })).toHaveCount(1)
  })

  test('a stored acknowledgement suppresses the dialog from the start', async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('ritual:site:keep-trade-ack', '1'))
    await addToLeft(page, 'Guarded Gem')
    await expect(dialog(page)).toHaveCount(0)
    const row = page.locator('.trade-row', { hasText: 'Guarded Gem' })
    await expect(row).toHaveCount(1)
    // The badge is informational and never suppressed.
    await expect(row.locator('.label-keep-tag')).toBeVisible()
  })

  test('decoding a shared trade URL shows the KEEP tag without any dialog', async ({ page }) => {
    // Reload so the trade page boots fresh with the params (a same-document
    // hash change would not re-run the decode).
    await page.goto('#/trade?leftSideColIds=Trade%20Collection:6')
    await page.reload()
    const row = page.locator('.trade-row', { hasText: 'Guarded Gem' })
    await expect(row).toHaveCount(1)
    await expect(row.locator('.label-keep-tag')).toBeVisible()
    await expect(dialog(page)).toHaveCount(0)
  })
})

test.describe('Trade keep-guard, two adds in one frame', () => {
  const dialog = (page: Page) => page.locator('.modal-panel', { hasText: 'is marked "To keep"' })

  test.beforeEach(async ({ page }) => {
    await mockPublicSiteKeepBinder(page)
    await page.goto('#/collection/keep-binder')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
  })

  test('two keep cards added with no task between the clicks raise one confirmation, for the first', async ({
    page,
  }) => {
    // Both "+ Trade" clicks in one task: the second runs before the first
    // request can have flushed, so only the host's own bookkeeping can see it.
    await page.evaluate(() => {
      const buttons = document.querySelectorAll<HTMLButtonElement>('.card-item .card-trade-btn')
      if (buttons.length !== 2) throw new Error(`expected 2 trade buttons, saw ${buttons.length}`)
      for (const button of buttons) button.click()
    })
    await expect(dialog(page)).toHaveCount(1)
    await expect(dialog(page)).toContainText('Keep One')
    await dialog(page).getByRole('button', { name: 'Add anyway' }).click()
    await expect(dialog(page)).toHaveCount(0)

    // In-app navigation keeps the trade board's state.
    await page.evaluate(() => {
      window.location.hash = '#/trade'
    })
    const rows = page.locator('.trade-col[data-side="left"] .trade-row')
    await expect(rows).toHaveCount(1)
    await expect(rows).toContainText('Keep One')
    await expect(dialog(page)).toHaveCount(0)
  })
})

test.describe('Deck proxies', () => {
  /** The `data-name` of every rendered tile, sorted. */
  async function visibleTiles(page: Page): Promise<string[]> {
    return (
      await page
        .locator('.card-item')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-name') ?? ''))
    ).sort()
  }

  test.beforeEach(async ({ page }) => {
    await mockPublicSiteProxyDeck(page)
    await page.goto('#/deck/proxy-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
  })

  test('a [proxy] line badges its tile and drops out of the deck total', async ({ page }) => {
    await expect(
      page.locator('.card-item[data-name="proxy bolt"] .card-label-badge.label-proxy'),
    ).toHaveText('proxy')
    await expect(page.locator('.card-item[data-name="real ring"] .card-label-badge')).toHaveCount(0)

    // All three printings price at $10; only the real one is a card, so the
    // total is $10 rather than $30 — the priceless zero is applied client-side,
    // not read back off the Scryfall payload the page was seeded with.
    await expect(page.locator('.page-stats')).toContainText('Total: $10.00')

    // And the tiles agree with the total: a copy that carries no price by rule
    // names the rule where its price would be, rather than showing the retail
    // figure its printing still carries (or a $0.00 that would read as one).
    await expect(page.locator('.card-item[data-name="real ring"] .card-label-price')).toHaveText(
      '$10.00',
    )
    await expect(page.locator('.card-item[data-name="plain proxy"] .card-label-price')).toHaveText(
      'PROXY',
    )
    // Proxy *and* custom art: custom art wins the marker.
    await expect(page.locator('.card-item[data-name="proxy bolt"] .card-label-price')).toHaveText(
      'CUSTOM',
    )
  })

  test('the filter row offers proxy and unlabeled only, and both chips filter', async ({
    page,
  }) => {
    const panel = await openFilterMenu(page)
    const chips = panel.getByRole('group', { name: 'Label filter' })
    // A deck cannot carry sale/trade/keep, so those chips are not offered.
    await expect(chips.getByRole('button')).toHaveText(['Proxy', 'Unlabeled'])

    await chips.getByRole('button', { name: 'Proxy' }).click()
    await expect.poll(() => visibleTiles(page)).toEqual(['plain proxy', 'proxy bolt'])

    // Proxy and Unlabeled are mutually exclusive, so this replaces the selection.
    await chips.getByRole('button', { name: 'Unlabeled' }).click()
    await expect.poll(() => visibleTiles(page)).toEqual(['real ring'])
  })
})
