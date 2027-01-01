import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor, selectList } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { makeMockScryfallCard } from '../helpers/mock-cards'

/** A change bundle as the public site would export it: a set-printing on an existing card plus a new add. */
const CHANGE_BUNDLE = JSON.stringify({
  format: 'ritual-change-bundle',
  version: 2,
  moves: [],
  exportedAt: '2026-06-04T00:00:00.000Z',
  lists: [
    {
      kind: 'deck',
      slug: 'test-unset-commander',
      name: 'Test',
      changes: [
        // Exported ID 9999 won't exist in the live deck → re-targets to Sol Ring by name.
        {
          id: 'a',
          timestamp: 1,
          action: 'set-printing',
          cardName: 'Sol Ring',
          set: 'c21',
          collectorNumber: '263',
          cardId: 9999,
        },
        // A brand-new card → gets a fresh ID on import.
        { id: 'b', timestamp: 2, action: 'add', cardName: 'Counterspell' },
      ],
    },
  ],
})

/**
 * The deck's `1 Sol Ring &1` names no printing, so a foil finish has nothing to
 * describe — the engine refuses it and the dialog must say why.
 */
const FOIL_ON_NAME_ONLY_BUNDLE = JSON.stringify({
  format: 'ritual-change-bundle',
  version: 2,
  moves: [],
  exportedAt: '2026-06-04T00:00:00.000Z',
  lists: [
    {
      kind: 'deck',
      slug: 'test-unset-commander',
      name: 'Test',
      changes: [
        { id: 'a', timestamp: 1, action: 'set-finish', cardName: 'Sol Ring', finish: 'foil' },
      ],
    },
  ],
})

test.describe('Import changes (admin)', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'test-unset-commander')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
  })

  test('importing a change file loads its changes as pending edits', async ({ page }) => {
    await page.locator('.btn-import').click()
    const dialog = page.locator('.import-dialog')
    await expect(dialog).toBeVisible()

    await dialog.locator('.import-dialog-textarea').fill(CHANGE_BUNDLE)
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    // Both changes resolve (set-printing by name, add with a fresh ID) — no conflicts.
    await expect(dialog).toContainText('Loaded 2 changes')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // The pending changes are now staged in the editor for review + save.
    await expect(page.locator('.changes-badge')).toHaveText('2')
  })

  test('a category edit for a card the list lacks is loaded but not counted', async ({ page }) => {
    const bundle = JSON.parse(CHANGE_BUNDLE) as { lists: { changes: unknown[] }[] }
    // Ghost Card has no line: its set-categories is kept, dormant, and is no
    // pending change until a line of it arrives.
    bundle.lists[0]!.changes.push({
      id: 'c',
      timestamp: 3,
      action: 'set-categories',
      cardName: 'Ghost Card',
      categories: ['Ramp'],
    })
    await page.locator('.btn-import').click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(JSON.stringify(bundle))
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    await expect(dialog).toContainText('Loaded 2 changes')
    // Loaded, not skipped.
    await expect(dialog).not.toContainText('could not be applied')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('2')
  })

  test('a finish the list cannot hold is skipped, and named as such', async ({ page }) => {
    await page.locator('.btn-import').click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(FOIL_ON_NAME_ONLY_BUNDLE)
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    // Skipped rather than loaded — and the reason names the real fix, instead of
    // claiming the card is missing from a list that plainly holds it.
    await expect(dialog).toContainText('Loaded 0 changes')
    await expect(dialog).toContainText('card has no printing for that finish')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // Nothing pending: a change the data never took is not an edit to save.
    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('rejects bundles that do not match this list', async ({ page }) => {
    await page.locator('.btn-import').click()
    const dialog = page.locator('.import-dialog')

    // A bundle whose only list is the wrong kind.
    const wrongKind = JSON.parse(CHANGE_BUNDLE) as { lists: { kind: string }[] }
    wrongKind.lists[0]!.kind = 'collection'
    await dialog.locator('.import-dialog-textarea').fill(JSON.stringify(wrongKind))
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog).toContainText('no changes for a deck (it targets: collection)')

    // A bundle whose same-kind lists all target other slugs.
    const deckList = (slug: string) => ({
      kind: 'deck',
      slug,
      name: slug,
      changes: [{ id: slug, timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
    })
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 2,
        moves: [],
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [deckList('some-other-deck'), deckList('yet-another-deck')],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog).toContainText('none match this list')

    await expect(page.locator('.changes-badge')).toHaveCount(0)
  })

  test('picks the matching list out of a multi-list bundle', async ({ page }) => {
    await page.locator('.btn-import').click()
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
            slug: 'other',
            name: 'Other',
            changes: [{ id: 'x', timestamp: 1, action: 'add', cardName: 'Sol Ring' }],
          },
          {
            kind: 'deck',
            slug: 'test-unset-commander',
            name: 'Test',
            changes: [{ id: 'b', timestamp: 2, action: 'add', cardName: 'Counterspell' }],
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()

    // Only the deck entry matching this editor loads; the collection entry is ignored.
    await expect(dialog).toContainText('Loaded 1 change')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })
})

test.describe('Import changes into a deck with default labels (admin)', () => {
  const SOL_RING = makeMockScryfallCard({
    id: 'sol-ring-c19',
    name: 'Sol Ring',
    cmc: 1,
    type_line: 'Artifact',
    set: 'c19',
    set_name: 'Commander 2019',
    collector_number: '221',
  })

  test('an imported proxy needs no label of its own in a proxy-default deck, and waits for the save to combine', async ({
    page,
  }) => {
    await gotoAdminDashboard(page)
    await fulfillJson(
      page,
      '**/api/decks',
      { decks: [{ slug: 'proxy-default', name: 'Proxy Default' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/deck/proxy-default', {
      success: true,
      slug: 'proxy-default',
      contentHash: 'hash-1',
      deck: {
        name: 'Proxy Default',
        sections: [
          {
            name: 'Main',
            cards: [
              { quantity: 1, name: 'Sol Ring', set: 'c19', collectorNumber: '221', cardId: 3 },
            ],
          },
        ],
      },
      // Every line here is a proxy through the deck's default.
      labels: ['proxy'],
      cards: { 'Sol Ring': SOL_RING },
      printings: { 'Sol Ring': [SOL_RING] },
      lowestPriceCards: {},
      lowestPriceCardsEur: {},
      lowestPriceCardsTix: {},
      symbolMap: {},
      frontMatter: {},
    })
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'proxy-default')
    await expect(page.locator('.card-item')).toHaveCount(1)

    await page.locator('.btn-import').click()
    const dialog = page.locator('.import-dialog')
    await dialog.locator('.import-dialog-textarea').fill(
      JSON.stringify({
        format: 'ritual-change-bundle',
        version: 2,
        exportedAt: '2026-06-04T00:00:00.000Z',
        lists: [],
        moves: [
          {
            id: 'm1',
            timestamp: 1,
            cardName: 'Sol Ring',
            from: { kind: 'collection', name: 'Binder' },
            to: { kind: 'deck', slug: 'proxy-default', name: 'Proxy Default' },
            set: 'c19',
            collectorNumber: '221',
            labels: ['proxy'],
            cardId: 1,
            toCardId: -1,
          },
        ],
      }),
    )
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(dialog).toContainText('Loaded 1 change')
    await dialog.getByRole('button', { name: 'Done' }).click()

    // Measured against the default, the proxy needs no override of its own and
    // folds onto &3 — not a separate `[proxy]` line the save would never write.
    // Whether the arriving copy wears custom art is the source list's to say, so
    // it takes a line of its own here; the save knows, and combines the two.
    await expect(page.locator('.card-item')).toHaveCount(2)
    await expect(page.locator('.card-item .card-label-badge')).toHaveCount(0)
    await expect(page.locator('.card-item .card-label-price')).toHaveText(['PROXY', 'PROXY'])
  })
})
