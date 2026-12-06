import { test, expect } from '../helpers/test'
import { urlHash } from '../helpers/hash'
import { type Page } from '@playwright/test'
import type { DeckDetail, SiteIndex } from '../../../src/list/site-data'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { failFirst } from '../helpers/fail-first'
import { holdFrames, releaseFrames } from '../helpers/frames'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import { makeMockScryfallCard, withImage } from '../helpers/mock-cards'
import {
  makeCollectionDetail,
  makeCollectionSummary,
  makeDeckSummary,
  makeSiteIndex,
  mockPublicSiteCollectionForSell,
  mockPublicSiteForTrade,
} from '../helpers/mock-public-site'
import { addCardFromSearch, disableSearchDebounce } from '../helpers/search-modal'
import {
  enterEditMode,
  gotoList,
  groupSelect,
  openFindPrintings,
  openEditCategories,
  openHeaderUtility,
  selectTile,
  switchToListView,
} from '../helpers/list-ui'

/**
 * The hosted public site: when index.json carries an `apiBaseUrl`, list data is
 * fetched live, the editor's card search goes through the backend's cache-backed
 * term matching (no Scryfall, no source note), prices refresh through the batch
 * endpoint, and a dead remote backend degrades the whole app to the baked data.
 */

const CREATURE = withImage(
  makeMockScryfallCard({
    id: 'creature-id',
    name: 'Test Creature',
    cmc: 2,
    type_line: 'Creature — Human',
    mana_cost: '{1}{W}',
    prices: { usd: '1.00' },
    collector_number: '1',
  }),
)

/**
 * A card the shared mocks' lists do not hold: the trade tests reach it only
 * through the backend's card cache, and the Quick Switch test puts it in a list
 * the live index gains.
 */
const MANA_VAULT = withImage(
  makeMockScryfallCard({
    id: 'mana-vault-id',
    name: 'Mana Vault',
    cmc: 1,
    type_line: 'Artifact',
    prices: { usd: '40.00' },
    set: 'vma',
    set_name: 'Vintage Masters',
    collector_number: '292',
  }),
)

const TRENCHES = withImage(
  makeMockScryfallCard({
    id: 'trenches-id',
    name: 'In the Trenches',
    cmc: 3,
    type_line: 'Enchantment',
    prices: { usd: '0.50' },
    collector_number: '2',
  }),
)

/** A deck named `name` holding one copy of `card`. */
function deckDetail(name: string, card: ScryfallCard): DeckDetail {
  return {
    deck: {
      name,
      sections: [{ name: 'Main', cards: [{ quantity: 1, name: card.name }] }],
    },
    cards: { [card.name]: card },
    printings: { [card.name]: [card] },
    symbolMap: {},
    useScryfallImgUrls: false,
  }
}

function hostedDeckDetail(): DeckDetail {
  return deckDetail('Hosted Deck', CREATURE)
}

const HOSTED_INDEX = makeSiteIndex({
  decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Hosted Deck' })],
  // Same-origin marker, as `ritual serve --api` emits it.
  apiBaseUrl: '',
})

async function mockHostedDeck(page: Page): Promise<void> {
  await fulfillJson(page, '**/index.json', HOSTED_INDEX)
  await fulfillJson(page, '**/decks/hosted-deck.json', hostedDeckDetail())
}

/** A split deployment: the baked index names `https://api.test`, which serves a live one. */
const REMOTE_INDEX = makeSiteIndex({
  decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Baked Deck' })],
  apiBaseUrl: 'https://api.test',
})

const LIVE_REMOTE_INDEX = makeSiteIndex({
  decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Live Deck' })],
  apiBaseUrl: 'https://api.test',
  // A store the baked index does not offer.
  priceSources: ['tcgplayer', 'cardmarket'],
})

/** {@link REMOTE_INDEX} baked, {@link LIVE_REMOTE_INDEX} live, the deck served by both. */
async function mockRemoteSite(page: Page): Promise<void> {
  // Both the baked (relative) and live (https://api.test) index.json match.
  await fulfillJson(page, '**/index.json', (route) =>
    route.request().url().startsWith('https://api.test') ? LIVE_REMOTE_INDEX : REMOTE_INDEX,
  )
  await fulfillJson(page, '**/decks/hosted-deck.json', hostedDeckDetail())
}

/** Switches the live index between {@link HOSTED_INDEX} and the grown one. */
type IndexToggle = (gained: boolean) => void

/** Serve {@link HOSTED_INDEX} until the returned toggle says the index gained the lists of `grown`. */
async function mockGrowingIndex(page: Page, grown: SiteIndex): Promise<IndexToggle> {
  let gained = false
  await fulfillJson(page, '**/index.json', () => (gained ? grown : HOSTED_INDEX))
  return (next) => {
    gained = next
  }
}

/** Return to the tab, which re-asks the live index, and wait for its answer. */
async function reaskIndex(page: Page): Promise<void> {
  const response = page.waitForResponse((r) => r.url().endsWith('/index.json'))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await (await response).finished()
}

/** Collect every request the page makes to Scryfall — the hosted mode must make none. */
function collectScryfallRequests(page: Page): string[] {
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('api.scryfall.com')) requests.push(request.url())
  })
  return requests
}

test.describe('Hosted public site', () => {
  test('add-card search uses the backend term matching without a Scryfall note', async ({
    page,
  }) => {
    await disableSearchDebounce(page)
    await mockHostedDeck(page)
    const scryfallRequests = collectScryfallRequests(page)

    await fulfillJson(page, '**/api/autocomplete*', (route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? ''
      // The backend's term matching finds "In the Trenches" for "in tre" —
      // Scryfall's contiguous matching never would.
      return { success: true, names: q === 'in tre' ? ['In the Trenches'] : [] }
    })
    await fulfillJson(page, '**/api/card-printings*', { success: true, printings: [TRENCHES] })

    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator('.site-live-badge')).toHaveText('Live')

    await enterEditMode(page)
    await page.locator('.btn-add').click()
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })

    // No Scryfall disclosure in hosted mode — the semantics match the admin editor.
    await expect(page.locator('.search-source-note')).toHaveCount(0)

    await searchInput.fill('in tre')
    const result = page.locator('.search-result-item', { hasText: 'In the Trenches' })
    await expect(result).toBeVisible({ timeout: 5_000 })

    // Selecting it advances to the printing step, served from the API too.
    await result.click()
    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing', {
      timeout: 5_000,
    })

    expect(scryfallRequests).toEqual([])
  })

  test('list data is refetched from the backend on navigation', async ({ page }) => {
    await fulfillJson(page, '**/index.json', HOSTED_INDEX)
    let visits = 0
    await fulfillJson(page, '**/decks/hosted-deck.json', () => {
      visits += 1
      const detail = hostedDeckDetail()
      if (visits > 1) {
        // Simulates an admin/CLI edit landing between visits: no rebuild, the
        // next fetch simply serves the new contents.
        detail.deck.sections[0]!.cards.push({ quantity: 1, name: 'In the Trenches' })
        detail.cards['In the Trenches'] = TRENCHES
        detail.printings['In the Trenches'] = [TRENCHES]
      }
      return detail
    })

    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator('.card-item')).toHaveCount(1)

    // Leave and return in-SPA (hash navigation preserves module state).
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(page.locator('.deck-cover')).toBeVisible()
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })

    await expect(page.locator('.card-item')).toHaveCount(2, { timeout: 15_000 })
    await expect(page.locator('.card-item', { hasText: 'In the Trenches' })).toBeVisible()
  })

  test('a list fetched again with new prices shows them', async ({ page }) => {
    await fulfillJson(page, '**/index.json', HOSTED_INDEX)
    const repriced: ScryfallCard = { ...CREATURE, prices: { ...CREATURE.prices, usd: '9.00' } }
    let visits = 0
    await fulfillJson(page, '**/decks/hosted-deck.json', () => {
      visits += 1
      return deckDetail('Hosted Deck', visits > 1 ? repriced : CREATURE)
    })

    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator('.page-stats')).toContainText('1.00')

    await leaveAndReturn(page)

    await expect(page.locator('.page-stats')).toContainText('9.00', { timeout: 15_000 })
    expect(visits).toBe(2)
  })

  test('an index that stops answering after boot keeps the site on screen', async ({ page }) => {
    await mockHostedDeck(page)
    await page.goto('#/')
    await expect(page.locator('.deck-cover')).toContainText('Hosted Deck')

    // Registered after the mock, so it takes precedence: every later re-ask fails.
    let failed = 0
    await page.route('**/index.json', async (route) => {
      failed += 1
      await route.fulfill({ status: 500, body: 'down' })
    })
    const failedReask = () =>
      page.waitForResponse(
        (response) => response.url().endsWith('/index.json') && response.status() === 500,
      )

    let reask = failedReask()
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
    await (await reask).finished()
    await expect(page.locator('.card-item')).toHaveCount(1)

    reask = failedReask()
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await (await reask).finished()
    // Make the page act after the second failed re-ask before asserting nothing broke.
    await page.locator('.quick-switch-trigger').click()
    await expect(page.locator('.quick-switch-row', { hasText: 'Hosted Deck' })).toBeVisible()
    await page.locator('.quick-switch-input').press('Escape')

    await expect(page.locator('.deck-cover')).toContainText('Hosted Deck')
    await expect(page.locator('.load-failed')).toHaveCount(0)
    // A same-origin failure does not degrade.
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    expect(failed).toBe(2)
  })

  for (const mode of ['same-origin', 'remote'] as const) {
    test(`a list opened while the live index re-ask is held renders (${mode})`, async ({
      page,
    }) => {
      if (mode === 'same-origin') await mockHostedDeck(page)
      else await mockRemoteSite(page)
      await page.goto('#/')
      await expect(page.locator('.deck-cover')).toBeVisible()
      await expect(page.locator('.site-live-badge')).toHaveText('Live')

      // The re-ask the navigation starts: the origin's index, or the remote one.
      const held = await holdRoute(
        page,
        mode === 'same-origin' ? '**/index.json' : 'https://api.test/index.json',
      )
      await page.evaluate(() => {
        window.location.hash = '#/deck/hosted-deck'
      })
      await held.arrived
      await expect(page.locator('.card-item')).toHaveCount(1, { timeout: 5_000 })
      await expect(page.locator('.load-failed')).toHaveCount(0)

      const landed = page.waitForResponse((response) => response.url().endsWith('/index.json'))
      held.release()
      await (await landed).finished()
      await expect(page.locator('.card-item')).toHaveCount(1)
      await expect(page.locator('.site-live-badge')).toHaveText('Live')
    })
  }

  test('overlapping index re-asks make one request', async ({ page }) => {
    await mockHostedDeck(page)
    await page.goto('#/')
    await expect(page.locator('.deck-cover')).toBeVisible()

    const held = await holdRoute(page, '**/index.json')
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
    await held.arrived
    await expect(page.locator('.card-item')).toHaveCount(1)
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(page.locator('.deck-cover')).toBeVisible()
    expect(held.requests()).toBe(1)

    const landed = page.waitForResponse((response) => response.url().endsWith('/index.json'))
    held.release()
    await (await landed).finished()
    expect(held.requests()).toBe(1)
  })

  test('tab focus re-asks the live index', async ({ page }) => {
    let reads = 0
    await fulfillJson(page, '**/index.json', () => {
      reads += 1
      return HOSTED_INDEX
    })
    await page.goto('#/')
    await expect(page.locator('.deck-cover')).toContainText('Hosted Deck')
    const before = reads

    await reaskIndex(page)
    expect(reads).toBe(before + 1)
  })

  test('Quick Switch searches the cards of a list the live index gained', async ({ page }) => {
    const setGained = await mockGrowingIndex(
      page,
      makeSiteIndex({
        decks: [...HOSTED_INDEX.decks, makeDeckSummary({ slug: 'vault-deck', name: 'Vault Deck' })],
        apiBaseUrl: '',
      }),
    )
    let hostedReads = 0
    await fulfillJson(page, '**/decks/hosted-deck.json', () => {
      hostedReads += 1
      return hostedDeckDetail()
    })
    await fulfillJson(page, '**/decks/vault-deck.json', deckDetail('Vault Deck', MANA_VAULT))
    await page.goto('#/')
    await expect(page.locator('.deck-cover')).toContainText('Hosted Deck')

    const input = page.locator('.quick-switch-input')
    const results = page.locator('.quick-switch-results')
    const cardRows = results.locator('.quick-switch-row', {
      has: page.locator('.quick-switch-row-kind', { hasText: /^Card$/ }),
    })

    // The first opening downloads the details of the lists the index names.
    await page.locator('.quick-switch-trigger').click()
    await input.fill('test creature')
    await expect(cardRows).toHaveCount(1)
    await expect(cardRows).toContainText('Test Creature')
    await input.press('Escape')

    // Reopening with the same lists downloads nothing again.
    await page.locator('.quick-switch-trigger').click()
    await input.fill('test creature')
    await expect(cardRows).toHaveCount(1)
    await expect(results).toHaveAttribute('aria-busy', 'false')
    expect(hostedReads).toBe(1)
    await input.press('Escape')

    // The index gains a list: the details download again, held here.
    const held = await holdRoute(page, '**/decks/*.json')
    setGained(true)
    await reaskIndex(page)
    await expect(page.locator('.deck-cover', { hasText: 'Vault Deck' })).toBeVisible()
    await held.arrived

    // While the new download is out, the previous card rows are still found.
    await page.locator('.quick-switch-trigger').click()
    await input.fill('test creature')
    await expect(cardRows).toHaveCount(1)
    await expect(cardRows).toContainText('Test Creature')
    await expect(results).toHaveAttribute('aria-busy', 'true')

    held.release()
    await input.fill('mana vault')
    await expect(cardRows).toHaveCount(1)
    await expect(cardRows).toContainText('Mana Vault')
    await expect(cardRows).toContainText('Vault Deck')
    await expect(results).toHaveAttribute('aria-busy', 'false')
  })

  test('the trade page follows the collections the live index gains and loses', async ({
    page,
  }) => {
    const setGained = await mockGrowingIndex(
      page,
      makeSiteIndex({
        decks: HOSTED_INDEX.decks,
        collections: [makeCollectionSummary({ slug: 'vault-box', name: 'Vault Box' })],
        apiBaseUrl: '',
      }),
    )
    await fulfillJson(page, '**/decks/hosted-deck.json', hostedDeckDetail())
    let vaultReads = 0
    await fulfillJson(page, '**/collections/vault-box.json', () => {
      vaultReads += 1
      return makeCollectionDetail({
        name: 'Vault Box',
        entries: [
          {
            name: 'Mana Vault',
            set: 'vma',
            collectorNumber: '292',
            finish: 'nonfoil',
            condition: 'NM',
            price: 40,
            fileOrder: 0,
            section: 'Main',
            cardId: 1,
          },
        ],
        cards: { 'vma:292': MANA_VAULT },
      })
    })
    await page.goto('#/trade')
    await expect(page.locator('h1')).toContainText('Trade Editor')

    const left = page.locator('.trade-col[data-side="left"]')
    await left.locator('.search-input').fill('mana vault')
    const vault = left.locator('.search-suggest-row', { hasText: 'Mana Vault' })
    await expect(left.locator('.search-suggest-empty')).toBeVisible()
    await expect(vault).toHaveCount(0)

    // The index gains the collection: its card is offered without retyping.
    setGained(true)
    await reaskIndex(page)
    await expect(vault).toHaveCount(1)
    await expect(vault).toContainText('Vault Box')

    // An index that names the same lists downloads nothing again.
    await reaskIndex(page)
    await expect(vault).toHaveCount(1)
    expect(vaultReads).toBe(1)

    // The index loses it: its card is no longer offered.
    setGained(false)
    await reaskIndex(page)
    await expect(vault).toHaveCount(0)
  })

  test('Find Other Printings follows the lists the live index gains and loses', async ({
    page,
  }) => {
    const setGained = await mockGrowingIndex(
      page,
      makeSiteIndex({
        decks: [
          ...HOSTED_INDEX.decks,
          makeDeckSummary({ slug: 'second-deck', name: 'Second Deck' }),
        ],
        apiBaseUrl: '',
      }),
    )
    await fulfillJson(page, '**/decks/hosted-deck.json', hostedDeckDetail())
    await fulfillJson(page, '**/decks/second-deck.json', deckDetail('Second Deck', CREATURE))
    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    const summary = page.locator('.find-printings-modal .find-printings-summary')

    // The first lookup downloads the lists the index names.
    const modal = await openFindPrintings(page, 'Test Creature')
    await expect(summary).toHaveText('1 copy across 1 list')
    await page.keyboard.press('Escape')
    await expect(modal).not.toBeVisible()

    // The index gains a deck holding the same card: the next lookup finds it.
    setGained(true)
    await reaskIndex(page)
    await openFindPrintings(page, 'Test Creature')
    await expect(summary).toHaveText('2 copies across 2 lists')
    await expect(modal.locator('.find-printings-group-name').nth(1)).toHaveText('Second Deck')
    await page.keyboard.press('Escape')
    await expect(modal).not.toBeVisible()

    // The index loses it again: the next lookup no longer counts its copy.
    setGained(false)
    await reaskIndex(page)
    await openFindPrintings(page, 'Test Creature')
    await expect(summary).toHaveText('1 copy across 1 list')
  })

  test('Quick Switch finds the baked cards once a remote backend degrades', async ({ page }) => {
    await mockRemoteSite(page)
    // Registered last: the remote copies of the lists are unreachable.
    await page.route('https://api.test/decks/**', (route) => route.abort())
    await page.goto('#/')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')

    await page.locator('.quick-switch-trigger').click()
    await page.locator('.quick-switch-input').fill('test creature')
    const cardRow = page.locator('.quick-switch-row', {
      has: page.locator('.quick-switch-row-kind', { hasText: /^Card$/ }),
    })
    await expect(cardRow).toHaveCount(1)
    await expect(cardRow).toContainText('Test Creature')
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
  })

  test('a remote list detail that fails answers from the baked copy in the same flight', async ({
    page,
  }) => {
    await fulfillJson(page, '**/index.json', REMOTE_INDEX)
    const baked = hostedDeckDetail()
    baked.deck.name = 'Baked Hosted Deck'
    await fulfillJson(page, '**/decks/hosted-deck.json', baked)
    // Registered last: the remote copy of the deck is unreachable.
    await page.route('https://api.test/decks/**', (route) => route.abort())

    await page.goto('#/deck/hosted-deck')
    await expect(page.locator('h1.page-title')).toHaveText('Baked Hosted Deck')
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    await expect(page.locator('main .load-failed')).toHaveCount(0)
  })

  test('a failed index re-ask on a remote base degrades to the baked index', async ({ page }) => {
    await mockRemoteSite(page)
    await page.goto('#/')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    await expect(page.locator('.deck-cover')).toContainText('Live Deck')

    await page.route('https://api.test/index.json', (route) => route.abort())
    const reask = page.waitForEvent('requestfailed', (request) =>
      request.url().startsWith('https://api.test/index.json'),
    )
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
    await reask
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    await expect(page.locator('.deck-cover')).toContainText('Baked Deck')
  })

  test('a degrade takes the baked index config with it: the price stores follow', async ({
    page,
  }) => {
    await mockRemoteSite(page)
    await page.goto('#/')
    // The live index offers two stores, so the picker shows.
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    await expect(page.locator('#price-store')).toBeVisible()

    // The backend dies; the next list fetch trips the degrade.
    await page.route('https://api.test/**', (route) => route.abort())
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    // The baked index offers one store, so the picker hides.
    await expect(page.locator('#price-store')).toHaveCount(0)
  })

  test('a degrade takes the baked index config with it: the editor settings follow', async ({
    page,
  }) => {
    // The live index configures one category vocabulary, the baked index another.
    await fulfillJson(page, '**/index.json', (route) =>
      route.request().url().startsWith('https://api.test')
        ? { ...LIVE_REMOTE_INDEX, defaultCategories: ['Live Vocabulary'] }
        : { ...REMOTE_INDEX, defaultCategories: ['Baked Vocabulary'] },
    )
    await fulfillJson(page, '**/decks/hosted-deck.json', hostedDeckDetail())
    await enterEditMode(page, '#/deck/hosted-deck')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    const tile = page.locator('.card-item').first()
    const suggestions = page.locator('.categories-prompt .categories-prompt-suggestion')

    await openEditCategories(page, tile)
    await expect(suggestions).toHaveText(['Live Vocabulary'])
    await page.locator('.categories-prompt').getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.categories-prompt')).toBeHidden()

    // The backend dies; returning to the tab re-asks its index, which degrades.
    await page.route('https://api.test/**', (route) => route.abort())
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')

    await openEditCategories(page, tile)
    await expect(suggestions).toHaveText(['Baked Vocabulary'])
  })

  test('a re-asked index that stops offering sell mode turns it off, prices and all', async ({
    page,
  }) => {
    let offered = true
    // Same-origin live, as `ritual serve --api` emits it.
    await mockPublicSiteCollectionForSell(page, {
      indexOverrides: () => ({ apiBaseUrl: '', sellMode: offered }),
    })
    await gotoList(page, '#/collection/sell-binder')
    await switchToListView(page)
    await page.locator('.toolbar-sell-toggle').click()
    await expect(page.locator('#buylist-buyer')).toHaveCount(1)
    await expect(page.locator('.list-buylist-price')).toHaveCount(1)

    offered = false
    await reaskIndex(page)
    await expect(page.locator('.toolbar-sell-toggle')).toHaveCount(0)
    // No control is left to switch the buyer's offers off, so none may stay.
    await expect(page.locator('.list-buylist-price')).toHaveCount(0)
  })

  test('an offer withdrawn while sell mode is engaging leaves it off when the offer returns', async ({
    page,
  }) => {
    let offered = true
    await mockPublicSiteCollectionForSell(page, {
      indexOverrides: () => ({ apiBaseUrl: '', sellMode: offered }),
    })
    await holdFrames(page)
    await gotoList(page, '#/collection/sell-binder')
    await switchToListView(page)
    await page.locator('.toolbar-sell-toggle').click()
    await expect(page.locator('.toolbar-sell-toggle')).toHaveAttribute('aria-pressed', 'true')

    // Withdrawn while the flip waits for its paint.
    offered = false
    await reaskIndex(page)
    await expect(page.locator('.toolbar-sell-toggle')).toHaveCount(0)
    await releaseFrames(page)

    offered = true
    await reaskIndex(page)
    await expect(page.locator('.toolbar-sell-toggle')).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('#buylist-buyer')).toHaveCount(0)
    await expect(page.locator('.list-buylist-price')).toHaveCount(0)
  })

  test('a degrade while a list is on screen keeps the page and shows Offline', async ({ page }) => {
    await mockRemoteSite(page)
    await page.goto('#/deck/hosted-deck')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(page.locator('.site-live-badge')).toHaveText('Live')

    // The backend dies; returning to the tab re-asks its index, which degrades.
    await page.route('https://api.test/**', (route) => route.abort())
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(page.locator('main .load-failed')).toHaveCount(0)
  })

  test('a grouping picked on a list survives a degrade that re-reads it', async ({ page }) => {
    const index = makeSiteIndex({
      collections: [makeCollectionSummary({ slug: 'two-sections', name: 'Two Sections' })],
      apiBaseUrl: 'https://api.test',
    })
    await fulfillJson(page, '**/index.json', index)
    const line = (card: ScryfallCard, section: string, fileOrder: number) => ({
      name: card.name,
      set: card.set,
      collectorNumber: card.collector_number,
      finish: 'nonfoil' as const,
      condition: 'NM' as const,
      price: 1,
      section,
      fileOrder,
    })
    const cards = { [`${CREATURE.set}:1`]: CREATURE, [`${TRENCHES.set}:2`]: TRENCHES }
    // The baked file holds one line more than the live list, so the re-read shows.
    await fulfillJson(page, '**/collections/two-sections.json', (route) =>
      makeCollectionDetail({
        name: 'Two Sections',
        cards,
        entries: route.request().url().startsWith('https://api.test')
          ? [line(CREATURE, 'Main', 0), line(TRENCHES, 'Binder', 1)]
          : [line(CREATURE, 'Main', 0), line(TRENCHES, 'Binder', 1), line(TRENCHES, 'Binder', 2)],
      }),
    )
    await gotoList(page, '#/collection/two-sections')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    await expect(page.locator('.card-item')).toHaveCount(2)
    // Two sections: the page opens grouped by section; the user picks another.
    await expect(groupSelect(page)).toHaveValue('section')
    await groupSelect(page).selectOption('type')

    await page.route('https://api.test/**', (route) => route.abort())
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(groupSelect(page)).toHaveValue('type')
  })

  test('the original view and a discard keep the deck the editor opened with', async ({ page }) => {
    // The live deck holds Test Creature; the baked one, In the Trenches. Each
    // line has its `&N`, so the editor edits it.
    const withIds = (detail: DeckDetail): DeckDetail => ({
      ...detail,
      deck: {
        ...detail.deck,
        sections: detail.deck.sections.map((section) => ({
          ...section,
          cards: section.cards.map((card, index) => ({ ...card, cardId: index + 1 })),
        })),
      },
    })
    await mockRemoteSite(page)
    await fulfillJson(page, '**/decks/hosted-deck.json', (route) =>
      withIds(
        route.request().url().startsWith('https://api.test')
          ? hostedDeckDetail()
          : deckDetail('Hosted Deck', TRENCHES),
      ),
    )
    await enterEditMode(page, '#/deck/hosted-deck')
    const creature = page.locator('.card-item', { hasText: 'Test Creature' })
    await expect(creature).toHaveCount(1)
    await creature.hover()
    await creature.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // The backend dies while the editor is open: the route re-reads the baked deck.
    await page.route('https://api.test/**', (route) => route.abort())
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.locator('.site-live-badge')).toHaveText('Offline')
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await page.locator('.edit-banner-toggle-btn', { hasText: 'Original' }).click()
    await expect(page.locator('.card-item', { hasText: 'Test Creature' })).toHaveCount(1)
    await expect(page.locator('.card-item', { hasText: 'In the Trenches' })).toHaveCount(0)
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Edited' }).click()

    await page.locator('.edit-banner button', { hasText: 'Discard' }).click()
    await page.locator('.modal-shell .btn-danger').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(creature).toHaveCount(1)
    await expect(page.locator('.card-item', { hasText: 'In the Trenches' })).toHaveCount(0)

    // Out of edit mode the page shows the deck the route re-read: the baked one.
    await openHeaderUtility(page, page.locator('.btn-edit'))
    await page.locator('.btn-edit').click()
    await expect(page.locator('.edit-banner')).toHaveCount(0)
    await expect(page.locator('.card-item', { hasText: 'In the Trenches' })).toHaveCount(1)
  })

  /**
   * Serve the live deck: Test Creature `&1` and, under `&2`, In the Trenches on
   * the first visit and `later` after it (an edit elsewhere between visits).
   * Returns how many times the deck was fetched.
   */
  async function mockDeckChangingAfterFirstVisit(
    page: Page,
    later: ScryfallCard,
  ): Promise<() => number> {
    let visits = 0
    await fulfillJson(page, '**/index.json', HOSTED_INDEX)
    await fulfillJson(page, '**/decks/hosted-deck.json', (): DeckDetail => {
      visits += 1
      const second = visits === 1 ? TRENCHES : later
      return {
        deck: {
          name: 'Hosted Deck',
          sections: [
            {
              name: 'Main',
              cards: [
                { quantity: 1, name: CREATURE.name, cardId: 1 },
                { quantity: 1, name: second.name, cardId: 2 },
              ],
            },
          ],
        },
        cards: { [CREATURE.name]: CREATURE, [second.name]: second },
        printings: { [CREATURE.name]: [CREATURE], [second.name]: [second] },
        symbolMap: {},
        useScryfallImgUrls: false,
      }
    })
    return () => visits
  }

  /** Leave the deck and return to it in-SPA; the deck is fetched again (in edit mode, its edits are remembered). */
  async function leaveAndReturn(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.location.hash = '#/'
    })
    await expect(page.locator('.deck-cover')).toBeVisible()
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
  }

  /** The notice a resume that left `count` edits out shows. */
  const resumeNotice = (page: Page, text: string) => page.locator('.alert-error', { hasText: text })

  test('edits resumed on a list that changed are not applied to another card', async ({ page }) => {
    const visits = await mockDeckChangingAfterFirstVisit(page, MANA_VAULT)
    await enterEditMode(page, '#/deck/hosted-deck')
    const creature = page.locator('.card-item', { hasText: CREATURE.name })
    const trenches = page.locator('.card-item', { hasText: TRENCHES.name })
    await creature.hover()
    await creature.locator('.edit-btn-increment').click()
    await trenches.hover()
    await trenches.locator('.edit-btn-decrement').click()
    await expect(trenches).toHaveCount(0)
    await expect(page.locator('.changes-badge')).toHaveText('2')

    await leaveAndReturn(page)

    // Trenches is gone from the list: its removal names no card there, and
    // the card that took its number is left alone. The copy added to Test
    // Creature still finds its card.
    await expect(page.locator('.card-item', { hasText: MANA_VAULT.name })).toHaveCount(1)
    await expect(creature.locator('.qty-badge')).toHaveText('2x')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(
      resumeNotice(page, '1 earlier edit no longer fits this list and was not restored.'),
    ).toBeVisible()
    expect(visits()).toBe(2)
  })

  test('a removal appended to an unchanged list whose remembered session reused its number is refused, and said', async ({
    page,
  }) => {
    await disableSearchDebounce(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [
          makeDeckSummary({ slug: 'hosted-deck', name: 'Hosted Deck' }),
          makeDeckSummary({ slug: 'other-deck', name: 'Other Deck' }),
        ],
        apiBaseUrl: '',
      }),
    )
    await fulfillJson(page, '**/decks/hosted-deck.json', (): DeckDetail => ({
      ...deckDetail('Hosted Deck', CREATURE),
      deck: {
        name: 'Hosted Deck',
        sections: [
          {
            name: 'Main',
            cards: [
              { quantity: 1, name: CREATURE.name, cardId: 1 },
              { quantity: 1, name: TRENCHES.name, cardId: 2 },
            ],
          },
        ],
      },
      cards: { [CREATURE.name]: CREATURE, [TRENCHES.name]: TRENCHES },
      printings: { [CREATURE.name]: [CREATURE], [TRENCHES.name]: [TRENCHES] },
    }))
    await fulfillJson(page, '**/decks/other-deck.json', deckDetail('Other Deck', MANA_VAULT))
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: [MANA_VAULT.name] })
    await fulfillJson(page, '**/api/card-printings*', { success: true, printings: [MANA_VAULT] })

    // Trenches removed through its own stepper, and the next card added takes
    // its `&2`.
    await enterEditMode(page, '#/deck/hosted-deck')
    const trenches = page.locator('.card-item', { hasText: TRENCHES.name })
    await trenches.hover()
    await trenches.locator('.edit-btn-decrement').click()
    await expect(trenches).toHaveCount(0)
    await addCardFromSearch(page, MANA_VAULT.name, { finishStep: false })
    await expect(page.locator('.card-item', { hasText: MANA_VAULT.name })).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveText('2')

    // The Original view still shows Trenches under `&2`: ticked there.
    await page.locator('.edit-banner-toggle-btn', { hasText: 'Original' }).click()
    await selectTile(trenches)
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveText(/All Selected \(1\)/)

    // From another deck, remove every selected card: Trenches' removal is
    // appended to the hosted deck's remembered session.
    await page.evaluate(() => {
      window.location.hash = '#/deck/other-deck'
    })
    // By its title: both decks hold Mana Vault, so no card says the other deck
    // is on screen. Until it is (the route changes after the page's fade-out),
    // the hosted deck's editor is still the open one and would take the removal itself.
    await expect(page.locator('h1.page-title')).toHaveText('Other Deck')
    await page.locator('.selection-menu-btn--navbar').click()
    await page.locator('.selection-menu-item', { hasText: 'Remove all selected' }).click()
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    // The removal was appended: nothing is selected any more.
    await expect(page.locator('.selection-menu-btn--navbar')).toHaveCount(0)

    // The list is unchanged, so the session resumes verbatim; its appended
    // removal names `&2`, which Mana Vault holds in it: refused, and said.
    await page.evaluate(() => {
      window.location.hash = '#/deck/hosted-deck'
    })
    await expect(page.locator('h1.page-title')).toHaveText('Hosted Deck')
    await expect(page.locator('.card-item', { hasText: MANA_VAULT.name })).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(
      resumeNotice(page, '1 earlier edit no longer fits this list and was not restored.'),
    ).toBeVisible()
  })

  test('edits resumed on a list that changed elsewhere all find their cards', async ({ page }) => {
    const visits = await mockDeckChangingAfterFirstVisit(page, MANA_VAULT)
    await enterEditMode(page, '#/deck/hosted-deck')
    const creature = page.locator('.card-item', { hasText: CREATURE.name })
    await creature.hover()
    await creature.locator('.edit-btn-increment').click()
    await expect(page.locator('.changes-badge')).toHaveText('1')

    await leaveAndReturn(page)

    await expect(page.locator('.card-item', { hasText: MANA_VAULT.name })).toHaveCount(1)
    await expect(creature.locator('.qty-badge')).toHaveText('2x')
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await expect(resumeNotice(page, 'no longer fit')).toHaveCount(0)
    expect(visits()).toBe(2)
  })

  test('a remote backend serves live data and shows the Live badge', async ({ page }) => {
    const bakedIndex = makeSiteIndex({
      decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Baked Deck' })],
      apiBaseUrl: 'https://api.test',
    })
    // Both the baked (relative) and live (https://api.test) index.json match
    // this glob; branch on the origin.
    await fulfillJson(page, '**/index.json', (route) =>
      route.request().url().startsWith('https://api.test')
        ? makeSiteIndex({
            decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Live Deck' })],
            apiBaseUrl: 'https://api.test',
          })
        : bakedIndex,
    )

    await page.goto('#/')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
    await expect(page.locator('.deck-cover')).toContainText('Live Deck')
  })

  test('a dead remote backend degrades to the baked data with an Offline badge', async ({
    page,
  }) => {
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'hosted-deck', name: 'Baked Deck' })],
        apiBaseUrl: 'https://api.test',
      }),
    )
    // Registered after the fulfill, so it takes precedence for the API origin.
    await page.route('https://api.test/**', (route) => route.abort())

    await page.goto('#/')
    await expect(page.locator('.site-live-badge')).toHaveText('Offline', { timeout: 15_000 })
    await expect(page.locator('.deck-cover')).toContainText('Baked Deck')
  })

  test('trade search covers wanted lists and the card cache, with no Scryfall toggle', async ({
    page,
  }) => {
    await mockPublicSiteForTrade(page, { apiBaseUrl: '' })
    const scryfallRequests = collectScryfallRequests(page)

    await fulfillJson(page, '**/api/autocomplete*', (route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? ''
      // The cache holds every card, not just the ones the lists mention.
      return { success: true, names: q === 'mana' ? ['Mana Crypt', 'Mana Vault'] : [] }
    })
    // Answers only for the name asked about, so the picker's contents prove which
    // suggestion was selected.
    await fulfillJson(page, '**/api/card-printings*', (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? ''
      return { success: true, printings: name === 'Mana Vault' ? [MANA_VAULT] : [] }
    })

    await page.goto('#/trade')
    const right = page.locator('.trade-col[data-side="right"]')
    // Asserted before the toggle's absence below, which would pass vacuously on a
    // page that hasn't rendered the column yet.
    await expect(right.locator('.source-pill')).toContainText('Wanted List + Card Cache')

    // The toggle has nothing left to switch between, so it gives way to a note.
    await expect(right.locator('.search-mode-toggle')).toHaveCount(0)
    await expect(right.locator('.search-mode-note')).toContainText("hosted API's card cache")

    await right.locator('.search-input').fill('mana')
    const rows = right.locator('.search-suggest-row')
    // The wanted list's own Mana Crypt leads, then the cache's matches in the
    // order the server ranked them (the live path forwards `names` verbatim).
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('from Trade Wanted List')
    await expect(rows.nth(1)).toContainText('Mana Crypt')
    await expect(rows.nth(1)).toContainText('Card cache')
    await expect(rows.nth(2)).toContainText('Mana Vault')

    // Mana Vault is in no list at all — before the cache was searched, typing its
    // name here found nothing.
    await rows.nth(2).click({ force: true })
    const modal = page.locator('.trade-picker-modal')
    await expect(modal.locator('.trade-picker-title')).toContainText('Mana Vault')
    await modal.locator('.trade-picker-item').first().click()
    await modal.locator('button', { hasText: 'Add to Trade' }).click()
    await expect(modal).not.toBeVisible()

    const row = right.locator('.trade-row').first()
    await expect(row.locator('.trade-row-name-text')).toContainText('Mana Vault')
    // The chosen printing came through, not just its name.
    await expect(row.locator('.trade-row-name-meta')).toContainText('VMA:292')
    // The row is still encoded by Scryfall ID, but its data came from the
    // backend's cache, and it says so.
    await expect(row.locator('.src-tag')).toHaveText('Cache')
    expect(scryfallRequests).toEqual([])
  })

  test('a shared trade link resolves its cards through the API, not Scryfall', async ({ page }) => {
    await mockPublicSiteForTrade(page, { apiBaseUrl: '' })
    const scryfallRequests = collectScryfallRequests(page)

    const idsAsked: string[] = []
    await fulfillJson(page, '**/api/cards*', (route) => {
      const ids = new URL(route.request().url()).searchParams.get('ids') ?? ''
      idsAsked.push(ids)
      return { success: true, cards: ids.includes('mana-vault-id') ? [MANA_VAULT] : [] }
    })

    // A link someone shared: one row that belongs to no list, encoded by ID.
    await page.goto('#/trade?rightSideScryfall=x2@mana-vault-id')

    const row = page.locator('.trade-col[data-side="right"] .trade-row').first()
    await expect(row.locator('.trade-row-name-text')).toContainText('Mana Vault')
    await expect(row.locator('.trade-row-name-meta')).toContainText('VMA:292')
    await expect(row.locator('.src-tag')).toHaveText('Cache')
    // Both copies the link asked for.
    await expect(row.locator('.qty-val')).toContainText('2')
    expect(idsAsked).toEqual(['mana-vault-id'])
    expect(scryfallRequests).toEqual([])
  })

  test('a backend that dies mid-session hands the trade page its Scryfall toggle back', async ({
    page,
  }) => {
    await mockPublicSiteForTrade(page, { apiBaseUrl: 'https://api.test' })
    // The live index still loads, so the page boots hosted; the list fetches the
    // trade page makes next are what die, tripping the degrade under it.
    await page.route('https://api.test/collections/**', (route) => route.abort())
    await page.route('https://api.test/wanted/**', (route) => route.abort())

    await page.goto('#/trade')
    const right = page.locator('.trade-col[data-side="right"]')
    await expect(page.locator('.site-live-badge')).toHaveText('Offline', { timeout: 15_000 })

    await expect(right.locator('.source-pill')).toContainText('Wanted List')
    await expect(right.locator('.search-mode-note')).toHaveCount(0)
    await expect(right.locator('.search-mode-toggle')).toContainText('Search Scryfall instead')
  })

  test('Update Prices goes through the batch API endpoint, not Scryfall', async ({ page }) => {
    await mockHostedDeck(page)
    const scryfallRequests = collectScryfallRequests(page)
    const priceRequests: unknown[] = []

    await fulfillJson(
      page,
      '**/api/card-prices',
      (route) => {
        priceRequests.push(route.request().postDataJSON())
        return {
          success: true,
          cards: [{ ...CREATURE, prices: { ...CREATURE.prices, usd: '10.00' } }],
        }
      },
      { method: 'POST' },
    )

    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator('.page-stats')).toContainText('1.00')

    await page.locator('.btn-update-prices').click()
    await expect(page.locator('.page-stats')).toContainText('10.00')

    expect(priceRequests).toEqual([{ names: ['Test Creature'] }])
    expect(scryfallRequests).toEqual([])
  })

  test('a failing price endpoint says so and does not degrade the site', async ({ page }) => {
    await mockRemoteSite(page)
    await failFirst(page, '**/api/card-prices', { method: 'POST' })

    await page.goto('#/deck/hosted-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await expect(page.locator('.site-live-badge')).toHaveText('Live')

    await page.locator('.btn-update-prices').click()
    await expect(page.locator('.price-refresh-failed')).toHaveText('Could not update prices.')
    await expect(page.locator('.site-live-badge')).toHaveText('Live')
  })

  test('a buylist filter is ignored once a live site stops offering sell mode', async ({
    page,
  }) => {
    let offered = true
    await mockPublicSiteCollectionForSell(page, {
      indexOverrides: () => ({ apiBaseUrl: '', sellMode: offered }),
    })
    await gotoList(page, '#/collection/sell-binder?view=list&sell=1&buylist=on')
    await expect(page.locator('.toolbar-sell-toggle')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(page.locator('.filter-menu-badge')).toHaveText('1')

    offered = false
    await reaskIndex(page)
    await expect(page.locator('.toolbar-sell-toggle')).toHaveCount(0)
    // Every card is back, no filter counts, and the link drops the filter.
    await expect(page.locator('.card-item')).toHaveCount(3)
    await expect(page.locator('.filter-menu-badge')).toHaveCount(0)
    await expect.poll(() => urlHash(page)).toBe('#/collection/sell-binder?view=list')
  })
})
