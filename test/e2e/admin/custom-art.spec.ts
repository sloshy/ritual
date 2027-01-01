import { test, expect } from '../helpers/test'
import { type Locator, type Page, type Route } from '@playwright/test'
import type { CollectionFullLoadResult } from '../../../src/admin/api/load-results'
import type { CardArtRef } from '../../../src/list/card-art'
import type { SaveEffect } from '../../../src/changes/save-effects'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { collectionLoadBody, expectLockedWhileSaving } from '../helpers/admin-dialogs'
import { openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute, type HeldRoute } from '../helpers/hold'
import { afterFrames } from '../helpers/frames'
import {
  captureDeckSaves,
  collectionBody,
  collectionLine,
  mockCardLookups,
  mockDeckEditorLoad,
  type CollectionBodyExtra,
} from '../helpers/mock-admin'
import { TINY_PNG, makeMockScryfallCard, withImage } from '../helpers/mock-cards'
import { addCardFromSearch, disableSearchDebounce } from '../helpers/search-modal'
import { expectPseudo, languageSelect, offerLocales, PSEUDO_LOCALE } from '../helpers/i18n'

/**
 * Collection editor — custom art: the per-card "Set Custom Art…" context-menu
 * flow. The write goes straight out through `PUT /api/art/:type/:slug` (art is
 * list metadata, never a pending card change), and the tile adopts it.
 */

const ART_URL = 'https://example.test/altered/sol-ring.png'

const RING: ScryfallCard = withImage(
  makeMockScryfallCard({
    id: 'ring-c21',
    name: 'Sol Ring',
    cmc: 1,
    type_line: 'Artifact',
    prices: { usd: '2.00' },
    set: 'c21',
    set_name: 'Commander 2021',
    collector_number: '263',
  }),
)

const BOLT: ScryfallCard = withImage(
  makeMockScryfallCard({
    id: 'bolt-lea',
    name: 'Lightning Bolt',
    cmc: 1,
    type_line: 'Instant',
    prices: { usd: '3.00' },
    set: 'lea',
    set_name: 'Limited Edition Alpha',
    collector_number: '161',
  }),
)

/** The tile's front image, the one custom art replaces. */
const tileImage = (page: Page) => page.locator('.card-item .card-binder img').first()

/** What {@link openArtCollection} serves in place of its one-collection, one-card defaults. */
type ArtCollectionSetup = {
  /** The selector's collections. */
  collections?: { slug: string; name: string }[]
  /** `art-binder`'s load body. */
  load?: CollectionFullLoadResult
}

async function openArtCollection(page: Page, setup: ArtCollectionSetup = {}): Promise<void> {
  await disableSearchDebounce(page)
  await gotoAdminDashboard(page)

  // Any image the modal preview or the tile points at, so neither renders a
  // broken image while the spec reads its `src`.
  const png = Buffer.from(TINY_PNG.slice(TINY_PNG.indexOf(',') + 1), 'base64')
  await page.route('https://example.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: png }),
  )

  await fulfillJson(
    page,
    '**/api/collections',
    { collections: setup.collections ?? [{ slug: 'art-binder', name: 'Art Binder' }] },
    { method: 'GET' },
  )
  await fulfillJson(
    page,
    '**/api/collection/art-binder',
    setup.load ?? collectionLoadBody('art-binder', 'hash-1', RING),
  )

  await openListEditor(page, 'collection')
  await selectList(page, 'collection', 'art-binder')
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

/**
 * A collection load body in the route's shape: one bare line per card, at the
 * `&N` given beside it.
 */
function wireCollection(
  slug: string,
  contentHash: string,
  lines: [ScryfallCard, number][],
  extra: CollectionBodyExtra = {},
): CollectionFullLoadResult {
  return collectionBody(
    slug,
    lines.map(([card, cardId]) => collectionLine(card, { cardId })),
    lines.map(([card]) => card),
    { contentHash, ...extra },
  )
}

/** Open the tile's ⋯ menu and pick "Set Custom Art…". */
async function openArtModal(page: Page): Promise<Locator> {
  await page.locator('.card-item').first().locator('.edit-btn-context').click()
  const menu = page.locator('.card-context-menu')
  await expect(menu).toBeVisible()
  await menu.locator('button', { hasText: 'Set Custom Art…' }).click()
  const modal = page.locator('.modal-panel', { hasText: 'Custom Art' })
  await expect(modal).toBeVisible()
  return modal
}

/** What the editor PUTs to the art route: a card's `&N` and its reference. */
type ArtRequestBody = { cardId: number; art: CardArtRef | null }

/** The whole body: the dialog also names the version its card id was read from. */
type SentArtBody = ArtRequestBody & { contentHash?: string }

type ArtRouteOptions = {
  /** Answer with this instead of the handler's echo — for the refusal cases. */
  respond?: (body: ArtRequestBody) => unknown
  /** HTTP status; anything but 200 is what the editor reads as a failure. */
  status?: number
  /**
   * Shared ordering log. Every route that appends to it records the sequence
   * the browser actually made its requests in, which is the only way to state
   * "the art write followed the save" as a positive fact.
   */
  log?: string[]
  /** The `contentHash` of each request, in order. */
  hashes?: (string | undefined)[]
}

/**
 * Stub `PUT /api/art/collection/art-binder` and return the array its request
 * bodies accumulate in. The default reply echoes the reference back under the
 * card it was aimed at, exactly as the real handler does.
 */
async function recordArtRoute(
  page: Page,
  options: ArtRouteOptions = {},
): Promise<ArtRequestBody[]> {
  const requests: ArtRequestBody[] = []
  await page.route('**/api/art/collection/art-binder', async (route) => {
    const { contentHash, ...body } = route.request().postDataJSON() as SentArtBody
    requests.push(body)
    options.hashes?.push(contentHash)
    options.log?.push('art')
    const payload = options.respond?.(body) ?? {
      success: true,
      message: 'Set custom art',
      slug: 'art-binder',
      cardId: body.cardId,
      art: body.art,
    }
    await route.fulfill({
      status: options.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
  return requests
}

/** The autocomplete + printings routes every add-card walk below needs. */
async function mockAddCardSearch(page: Page): Promise<void> {
  await fulfillJson(page, '**/api/autocomplete*', { success: true, names: [BOLT.name] })
  await mockCardLookups(page, [BOLT])
}

/**
 * Walk the add-card flow from the keyboard shortcut to the finish & condition
 * step, and hand back the options row that step carries — the label select and
 * the custom-art field. Requires {@link mockAddCardSearch}.
 */
async function addCardToOptionsStep(page: Page, name: string): Promise<Locator> {
  await page.keyboard.press('Control+Enter')
  const searchInput = page.locator('.search-modal input[type="text"]')
  await expect(searchInput).toBeVisible({ timeout: 5_000 })
  await searchInput.fill(name)
  await expect(page.locator('.search-result-item', { hasText: name })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.printing-select-card')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.modal-heading-flex')).toContainText('Set finish & condition')
  return page.locator('.add-card-options')
}

/** Commit the add and wait for the dialog to close. */
async function commitAdd(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Add Card', exact: true }).click()
  await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
}

test.describe('Collection Editor — custom art', () => {
  test.beforeEach(async ({ page }) => {
    await openArtCollection(page)
  })

  test('setting a URL writes through the art route and re-arts the tile', async ({ page }) => {
    const requests = await recordArtRoute(page)

    await expect(tileImage(page)).toHaveAttribute('src', TINY_PNG)

    const modal = await openArtModal(page)
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(ART_URL)
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).not.toBeVisible()

    // The card is addressed by its `&N`, and no content hash rides along: art
    // is not part of the editor's change pipeline.
    expect(requests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
    await expect(tileImage(page)).toHaveAttribute('src', ART_URL)

    // Nothing was queued for the next save.
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('a local file writes a file reference and points the tile at /art', async ({ page }) => {
    // File is the modal's default mode, and the display URL it produces is the
    // art route's own path — the same one a built site carries, so a reference
    // that previews here resolves on the published page too.
    const requests = await recordArtRoute(page)
    const png = Buffer.from(TINY_PNG.slice(TINY_PNG.indexOf(',') + 1), 'base64')
    await page.route('**/art/proxies/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: png }),
    )

    const modal = await openArtModal(page)
    await modal.locator('#card-art-value').fill('proxies/sol ring.png')
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).not.toBeVisible()

    expect(requests).toEqual([{ cardId: 1, art: { file: 'proxies/sol ring.png' } }])
    // Each path segment is URI-encoded, and the value stays relative so it
    // resolves against wherever the site is mounted.
    await expect(tileImage(page)).toHaveAttribute('src', 'art/proxies/sol%20ring.png')
  })

  test('a reference the parser refuses never leaves the dialog', async ({ page }) => {
    // The grammar is checked in the browser, not left to the route: a card the
    // session added is staged locally, so a value only the server would refuse
    // would be refused long after the dialog closed.
    const requests = await recordArtRoute(page)

    const modal = await openArtModal(page)
    const field = modal.locator('#card-art-value')
    const save = modal.getByRole('button', { name: 'Save', exact: true })
    await expect(save).toBeDisabled()

    await field.fill('../secrets/passwd.png')
    await expect(modal.locator('.form-error')).toContainText('escapes the art directory')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(save).toBeDisabled()

    // Same value, read as a URL: still refused, with the URL grammar's reason.
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await expect(save).toBeDisabled()

    await field.fill(ART_URL)
    await expect(modal.locator('.form-error')).toHaveCount(0)
    await expect(save).toBeEnabled()
    await save.click()
    await expect(modal).not.toBeVisible()

    // Only the accepted reference was ever sent.
    expect(requests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
  })

  test('a refused write shows why and keeps the dialog open', async ({ page }) => {
    const requests = await recordArtRoute(page, {
      status: 400,
      respond: () => ({ success: false, message: 'Card 1 is not in this list' }),
    })

    const modal = await openArtModal(page)
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(ART_URL)
    const save = modal.getByRole('button', { name: 'Save', exact: true })
    await save.click()

    await expect(modal.locator('.form-error')).toHaveText('Card 1 is not in this list')
    await expect(save).toBeEnabled()
    await expect(modal.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await expect(modal.locator('#card-art-value')).toHaveValue(ART_URL)
    expect(requests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
    // The tile keeps the card's own image.
    await expect(tileImage(page)).toHaveAttribute('src', TINY_PNG)

    // Dismissed and reopened, the dialog starts without the last failure.
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(modal).not.toBeVisible()
    const reopened = await openArtModal(page)
    await expect(reopened.locator('.form-error')).toHaveCount(0)
  })

  test('the dialog stays open until its write has answered', async ({ page }) => {
    const requests = await recordArtRoute(page)
    const held = await holdRoute(page, '**/api/art/collection/art-binder', { method: 'PUT' })

    const modal = await openArtModal(page)
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(ART_URL)
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await held.arrived
    await expect(modal.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expectLockedWhileSaving(page, modal)

    held.release()
    await expect(modal).not.toBeVisible()
    // The editor adopted the write: the tile shows the art.
    await expect(tileImage(page)).toHaveAttribute('src', ART_URL)
    expect(requests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
  })

  test('reopening offers Remove art, which clears the reference with a null', async ({ page }) => {
    const requests = await recordArtRoute(page)

    const first = await openArtModal(page)
    // A card with no art yet has nothing to remove.
    await expect(first.getByRole('button', { name: 'Remove art' })).toHaveCount(0)
    await first.locator('label', { hasText: 'Image on the web' }).click()
    await first.locator('#card-art-value').fill(ART_URL)
    await first.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(first).not.toBeVisible()

    // Reopening starts from the saved reference, so the URL mode and value are
    // the ones the last save wrote.
    const second = await openArtModal(page)
    await expect(second.locator('#card-art-value')).toHaveValue(ART_URL)
    await second.getByRole('button', { name: 'Remove art' }).click()
    await expect(second).not.toBeVisible()

    expect(requests).toEqual([
      { cardId: 1, art: { url: ART_URL } },
      { cardId: 1, art: null },
    ])
    await expect(tileImage(page)).toHaveAttribute('src', TINY_PNG)
  })
})

test.describe('Collection Editor — an art dialog left with its page', () => {
  test('a write answering after its page was left does not close the dialog opened since', async ({
    page,
  }) => {
    await openArtCollection(page, {
      load: wireCollection('art-binder', 'hash-1', [
        [RING, 1],
        [BOLT, 2],
      ]),
    })
    const requests = await recordArtRoute(page)
    const held = await holdRoute(page, '**/api/art/collection/art-binder', { method: 'PUT' })

    const first = await openArtModal(page)
    await first.locator('label', { hasText: 'Image on the web' }).click()
    await first.locator('#card-art-value').fill(ART_URL)
    await first.getByRole('button', { name: 'Save', exact: true }).click()
    await held.arrived

    // Away and back while the write is out: the dialog goes with its page.
    await page.goBack()
    await expect(page.locator('.modal-panel', { hasText: 'Custom Art' })).toHaveCount(0)
    await page.goForward()
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await expect(bolt).toHaveCount(1)
    await bolt.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Custom Art…' }).click()
    const second = page.locator('.modal-panel', { hasText: 'Custom Art' })
    await expect(second).toContainText('Lightning Bolt')

    held.release()
    await expect.poll(() => requests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
    // Frames for the first write's continuation to run before the dialog is read.
    await afterFrames(page, 2)
    await expect(second).toBeVisible()
    await expect(second).toContainText('Lightning Bolt')
  })
})

test.describe('Collection Editor — art at add time', () => {
  test.beforeEach(async ({ page }) => {
    await openArtCollection(page)
  })

  test('art picked while adding is written by the save that creates the line', async ({ page }) => {
    let savedBody: { changes: { action: string; cardName: string; labels?: string[] }[] } | null =
      null
    // Both routes append to one log, so the assertion below is the positive
    // "the art write came after the save" rather than the weaker "no art write
    // has happened yet", which would also hold if it never happened at all.
    const log: string[] = []
    const artRequests = await recordArtRoute(page, { log })

    await mockAddCardSearch(page)
    await fulfillJson(page, '**/api/collection/art-binder/save', (route: Route) => {
      savedBody = JSON.parse(route.request().postData() ?? '{}')
      log.push('save')
      return {
        success: true,
        message: 'Saved',
        contentHash: 'hash-2',
        // The line the save wrote, and the `&N` it got — what the staged art
        // has been waiting for.
        effects: [{ action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 }],
      }
    })

    // The finish/condition step carries the same options row as the printing
    // grid — a label for the new line, and its custom art.
    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-labels').selectOption({ label: 'Proxy' })
    await options.locator('#add-card-art').fill(ART_URL)
    await commitAdd(page)

    await page.locator('.btn-save').click()
    await expect.poll(() => savedBody?.changes.length).toBe(1)
    // The label rides the add event itself; the art does not travel with the
    // changes at all.
    expect(savedBody!.changes[0]).toMatchObject({
      action: 'add',
      cardName: 'Lightning Bolt',
      labels: ['proxy'],
    })
    await expect.poll(() => artRequests).toEqual([{ cardId: 2, art: { url: ART_URL } }])
    // The card had no line for the art route to find until the save made one.
    expect(log).toEqual(['save', 'art'])
  })

  for (const { name, previousContentHash, sent } of [
    { name: 'the list as loaded', previousContentHash: 'hash-1', sent: 'hash-1-numbered' },
    // Someone else changed the file since the load: the save must still conflict.
    { name: 'another version of the list', previousContentHash: 'hash-other', sent: 'hash-1' },
  ]) {
    test(`an art write that numbered ${name} leaves the next save's hash at ${sent}`, async ({
      page,
    }) => {
      const hashes: string[] = []
      const artHashes: (string | undefined)[] = []
      await recordArtRoute(page, {
        hashes: artHashes,
        respond: (body) => ({
          success: true,
          message: 'Set custom art',
          slug: 'art-binder',
          ...body,
          listNumbered: { previousContentHash, contentHash: 'hash-1-numbered' },
        }),
      })
      await fulfillJson(page, '**/api/collection/art-binder/save', (route: Route) => {
        const body = route.request().postDataJSON() as { contentHash: string }
        hashes.push(body.contentHash)
        return { success: true, message: 'Saved', contentHash: 'hash-2', effects: [] }
      })
      await mockAddCardSearch(page)

      const modal = await openArtModal(page)
      await modal.locator('label', { hasText: 'Image on the web' }).click()
      await modal.locator('#card-art-value').fill(ART_URL)
      await modal.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(modal).not.toBeVisible()

      await addCardToOptionsStep(page, 'Lightning Bolt')
      await commitAdd(page)
      await page.locator('.btn-save').click()
      await expect.poll(() => hashes).toEqual([sent])
      expect(artHashes).toEqual(['hash-1'])
    })
  }

  test('art the save could not file is reported, not swallowed', async ({ page }) => {
    // The card lines are already written when the art route refuses, so the
    // failure has nowhere else to surface: the editor's own error banner is
    // what stops a silently art-less card from looking like a clean save.
    await mockAddCardSearch(page)
    await fulfillJson(page, '**/api/collection/art-binder/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects: [{ action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 }],
    })
    await recordArtRoute(page, {
      status: 400,
      respond: () => ({ success: false, message: 'Card 2 is not in this list' }),
    })

    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-art').fill(ART_URL)
    await commitAdd(page)

    await page.locator('.btn-save').click()
    await expect(page.locator('.alert-error')).toContainText(
      'Custom art could not be saved for card 2: Card 2 is not in this list',
    )
  })

  test('art the save could not file is still reported once a renumbering save has re-read the list', async ({
    page,
  }) => {
    await mockAddCardSearch(page)
    // The save gives the added card its `&N` and renumbers Sol Ring's line:
    // the editor re-reads the list once the art write has answered.
    await fulfillJson(page, '**/api/collection/art-binder/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects: [
        { action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 },
        { action: 'updated', cardId: 9, previousCardId: 1, name: 'Sol Ring', quantity: 1 },
      ],
    })
    await recordArtRoute(page, {
      status: 400,
      respond: () => ({ success: false, message: 'Card 2 is not in this list' }),
    })
    const reload = await holdRoute(page, '**/api/collection/art-binder', { method: 'GET' })

    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-art').fill(ART_URL)
    await commitAdd(page)
    await page.locator('.btn-save').click()
    await reload.arrived

    const failure = page.locator('.alert-error', {
      hasText: 'Custom art could not be saved for card 2',
    })
    await expect(failure).toBeVisible()
    reload.release()
    await expect(page.locator('.card-item').first()).toBeVisible()
    await expect(failure).toBeVisible()
  })

  test('an unusable reference stops the add where it was typed', async ({ page }) => {
    await mockAddCardSearch(page)

    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    const artField = options.locator('#add-card-art')
    await artField.fill('../outside/sol-ring.png')
    await expect(options.locator('.form-error')).toBeVisible()

    // The field that blocks the commit says so where a screen reader will meet
    // it, and the commit buttons go dead rather than silently doing nothing.
    await expect(artField).toHaveAttribute('aria-invalid', 'true')
    await expect(artField).toHaveAttribute('aria-describedby', 'add-card-art-note')
    const add = page.getByRole('button', { name: 'Add Card', exact: true })
    await expect(add).toBeDisabled()

    // Fixing the value brings the flow back to life, and the card is added with
    // the art that replaced the refused one.
    await artField.fill('proxies/sol-ring.png')
    await expect(options.locator('.form-error')).toHaveCount(0)
    await expect(artField).toHaveAttribute('aria-invalid', 'false')
    await expect(add).toBeEnabled()
    await commitAdd(page)
    await expect(page.locator('.card-item')).toHaveCount(2)
  })
})

test.describe('Deck Editor — undoing an add beside a line on disk', () => {
  /** Every art write the editor makes for the deck. */
  let artRequests: ArtRequestBody[]
  /** The changes the latest save sent. */
  let saved: () => { action: string; cardName: string }[] | null

  test.beforeEach(async ({ page }) => {
    await disableSearchDebounce(page)
    const png = Buffer.from(TINY_PNG.slice(TINY_PNG.indexOf(',') + 1), 'base64')
    await page.route('https://example.test/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: png }),
    )
    artRequests = []
    await page.route('**/api/art/deck/art-deck', async (route) => {
      const body = route.request().postDataJSON() as ArtRequestBody
      artRequests.push(body)
      await fulfillJsonRoute(route, { success: true, slug: 'art-deck', ...body })
    })
    await fulfillJson(page, '**/api/autocomplete*', { success: true, names: [RING.name] })
    await mockCardLookups(page, [RING])
    saved = await captureDeckSaves(page, 'art-deck')
    await mockDeckEditorLoad(page, {
      slug: 'art-deck',
      name: 'Art Deck',
      cards: [
        { quantity: 1, name: 'Sol Ring', set: 'c21', collectorNumber: '263', cardId: 1 },
        { quantity: 1, name: 'Lightning Bolt', set: 'lea', collectorNumber: '161', cardId: 2 },
      ],
      printings: { 'Sol Ring': [RING], 'Lightning Bolt': [BOLT] },
      extra: { contentHash: 'hash-1' },
    })
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'art-deck')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('undo takes back a copy added with art, and the save writes none', async ({ page }) => {
    const ring = page.locator('.card-item').filter({ hasText: 'Sol Ring' })
    const ringImage = ring.first().locator('img').first()
    await expect(ringImage).not.toHaveAttribute('src', ART_URL)

    // The same printing the deck holds, wearing art: another card, so it takes a
    // line of its own and `&1` keeps its image.
    // A deck takes the copy straight from the printing grid, whose options row
    // carries the custom-art field.
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Sol Ring')
    await expect(page.locator('.search-result-item', { hasText: 'Sol Ring' })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.locator('.add-card-options #add-card-art').fill(ART_URL)
    await page.locator('.printing-select-card').first().click()
    await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
    await expect(ring).toHaveCount(2)
    await expect(ringImage).not.toHaveAttribute('src', ART_URL)
    await expect(ring.nth(1).locator('img').first()).toHaveAttribute('src', ART_URL)

    await page.locator('.btn-undo').click()
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(ring).toHaveCount(1)
    await expect(ringImage).not.toHaveAttribute('src', ART_URL)

    // An unrelated edit, saved: nothing of the undone add may ride along.
    await page
      .locator('.card-item')
      .filter({ hasText: 'Lightning Bolt' })
      .locator('.edit-btn-increment')
      .click()
    await page.locator('.btn-save').click()
    await expect.poll(() => saved()?.length).toBe(1)
    expect(saved()![0]).toMatchObject({ action: 'add', cardName: 'Lightning Bolt' })
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    expect(artRequests).toEqual([])
  })

  test('art set in the dialog after the add survives undoing the add', async ({ page }) => {
    const DIALOG_URL = 'https://example.test/altered/dialog.png'
    const ring = page.locator('.card-item').filter({ hasText: 'Sol Ring' })
    const ringImage = ring.locator('img').first()

    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Sol Ring')
    await expect(page.locator('.search-result-item', { hasText: 'Sol Ring' })).toBeVisible()
    await page.keyboard.press('Enter')
    await page.locator('.printing-select-card').first().click()
    await expect(ring.locator('.qty-badge')).toHaveText('2x')

    // The line is on disk, so the dialog writes straight through.
    await ring.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Custom Art…' }).click()
    const modal = page.locator('.modal-panel', { hasText: 'Custom Art' })
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(DIALOG_URL)
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).not.toBeVisible()
    await expect(ringImage).toHaveAttribute('src', DIALOG_URL)

    await page.locator('.btn-undo').click()
    await expect(ring.locator('.qty-badge')).toHaveCount(0)
    await expect(ringImage).toHaveAttribute('src', DIALOG_URL)

    await page
      .locator('.card-item')
      .filter({ hasText: 'Lightning Bolt' })
      .locator('.edit-btn-increment')
      .click()
    await page.locator('.btn-save').click()
    await expect.poll(() => saved()?.length).toBe(1)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    // Only the dialog's own write ever reached the art route.
    expect(artRequests).toEqual([{ cardId: 1, art: { url: DIALOG_URL }, contentHash: 'hash-1' }])
  })
})

test.describe('Collection Editor — custom art in another language', () => {
  test('a refused reference relabels on a switch, the grammar’s own reason included', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await openArtCollection(page)

    const modal = await openArtModal(page)
    await modal.locator('#card-art-value').fill('../secrets/passwd.png')
    // By id, not inside `modal`: that locator filters on the English title,
    // which the switch relabels.
    const refusal = page.locator('#card-art-value-note')
    await expect(refusal).toHaveText(
      'That custom art is not usable: "../secrets/passwd.png" escapes the art directory',
    )

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    // The reason is held as the grammar's message, not as rendered English, so
    // the nested part relabels with the wrapper around it.
    await expectPseudo(refusal, true)
    await expect(refusal).not.toContainText('escapes the art directory')
    await expect(refusal).toContainText('../secrets/passwd.png')
  })
  test('a refused reference in the Add Card dialog relabels on a switch', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await openArtCollection(page)
    await mockAddCardSearch(page)

    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-art').fill('../outside/sol-ring.png')
    const refusal = page.locator('#add-card-art-note')
    await expect(refusal).toHaveText(
      'That custom art is not usable: "../outside/sol-ring.png" escapes the art directory',
    )

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(refusal, true)
    await expect(refusal).not.toContainText('escapes the art directory')
    await expect(refusal).toContainText('../outside/sol-ring.png')
  })
})

test.describe('Collection Editor — art confirmed after the save that gives its line an id', () => {
  test.beforeEach(async ({ page }) => {
    await openArtCollection(page)
  })

  test('is written through the art route and shown, not left staged', async ({ page }) => {
    const artRequests = await recordArtRoute(page)
    await mockAddCardSearch(page)
    await fulfillJson(page, '**/api/collection/art-binder/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects: [{ action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 }],
    })
    const held = await holdRoute(page, '**/api/collection/art-binder/save', { method: 'POST' })

    await addCardFromSearch(page, 'Lightning Bolt')
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await page.locator('.btn-save').click()
    await held.arrived

    // The dialog opens while the line has no `&N` in the file yet: it offers
    // to stage the art for the save.
    await bolt.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Custom Art…' }).click()
    const modal = page.locator('.modal-panel', { hasText: 'Custom Art' })
    await expect(modal).toBeVisible()
    held.release()
    await expect(page.locator('.changes-badge')).toHaveCount(0)

    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(ART_URL)
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).not.toBeVisible()

    await expect.poll(() => artRequests).toEqual([{ cardId: 2, art: { url: ART_URL } }])
    await expect(bolt.locator('.card-binder img').first()).toHaveAttribute('src', ART_URL)
  })
})

test.describe('Collection Editor — a copy added on a removed card’s id', () => {
  test('shows none of the removed card’s saved art', async ({ page }) => {
    await gotoAdminDashboard(page)
    const png = Buffer.from(TINY_PNG.slice(TINY_PNG.indexOf(',') + 1), 'base64')
    await page.route('https://example.test/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: png }),
    )
    await fulfillJson(
      page,
      '**/api/collections',
      { collections: [{ slug: 'art-binder', name: 'Art Binder' }] },
      { method: 'GET' },
    )
    // Sol Ring `&1` has saved art; Lightning Bolt `&2` has none.
    await fulfillJson(
      page,
      '**/api/collection/art-binder',
      wireCollection(
        'art-binder',
        'hash-1',
        [
          [RING, 1],
          [BOLT, 2],
        ],
        { customArt: { '1': { url: ART_URL } } },
      ),
    )
    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'art-binder')
    const ringTile = page.locator('.card-item', { hasText: 'Sol Ring' })
    await expect(ringTile.locator('.card-binder img').first()).toHaveAttribute('src', ART_URL)

    // Removing Sol Ring frees `&1`; the next copy of Lightning Bolt draws it.
    await ringTile.locator('.edit-btn-decrement').click()
    await expect(ringTile).toHaveCount(0)
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await bolt.locator('.edit-btn-increment').click()

    // Two copies, neither carrying the art Sol Ring's line had.
    await expect(bolt).toHaveCount(2)
    await expect(page.locator(`.card-item img[src="${ART_URL}"]`)).toHaveCount(0)

    // The save that writes the copy under `&1` is followed by the art clear
    // the model staged for it.
    const artRequests = await recordArtRoute(page)
    const saved = page.waitForResponse('**/api/collection/art-binder/save')
    await fulfillJson(page, '**/api/collection/art-binder/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects: [
        { action: 'removed', cardId: 1, name: 'Sol Ring', quantity: 1 },
        { action: 'added', cardId: 1, name: 'Lightning Bolt', quantity: 1 },
      ],
    })
    await page.locator('.btn-save').click()
    await saved
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect.poll(() => artRequests).toEqual([{ cardId: 1, art: null }])
  })
})

test.describe('Collection Editor — the art a save writes', () => {
  /** The note the art dialog shows for a line the saved file does not have yet. */
  const PENDING_NOTE = 'its art is written when you save your changes'

  /** Stub `art-binder`'s save, answering with `effects`. */
  async function answerSave(page: Page, effects: SaveEffect[]): Promise<void> {
    await fulfillJson(page, '**/api/collection/art-binder/save', {
      success: true,
      message: 'Saved',
      contentHash: 'hash-2',
      effects,
    })
  }

  /** Open the art dialog on `tile` and confirm `url`; the dialog must say the art waits for the save. */
  async function stageArtInDialog(page: Page, tile: Locator, url: string): Promise<void> {
    await tile.locator('.edit-btn-context').click()
    await page.locator('.card-context-menu button', { hasText: 'Set Custom Art…' }).click()
    const modal = page.locator('.modal-panel', { hasText: 'Custom Art' })
    await expect(modal).toContainText(PENDING_NOTE)
    await modal.locator('label', { hasText: 'Image on the web' }).click()
    await modal.locator('#card-art-value').fill(url)
    await modal.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal).not.toBeVisible()
  }

  /** One art write, with the route it went to. */
  type ArtWrite = { path: string; body: ArtRequestBody }

  /** Answer every art write to any list, as the handler does, and record each. */
  async function recordEveryArtWrite(page: Page): Promise<ArtWrite[]> {
    const writes: ArtWrite[] = []
    await page.route('**/api/art/**', async (route) => {
      const body = route.request().postDataJSON() as ArtRequestBody
      writes.push({ path: new URL(route.request().url()).pathname, body })
      await fulfillJsonRoute(route, { success: true, cardId: body.cardId, art: body.art })
    })
    return writes
  }

  const COUNTERSPELL = withImage(
    makeMockScryfallCard({
      id: 'counterspell-7ed',
      name: 'Counterspell',
      set: '7ed',
      collector_number: '67',
    }),
  )

  /** What {@link addWithArtAndSave} leaves out: the held save, and every art write recorded. */
  type HeldArtSave = { held: HeldRoute; artWrites: ArtWrite[] }

  /**
   * `art-binder` beside `other-binder` (served `other`): a Lightning Bolt added
   * with art and saved, the save held. Its answer gives the Bolt `&2`.
   */
  async function addWithArtAndSave(
    page: Page,
    other: CollectionFullLoadResult,
  ): Promise<HeldArtSave> {
    await openArtCollection(page, {
      collections: [
        { slug: 'art-binder', name: 'Art Binder' },
        { slug: 'other-binder', name: 'Other Binder' },
      ],
    })
    await fulfillJson(page, '**/api/collection/other-binder', other)
    const artWrites = await recordEveryArtWrite(page)
    await mockAddCardSearch(page)
    await answerSave(page, [{ action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 }])
    const held = await holdRoute(page, '**/api/collection/art-binder/save', { method: 'POST' })

    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-art').fill(ART_URL)
    await commitAdd(page)
    await page.locator('.btn-save').click()
    await held.arrived
    return { held, artWrites }
  }

  /** Select `other-binder` while the save is out, discarding what it still holds pending. */
  async function leaveForOther(page: Page): Promise<void> {
    await page.locator('#collection-select').selectOption('other-binder')
    await page.locator('.confirm-dialog-actions .btn-danger').click()
    await expect(page.locator('.card-item', { hasText: 'Counterspell' })).toBeVisible()
  }

  /** The art write the held save's flush makes: the added Bolt's, under `&2`. */
  const BOLT_ART_WRITE: ArtWrite = {
    path: '/api/art/collection/art-binder',
    body: { cardId: 2, art: { url: ART_URL } },
  }

  test('a list left while its save is out still gets the art of the cards the save added', async ({
    page,
  }) => {
    const RESTAGED_URL = 'https://example.test/altered/restaged.png'
    const { held, artWrites } = await addWithArtAndSave(
      page,
      collectionLoadBody('other-binder', 'hash-o', COUNTERSPELL),
    )

    // Staged again while the save is out: what the save writes for a list
    // that is left is what Save was clicked with.
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await stageArtInDialog(page, bolt, RESTAGED_URL)
    await expect(bolt.locator('.card-binder img').first()).toHaveAttribute('src', RESTAGED_URL)

    await leaveForOther(page)

    held.release()
    // The art of the card the save added, under the `&N` its effects reported.
    await expect.poll(() => artWrites).toEqual([BOLT_ART_WRITE])
    await expect(page.locator('.toast-stack .alert-success')).toHaveCount(0)
    expect(artWrites).toEqual([BOLT_ART_WRITE])
  })

  test('a list re-opened while its save is out shows the art that save wrote', async ({ page }) => {
    const { held, artWrites } = await addWithArtAndSave(
      page,
      collectionLoadBody('other-binder', 'hash-o', COUNTERSPELL),
    )
    // Every later read of the list finds the line the save wrote, and no art
    // for it yet: the save has reached the file, its answer has not reached
    // the editor, so the art write that follows it has not been made.
    await fulfillJson(
      page,
      '**/api/collection/art-binder',
      wireCollection('art-binder', 'hash-2', [
        [RING, 1],
        [BOLT, 2],
      ]),
      { method: 'GET' },
    )

    // Away and back while the save is out: a new load of the same list.
    await leaveForOther(page)
    await page.locator('#collection-select').selectOption('art-binder')
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await expect(bolt).toHaveCount(1)
    await expect(bolt.locator('.card-binder img').first()).not.toHaveAttribute('src', ART_URL)

    held.release()
    await expect.poll(() => artWrites).toEqual([BOLT_ART_WRITE])
    await expect(bolt.locator('.card-binder img').first()).toHaveAttribute('src', ART_URL)
  })

  test('the art a left list’s save wrote stays off the same id of the list on screen', async ({
    page,
  }) => {
    // `other-binder` holds a Lightning Bolt at `&2` too: the art written to
    // `art-binder`'s `&2` is not this card's.
    const { held, artWrites } = await addWithArtAndSave(
      page,
      wireCollection('other-binder', 'hash-o', [
        [COUNTERSPELL, 1],
        [BOLT, 2],
      ]),
    )
    await leaveForOther(page)
    const bolt = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await expect(bolt).toHaveCount(1)

    held.release()
    await expect.poll(() => artWrites).toEqual([BOLT_ART_WRITE])
    // Frames for a wrong record to render before the tile is read.
    await afterFrames(page, 2)
    await expect(bolt.locator('.card-binder img').first()).not.toHaveAttribute('src', ART_URL)
  })

  test('art set while the save is writing other art is written by that save', async ({ page }) => {
    const LATER_URL = 'https://example.test/altered/later.png'
    await openArtCollection(page)
    const artRequests = await recordArtRoute(page)
    await mockAddCardSearch(page)
    await answerSave(page, [
      { action: 'added', cardId: 2, name: 'Lightning Bolt', quantity: 1 },
      { action: 'added', cardId: 3, name: 'Lightning Bolt', quantity: 1 },
    ])
    const heldArt = await holdRoute(page, '**/api/art/collection/art-binder', { method: 'PUT' })

    // Card A with art; card B, a second copy, without.
    const options = await addCardToOptionsStep(page, 'Lightning Bolt')
    await options.locator('#add-card-art').fill(ART_URL)
    await commitAdd(page)
    const bolts = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await bolts.first().locator('.edit-btn-increment').click()
    await expect(bolts).toHaveCount(2)
    const copyB = bolts.nth(1)
    await expect(copyB.locator('.card-binder img').first()).not.toHaveAttribute('src', ART_URL)

    await page.locator('.btn-save').click()
    // The save has landed and is writing A's art.
    await heldArt.arrived
    await stageArtInDialog(page, copyB, LATER_URL)
    await expect(copyB.locator('.card-binder img').first()).toHaveAttribute('src', LATER_URL)
    // The dialog staged B's art rather than writing it: A's write is still
    // the only one out.
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 300)))
    expect(heldArt.requests()).toBe(1)

    heldArt.release()
    const expected = [
      { cardId: 2, art: { url: ART_URL } },
      { cardId: 3, art: { url: LATER_URL } },
    ]
    await expect.poll(() => artRequests).toEqual(expected)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.toast-stack .alert-success')).toBeVisible()
    expect(artRequests).toEqual(expected)
  })

  test('art set on a card added under a removed card’s number is kept by the save', async ({
    page,
  }) => {
    // Sol Ring `&1` and Lightning Bolt `&2`, both in the file.
    await openArtCollection(page, {
      load: wireCollection('art-binder', 'hash-1', [
        [RING, 1],
        [BOLT, 2],
      ]),
    })
    const log: string[] = []
    const artRequests = await recordArtRoute(page, { log })
    let sent: { action: string; cardName: string; cardId?: number }[] = []
    await fulfillJson(page, '**/api/collection/art-binder/save', (route: Route) => {
      sent = (route.request().postDataJSON() as { changes: typeof sent }).changes
      log.push('save')
      return {
        success: true,
        message: 'Saved',
        contentHash: 'hash-2',
        effects: [
          { action: 'removed', cardId: 1, name: 'Sol Ring', quantity: 1 },
          { action: 'added', cardId: 1, name: 'Lightning Bolt', quantity: 1 },
        ],
      }
    })

    // Removing Sol Ring frees `&1`; the next copy of Lightning Bolt draws it.
    const ringTile = page.locator('.card-item', { hasText: 'Sol Ring' })
    await ringTile.locator('.edit-btn-decrement').click()
    await expect(ringTile).toHaveCount(0)
    const bolts = page.locator('.card-item', { hasText: 'Lightning Bolt' })
    await bolts.first().locator('.edit-btn-increment').click()
    await expect(bolts).toHaveCount(2)
    const copy = bolts.nth(1)

    // The file still holds `&1`, for Sol Ring's line: the art waits for the save.
    await stageArtInDialog(page, copy, ART_URL)
    await expect(copy.locator('.card-binder img').first()).toHaveAttribute('src', ART_URL)

    await page.locator('.btn-save').click()
    await expect.poll(() => artRequests).toEqual([{ cardId: 1, art: { url: ART_URL } }])
    // The premise: the save added the copy under the removed card's number.
    expect(sent).toContainEqual(
      expect.objectContaining({ action: 'add', cardName: 'Lightning Bolt', cardId: 1 }),
    )
    expect(log).toEqual(['save', 'art'])
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator(`.card-item img[src="${ART_URL}"]`)).toHaveCount(1)
    expect(artRequests).toHaveLength(1)
  })
})
