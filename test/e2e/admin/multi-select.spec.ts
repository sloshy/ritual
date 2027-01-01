import { test, expect } from '../helpers/test'
import { type Page, type Request, type Route } from '@playwright/test'
import type { ListInfo } from '../../../src/list/list-identity'
import type { ListsResponse } from '../../../src/admin/api/lists'
import type {
  RemoveCommitRequest,
  RemoveCommitResponse,
  SelectedMoveRequest,
  SelectedMoveResponse,
} from '../../../src/admin/api/move'
import { apiMessage } from '../../../src/api/result'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openAdminPage, openListEditor, selectList, SELECTOR_ID } from '../helpers/editor-nav'
import { failFirst } from '../helpers/fail-first'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute, type HeldRoute } from '../helpers/hold'
import { selectCard, selectTile } from '../helpers/list-ui'
import {
  captureListSaves,
  mockDeckEditorLoad,
  mockDeckIndex,
  type MockDeck,
  type MockEditorDeck,
} from '../helpers/mock-admin'
import { makeMockScryfallCard } from '../helpers/mock-cards'

/**
 * Multi-select on the admin list editors. The selection checkbox and
 * "Selected (N)" menu work the same as on the public site, but the admin has no
 * trade page, so the menu offers only the copy actions — "Add to Trade" is
 * intentionally absent.
 */
test.describe('Admin list multi-select', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    const select = page.locator(SELECTOR_ID.deck)
    await page.waitForFunction(
      (selector) => (document.querySelector<HTMLSelectElement>(selector)?.options.length ?? 0) > 1,
      SELECTOR_ID.deck,
      { timeout: 10_000 },
    )
    const value = await select.locator('option').nth(1).getAttribute('value')
    await select.selectOption(value)
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('selecting a card shows the menu with copy actions but no trade action', async ({
    page,
  }) => {
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)

    await selectCard(page, 0)

    const btn = page.locator('.selection-menu-btn')
    await expect(btn).toHaveText(/Selected \(1\)/)

    await btn.click()
    const panel = page.locator('.selection-menu-panel')
    await expect(panel.locator('.selection-menu-item', { hasText: 'Copy as Text' })).toBeVisible()
    await expect(panel.locator('.selection-menu-item', { hasText: 'Copy as CSV' })).toBeVisible()
    await expect(panel.locator('.selection-menu-item', { hasText: 'Add to Trade' })).toHaveCount(0)

    await panel.locator('.selection-menu-item', { hasText: 'Clear selection' }).click()
    await expect(page.locator('.selection-menu-btn')).toHaveCount(0)
  })
})

/**
 * The navbar's "All Selected" bulk operations over a synthetic deck: one card
 * pinned to a printing, one name-only (moving it into a collection asks for a
 * printing). `/api/lists` answers from `lists`, which a test may grow.
 */
test.describe('Admin navbar bulk operations', () => {
  const DECK: ListInfo = { listType: 'deck', slug: 'bulk-deck', name: 'Bulk Deck' }
  const BINDER: ListInfo = { listType: 'collection', slug: 'binder', name: 'Binder' }
  const SOL_RING = makeMockScryfallCard({
    id: 'sol-ring-c19',
    name: 'Sol Ring',
    type_line: 'Artifact',
    set: 'c19',
    collector_number: '221',
  })
  const BOLT = makeMockScryfallCard({
    id: 'bolt-lea',
    name: 'Lightning Bolt',
    type_line: 'Instant',
    set: 'lea',
    collector_number: '161',
  })
  /** A landed move of `moved` copies, out of `requested`. */
  const moveAnswer = (overrides: Partial<SelectedMoveResponse> = {}): SelectedMoveResponse => ({
    success: true,
    moved: 1,
    requested: 1,
    skipped: 0,
    warnings: [],
    message: 'ok',
    ...overrides,
  })
  const REMOVE_ANSWER: RemoveCommitResponse = {
    success: true,
    removed: 2,
    requested: 2,
    skipped: 0,
    warnings: [],
    message: 'ok',
  }

  const DECK_LOAD: MockEditorDeck = {
    slug: DECK.slug,
    name: DECK.name,
    cards: [
      { quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 1 },
      { quantity: 1, name: 'Lightning Bolt', cardId: 2 },
    ],
    printings: { 'Sol Ring': [SOL_RING], 'Lightning Bolt': [BOLT] },
    extra: {
      contentHash: 'hash-1',
      // Sol Ring's line was added by hand and has no id in the file yet.
      unnumbered: { contentHash: 'hash-1', cardIds: [1] },
    },
  }
  /** The deck as the server holds it once Sol Ring was removed from it. */
  const DECK_WITHOUT_SOL_RING: MockEditorDeck = {
    ...DECK_LOAD,
    cards: DECK_LOAD.cards.filter((card) => card.name !== 'Sol Ring'),
    extra: { contentHash: 'hash-2' },
  }

  /** A second deck, for a test that opens another list. */
  const OTHER: ListInfo = { listType: 'deck', slug: 'other-deck', name: 'Other Deck' }
  const COUNTERSPELL = makeMockScryfallCard({
    id: 'counterspell',
    name: 'Counterspell',
    type_line: 'Instant',
  })

  let lists: ListInfo[]
  /** The decks `/api/decks` answers with. */
  let deckIndex: MockDeck[]

  /** Serve {@link OTHER} beside the bulk deck. */
  async function serveOtherDeck(page: Page): Promise<void> {
    await mockDeckEditorLoad(page, {
      slug: OTHER.slug,
      name: OTHER.name,
      cards: [{ quantity: 1, name: 'Counterspell', cardId: 1 }],
      printings: { Counterspell: [COUNTERSPELL] },
    })
    lists = [...lists, OTHER]
    deckIndex = [...deckIndex, { slug: OTHER.slug, name: OTHER.name }]
    await mockDeckIndex(page, deckIndex)
  }

  test.beforeEach(async ({ page }) => {
    lists = [DECK, BINDER]
    deckIndex = [{ slug: DECK.slug, name: DECK.name }]
    await fulfillJson(page, '**/api/lists', (): ListsResponse => ({ success: true, lists }))
    await mockDeckEditorLoad(page, DECK_LOAD)
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', DECK.slug)
    await expect(page.locator('.card-item')).toHaveCount(2)
    await selectCard(page, 0)
    await selectCard(page, 1)
    await expect(navbar(page)).toHaveText(/All Selected \(2\)/)
  })

  const navbar = (page: Page) => page.locator('.selection-menu-btn--navbar')
  const menuItem = (page: Page, text: string) =>
    page.locator('.selection-menu-panel .selection-menu-item', { hasText: text })
  const tile = (page: Page, name: string) => page.locator('.card-item').filter({ hasText: name })
  const pickerItems = (page: Page) => page.locator('.move-picker-item')

  /** Open the navbar menu and confirm "Remove all selected". */
  async function removeAllSelected(page: Page): Promise<void> {
    await navbar(page).click()
    await menuItem(page, 'Remove all selected').click()
    const confirm = page.locator('.modal-shell[open] .confirm-dialog-actions .btn-danger')
    await expect(confirm).toHaveText('Remove')
    await confirm.click()
  }

  /** Open the navbar menu and pick `destination` in "Move all to list…". */
  async function moveAllTo(page: Page, destination: string): Promise<void> {
    await navbar(page).click()
    await menuItem(page, 'Move all to list…').click()
    await pickerItems(page).filter({ hasText: destination }).click()
  }

  /** Leave only Sol Ring (which has a printing) selected. */
  async function keepOnlySolRing(page: Page): Promise<void> {
    await selectTile(tile(page, 'Lightning Bolt'))
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
  }

  /** Every `POST` to `url`, answered with `answer`; read the bodies through the getter. */
  async function capturePosts<TBody, TAnswer>(
    page: Page,
    url: string,
    answer: TAnswer,
  ): Promise<() => TBody[]> {
    const bodies: TBody[] = []
    await fulfillJson(
      page,
      url,
      (route: Route): TAnswer => {
        bodies.push(JSON.parse(route.request().postData() ?? '{}') as TBody)
        return answer
      },
      { method: 'POST' },
    )
    return () => bodies
  }

  test('"Remove all selected" sends every selected copy and clears the selection', async ({
    page,
  }) => {
    const posted = await capturePosts<RemoveCommitRequest, RemoveCommitResponse>(
      page,
      '**/api/remove/commit',
      REMOVE_ANSWER,
    )

    await removeAllSelected(page)

    await expect.poll(() => posted().length).toBe(1)
    const removes = [...posted()[0]!.removes].sort((a, b) => (a.cardId ?? 0) - (b.cardId ?? 0))
    const fromDeck = {
      listType: 'deck',
      listSlug: 'bulk-deck',
      copyIndex: 0,
    }
    expect(removes).toEqual([
      { ...fromDeck, name: 'Sol Ring', cardId: 1, contentHash: 'hash-1' },
      { ...fromDeck, name: 'Lightning Bolt', cardId: 2 },
    ])
    await expect(navbar(page)).toHaveCount(0)
  })

  test('a failed "Remove all selected" reports the failure and keeps the selection', async ({
    page,
  }) => {
    const removes = await failFirst(page, '**/api/remove/commit', { method: 'POST', abort: true })

    await removeAllSelected(page)

    const dialog = page.locator('.modal-shell[open]', { hasText: 'That did not work' })
    await expect(dialog).toContainText('Request failed')
    expect(removes.reads()).toBe(1)
    await dialog.locator('.btn-primary', { hasText: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(2\)/)
    await navbar(page).click()
    await expect(menuItem(page, 'Remove all selected')).toBeEnabled()
  })

  test('the bulk actions are disabled while a removal is out, and it deselects on landing', async ({
    page,
  }) => {
    await fulfillJson(page, '**/api/remove/commit', REMOVE_ANSWER)
    const held = await holdRoute(page, '**/api/remove/commit', { method: 'POST' })

    await removeAllSelected(page)
    await held.arrived

    // The confirmation closed at once, and the selection is still there.
    await expect(page.locator('.modal-shell[open]')).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(2\)/)
    // The page takes no input meanwhile.
    await expect(page.locator('main')).toHaveAttribute('inert', '')
    await navbar(page).click()
    await expect(menuItem(page, 'Remove all selected')).toBeDisabled()
    await expect(menuItem(page, 'Move all to list…')).toBeDisabled()

    held.release()
    await expect(navbar(page)).toHaveCount(0)
    await expect(page.locator('main')).not.toHaveAttribute('inert')
  })

  /** A removal that writes the deck's file, then fails as a failed push does. */
  const FAILED_AFTER_WRITE = {
    status: 500,
    body: { success: false, error: 'internal', code: 'internal', message: 'git push failed' },
  }

  /**
   * Answer each removal (with {@link REMOVE_ANSWER}, or `answer`) after making
   * the deck read without Sol Ring from then on, as the server's write does.
   */
  async function removalDropsSolRing(
    page: Page,
    answer: { status: number; body: unknown } = { status: 200, body: REMOVE_ANSWER },
  ): Promise<void> {
    await page.route('**/api/remove/commit', async (route: Route) => {
      await removeSolRingOnDisk(page)
      await fulfillJsonRoute(route, answer.body, answer.status)
    })
  }

  /** From now on the deck reads without Sol Ring; the deck index keeps every deck it served. */
  async function removeSolRingOnDisk(page: Page): Promise<void> {
    await mockDeckEditorLoad(page, DECK_WITHOUT_SOL_RING)
    await mockDeckIndex(page, deckIndex)
  }

  /** Change the list open in the editor without saving it: one more Lightning Bolt. */
  async function addOneBolt(page: Page): Promise<void> {
    const bolt = tile(page, 'Lightning Bolt')
    await bolt.hover()
    await bolt.locator('.edit-btn-increment').click()
    await expect(page.locator('.btn-save')).toBeEnabled()
  }

  /** Close the shell's notice titled `title`. */
  async function closeNotice(page: Page, title: string): Promise<void> {
    const notice = page.locator('.modal-shell[open]', { hasText: title })
    await notice.locator('.btn-primary', { hasText: 'Close' }).click()
    await expect(notice).toHaveCount(0)
  }

  /** Leave the editor, then come back to the deck with its load held. */
  async function returnWithLoadHeld(page: Page): Promise<HeldRoute> {
    await openAdminPage(page, 'Dashboard')
    const load = await holdRoute(page, `**/api/deck/${DECK.slug}`, { method: 'GET' })
    await page.evaluate(() => {
      window.location.hash = '#/edit/deck/bulk-deck'
    })
    await load.arrived
    return load
  }

  /** The deck's GETs and their answers, in order: `get`, then `finished` (or `failed`). */
  function recordDeckReads(page: Page): () => readonly string[] {
    const events: string[] = []
    const ours = (request: Request): boolean =>
      request.method() === 'GET' && request.url().endsWith(`/api/deck/${DECK.slug}`)
    page.on('request', (request) => {
      if (ours(request)) events.push('get')
    })
    page.on('requestfinished', (request) => {
      if (ours(request)) events.push('finished')
    })
    page.on('requestfailed', (request) => {
      if (ours(request)) events.push('failed')
    })
    return () => events
  }

  test('a landed removal re-reads the list open in the editor', async ({ page }) => {
    await removalDropsSolRing(page)
    const saves = await captureListSaves(page, 'deck', DECK.slug)
    await keepOnlySolRing(page)

    await removeAllSelected(page)
    await expect(navbar(page)).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(tile(page, 'Sol Ring')).toHaveCount(0)

    // The next save names the file as it is now.
    await addOneBolt(page)
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]!.contentHash).toBe('hash-2')
  })

  test('a removal that wrote and then failed still re-reads the list open in the editor', async ({
    page,
  }) => {
    await removalDropsSolRing(page, FAILED_AFTER_WRITE)
    const saves = await captureListSaves(page, 'deck', DECK.slug)
    await keepOnlySolRing(page)

    await removeAllSelected(page)
    const failed = page.locator('.modal-shell[open]', { hasText: 'That did not work' })
    await expect(failed).toContainText('git push failed')
    await closeNotice(page, 'That did not work')
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(tile(page, 'Sol Ring')).toHaveCount(0)

    await addOneBolt(page)
    await page.locator('.btn-save').click()
    await expect.poll(() => saves().length).toBe(1)
    expect(saves()[0]!.contentHash).toBe('hash-2')
  })

  test('a bulk action is refused while the open list has unsaved changes', async ({ page }) => {
    const removes = await capturePosts<RemoveCommitRequest, RemoveCommitResponse>(
      page,
      '**/api/remove/commit',
      REMOVE_ANSWER,
    )
    const moves = await capturePosts<SelectedMoveRequest, SelectedMoveResponse>(
      page,
      '**/api/move/selected',
      moveAnswer(),
    )
    await addOneBolt(page)

    await navbar(page).click()
    await menuItem(page, 'Remove all selected').click()
    const refused = page.locator('.modal-shell[open]', { hasText: 'Unsaved changes' })
    await expect(refused).toContainText('The list open in the editor has unsaved changes')
    await expect(page.locator('.confirm-dialog-actions .btn-danger')).toHaveCount(0)
    await closeNotice(page, 'Unsaved changes')

    await moveAllTo(page, "Collection 'Binder'")
    await expect(refused).toHaveCount(1)
    await expect(page.locator('.trade-picker-modal')).toHaveCount(0)
    await closeNotice(page, 'Unsaved changes')

    await expect(navbar(page)).toHaveText(/All Selected \(2\)/)
    expect(removes()).toEqual([])
    expect(moves()).toEqual([])
  })

  test('a bulk action is refused while the open list’s save is out', async ({ page }) => {
    const removes = await capturePosts<RemoveCommitRequest, RemoveCommitResponse>(
      page,
      '**/api/remove/commit',
      REMOVE_ANSWER,
    )
    await captureListSaves(page, 'deck', DECK.slug)
    const save = await holdRoute(page, `**/api/deck/${DECK.slug}/save`, { method: 'POST' })
    await addOneBolt(page)
    await page.locator('.btn-save').click()
    await save.arrived

    await navbar(page).click()
    await menuItem(page, 'Remove all selected').click()
    const refused = page.locator('.modal-shell[open]', { hasText: 'Save in progress' })
    await expect(refused).toContainText('A save is still in progress on this page')
    await expect(page.locator('.confirm-dialog-actions .btn-danger')).toHaveCount(0)
    await closeNotice(page, 'Save in progress')

    save.release()
    await expect(page.locator('.btn-save')).toBeDisabled()
    expect(removes()).toEqual([])
  })

  test('a bulk action over other lists goes ahead while the open list has unsaved changes', async ({
    page,
  }) => {
    const removes = await capturePosts<RemoveCommitRequest, RemoveCommitResponse>(
      page,
      '**/api/remove/commit',
      REMOVE_ANSWER,
    )
    await serveOtherDeck(page)
    // The selection is the bulk deck's; the other deck is the one with changes.
    // The editor reads the deck index as it opens.
    await openAdminPage(page, 'Dashboard')
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', OTHER.slug)
    await expect(tile(page, 'Counterspell')).toHaveCount(1)
    const counterspell = tile(page, 'Counterspell')
    await counterspell.hover()
    await counterspell.locator('.edit-btn-increment').click()
    await expect(page.locator('.btn-save')).toBeEnabled()

    await removeAllSelected(page)
    await expect(navbar(page)).toHaveCount(0)
    expect(removes().map((body) => body.removes.map((item) => item.listSlug))).toEqual([
      [DECK.slug, DECK.slug],
    ])
    // The open list keeps its changes.
    await expect(page.locator('.btn-save')).toBeEnabled()
  })

  test('a removal that lands while the list is loading is followed by one re-read', async ({
    page,
  }) => {
    await removalDropsSolRing(page)
    await keepOnlySolRing(page)
    const reads = recordDeckReads(page)
    const load = await returnWithLoadHeld(page)

    await removeAllSelected(page)
    await expect(navbar(page)).toHaveCount(0)
    load.release()

    // The held load may have read the file before the removal: one more read
    // follows it, after it has answered.
    await expect.poll(reads).toEqual(['get', 'finished', 'get', 'finished'])
    await expect(page.locator('.card-item')).toHaveCount(1)
    await expect(tile(page, 'Lightning Bolt')).toHaveCount(1)
    // A later step reads nothing more.
    await addOneBolt(page)
    expect(reads()).toEqual(['get', 'finished', 'get', 'finished'])
  })

  test('a removal that lands while the list is loading re-reads nothing once another list is open', async ({
    page,
  }) => {
    await removalDropsSolRing(page)
    await serveOtherDeck(page)
    await keepOnlySolRing(page)
    const reads = recordDeckReads(page)
    const load = await returnWithLoadHeld(page)

    await removeAllSelected(page)
    await expect(navbar(page)).toHaveCount(0)
    await selectList(page, 'deck', OTHER.slug)
    await expect(tile(page, 'Counterspell')).toHaveCount(1)
    load.release()

    await expect.poll(() => reads().length).toBe(2)
    // A later step reads nothing more, of the deck that was left.
    const counterspell = tile(page, 'Counterspell')
    await counterspell.hover()
    await counterspell.locator('.edit-btn-increment').click()
    await expect(page.locator('.btn-save')).toBeEnabled()
    expect(reads()[0]).toBe('get')
    expect(reads()).toHaveLength(2)
  })

  for (const outcome of ['lands', 'fails'] as const) {
    test(`a removal confirmed while the list loads re-reads it once the removal ${outcome}`, async ({
      page,
    }) => {
      await keepOnlySolRing(page)
      const load = await returnWithLoadHeld(page)
      const removal = await holdRoute(page, '**/api/remove/commit', {
        method: 'POST',
        respond: async (route) => {
          await removeSolRingOnDisk(page)
          const answer =
            outcome === 'lands' ? { status: 200, body: REMOVE_ANSWER } : FAILED_AFTER_WRITE
          await fulfillJsonRoute(route, answer.body, answer.status)
        },
      })

      await removeAllSelected(page)
      await removal.arrived
      load.release()
      await expect(page.locator('.card-item')).toHaveCount(2)
      removal.release()

      if (outcome === 'fails') await closeNotice(page, 'That did not work')
      await expect(page.locator('.card-item')).toHaveCount(1)
      await expect(tile(page, 'Lightning Bolt')).toHaveCount(1)
    })
  }

  test('a move started from the Selected Cards dialog closes it and locks the bulk actions', async ({
    page,
  }) => {
    await fulfillJson(page, '**/api/move/selected', moveAnswer())
    const held = await holdRoute(page, '**/api/move/selected', { method: 'POST' })
    await keepOnlySolRing(page)

    await navbar(page).click()
    await menuItem(page, 'View all selections').click()
    const dialog = page.locator('.modal-shell[open] .selection-modal')
    await dialog.locator('.btn', { hasText: 'Move all to list…' }).click()
    await pickerItems(page).filter({ hasText: "Collection 'Binder'" }).click()
    await held.arrived

    await expect(page.locator('.modal-shell[open]')).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
    await navbar(page).click()
    await expect(menuItem(page, 'Remove all selected')).toBeDisabled()
    await expect(menuItem(page, 'Move all to list…')).toBeDisabled()

    held.release()
    await expect(navbar(page)).toHaveCount(0)
  })

  test('"Move all" sends and deselects only the cards whose printing was settled', async ({
    page,
  }) => {
    const posted = await capturePosts<SelectedMoveRequest, SelectedMoveResponse>(
      page,
      '**/api/move/selected',
      moveAnswer(),
    )

    await moveAllTo(page, "Collection 'Binder'")
    // Lightning Bolt has no printing, and a collection needs one: skip it.
    await expect(page.locator('.trade-picker-modal')).toContainText('Lightning Bolt')
    await page.keyboard.press('Escape')

    await expect.poll(() => posted().length).toBe(1)
    expect(posted()[0]!.moves).toEqual([
      expect.objectContaining({
        name: 'Sol Ring',
        cardId: 1,
        toListType: 'collection',
        toSlug: 'binder',
      }),
    ])
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
  })

  test('a refused "Move all" shows the server’s words and keeps the selection', async ({
    page,
  }) => {
    await fulfillJson(
      page,
      '**/api/move/selected',
      { success: false, ...apiMessage('admin.api.move.invalidMove') },
      { status: 400 },
    )
    await keepOnlySolRing(page)

    await moveAllTo(page, "Collection 'Binder'")

    const dialog = page.locator('.modal-shell[open]', { hasText: 'That did not work' })
    await expect(dialog).toContainText('Invalid move request')
    await dialog.locator('.btn-primary', { hasText: 'Close' }).click()
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
  })

  test('"Move all" with nothing to send requests nothing', async ({ page }) => {
    const posted = await capturePosts<SelectedMoveRequest, SelectedMoveResponse>(
      page,
      '**/api/move/selected',
      moveAnswer(),
    )

    // Both cards are already on the deck: that is said, and they stay selected.
    await moveAllTo(page, "Deck 'Bulk Deck'")
    const dialog = page.locator('.modal-shell[open]', { hasText: 'No cards to move' })
    await expect(dialog).toContainText('Every selected card is already on that list')
    await dialog.locator('.btn-primary', { hasText: 'Close' }).click()
    await expect(navbar(page)).toHaveText(/All Selected \(2\)/)

    // The only card left needs a printing, and its prompt is dismissed: nothing is said.
    await selectTile(tile(page, 'Sol Ring'))
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
    await moveAllTo(page, "Collection 'Binder'")
    await expect(page.locator('.trade-picker-modal')).toContainText('Lightning Bolt')
    await page.keyboard.press('Escape')
    await expect(page.locator('.modal-shell[open]')).toHaveCount(0)
    await expect(navbar(page)).toHaveText(/All Selected \(1\)/)
    expect(posted()).toEqual([])
  })

  test('copies the server skipped are reported with its warnings', async ({ page }) => {
    await fulfillJson(
      page,
      '**/api/move/selected',
      moveAnswer({
        requested: 2,
        skipped: 1,
        warnings: ['bulk-deck.md line 3 could not be read'],
      }),
    )
    await keepOnlySolRing(page)

    await moveAllTo(page, "Collection 'Binder'")

    const dialog = page.locator('.modal-shell[open]', { hasText: 'Some cards were skipped' })
    await expect(dialog).toContainText('1 of 2 copies was left as it was.')
    await expect(dialog.locator('.change-item')).toHaveText([
      'bulk-deck.md line 3 could not be read',
    ])
    await dialog.locator('.btn-primary', { hasText: 'Close' }).click()
    await expect(navbar(page)).toHaveCount(0)
  })

  test('"Move all" offers a list created after the shell mounted, after a navigation', async ({
    page,
  }) => {
    lists = [...lists, { listType: 'wanted', slug: 'wishes', name: 'Wishes' }]
    const reread = page.waitForResponse('**/api/lists', { timeout: 5_000 })
    await openAdminPage(page, 'Dashboard')
    await (await reread).finished()

    await navbar(page).click()
    await menuItem(page, 'Move all to list…').click()
    await expect(pickerItems(page)).toHaveText([
      "Deck 'Bulk Deck'",
      "Collection 'Binder'",
      "Wanted list 'Wishes'",
    ])
  })

  test('a failed re-ask of the lists keeps the destinations', async ({ page }) => {
    await failFirst(page, '**/api/lists')
    const reread = page.waitForResponse('**/api/lists', { timeout: 5_000 })
    await openAdminPage(page, 'Dashboard')
    expect((await reread).status()).toBe(500)

    await navbar(page).click()
    await menuItem(page, 'Move all to list…').click()
    await expect(pickerItems(page)).toHaveText(["Deck 'Bulk Deck'", "Collection 'Binder'"])
  })

  test('a re-ask asked for while one is out is made once it settles', async ({ page }) => {
    const held = await holdRoute(page, '**/api/lists')
    await openAdminPage(page, 'Dashboard')
    await held.arrived
    await openAdminPage(page, 'Audit Log')
    expect(held.requests()).toBe(1)

    held.release()
    await expect.poll(() => held.requests()).toBe(2)
  })
})
